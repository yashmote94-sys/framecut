import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  cleanStreamerName,
  detectGameFromText,
  inferStreamerFromInput,
  mergeVideoHashtags,
} from './src/utils/hashtags.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// In-memory Twitch OAuth sessions keyed by opaque cookie ID
interface TwitchSession {
  accessToken: string;
  refreshToken?: string;
  userId: string;
  login: string;
  displayName: string;
  profileImageUrl?: string;
}
const twitchSessions = new Map<string, TwitchSession>();

// Active server-side HLS ffmpeg monitor state
interface ActiveHlsMonitor {
  id: string;
  streamUrl: string;
  chunkDurationSec: number;
  minViralityScore: number;
  topicKeywords?: string;
  gameName?: string;
  streamerName?: string;
  streamTitle?: string;
  tempDir: string;
  ffmpegProc: ChildProcess;
  watcher?: fs.FSWatcher;
  stallWatchdog?: ReturnType<typeof setInterval>;
  processedFiles: Set<string>;
  chunkFiles: Map<string, string>; // chunkId -> filePath
}
let activeHlsMonitor: ActiveHlsMonitor | null = null;
const liveChunkFiles = new Map<string, string>();

let wss: WebSocketServer | null = null;

function broadcastWs(event: string, payload: Record<string, unknown>) {
  if (!wss) return;
  const msg = JSON.stringify({ event, ...payload, timestamp: new Date().toISOString() });
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  });
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie || '';
  const out: Record<string, string> = {};
  header.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function getAppBaseUrl(req: Request): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL') return envUrl;
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add it in the AI Studio Settings > Secrets panel.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Per-model quota cooldown tracker so exhausted daily/minute quotas are skipped immediately
const modelCooldownUntil = new Map<string, number>();

function isModelOnCooldown(model: string): boolean {
  const until = modelCooldownUntil.get(model) || 0;
  return Date.now() < until;
}

function parseQuotaError(err: any): {
  isQuota: boolean;
  isDaily: boolean;
  isPerMinute: boolean;
  retryAfterSec: number;
} {
  const raw = `${String(err?.message || '')} ${String(err?.error?.message || '')}`;
  const lower = raw.toLowerCase();
  const statusNum = Number(err?.status || err?.code || err?.error?.code || 0);
  const statusStr = String(err?.status || err?.error?.status || '').toUpperCase();
  const isQuota =
    statusNum === 429 ||
    statusStr === 'RESOURCE_EXHAUSTED' ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('rate-limit');
  if (!isQuota) {
    return { isQuota: false, isDaily: false, isPerMinute: false, retryAfterSec: 0 };
  }

  let retryAfterSec = 0;
  const retryDelayMatch = /"retryDelay"\s*:\s*"(\d+)s"/i.exec(raw);
  if (retryDelayMatch) {
    retryAfterSec = Number(retryDelayMatch[1]) || 0;
  } else {
    const pleaseRetryMatch = /retry in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i.exec(raw);
    if (pleaseRetryMatch) {
      const h = Number(pleaseRetryMatch[1] || 0);
      const m = Number(pleaseRetryMatch[2] || 0);
      const s = Math.ceil(Number(pleaseRetryMatch[3] || 0));
      retryAfterSec = h * 3600 + m * 60 + s;
    }
  }

  const isDaily =
    lower.includes('requests per day') ||
    lower.includes('generaterequestsperday') ||
    retryAfterSec > 300;
  const isPerMinute =
    !isDaily &&
    (lower.includes('requests per minute') ||
      lower.includes('generaterequestsperminute') ||
      retryAfterSec > 0);

  return {
    isQuota: true,
    isDaily,
    isPerMinute,
    retryAfterSec: retryAfterSec || (isDaily ? 3600 : 45),
  };
}

function recordModelQuotaFailure(model: string, err: any) {
  const q = parseQuotaError(err);
  if (!q.isQuota) return;
  const cooldownMs = q.isDaily
    ? Math.min(60 * 60_000, Math.max(15 * 60_000, q.retryAfterSec * 1000))
    : Math.min(65_000, Math.max(15_000, q.retryAfterSec * 1000));
  modelCooldownUntil.set(model, Date.now() + cooldownMs);
}

function isTransientError(err: any): boolean {
  const q = parseQuotaError(err);
  // Daily quota exhaustion on a specific model is NOT retryable on that same model
  if (q.isDaily) return false;

  const msg = String(err?.message || '').toLowerCase();
  const nestedMsg = String(err?.error?.message || '').toLowerCase();
  const combined = `${msg} ${nestedMsg}`;
  const statusNum = Number(err?.status || err?.code || err?.error?.code || 0);
  const statusStr = String(err?.status || err?.error?.status || '').toUpperCase();
  return (
    statusNum === 429 ||
    statusNum === 500 ||
    statusNum === 502 ||
    statusNum === 503 ||
    statusNum === 504 ||
    statusStr === 'UNAVAILABLE' ||
    statusStr === 'RESOURCE_EXHAUSTED' ||
    statusStr === 'DEADLINE_EXCEEDED' ||
    statusStr === 'INTERNAL' ||
    combined.includes('503') ||
    combined.includes('429') ||
    combined.includes('502') ||
    combined.includes('504') ||
    combined.includes('unavailable') ||
    combined.includes('high demand') ||
    combined.includes('overloaded') ||
    combined.includes('resource_exhausted') ||
    combined.includes('deadline_exceeded') ||
    combined.includes('try again later') ||
    combined.includes('temporarily') ||
    combined.includes('timed out') ||
    combined.includes('econnreset') ||
    combined.includes('fetch failed') ||
    combined.includes('socket hang up')
  );
}

async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 1200
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const q = parseQuotaError(err);
      // Never spam retries on daily quota exhaustion or long per-minute rate limits
      if (q.isDaily || (q.isPerMinute && q.retryAfterSec > 10)) {
        throw err;
      }
      if (!isTransientError(err) || attempt === maxAttempts) {
        throw err;
      }
      const expDelay = Math.min(8000, baseDelayMs * Math.pow(2, attempt - 1));
      const jitter = Math.floor(Math.random() * 500);
      await new Promise((r) => setTimeout(r, expDelay + jitter));
    }
  }
  throw lastError;
}

function extractReadableError(err: any, fallback: string): string {
  const q = parseQuotaError(err);
  if (q.isDaily) {
    return 'Free-tier daily Gemini API quota reached. Add a billing-enabled API key in Settings > Secrets for higher limits, or wait for the daily quota reset.';
  }
  if (q.isPerMinute) {
    return `Gemini API rate limit reached (requests/min). Retrying automatically in ~${Math.min(60, q.retryAfterSec)}s.`;
  }
  const raw = String(err?.message || '');
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) return String(parsed.error.message);
  } catch {
    // not JSON
  }
  return raw || fallback;
}

async function readJsonSafe(
  upstreamRes: globalThis.Response
): Promise<{ data: any; rawText: string; isHtml: boolean }> {
  const rawText = await upstreamRes.text().catch(() => '');
  const trimmed = rawText.trim().toLowerCase();
  const isHtml = trimmed.startsWith('<!doctype') || trimmed.startsWith('<html');
  if (!rawText) {
    return { data: null, rawText: '', isHtml: false };
  }
  try {
    return { data: JSON.parse(rawText), rawText, isHtml };
  } catch {
    return { data: null, rawText, isHtml };
  }
}

function getClipAnalysisSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      projectTitle: {
        type: Type.STRING,
        description: 'A concise, descriptive title for the overall video or transcript.',
      },
      speakerCount: {
        type: Type.INTEGER,
        description: 'Estimated number of distinct speakers (1 or 2+).',
      },
      clips: {
        type: Type.ARRAY,
        description: '1 to 5 highest-potential short-form viral clips extracted from the source.',
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            hookLine: {
              type: Type.STRING,
              description: 'The punchy opening 1-sentence hook spoken at the start of the clip.',
            },
            startSec: { type: Type.NUMBER },
            endSec: { type: Type.NUMBER },
            viralityOverall: { type: Type.INTEGER },
            isViralWorthy: {
              type: Type.BOOLEAN,
              description:
                'True ONLY if this clip has a genuine scroll-stopping viral trigger (shock/twist, comedy gold, insane clutch/fail, heated confrontation/rage, or quotable revelation). Set false for routine gameplay, walking, menus, small talk, or flat commentary.',
            },
            viralCategory: {
              type: Type.STRING,
              description:
                'One of: clutch, comedy, rage, plot-twist, confrontation, shocking-reveal, skill-showcase, relatable-truth, filler',
            },
            hookScore: { type: Type.INTEGER },
            flowScore: { type: Type.INTEGER },
            engagementScore: { type: Type.INTEGER },
            trendScore: { type: Type.INTEGER },
            rationale: {
              type: Type.STRING,
              description: '2-sentence editorial critique explaining why this segment hooks viewers and retains watch time.',
            },
            recommendedLayout: {
              type: Type.STRING,
              description: 'One of: fill, fit-blur, split',
            },
            reframeFocusX: {
              type: Type.INTEGER,
              description: 'Horizontal crop focus 0-100 (50 for centered speaker, 25/75 for two-person frame).',
            },
            youtubeTitle: {
              type: Type.STRING,
              description: 'Scroll-stopping curiosity-gap YouTube Shorts title under 65 characters (do NOT include #Shorts).',
            },
            viralTitles: {
              type: Type.ARRAY,
              description: '3 distinct high-CTR YouTube Shorts title alternatives under 65 characters each.',
              items: { type: Type.STRING },
            },
            tiktokCaption: { type: Type.STRING },
            linkedinPost: { type: Type.STRING },
            pinnedComment: {
              type: Type.STRING,
              description: 'Short engaging question or hot-take comment to pin on YouTube Shorts to trigger replies and replays.',
            },
            hookBanner: {
              type: Type.STRING,
              description: 'Ultra-punchy 2 to 5 word open-loop curiosity hook shown in seconds 0-3 (NEVER spoil the ending; e.g., "HE HAD 1 HP LEFT...", "WAIT UNTIL THE LAST 5 SECONDS").',
            },
            retentionTeaser: {
              type: Type.STRING,
              description: 'Short 2 to 5 word mid-clip curiosity teaser flashed around 38% through the Short so viewers keep watching to the climax (e.g., "IT GETS 10X CRAZIER...", "WAIT FOR WHAT HAPPENS NEXT").',
            },
            partNumber: {
              type: Type.INTEGER,
              description: 'Set to 1 or 2 ONLY if a long viral story (55s-112s) is intentionally split into a 2-part cliffhanger series (Part 1 & Part 2). Otherwise set to 0.',
            },
            totalParts: {
              type: Type.INTEGER,
              description: 'Set to 2 if splitting a long moment into Part 1 & Part 2; otherwise set to 1.',
            },
            peakStartSec: {
              type: Type.NUMBER,
              description: 'Exact start timestamp in seconds of the climax / most viral highlight moment inside [startSec, endSec].',
            },
            peakEndSec: {
              type: Type.NUMBER,
              description: 'Exact end timestamp in seconds of the climax / most viral highlight moment (2.0 to 5.5 seconds after peakStartSec).',
            },
            peakLabel: {
              type: Type.STRING,
              description: 'Short 2-3 word hype callout label shown at the peak moment (e.g., "CLUTCH MOMENT", "INSANE PLAY", "PLOT TWIST").',
            },
            ctaLine: {
              type: Type.STRING,
              description: 'Short 4-8 word outro CTA (for Part 1 say "WATCH PART 2 RIGHT NOW!", otherwise e.g. "Subscribe for daily GTA 6 clips!").',
            },
            detectedGame: {
              type: Type.STRING,
              description: 'Exact video game being played or discussed (e.g., "GTA 6", "Valorant", "Minecraft"), or empty string if not a gaming clip.',
            },
            detectedStreamer: {
              type: Type.STRING,
              description: 'Exact name or handle of the streamer/creator featured in this clip (e.g., "Techno Gamerz", "IShowSpeed", "KaiCenat"), or empty string if unknown.',
            },
            hashtags: {
              type: Type.ARRAY,
              description: 'Clean hashtag tokens without leading #. Always include the exact game hashtag (e.g., "GTA6") and the streamer name hashtag (e.g., "TechnoGamerz") first when applicable.',
              items: { type: Type.STRING },
            },
            segments: {
              type: Type.ARRAY,
              description: 'Timed caption phrases covering the entire clip from startSec to endSec, matching the exact transcript timestamps.',
              items: {
                type: Type.OBJECT,
                properties: {
                  speaker: { type: Type.STRING },
                  startSec: { type: Type.NUMBER },
                  endSec: { type: Type.NUMBER },
                  text: { type: Type.STRING },
                  emphasisWord: {
                    type: Type.STRING,
                    description: 'Single strongest keyword in this phrase to highlight visually.',
                  },
                },
                required: ['startSec', 'endSec', 'text'],
              },
            },
          },
          required: [
            'title',
            'hookLine',
            'startSec',
            'endSec',
            'viralityOverall',
            'hookScore',
            'flowScore',
            'engagementScore',
            'trendScore',
            'rationale',
            'recommendedLayout',
            'youtubeTitle',
            'tiktokCaption',
            'linkedinPost',
            'hookBanner',
            'peakStartSec',
            'peakEndSec',
            'peakLabel',
            'pinnedComment',
            'hashtags',
            'segments',
          ],
        },
      },
    },
    required: ['projectTitle', 'speakerCount', 'clips'],
  };
}

interface TimedUtterance {
  startSec: number;
  endSec: number;
  speaker: string;
  text: string;
  emotion?: string;
}

interface AudioEnergySpike {
  startSec: number;
  endSec: number;
  peakSec: number;
  boostDb: number;
  intensity: 'EXPLOSIVE' | 'HIGH' | 'ELEVATED';
}

function inspectMediaBuffer(buf: Buffer): {
  format: 'mp4' | 'webm' | 'ogg' | 'wav' | 'invalid';
  buffer: Buffer;
  reason?: string;
} {
  if (!buf || buf.length < 512) {
    return {
      format: 'invalid',
      buffer: buf || Buffer.alloc(0),
      reason: 'Uploaded video clip is empty or too small.',
    };
  }

  // Reject accidental HTML / JSON error responses disguised as video blobs
  const headAscii = buf.subarray(0, Math.min(64, buf.length)).toString('utf8').trimStart().toLowerCase();
  if (
    headAscii.startsWith('<!doctype') ||
    headAscii.startsWith('<html') ||
    headAscii.startsWith('{"error"')
  ) {
    return {
      format: 'invalid',
      buffer: buf,
      reason: 'Clip video data was replaced by a network error page instead of media bytes.',
    };
  }

  // MP4 / MOV ISO BMFF box signature (ftyp / moov / mdat / free / wide at offset 4)
  if (buf.length >= 12) {
    const boxType = buf.subarray(4, 8).toString('ascii');
    if (boxType === 'ftyp' || boxType === 'moov' || boxType === 'mdat' || boxType === 'wide' || boxType === 'free') {
      return { format: 'mp4', buffer: buf };
    }
  }

  // WebM / Matroska EBML header (0x1A 0x45 0xDF 0xA3)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { format: 'webm', buffer: buf };
  }

  // Auto-repair WebM/MKV if leading junk bytes preceded the EBML header within first 4 KB
  const ebmlSig = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
  const ebmlOffset = buf.subarray(0, Math.min(4096, buf.length)).indexOf(ebmlSig);
  if (ebmlOffset > 0 && buf.length - ebmlOffset >= 2048) {
    return { format: 'webm', buffer: buf.subarray(ebmlOffset) };
  }

  // Ogg / WAV fallbacks
  const sig4 = buf.subarray(0, 4).toString('ascii');
  if (sig4 === 'OggS') return { format: 'ogg', buffer: buf };
  if (sig4 === 'RIFF') return { format: 'wav', buffer: buf };

  return {
    format: 'invalid',
    buffer: buf,
    reason:
      'Recorded clip video was truncated or corrupted (missing valid WebM/MP4 container header).',
  };
}

async function analyzeAudioEnergySpikes(
  filePath: string
): Promise<{ spikes: AudioEnergySpike[]; summary: string }> {
  return new Promise((resolve) => {
    const proc = spawn(
      'ffmpeg',
      ['-v', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const MAX_PCM_BYTES = 8000 * 2 * 600; // cap at 10 minutes (~9.6 MB)

    proc.stdout?.on('data', (d: Buffer) => {
      if (totalBytes < MAX_PCM_BYTES) {
        chunks.push(d);
        totalBytes += d.length;
      }
    });

    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve({ spikes: [], summary: '' });
    }, 6000);

    proc.on('error', () => {
      clearTimeout(timer);
      resolve({ spikes: [], summary: '' });
    });

    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const pcm = Buffer.concat(chunks);
        const samplesPerSec = 8000;
        const totalSamples = Math.floor(pcm.length / 2);
        const totalSecs = Math.floor(totalSamples / samplesPerSec);
        if (totalSecs < 4) {
          resolve({ spikes: [], summary: '' });
          return;
        }

        const secDb: number[] = [];
        for (let s = 0; s < totalSecs; s++) {
          let sumSq = 0;
          const startSample = s * samplesPerSec;
          for (let i = 0; i < samplesPerSec; i++) {
            const val = pcm.readInt16LE((startSample + i) * 2) / 32768;
            sumSq += val * val;
          }
          const rms = Math.sqrt(sumSq / samplesPerSec);
          const db = rms > 1e-6 ? 20 * Math.log10(rms) : -90;
          secDb.push(db);
        }

        const activeDbs = secDb.filter((d) => d > -52).sort((a, b) => a - b);
        if (activeDbs.length < 3) {
          resolve({ spikes: [], summary: '' });
          return;
        }
        const medianDb = activeDbs[Math.floor(activeDbs.length * 0.5)];
        const p85Db = activeDbs[Math.floor(activeDbs.length * 0.85)];
        const thresholdDb = Math.max(medianDb + 3.8, p85Db + 1.2);

        const rawSpikes: AudioEnergySpike[] = [];
        let s = 0;
        while (s < totalSecs) {
          if (secDb[s] >= thresholdDb) {
            const start = s;
            let peakSec = s;
            let maxDb = secDb[s];
            while (s < totalSecs && (secDb[s] >= thresholdDb - 1.2 || (s + 1 < totalSecs && secDb[s + 1] >= thresholdDb))) {
              if (secDb[s] > maxDb) {
                maxDb = secDb[s];
                peakSec = s;
              }
              s++;
            }
            const end = Math.min(totalSecs, s + 1);
            const boostDb = Number((maxDb - medianDb).toFixed(1));
            if (boostDb >= 3.5) {
              rawSpikes.push({
                startSec: start,
                endSec: end,
                peakSec,
                boostDb,
                intensity: boostDb >= 7.5 ? 'EXPLOSIVE' : boostDb >= 5.2 ? 'HIGH' : 'ELEVATED',
              });
            }
          } else {
            s++;
          }
        }

        const topSpikes = rawSpikes
          .sort((a, b) => b.boostDb - a.boostDb)
          .slice(0, 6)
          .sort((a, b) => a.startSec - b.startSec);

        if (topSpikes.length === 0) {
          resolve({ spikes: [], summary: '' });
          return;
        }

        const summary = [
          'ACOUSTIC HYPE & REACTION SPIKES (measured directly from audio loudness/scream/laugh/action energy):',
          ...topSpikes.map(
            (sp) =>
              `- [${formatTimestampTag(sp.startSec)} - ${formatTimestampTag(sp.endSec)}] ${sp.intensity} SPIKE (+${sp.boostDb} dB above baseline, peak at ${formatTimestampTag(sp.peakSec)})`
          ),
        ].join('\n');

        resolve({ spikes: topSpikes, summary });
      } catch {
        resolve({ spikes: [], summary: '' });
      }
    });
  });
}

const CAPTION_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'they', 'have', 'just',
  'like', 'what', 'when', 'your', 'about', 'there', 'their', 'would', 'could',
  'into', 'then', 'than', 'been', 'were', 'here', 'some', 'only', 'also',
]);

function pickEmphasisWord(tokens: string[], aiHintWords: Set<string>): string {
  for (const t of tokens) {
    const clean = t.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (clean && aiHintWords.has(clean)) return clean;
  }
  let best = '';
  let bestScore = -1;
  for (const t of tokens) {
    const clean = t.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean || clean.length < 2) continue;
    let score = clean.length;
    if (/[!?]/.test(t)) score += 6;
    if (/\d/.test(clean)) score += 5;
    if (CAPTION_STOPWORDS.has(clean)) score -= 8;
    if (score > bestScore) {
      bestScore = score;
      best = clean;
    }
  }
  return best;
}

function buildWordsForSpan(
  tokens: string[],
  sStart: number,
  sEnd: number,
  emphasisTarget: string
) {
  const totalWeight =
    tokens.reduce((acc, w) => acc + Math.max(1.5, w.replace(/[^a-zA-Z0-9]/g, '').length + 0.8), 0) || 1;
  let cursor = sStart;
  const span = Math.max(0.28, sEnd - sStart);
  return tokens.map((word) => {
    const weight = Math.max(1.5, word.replace(/[^a-zA-Z0-9]/g, '').length + 0.8) / totalWeight;
    const wDur = span * weight;
    const wStart = cursor;
    const wEnd = cursor + wDur;
    cursor = wEnd;
    const clean = word.toLowerCase().replace(/[^a-z0-9]/g, '');
    return {
      text: word,
      startSec: Number(wStart.toFixed(3)),
      endSec: Number(wEnd.toFixed(3)),
      emphasis: Boolean(emphasisTarget && clean === emphasisTarget),
    };
  });
}

function buildAudioLockedSegments(
  utterances: TimedUtterance[],
  clipStart: number,
  clipEnd: number,
  clipIdx: number,
  aiHintWords: Set<string>
) {
  const overlapping = utterances.filter(
    (u) => u.endSec > clipStart + 0.08 && u.startSec < clipEnd - 0.08 && u.text.trim().length > 0
  );
  if (overlapping.length === 0) return [];

  const result: Array<{
    id: string;
    speaker: string;
    startSec: number;
    endSec: number;
    text: string;
    words: Array<{ text: string; startSec: number; endSec: number; emphasis: boolean }>;
  }> = [];

  let segCounter = 0;
  for (const u of overlapping) {
    const uStart = Math.max(clipStart, u.startSec);
    const uEnd = Math.min(clipEnd, Math.max(uStart + 0.3, u.endSec));
    const tokens = u.text.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;

    // Split longer utterances into snappy 2-4 word Shorts captions across this exact utterance window
    const maxWordsPerCaption = 3;
    const chunks: string[][] = [];
    if (tokens.length <= 4) {
      chunks.push(tokens);
    } else {
      for (let i = 0; i < tokens.length; i += maxWordsPerCaption) {
        const slice = tokens.slice(i, i + maxWordsPerCaption);
        if (slice.length === 1 && chunks.length > 0) {
          chunks[chunks.length - 1].push(slice[0]);
        } else {
          chunks.push(slice);
        }
      }
    }

    const totalChars =
      chunks.reduce((acc, ch) => acc + ch.join('').length + ch.length, 0) || 1;
    let cursor = uStart;
    const uSpan = Math.max(0.3, uEnd - uStart);

    for (let ci = 0; ci < chunks.length; ci++) {
      const ch = chunks[ci];
      const chWeight = (ch.join('').length + ch.length) / totalChars;
      const cStart = cursor;
      const cEnd = ci === chunks.length - 1 ? uEnd : Math.min(uEnd, cursor + Math.max(0.28, uSpan * chWeight));
      cursor = cEnd;
      if (cEnd - cStart < 0.15) continue;

      const emphasisTarget = pickEmphasisWord(ch, aiHintWords);
      segCounter += 1;
      result.push({
        id: `seg-${clipIdx + 1}-${segCounter}`,
        speaker: u.speaker || 'Speaker',
        startSec: Number(cStart.toFixed(3)),
        endSec: Number(cEnd.toFixed(3)),
        text: ch.join(' '),
        words: buildWordsForSpan(ch, cStart, cEnd, emphasisTarget),
      });
    }
  }

  return result;
}

function hydrateWordTimings(
  rawData: any,
  durationSec: number,
  sourceTranscript?: string,
  context?: {
    gameName?: string;
    streamerName?: string;
    sourceTitle?: string;
    timedUtterances?: TimedUtterance[];
    energySpikes?: AudioEnergySpike[];
    maxLenSec?: number;
  }
) {
  const clips = Array.isArray(rawData?.clips) ? rawData.clips : [];
  const timedUtterances = Array.isArray(context?.timedUtterances)
    ? context!.timedUtterances!
    : [];
  const energySpikes = Array.isArray(context?.energySpikes)
    ? context!.energySpikes!
    : [];

  const hydratedClips = clips.map((clip: any, idx: number) => {
      const safeDuration = Math.max(4, Number(durationSec) || 30);
      let startSec = Math.max(0, Number(clip.startSec) || 0);
      if (startSec > safeDuration - 2) {
        startSec = Math.max(0, safeDuration - 15);
      }
      const rawEnd = Number(clip.endSec) || startSec + Math.min(35, safeDuration);
      let endSec = Math.min(safeDuration, Math.max(startSec + 4, rawEnd));

      const rawTotalPartsCheck = Number(clip.totalParts);
      const rawPartNumCheck = Number(clip.partNumber);
      const isTwoPart = rawTotalPartsCheck === 2 && (rawPartNumCheck === 1 || rawPartNumCheck === 2);

      // Sentence-boundary snapping + cold-open dead-air trimming + reaction-tail preservation
      if (timedUtterances.length > 0) {
        const overlapping = timedUtterances.filter(
          (u) => u.endSec > startSec + 0.15 && u.startSec < endSec - 0.15
        );
        if (overlapping.length > 0) {
          const firstU = overlapping[0];
          const lastU = overlapping[overlapping.length - 1];

          // 1. Snap start backward if clip starts mid-sentence (up to 2.4s)
          if (firstU.startSec < startSec && startSec - firstU.startSec <= 2.4) {
            startSec = Math.max(0, firstU.startSec - 0.18);
          } else if (firstU.startSec - startSec > 0.85) {
            // 2. Cold-open anti-dead-air trim: remove leading silence if no audio action spike occurs there
            const hasLeadingAction = energySpikes.some(
              (sp) => sp.endSec > startSec && sp.startSec < firstU.startSec
            );
            if (!hasLeadingAction) {
              startSec = Math.max(0, firstU.startSec - 0.25);
            }
          }

          // 3. Snap end forward to finish the spoken sentence + reaction tail (up to 3.0s)
          if (lastU.endSec > endSec && lastU.endSec - endSec <= 3.0) {
            endSec = Math.min(safeDuration, lastU.endSec + 0.85);
          } else if (lastU.endSec <= endSec && endSec - lastU.endSec < 0.65) {
            // Give a natural reaction breathing room after the last spoken word
            endSec = Math.min(safeDuration, Math.max(endSec, lastU.endSec + 0.75));
          }

          // 4. Anti-choppy-fragment guard: if a standalone clip in a >=45s source is <15s,
          // pull in the immediately adjacent setup/reaction utterance so the story arc feels complete
          if (!isTwoPart && safeDuration >= 45 && endSec - startSec < 15) {
            const prevU = timedUtterances.find(
              (u) => u.endSec <= firstU.startSec + 0.2 && firstU.startSec - u.startSec <= 6.5
            );
            if (prevU) {
              startSec = Math.max(0, prevU.startSec - 0.2);
            }
            const nextU = timedUtterances.find(
              (u) => u.startSec >= lastU.endSec - 0.2 && u.endSec - lastU.endSec <= 6.5
            );
            if (nextU && nextU.endSec - startSec <= 54) {
              endSec = Math.min(safeDuration, nextU.endSec + 0.75);
            }
          }
        }
      }

      // 5. Reaction-tail spike preservation: never chop right in the middle of a laugh/scream spike!
      const tailSpike = energySpikes.find(
        (sp) => sp.startSec <= endSec + 0.4 && sp.endSec > endSec && sp.endSec - endSec <= 2.6
      );
      if (tailSpike && tailSpike.endSec + 0.4 - startSec <= 55) {
        endSec = Math.min(safeDuration, tailSpike.endSec + 0.4);
      }

      // Enforce configured max clip length (default 55s + 3s outro = 58s <= 60s for YouTube Shorts)
      const capMaxLen = Math.min(80, Math.max(15, Number(context?.maxLenSec) || 55));
      if (endSec - startSec > capMaxLen) {
        endSec = startSec + capMaxLen;
      }

      const clipSpan = Math.max(2, endSec - startSec);

      // Collect emphasis hints suggested by Gemini
      const aiHintWords = new Set<string>();
      const rawSegments: any[] = Array.isArray(clip.segments)
        ? clip.segments.filter((s: any) => String(s?.text || '').trim().length > 0)
        : [];
      for (const rs of rawSegments) {
        const ew = String(rs?.emphasisWord || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (ew) aiHintWords.add(ew);
      }

      // PRIMARY: Audio-locked subtitle segments directly from real audio-transcribed timestamps
      let segments =
        timedUtterances.length > 0
          ? buildAudioLockedSegments(timedUtterances, startSec, endSec, idx, aiHintWords)
          : [];

      // FALLBACK: When analyzing pasted text transcripts without audio utterances
      if (segments.length === 0) {
        let fallbackRaw = rawSegments;
        if (fallbackRaw.length === 0) {
          const fallbackText = String(clip.hookLine || sourceTranscript || clip.title || '').trim();
          const wordsAll = fallbackText.split(/\s+/).filter(Boolean);
          const chunkSize = 4;
          const phrases: string[] = [];
          for (let i = 0; i < wordsAll.length && phrases.length < 24; i += chunkSize) {
            phrases.push(wordsAll.slice(i, i + chunkSize).join(' '));
          }
          const perPhrase = phrases.length > 0 ? clipSpan / phrases.length : clipSpan;
          fallbackRaw = phrases.map((text, pIdx) => ({
            speaker: 'Speaker',
            startSec: startSec + pIdx * perPhrase,
            endSec: startSec + (pIdx + 1) * perPhrase,
            text,
          }));
        }

        const parsedRawStarts = fallbackRaw
          .map((s) => Number(s?.startSec))
          .filter((n) => Number.isFinite(n));
        const parsedRawEnds = fallbackRaw
          .map((s) => Number(s?.endSec))
          .filter((n) => Number.isFinite(n));
        const minRawStart = parsedRawStarts.length ? Math.min(...parsedRawStarts) : startSec;
        const maxRawEnd = parsedRawEnds.length ? Math.max(...parsedRawEnds) : endSec;
        const looksRelative =
          startSec > 2 && minRawStart < startSec - 1 && maxRawEnd <= clipSpan + 3;
        const shiftSec = looksRelative ? startSec : 0;

        const shiftedValid = fallbackRaw.map((seg: any) => {
          const rs = Number(seg.startSec);
          const re = Number(seg.endSec);
          return {
            seg,
            s: Number.isFinite(rs) ? rs + shiftSec : NaN,
            e: Number.isFinite(re) ? re + shiftSec : NaN,
          };
        });

        const validRangeSpan =
          shiftedValid.length > 1
            ? Math.max(...shiftedValid.map((x) => (Number.isFinite(x.e) ? x.e : startSec))) -
              Math.min(...shiftedValid.map((x) => (Number.isFinite(x.s) ? x.s : startSec)))
            : clipSpan;
        const collapsedOrBroken =
          shiftedValid.some((x) => !Number.isFinite(x.s) || !Number.isFinite(x.e)) ||
          (shiftedValid.length > 1 && validRangeSpan < Math.min(2, clipSpan * 0.2));

        let evenCursor = startSec;
        const totalWordsAll =
          fallbackRaw.reduce(
            (acc, s) => acc + Math.max(1, String(s.text || '').trim().split(/\s+/).filter(Boolean).length),
            0
          ) || 1;

        segments = shiftedValid.map(({ seg, s, e }, segIdx: number) => {
          const text = String(seg.text || '').trim();
          const tokens = text.split(/\s+/).filter(Boolean);

          let sStart: number;
          let sEnd: number;
          if (collapsedOrBroken) {
            const share = (Math.max(1, tokens.length) / totalWordsAll) * clipSpan;
            sStart = evenCursor;
            sEnd = Math.min(endSec, evenCursor + Math.max(0.5, share));
            evenCursor = sEnd;
          } else {
            sStart = Math.max(startSec, Math.min(endSec - 0.35, s));
            sEnd = Math.min(endSec, Math.max(sStart + 0.35, e));
          }

          const emphasisTarget =
            String(seg.emphasisWord || '').toLowerCase().replace(/[^a-z0-9]/g, '') ||
            pickEmphasisWord(tokens, aiHintWords);

          return {
            id: `seg-${idx + 1}-${segIdx + 1}`,
            speaker: seg.speaker || 'Speaker',
            startSec: Number(sStart.toFixed(3)),
            endSec: Number(sEnd.toFixed(3)),
            text,
            words: buildWordsForSpan(tokens, sStart, sEnd, emphasisTarget),
          };
        });
      }

      const layout =
        clip.recommendedLayout === 'face-gameplay' ||
        clip.recommendedLayout === 'fit-blur' ||
        clip.recommendedLayout === 'split'
          ? clip.recommendedLayout
          : 'fill';

      const rawTitle = String(clip.youtubeTitle || clip.title || '')
        .replace(/\s*#shorts\b/gi, '')
        .trim();

      const mergedTags = mergeVideoHashtags({
        gameName: context?.gameName || String(clip.detectedGame || '').trim() || undefined,
        streamerName: context?.streamerName || String(clip.detectedStreamer || '').trim() || undefined,
        aiHashtags: Array.isArray(clip.hashtags)
          ? clip.hashtags.map((h: any) => String(h).replace(/^#/, ''))
          : [],
        sourceTitle: context?.sourceTitle || rawData?.projectTitle || '',
        clipTitle: String(clip.title || rawTitle),
        transcript: sourceTranscript,
      });

      // Hydrate Viral Peak Moment window (aligned to real acoustic hype spike when available so punch-zoom hits the exact climax!)
      let rawPeakStart = Number(clip.peakStartSec);
      let rawPeakEnd = Number(clip.peakEndSec);
      if (Number.isFinite(rawPeakStart) && startSec > 2 && rawPeakStart < startSec - 1 && rawPeakStart <= clipSpan) {
        rawPeakStart += startSec;
        if (Number.isFinite(rawPeakEnd)) rawPeakEnd += startSec;
      }
      const bestInsideSpike = energySpikes
        .filter((sp) => sp.peakSec >= startSec + 1.2 && sp.peakSec <= endSec - 1.2)
        .sort((a, b) => b.boostDb - a.boostDb)[0];

      if (!Number.isFinite(rawPeakStart) || rawPeakStart < startSec + 0.8 || rawPeakStart > endSec - 1.5) {
        if (bestInsideSpike) {
          rawPeakStart = Math.max(startSec + 1.0, bestInsideSpike.startSec);
          rawPeakEnd = Math.min(endSec - 0.5, Math.max(rawPeakStart + 2.2, bestInsideSpike.endSec));
        } else {
          rawPeakStart = startSec + clipSpan * 0.58;
        }
      } else if (bestInsideSpike && bestInsideSpike.boostDb >= 6.5 && Math.abs(rawPeakStart - bestInsideSpike.peakSec) <= 4.0) {
        // Gently lock onto the measured explosive audio peak for frame-accurate punch-in zoom
        rawPeakStart = Math.max(startSec + 1.0, bestInsideSpike.startSec);
        rawPeakEnd = Math.min(endSec - 0.5, Math.max(rawPeakStart + 2.0, bestInsideSpike.endSec));
      }
      if (!Number.isFinite(rawPeakEnd) || rawPeakEnd <= rawPeakStart + 1.0) {
        rawPeakEnd = rawPeakStart + Math.min(3.5, clipSpan * 0.25);
      }
      const peakStartSec = Number(Math.max(startSec + 0.8, Math.min(endSec - 1.5, rawPeakStart)).toFixed(2));
      const peakEndSec = Number(
        Math.min(endSec - 0.5, Math.max(peakStartSec + 1.4, Math.min(peakStartSec + 5.0, rawPeakEnd))).toFixed(2)
      );

      const rawTotalParts = Number(clip.totalParts);
      const rawPartNum = Number(clip.partNumber);
      const totalParts = rawTotalParts === 2 && (rawPartNum === 1 || rawPartNum === 2) ? 2 : 1;
      const partNumber = totalParts === 2 ? rawPartNum : undefined;

      const ensurePartLabel = (text: string): string => {
        if (!partNumber || totalParts < 2) return text;
        if (new RegExp(`part\\s*${partNumber}\\b`, 'i').test(text)) return text;
        return `${text.replace(/\s*\(part\s*\d+\)\s*$/i, '').trim()} (Part ${partNumber})`;
      };

      const finalTitle = ensurePartLabel(String(clip.title || `Clip ${idx + 1}`));
      const finalYtTitle = ensurePartLabel(rawTitle || String(clip.title || `Clip ${idx + 1}`));

      const hookBanner =
        String(clip.hookBanner || '')
          .trim()
          .replace(/["“”]/g, '')
          .slice(0, 44) ||
        (partNumber === 2 ? 'PART 2: THE INSANE ENDING' : 'WAIT FOR WHAT HAPPENS NEXT...');
      const retentionTeaser =
        String(clip.retentionTeaser || '')
          .trim()
          .replace(/["“”]/g, '')
          .slice(0, 42) ||
        (partNumber === 1 ? 'WAIT FOR THE CLIFFHANGER...' : 'WAIT FOR THE ENDING...');
      const peakLabel =
        String(clip.peakLabel || '')
          .trim()
          .replace(/["“”]/g, '')
          .slice(0, 28) || 'VIRAL MOMENT';
      const ctaLine =
        String(clip.ctaLine || '').trim().slice(0, 64) ||
        (partNumber === 1
          ? 'WATCH PART 2 RIGHT NOW!'
          : mergedTags.resolvedGame
          ? `Subscribe for daily ${mergedTags.resolvedGame} clips!`
          : 'Subscribe for daily viral clips!');
      const pinnedComment =
        String(clip.pinnedComment || '').trim().slice(0, 180) ||
        (partNumber === 1
          ? 'Part 2 is live right now! What do you think happens next? 👇'
          : `Rate this moment 1-10 in the comments! Would you have pulled this off?`);
      const viralTitles = Array.isArray(clip.viralTitles)
        ? clip.viralTitles
            .map((t: any) => ensurePartLabel(String(t || '').replace(/\s*#shorts\b/gi, '').trim()))
            .filter(Boolean)
            .slice(0, 3)
        : [finalYtTitle];

      // Viral Quality Gate: prevent routine filler / non-viral snippets from inflating above 64/100
      const viralCat = String(clip.viralCategory || '').trim().toLowerCase();
      const flaggedFiller = clip.isViralWorthy === false || viralCat === 'filler';
      let calibratedOverall = Math.min(99, Math.max(35, Math.round(Number(clip.viralityOverall) || 65)));
      if (flaggedFiller) {
        calibratedOverall = Math.min(64, calibratedOverall);
      } else if (clipSpan < 11 && safeDuration >= 35) {
        // Ultra-short fragments rarely retain full Shorts story satisfaction
        calibratedOverall = Math.min(74, calibratedOverall);
      }

      return {
        id: `clip-${Date.now()}-${idx + 1}`,
        index: idx + 1,
        title: finalTitle,
        hookLine: String(clip.hookLine || ''),
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        partNumber,
        totalParts: totalParts > 1 ? totalParts : undefined,
        virality: {
          overall: calibratedOverall,
          hook: Math.min(99, Math.max(35, Math.round(Number(clip.hookScore) || calibratedOverall))),
          flow: Math.min(99, Math.max(35, Math.round(Number(clip.flowScore) || calibratedOverall))),
          engagement: Math.min(99, Math.max(35, Math.round(Number(clip.engagementScore) || calibratedOverall))),
          trend: Math.min(99, Math.max(35, Math.round(Number(clip.trendScore) || calibratedOverall))),
          rationale: String(clip.rationale || ''),
        },
        reframeFocusX: Math.min(100, Math.max(0, Math.round(Number(clip.reframeFocusX) ?? 50))),
        recommendedLayout: layout,
        segments,
        viralEdit: {
          enabled: true,
          hookBanner,
          retentionTeaser: clipSpan >= 14 ? retentionTeaser : undefined,
          peakMoment:
            clipSpan >= 5
              ? {
                  startSec: peakStartSec,
                  endSec: peakEndSec,
                  label: peakLabel,
                }
              : undefined,
          ctaLine,
        },
        detectedGame: mergedTags.resolvedGame || undefined,
        detectedStreamer: mergedTags.resolvedStreamer || undefined,
        social: {
          youtubeTitle: finalYtTitle,
          viralTitles,
          tiktokCaption: String(clip.tiktokCaption || ''),
          linkedinPost: String(clip.linkedinPost || ''),
          pinnedComment,
          hashtags: mergedTags.hashtags,
        },
        starred: false,
      };
    });

  // Sort standalone clips highest-virality first while preserving Part 1 -> Part 2 order for 2-part arcs
  const hasTwoPart = hydratedClips.some((c: any) => c.totalParts === 2);
  const orderedClips = hasTwoPart
    ? hydratedClips
    : [...hydratedClips].sort((a: any, b: any) => (b.virality?.overall || 0) - (a.virality?.overall || 0));

  orderedClips.forEach((c: any, i: number) => {
    c.index = i + 1;
    c.starred = i === 0;
  });

  return {
    projectTitle: rawData?.projectTitle || 'Untitled Video Project',
    speakerCount: Math.max(1, Number(rawData?.speakerCount) || 1),
    clips: orderedClips,
  };
}

function buildClipAnalysisPrompt(params: {
  transcript: string;
  durationSec: number;
  lengthPreference: string;
  topicFocus?: string;
  sourceTitle?: string;
  gameName?: string;
  streamerName?: string;
  maxClips?: number;
  minLenSec?: number;
  maxLenSec?: number;
  hasAudioAttachment?: boolean;
  hasTimestamps?: boolean;
  audioEnergySummary?: string;
}) {
  const customMin = Number(params.minLenSec);
  const customMax = Number(params.maxLenSec);
  const hasCustomBounds =
    Number.isFinite(customMin) &&
    Number.isFinite(customMax) &&
    customMin >= 8 &&
    customMax > customMin;
  const effectiveMax = hasCustomBounds ? Math.min(78, Math.round(customMax)) : 54;
  const effectiveMin = hasCustomBounds ? Math.max(8, Math.min(effectiveMax - 5, Math.round(customMin))) : 20;

  const lengthGuide = hasCustomBounds
    ? `${effectiveMin} to ${effectiveMax} seconds per clip`
    : params.lengthPreference === 'short'
    ? '18 to 36 seconds per clip'
    : params.lengthPreference === 'medium'
    ? '28 to 54 seconds per clip'
    : params.lengthPreference === 'long'
    ? '45 to 55 seconds per clip'
    : '20 to 54 seconds per clip (long enough to contain the COMPLETE setup -> climax -> full reaction without ever cutting a moment in half!)';

  const clipCountInstruction =
    params.maxClips === 1
      ? 'the single strongest complete standalone viral Short'
      : params.maxClips === 2
      ? 'EITHER 1 complete viral Short (if the best moment fits in 18s-54s) OR a linked 2-part cliffhanger series (Part 1 + Part 2) ONLY if a single genuinely epic moment runs 56s-112s'
      : params.maxClips && params.maxClips >= 3
      ? `up to ${Math.min(12, params.maxClips)} distinct, non-overlapping complete standalone viral Shorts ranked from most viral to least viral`
      : '2 to 4 complete standalone viral Shorts (or linked Part 1 + Part 2 pairs ONLY for epic moments over 55s)';

  return [
    `You are a ruthless top-0.1% viral YouTube Shorts director & retention editor (10M+ subscriber Shorts channels — MrBeast Shorts / OpusClip / elite Twitch & YouTube clipping teams).`,
    `Your #1 job is to find ONLY genuinely VIRAL, scroll-stopping moments — NEVER boring filler, NEVER mid-sentence cuts, and NEVER unfinished reactions.`,
    `Analyze the ${params.hasAudioAttachment ? 'attached audio track AND ' : ''}${
      params.hasTimestamps ? 'EXACT EMOTION- & TIMESTAMP-TAGGED ' : ''
    }transcript${params.audioEnergySummary ? ' AND the MEASURED ACOUSTIC HYPE SPIKES' : ''} to extract ${clipCountInstruction}.`,
    params.sourceTitle ? `Source Title: ${params.sourceTitle}` : '',
    params.gameName ? `Game / Topic: ${params.gameName}` : '',
    params.streamerName ? `Streamer / Creator Name: ${params.streamerName}` : '',
    `Exact Segment Duration: ${params.durationSec.toFixed(1)} seconds. Keep startSec and endSec strictly within [0, ${params.durationSec.toFixed(1)}].`,
    `Target Clip Length: ${lengthGuide}. Remember YouTube Shorts main clip should stay <= ${effectiveMax} seconds (+3s outro <= ${effectiveMax + 3}s total).`,
    params.topicFocus ? `Prioritize topics/keywords: ${params.topicFocus}` : '',
    `\nTHE 5 VIRAL TRIGGERS (A clip MUST deliver at least ONE strongly to score 78+ and set isViralWorthy=true):`,
    `1. SHOCK / PLOT TWIST / BETRAYAL: Something goes wildly wrong, reverses expectations, or shocks everyone.`,
    `2. COMEDY GOLD / UNCONTROLLABLE LAUGH / ABSURD CHAOS: Hilarious timing, savage roast, or chaotic fail.`,
    `3. INSANE CLUTCH / HIGH-STAKES SKILL / MASSIVE FAIL: 1-HP survival, impossible play, or heartbreaking choke.`,
    `4. HEATED CONFRONTATION / RAGE / RAW EMOTION: Intense argument, desk-slam rage, screaming, or viral hype reaction.`,
    `5. MIND-BLOWING REVEAL / QUOTABLE HOT TAKE / RELATABLE TRUTH: Sharp insight or spicy claim viewers immediately comment on or share.`,
    `\nRUTHLESS VIRAL QUALITY GATE (CRITICAL — DO NOT INFLATE SCORES!):`,
    `- Most 1-to-2 minute segments of streams or videos do NOT contain a viral moment. Be brutally honest!`,
    `- If the segment is routine gameplay, walking/driving with nothing happening, menus/inventory/payments, reading routine chat, small talk, lobby waiting, or flat low-energy banter WITHOUT a strong payoff/twist/laugh/shock:`,
    `  * You MUST set isViralWorthy=false, viralCategory="filler", and viralityOverall between 38 and 62 so weak moments are automatically skipped!`,
    `- Reserve 86-99 ONLY for jaw-dropping bangers that make strangers stop scrolling in 2 seconds and rewatch.`,
    `- Reserve 76-85 ONLY for genuinely entertaining, punchy moments with a clear hook, escalating tension, and satisfying payoff.`,
    `\nPERFECT CLIP BOUNDARIES (ZERO DEAD AIR, COMPLETE STORY ARC):`,
    `- ANCHOR AROUND ENERGY & EMOTION PEAKS: Look closely at the [SHOCKED]/[LAUGHING]/[ANGRY]/[EXCITED] tags and the ACOUSTIC HYPE SPIKES below! Build your clip so the 8-20s tension setup leads STRAIGHT into the loudest/most emotional climax, and hold +1.5s to +2.8s AFTER the climax so the full laugh, scream, or reaction finishes cleanly!`,
    `- INSTANT 0-SECOND COLD OPEN: Start IMMEDIATELY on the action/curiosity sentence — NEVER start on dead air, "um/uh", "so anyway", or mid-sentence.`,
    `- OPTION 1 — SINGLE COMPLETE SHORT (18s to 54s): Always prefer ONE killer complete Short (partNumber=0, totalParts=1) whenever the complete setup -> climax -> reaction fits inside 54 seconds. NEVER cut a tiny 8-11s fragment when surrounding context makes it a complete 20-45s viral Short!`,
    `- OPTION 2 — AUTOMATIC PART 1 + PART 2 SERIES (ONLY when ONE continuous viral story genuinely lasts 56s to 112s):`,
    `  * BOTH parts must be substantial (22s-53s each — never make a tiny 10s Part 2!).`,
    `  * Clip 1 (partNumber=1, totalParts=2, 28s-53s): Ends with "(Part 1)" in title & youtubeTitle. Builds intense curiosity & cuts RIGHT ON the peak cliffhanger beat. Set ctaLine="WATCH PART 2 RIGHT NOW!" and pinnedComment="Part 2 is up now! Guess what happens next 👇".`,
    `  * Clip 2 (partNumber=2, totalParts=2, 22s-53s): Ends with "(Part 2)" in title & youtubeTitle. Starts ~0.8s before Part 1's cliffhanger and delivers the COMPLETE explosive climax + full reaction! Set hookBanner="PART 2: THE INSANE ENDING".`,
    params.hasTimestamps
      ? `- USE THE EXACT [MM:SS.d - MM:SS.d] TIMESTAMPS FROM THE TRANSCRIPT! Copy exact spoken timestamps for startSec, endSec, peakStartSec, peakEndSec, and every caption segment so subtitles match speech with ZERO drift.`
      : `- Align startSec, endSec, and every caption segment strictly to the spoken audio timeline.`,
    `\nCURIOSITY & 100% WATCH-TIME RETENTION ENGINEERING:`,
    `- hookBanner (2-5 words, shown 0.0-3.2s): Open a CURIOSITY LOOP without spoiling the payoff! Good: "HE HAD 1 HP LEFT...", "WAIT FOR THE BETRAYAL...", "NO ONE SAW THIS COMING". Bad: spoiling the ending in second 1.`,
    `- retentionTeaser (2-5 words, flashed mid-clip around 38% mark): Re-hook viewers right when retention dips! Good: "IT GETS 10X CRAZIER...", "WAIT FOR HIS REACTION...", "DON'T BLINK NOW...".`,
    `- peakStartSec / peakEndSec / peakLabel: Pinpoint the EXACT 2.0-5.0s climax/scream/punchline inside [startSec, endSec] where our editor triggers a 1.14x punch-in zoom + vibrant pop + callout badge.`,
    `- youtubeTitle & viralTitles: 3 curiosity-gap titles under 65 chars that trigger clicks & full watch-through. Never put "#Shorts" in titles.`,
    `- pinnedComment: Debate-sparking question to pin in YouTube comments to multiply comments & looping replays.`,
    `- ctaLine: Short subscribe/Part-2 CTA for the 3-second outro screen.`,
    `- Game & Streamer Hashtags: Put exact game in detectedGame (e.g., "GTA 6", "Valorant") and creator in detectedStreamer. Put game & creator hashtags FIRST in hashtags (no #), followed by 2-4 topic tags and "Shorts".`,
    params.audioEnergySummary ? `\n${params.audioEnergySummary}` : '',
    `\n${params.hasTimestamps ? 'EMOTION & TIMESTAMPED TRANSCRIPT' : 'TRANSCRIPT'}:\n${params.transcript}`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function analyzeTranscriptWithGemini(params: {
  transcript: string;
  durationSec: number;
  lengthPreference: string;
  topicFocus?: string;
  sourceTitle?: string;
  gameName?: string;
  streamerName?: string;
  maxClips?: number;
  minLenSec?: number;
  maxLenSec?: number;
  mode?: 'fast' | 'deep';
  audioBuffer?: Buffer;
  audioMimeType?: string;
  timedUtterances?: TimedUtterance[];
  audioEnergySummary?: string;
  energySpikes?: AudioEnergySpike[];
  thinkingLevel?: 'low' | 'medium' | 'high';
}) {
  const ai = getAiClient();
  const hasTimestamps = Boolean(params.timedUtterances && params.timedUtterances.length > 0);
  // When we already have exact audio-transcribed timestamps, run fast high-reasoning text analysis
  // (ThinkingLevel.HIGH on gemini-4-hydrogen) so we get superior story-arc clipping with zero multimodal timeout risk!
  const hasAudioAttachment = Boolean(
    !hasTimestamps &&
      params.audioBuffer &&
      params.audioBuffer.length > 0 &&
      params.audioBuffer.length <= 3 * 1024 * 1024 &&
      params.durationSec <= 65
  );
  const prompt = buildClipAnalysisPrompt({ ...params, hasAudioAttachment, hasTimestamps });

  const contents = hasAudioAttachment
    ? {
        parts: [
          {
            inlineData: {
              mimeType: params.audioMimeType || 'audio/wav',
              data: params.audioBuffer!.toString('base64'),
            },
          },
          { text: prompt },
        ],
      }
    : prompt;

  const callModel = (
    model: string,
    thinkingLevel: ThinkingLevel,
    useAudio: boolean,
    timeoutMs: number
  ) => {
    const reqPrompt = useAudio
      ? prompt
      : buildClipAnalysisPrompt({ ...params, hasAudioAttachment: false, hasTimestamps });
    const reqContents = useAudio ? contents : reqPrompt;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Gemini analysis timed out after ${Math.round(timeoutMs / 1000)}s (503)`)),
        timeoutMs
      );
    });

    return Promise.race([
      ai.models.generateContent({
        model,
        contents: reqContents,
        config: {
          systemInstruction:
            'You are a world-class viral YouTube Shorts producer and editor. Always return strictly valid JSON matching the schema. Never cut a story arc or reaction in half. Always align startSec, endSec, peakStartSec, peakEndSec, and caption segments precisely to the exact transcript timestamps.',
          responseMimeType: 'application/json',
          responseSchema: getClipAnalysisSchema(),
          thinkingConfig: { thinkingLevel },
        },
      }),
      timeoutPromise,
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  };

  const effectiveThinking =
    params.mode === 'fast' ? 'low' : params.thinkingLevel || 'high';
  const targetThinking =
    effectiveThinking === 'low'
      ? ThinkingLevel.LOW
      : effectiveThinking === 'medium'
      ? ThinkingLevel.MEDIUM
      : ThinkingLevel.HIGH;

  // Route clip analysis to high-quota gemini-3.1-flash-lite first so free-tier live recording
  // runs smoothly without hitting gemini-4-hydrogen's 20 requests/day limit.
  const liteThinking =
    params.mode === 'fast' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;

  const attempts: Array<{
    model: string;
    thinking: ThinkingLevel;
    useAudio: boolean;
    retries: number;
    timeoutMs: number;
  }> = [
    {
      model: 'gemini-3.1-flash-lite',
      thinking: liteThinking,
      useAudio: false,
      retries: 2,
      timeoutMs: 45_000,
    },
    {
      model: 'gemini-4-hydrogen',
      thinking: targetThinking,
      useAudio: false,
      retries: 1,
      timeoutMs: 50_000,
    },
  ];

  let response: any = null;
  let lastErr: unknown = null;
  for (const plan of attempts) {
    if (isModelOnCooldown(plan.model)) {
      continue;
    }
    try {
      response = await withRetry(
        () => callModel(plan.model, plan.thinking, plan.useAudio, plan.timeoutMs),
        plan.retries,
        1200
      );
      break;
    } catch (err: any) {
      lastErr = err;
      recordModelQuotaFailure(plan.model, err);
      const q = parseQuotaError(err);
      if (!isTransientError(err) && !q.isQuota) {
        throw err;
      }
      console.warn(
        `Clip analysis failed on ${plan.model} (audio=${plan.useAudio}), trying fallback:`,
        extractReadableError(err, 'transient error')
      );
    }
  }

  // If every model was skipped due to active cooldown, try gemini-3.1-flash-lite once directly
  if (!response && !lastErr) {
    try {
      response = await callModel('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL, false, 40_000);
    } catch (err: any) {
      recordModelQuotaFailure('gemini-3.1-flash-lite', err);
      lastErr = err;
    }
  }

  if (!response) {
    throw lastErr || new Error('All Gemini models are temporarily unavailable. Please try again.');
  }

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText);
  return hydrateWordTimings(parsed, params.durationSec, params.transcript, {
    gameName: params.gameName,
    streamerName: params.streamerName,
    sourceTitle: params.sourceTitle,
    timedUtterances: params.timedUtterances,
    energySpikes: params.energySpikes,
    maxLenSec: params.maxLenSec,
  });
}

function formatTimestampTag(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

async function transcribeAudioWithTimestamps(
  buffer: Buffer,
  mimeType: string,
  fallbackDurationSec: number,
  options?: {
    captionLanguage?: 'auto' | 'hinglish' | 'hindi' | 'english';
    mode?: 'fast' | 'deep';
  }
): Promise<{
  plainTranscript: string;
  timestampedTranscript: string;
  utterances: TimedUtterance[];
  durationSec: number;
  energySpikes: AudioEnergySpike[];
  audioEnergySummary: string;
}> {
  const captionLanguage = options?.captionLanguage || 'auto';
  const analysisMode = options?.mode || 'deep';
  const ai = getAiClient();
  let audioBuf = buffer;
  let audioMime = mimeType;
  let actualDuration = Math.max(4, Number(fallbackDurationSec) || 30);
  let energySpikes: AudioEnergySpike[] = [];
  let audioEnergySummary = '';

  // Probe true audio duration, measure acoustic hype spikes, compress oversized payloads,
  // and split long clips (>65s, e.g. 120s live rolling windows) into two parallel <=60s halves
  // so timed transcription completes in ~6-12s with zero 55s timeouts and zero timestamp drift!
  interface AudioSlice {
    buf: Buffer;
    mime: string;
    offsetSec: number;
    durationSec: number;
  }
  const slices: AudioSlice[] = [];

  let tempDir = '';
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-asr-'));
    const inExt = mimeType.includes('wav')
      ? 'wav'
      : mimeType.includes('mp4') || mimeType.includes('m4a')
      ? 'm4a'
      : mimeType.includes('mpeg') || mimeType.includes('mp3')
      ? 'mp3'
      : 'webm';
    const inPath = path.join(tempDir, `in.${inExt}`);
    fs.writeFileSync(inPath, buffer);
    const [probed, energy] = await Promise.all([
      probeMediaStreams(inPath),
      analyzeAudioEnergySpikes(inPath),
    ]);
    if (probed.durationSec > 1.5) {
      actualDuration = probed.durationSec;
    }
    energySpikes = energy.spikes;
    audioEnergySummary = energy.summary;

    // Keep 2-minute live rolling chunks as ONE compact 24kbps .m4a request (~360KB) so we never
    // double RPM quota usage. Only split into two parallel slices for very long manual uploads (>180s).
    if (actualDuration > 180 && actualDuration <= 360) {
      const midSec = Number((actualDuration / 2).toFixed(2));
      const p1 = path.join(tempDir, 'half1.m4a');
      const p2 = path.join(tempDir, 'half2.m4a');
      try {
        await Promise.all([
          runFfmpeg([
            '-y',
            '-i',
            inPath,
            '-t',
            String(midSec),
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'aac',
            '-b:a',
            '24k',
            p1,
          ]),
          runFfmpeg([
            '-y',
            '-ss',
            String(midSec),
            '-i',
            inPath,
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'aac',
            '-b:a',
            '24k',
            p2,
          ]),
        ]);
        if (fs.existsSync(p1) && fs.existsSync(p2)) {
          const b1 = fs.readFileSync(p1);
          const b2 = fs.readFileSync(p2);
          if (b1.length > 512 && b2.length > 512) {
            slices.push(
              { buf: b1, mime: 'audio/mp4', offsetSec: 0, durationSec: midSec },
              {
                buf: b2,
                mime: 'audio/mp4',
                offsetSec: midSec,
                durationSec: Math.max(2, actualDuration - midSec),
              }
            );
          }
        }
      } catch (splitErr) {
        console.warn('Parallel audio split skipped, using single slice:', splitErr);
      }
    }

    if (slices.length === 0 && buffer.length > 550 * 1024) {
      const compactPath = path.join(tempDir, 'compact.m4a');
      await runFfmpeg([
        '-y',
        '-i',
        inPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'aac',
        '-b:a',
        '24k',
        compactPath,
      ]);
      if (fs.existsSync(compactPath)) {
        const cBuf = fs.readFileSync(compactPath);
        if (cBuf.length > 512) {
          audioBuf = cBuf;
          audioMime = 'audio/mp4';
        }
      }
    }
  } catch (prepErr) {
    console.warn('Audio duration probe/compress skipped:', prepErr);
  } finally {
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  if (slices.length === 0) {
    slices.push({ buf: audioBuf, mime: audioMime, offsetSec: 0, durationSec: actualDuration });
  }

  const utteranceSchema = {
    type: Type.OBJECT,
    properties: {
      utterances: {
        type: Type.ARRAY,
        description:
          'Chronological spoken phrases with exact startSec, endSec, speaker, vocal emotion/energy, and verbatim text.',
        items: {
          type: Type.OBJECT,
          properties: {
            startSec: { type: Type.NUMBER, description: 'Exact start time in seconds when the phrase begins.' },
            endSec: { type: Type.NUMBER, description: 'Exact end time in seconds when the phrase finishes.' },
            speaker: { type: Type.STRING, description: 'Speaker label (e.g., "Streamer", "Speaker 1").' },
            emotion: {
              type: Type.STRING,
              description:
                'Vocal delivery/energy heard in the audio: calm, excited, laughing, shocked, angry, dramatic, or tense.',
            },
            text: { type: Type.STRING, description: 'Exact verbatim spoken words (short 3-8 word phrase).' },
          },
          required: ['startSec', 'endSec', 'text'],
        },
      },
    },
    required: ['utterances'],
  };

  const languageRule =
    captionLanguage === 'hinglish'
      ? `- CAPTION SCRIPT (Hinglish): Write ALL Hindi / Indian gaming speech in crisp, natural Roman Hinglish using Latin letters (e.g., "Bhai kya clutch mara yaar!", "Are dekho peeche se aaya!"). NEVER output Devanagari script. Keep English words in English.`
      : captionLanguage === 'hindi'
      ? `- CAPTION SCRIPT (हिन्दी / Hindi): Transcribe spoken Hindi accurately in Devanagari script (हिन्दी). Keep common English gaming terms clear.`
      : captionLanguage === 'english'
      ? `- CAPTION SCRIPT (English): Output crisp, natural English captions (if any phrase is spoken in another language, translate it cleanly into punchy natural English).`
      : `- CAPTION SCRIPT (Auto: Hindi → Hinglish): If the speaker speaks Hindi or Hinglish, write Hindi words in natural Roman Hinglish (Latin letters like "Bhai kya shot tha!", NOT Devanagari) so Shorts viewers read them instantly. If the speaker speaks English, keep exact verbatim English!`;

  const transcribeSingleSlice = async (slice: AudioSlice): Promise<TimedUtterance[]> => {
    const sliceBase64 = slice.buf.toString('base64');
    const sliceDur = slice.durationSec;
    const timedPrompt = [
      `Listen carefully to this entire audio clip (exact total duration: ${sliceDur.toFixed(1)} seconds).`,
      `Transcribe EVERY spoken word with precise startSec and endSec timestamps AND the vocal emotion/energy heard in the speaker's voice.`,
      `Rules:`,
      languageRule,
      `- Break speech into natural 3-7 word phrases (typically 1.0s to 3.4s each) aligned to actual speech timing and pauses.`,
      `- Keep startSec and endSec strictly inside [0, ${sliceDur.toFixed(1)}] and strictly chronological.`,
      `- Tag emotion accurately from the actual vocal tone/volume: "calm" for normal talking, or "excited" / "laughing" / "shocked" / "angry" / "dramatic" / "tense" whenever energy rises, voices crack, someone yells, gasps, or laughs hard!`,
      `- Do NOT stretch timestamps over silent gaps — leave gaps where nobody is talking.`,
      `- If there is only silence, game SFX, or music with no spoken words, return an empty utterances array.`,
    ].join('\n');

    const callTimedModel = (model: string, thinkingLevel: ThinkingLevel, timeoutMs: number) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed transcription timed out after ${Math.round(timeoutMs / 1000)}s`)),
          timeoutMs
        );
      });
      return Promise.race([
        ai.models.generateContent({
          model,
          contents: {
            parts: [
              { inlineData: { mimeType: slice.mime, data: sliceBase64 } },
              { text: timedPrompt },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: utteranceSchema,
            thinkingConfig: { thinkingLevel },
          },
        }),
        timeoutPromise,
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };

    const runTimedStrategy = async (model: string, thinking: ThinkingLevel, timeoutMs: number) => {
      const res = await callTimedModel(model, thinking, timeoutMs);
      const rawJson = (res?.text ?? '{}').trim();
      const parsed = JSON.parse(rawJson);
      const rawList: any[] = Array.isArray(parsed?.utterances) ? parsed.utterances : [];

      const cleaned: TimedUtterance[] = [];
      let prevEnd = 0;
      for (const u of rawList) {
        const text = String(u?.text || '').trim();
        if (!text) continue;
        let s = Number(u?.startSec);
        let e = Number(u?.endSec);
        if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
        s = Math.max(0, Math.min(sliceDur - 0.15, s));
        if (s < prevEnd - 0.25) s = prevEnd;
        e = Math.min(sliceDur, Math.max(s + 0.25, e));
        prevEnd = e;
        const rawEmotion = String(u?.emotion || '').trim().toLowerCase();
        const emotion =
          ['excited', 'laughing', 'shocked', 'angry', 'dramatic', 'tense'].includes(rawEmotion)
            ? rawEmotion
            : 'calm';
        cleaned.push({
          startSec: Number((s + slice.offsetSec).toFixed(2)),
          endSec: Number((e + slice.offsetSec).toFixed(2)),
          speaker: String(u?.speaker || 'Streamer').trim() || 'Streamer',
          text,
          emotion,
        });
      }
      return cleaned;
    };

    let sliceLastError: unknown = null;

    // 1) Primary: gemini-3.1-flash-lite with generous 55s timeout (single call, high free-tier quota)
    if (!isModelOnCooldown('gemini-3.1-flash-lite')) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          return await runTimedStrategy('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL, 55_000);
        } catch (err: any) {
          sliceLastError = err;
          recordModelQuotaFailure('gemini-3.1-flash-lite', err);
          const q = parseQuotaError(err);
          const isTimeout = String(err?.message || '').toLowerCase().includes('timed out');
          if (!isTimeout && !q.isQuota && isTransientError(err) && attempt === 1) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          console.warn(
            `Timestamped transcription failed on gemini-3.1-flash-lite, trying fallback:`,
            extractReadableError(err, 'error')
          );
          break;
        }
      }
    }

    // 2) Dedicated ASR fallback: gemini-3.5-transcribe (separate quota pool — never burns gemini-4-hydrogen's 20/day limit!)
    if (!isModelOnCooldown('gemini-3.5-transcribe')) {
      try {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const res = await Promise.race([
          ai.models.generateContent({
            model: 'gemini-3.5-transcribe',
            contents: {
              parts: [
                { inlineData: { mimeType: slice.mime, data: sliceBase64 } },
                { text: 'Transcribe this audio.' },
              ],
            },
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('ASR fallback timed out after 40s')), 40_000);
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
        const text = (res?.text || '').trim();
        if (!text) return [];
        const sentences = text
          .split(/(?<=[.!?])\s+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const chunks = sentences.length > 0 ? sentences : [text];
        const totalWords = chunks.reduce((acc, c) => acc + Math.max(1, c.split(/\s+/).length), 0);
        let cursor = slice.offsetSec;
        return chunks.map((chunk) => {
          const wCount = Math.max(1, chunk.split(/\s+/).length);
          const dur = Math.max(0.6, (wCount / totalWords) * sliceDur);
          const s = Number(cursor.toFixed(2));
          const e = Number(Math.min(slice.offsetSec + sliceDur, cursor + dur).toFixed(2));
          cursor = e;
          return { startSec: s, endSec: e, speaker: 'Streamer', text: chunk, emotion: 'calm' };
        });
      } catch (asrErr: any) {
        sliceLastError = asrErr;
        recordModelQuotaFailure('gemini-3.5-transcribe', asrErr);
        console.warn(
          `Transcription fallback failed on gemini-3.5-transcribe:`,
          extractReadableError(asrErr, 'error')
        );
      }
    }

    // 3) Final timed fallback: gemini-4-hydrogen ONLY if not on quota cooldown
    if (!isModelOnCooldown('gemini-4-hydrogen')) {
      try {
        return await runTimedStrategy('gemini-4-hydrogen', ThinkingLevel.LOW, 50_000);
      } catch (err: any) {
        sliceLastError = err;
        recordModelQuotaFailure('gemini-4-hydrogen', err);
      }
    }

    throw sliceLastError || new Error('All transcription models are temporarily rate-limited.');
  };

  let lastError: unknown = null;
  try {
    const sliceResults = await Promise.all(slices.map((sl) => transcribeSingleSlice(sl)));
    const merged: TimedUtterance[] = [];
    let prevGlobalEnd = 0;
    for (const list of sliceResults) {
      for (const u of list) {
        const s = Math.max(prevGlobalEnd, Math.min(actualDuration - 0.15, u.startSec));
        const e = Math.min(actualDuration, Math.max(s + 0.25, u.endSec));
        prevGlobalEnd = e;
        merged.push({ ...u, startSec: Number(s.toFixed(2)), endSec: Number(e.toFixed(2)) });
      }
    }
    if (merged.length > 0) {
      const plainTranscript = merged.map((u) => u.text).join(' ').trim();
      const timestampedTranscript = merged
        .map((u) => {
          const emoTag = u.emotion && u.emotion !== 'calm' ? ` [${u.emotion.toUpperCase()}]` : '';
          return `[${formatTimestampTag(u.startSec)} - ${formatTimestampTag(u.endSec)}]${emoTag} ${u.speaker}: ${u.text}`;
        })
        .join('\n');
      return {
        plainTranscript,
        timestampedTranscript,
        utterances: merged,
        durationSec: actualDuration,
        energySpikes,
        audioEnergySummary,
      };
    }
    return {
      plainTranscript: '',
      timestampedTranscript: '',
      utterances: [],
      durationSec: actualDuration,
      energySpikes,
      audioEnergySummary,
    };
  } catch (err: any) {
    lastError = err;
  }

  // Final safeguard verbatim fallback if parallel pipeline failed completely
  const base64Data = audioBuf.toString('base64');
  try {
    const res = await withRetry(
      () =>
        ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              { inlineData: { mimeType: audioMime, data: base64Data } },
              { text: 'Transcribe this audio.' },
            ],
          },
        }),
      2,
      1200
    );
    const plain = (res?.text ?? '').trim();
    return {
      plainTranscript: plain,
      timestampedTranscript: plain,
      utterances: [],
      durationSec: actualDuration,
      energySpikes,
      audioEnergySummary,
    };
  } catch (err) {
    throw lastError || err;
  }
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr?.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-400)}`));
    });
  });
}

function parseHmsDuration(val: unknown): number {
  const str = String(val || '').trim();
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(str);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

async function probeDurationViaCopyNull(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    const proc = spawn(
      'ffmpeg',
      ['-v', 'info', '-i', filePath, '-c', 'copy', '-f', 'null', '-'],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    let stderr = '';
    proc.stderr?.on('data', (d) => {
      stderr += d.toString();
    });
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve(0);
    }, 5000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(0);
    });
    proc.on('close', () => {
      clearTimeout(timer);
      let maxSec = 0;
      const re = /time=(\d+:\d+:\d+(?:\.\d+)?)/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(stderr)) !== null) {
        const sec = parseHmsDuration(match[1]);
        if (sec > maxSec) maxSec = sec;
      }
      resolve(maxSec);
    });
  });
}

async function probeMediaStreams(filePath: string): Promise<{
  durationSec: number;
  hasAudio: boolean;
  hasVideo: boolean;
}> {
  const probed = await new Promise<{
    durationSec: number;
    hasAudio: boolean;
    hasVideo: boolean;
  }>((resolve) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    proc.stdout?.on('data', (d) => {
      stdout += d.toString();
    });
    proc.on('error', () => resolve({ durationSec: 0, hasAudio: false, hasVideo: true }));
    proc.on('close', () => {
      try {
        const info = JSON.parse(stdout || '{}');
        const streams: any[] = Array.isArray(info.streams) ? info.streams : [];
        const hasAudio = streams.some((s) => s.codec_type === 'audio');
        const hasVideo = streams.some((s) => s.codec_type === 'video');
        let durationSec = Number(info?.format?.duration) || 0;
        if (!Number.isFinite(durationSec) || durationSec <= 0) {
          for (const s of streams) {
            const d = Number(s?.duration);
            if (Number.isFinite(d) && d > durationSec) durationSec = d;
            const tagDur = parseHmsDuration(s?.tags?.DURATION || s?.tags?.duration);
            if (tagDur > durationSec) durationSec = tagDur;
          }
        }
        resolve({
          durationSec: Number.isFinite(durationSec) ? durationSec : 0,
          hasAudio,
          hasVideo,
        });
      } catch {
        resolve({ durationSec: 0, hasAudio: false, hasVideo: true });
      }
    });
  });

  // Browser MediaRecorder WebM blobs omit duration headers; fast stream-copy scan extracts true duration
  if (probed.durationSec <= 0) {
    const scanned = await probeDurationViaCopyNull(filePath);
    if (scanned > 0) {
      return { ...probed, durationSec: scanned };
    }
  }
  return probed;
}

function hexToAssColor(hex: string): string {
  const clean = (hex || '#B8FF3B').replace('#', '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = clean.slice(0, 2).toUpperCase();
    const g = clean.slice(2, 4).toUpperCase();
    const b = clean.slice(4, 6).toUpperCase();
    return `&H00${b}${g}${r}`;
  }
  return '&H003BFFB8';
}

function formatAssTime(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.min(99, Math.floor((safe % 1) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(str: string): string {
  return str
    .replace(/\\/g, '')
    .replace(/[{}]/g, '')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function buildAssSubtitles(params: {
  segments: any[];
  clipStartSec: number;
  clipDurationSec?: number;
  width: number;
  height: number;
  captionTheme: any;
  viralEdit?: {
    enabled?: boolean;
    hookBanner?: string;
    retentionTeaser?: string;
    peakMoment?: { startSec: number; endSec: number; label: string };
  };
}): string {
  const { segments, clipStartSec, clipDurationSec, width, height, captionTheme, viralEdit } = params;
  const theme = captionTheme || {};
  const styleId = theme.styleId || 'bold-pop';
  const uppercase = theme.uppercase !== false;
  const fontScale = Math.min(1.4, Math.max(0.8, Number(theme.fontScale) || 1));
  const accentAss = hexToAssColor(theme.accentColor || '#B8FF3B');
  const baseSize = styleId === 'mrbeast' ? 54 : styleId === 'impact' ? 52 : styleId === 'clean' ? 44 : 48;
  const fontSize = Math.round((width < 800 ? baseSize : baseSize + 4) * fontScale);
  const hookFontSize = width < 800 ? 36 : 42;
  const peakFontSize = width < 800 ? 40 : 46;

  let alignment = 2; // bottom center
  let marginV = Math.round(height * 0.16);
  if (theme.position === 'top') {
    alignment = 8;
    marginV = Math.round(height * 0.18);
  } else if (theme.position === 'middle') {
    alignment = 5;
    marginV = 0;
  }

  const borderStyle = styleId === 'broadcast-box' ? 3 : 1;
  const outline =
    styleId === 'mrbeast'
      ? 7
      : styleId === 'gta-neon' || styleId === 'hormozi' || styleId === 'impact'
      ? 5
      : styleId === 'minimal-editorial' || styleId === 'clean'
      ? 2
      : 4;
  const shadowDepth =
    styleId === 'mrbeast' || styleId === 'gta-neon' || styleId === 'hormozi' ? 3 : 2;
  const outlineColour =
    styleId === 'gta-neon' ? '&H0012041A' : '&H00000000';
  const backColour = styleId === 'broadcast-box' ? '&H99090A0D' : '&H88000000';
  const primaryColour = styleId === 'karaoke' ? accentAss : '&H00FFFFFF';
  const secondaryColour = styleId === 'karaoke' ? '&H00FFFFFF' : accentAss;
  const spacing = styleId === 'impact' || styleId === 'mrbeast' ? 1 : 0;

  const hookMarginV = Math.round(height * 0.085);
  const peakMarginV = Math.round(height * 0.16);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,${fontSize},${primaryColour},${secondaryColour},${outlineColour},${backColour},-1,0,0,0,100,100,${spacing},0,${borderStyle},${outline},${shadowDepth},${alignment},44,44,${marginV},1
Style: HookBanner,DejaVu Sans,${hookFontSize},${accentAss},&H00FFFFFF,&H00000000,&HBF090A0D,-1,0,0,0,100,100,1,0,3,8,0,8,44,44,${hookMarginV},1
Style: TeaserBanner,DejaVu Sans,${Math.round(hookFontSize * 0.88)},&H00FFFFFF,${accentAss},&H00000000,&HBF090A0D,-1,0,0,0,100,100,1,0,3,7,0,8,44,44,${hookMarginV},1
Style: PeakBadge,DejaVu Sans,${peakFontSize},&H00090A0D,&H00FFFFFF,${accentAss},${accentAss},-1,0,0,0,100,100,2,0,3,8,0,8,44,44,${peakMarginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines: string[] = [];
  const maxDur = clipDurationSec && clipDurationSec > 0 ? clipDurationSec : 30;

  // Viral overlays: Top 0-3.2s Hook Banner + Mid-clip Curiosity Teaser + Peak Moment Callout Badge
  if (viralEdit && viralEdit.enabled !== false) {
    const hookText = escapeAssText(String(viralEdit.hookBanner || '')).toUpperCase();
    const hookEnd = Math.min(3.2, Math.max(1.5, maxDur * 0.32));
    if (hookText) {
      lines.push(
        `Dialogue: 2,0:00:00.00,${formatAssTime(hookEnd)},HookBanner,,0,0,0,,{\\fscx78\\fscy78\\t(0,160,\\fscx100\\fscy100)\\fad(80,240)} ${hookText} `
      );
    }

    let resolvedPeakStart = maxDur * 0.65;
    if (viralEdit.peakMoment) {
      const pLabel = escapeAssText(String(viralEdit.peakMoment.label || '')).toUpperCase();
      let pStartRel = Number(viralEdit.peakMoment.startSec) - clipStartSec;
      let pEndRel = Number(viralEdit.peakMoment.endSec) - clipStartSec;
      if (pStartRel < 0 && Number(viralEdit.peakMoment.startSec) >= 0 && Number(viralEdit.peakMoment.startSec) < maxDur) {
        pStartRel = Number(viralEdit.peakMoment.startSec);
        pEndRel = Number(viralEdit.peakMoment.endSec);
      }
      pStartRel = Math.max(0.4, pStartRel);
      pEndRel = Math.min(maxDur - 0.15, Math.max(pStartRel + 1.2, pEndRel));
      resolvedPeakStart = pStartRel;
      if (pLabel && pStartRel < maxDur - 0.4) {
        lines.push(
          `Dialogue: 3,${formatAssTime(pStartRel)},${formatAssTime(pEndRel)},PeakBadge,,0,0,0,,{\\fscx72\\fscy72\\t(0,150,\\fscx106\\fscy106)\\t(150,260,\\fscx100\\fscy100)\\fad(90,220)} >> ${pLabel} << `
        );
      }
    }

    // Mid-clip curiosity retention teaser (flashes cleanly between opening hook and peak climax)
    const teaserText = escapeAssText(String(viralEdit.retentionTeaser || '')).toUpperCase();
    if (teaserText && maxDur >= 14) {
      const teaserStart = Math.max(hookEnd + 0.8, Math.min(maxDur * 0.38, resolvedPeakStart - 2.6));
      const teaserEnd = Math.min(resolvedPeakStart - 0.35, teaserStart + 2.4);
      if (teaserEnd - teaserStart >= 1.3) {
        lines.push(
          `Dialogue: 2,${formatAssTime(teaserStart)},${formatAssTime(teaserEnd)},TeaserBanner,,0,0,0,,{\\fscx86\\fscy86\\t(0,140,\\fscx100\\fscy100)\\fad(120,240)} ${teaserText} `
        );
      }
    }
  }

  const validSegs = (segments || []).filter(
    (s) => s && (String(s.text || '').trim().length > 0 || (Array.isArray(s.words) && s.words.length > 0))
  );
  if (validSegs.length === 0) {
    return header + lines.join('\n') + (lines.length ? '\n' : '');
  }

  // Determine the correct base offset so subtitles ALWAYS align with [0, clipDurationSec]
  const segStarts = validSegs.map((s) => Number(s.startSec)).filter((n) => Number.isFinite(n));
  const segEnds = validSegs.map((s) => Number(s.endSec)).filter((n) => Number.isFinite(n));
  const minSegStart = segStarts.length ? Math.min(...segStarts) : 0;
  const maxSegEnd = segEnds.length ? Math.max(...segEnds) : maxDur;

  let effectiveBase = clipStartSec;
  if (clipStartSec > 2 && minSegStart < clipStartSec - 1 && maxSegEnd <= maxDur + 3) {
    effectiveBase = 0;
  } else {
    const anyInWindow = validSegs.some((s) => {
      const st = (Number(s.startSec) || 0) - effectiveBase;
      const en = (Number(s.endSec) || st + 1) - effectiveBase;
      return en > 0.05 && st < maxDur - 0.05;
    });
    if (!anyInWindow) {
      effectiveBase = minSegStart;
    }
  }

  for (const seg of validSegs) {
    const rawStart = Number(seg.startSec);
    const rawEnd = Number(seg.endSec);
    const startRel = Math.max(0, (Number.isFinite(rawStart) ? rawStart : effectiveBase) - effectiveBase);
    const endRel = Math.min(
      maxDur,
      Math.max(startRel + 0.28, (Number.isFinite(rawEnd) ? rawEnd : startRel + 2.2 + effectiveBase) - effectiveBase)
    );
    if (startRel >= maxDur - 0.05) continue;

    const words = Array.isArray(seg.words) && seg.words.length > 0 ? seg.words : null;
    const isActiveWordStyle =
      styleId === 'gta-neon' ||
      styleId === 'hormozi' ||
      styleId === 'mrbeast' ||
      styleId === 'impact' ||
      styleId === 'bold-pop';

    if (words && styleId === 'karaoke') {
      const textOut = words
        .map((w: any) => {
          const wDurCs = Math.max(8, Math.round((Number(w.endSec) - Number(w.startSec)) * 100) || 22);
          const label = escapeAssText(uppercase ? String(w.text || '').toUpperCase() : String(w.text || ''));
          return label ? `{\\kf${wDurCs}}${label}` : '';
        })
        .filter(Boolean)
        .join(' ');
      if (textOut.trim()) {
        lines.push(
          `Dialogue: 1,${formatAssTime(startRel)},${formatAssTime(endRel)},Default,,0,0,0,,${textOut}`
        );
      }
    } else if (words && isActiveWordStyle) {
      // Emit word-locked active-spoken highlight frames (NeonClipping / Hormozi / GTA Neon / MrBeast style)
      const cleanedWords = words
        .map((w: any) => ({
          label: escapeAssText(uppercase ? String(w.text || '').toUpperCase() : String(w.text || '')),
          start: Number(w.startSec),
          end: Number(w.endSec),
          emphasis: Boolean(w.emphasis),
        }))
        .filter((w: any) => w.label.length > 0);

      if (cleanedWords.length > 0) {
        const totalSegDur = Math.max(0.28, endRel - startRel);
        const perWordFallback = totalSegDur / cleanedWords.length;
        for (let wi = 0; wi < cleanedWords.length; wi++) {
          const wItem = cleanedWords[wi];
          const wStartRaw = Number.isFinite(wItem.start)
            ? wItem.start - effectiveBase
            : startRel + wi * perWordFallback;
          const wEndRaw = Number.isFinite(wItem.end)
            ? wItem.end - effectiveBase
            : startRel + (wi + 1) * perWordFallback;
          const wStart = Math.max(startRel, Math.min(endRel - 0.05, wi === 0 ? startRel : wStartRaw));
          const wEnd = Math.min(endRel, wi === cleanedWords.length - 1 ? endRel : Math.max(wStart + 0.06, wEndRaw));
          if (wEnd <= wStart + 0.02) continue;

          const activeTag =
            styleId === 'gta-neon'
              ? `{\\c${accentAss}&\\3c${accentAss}&\\bord5\\fscx112\\fscy112}`
              : styleId === 'mrbeast'
              ? `{\\c${accentAss}&\\bord7\\fscx114\\fscy114}`
              : styleId === 'hormozi'
              ? `{\\c${accentAss}&\\fscx112\\fscy112}`
              : `{\\c${accentAss}&\\fscx106\\fscy106}`;
          const resetTag =
            styleId === 'gta-neon'
              ? `{\\c&H00FFFFFF&\\3c&H0012041A&\\bord5\\fscx100\\fscy100}`
              : `{\\c&H00FFFFFF&\\fscx100\\fscy100}`;

          const lineText = cleanedWords
            .map((tok: any, ti: number) =>
              ti === wi ? `${activeTag}${tok.label}${resetTag}` : tok.label
            )
            .join(' ');
          lines.push(
            `Dialogue: 1,${formatAssTime(wStart)},${formatAssTime(wEnd)},Default,,0,0,0,,${lineText}`
          );
        }
      }
    } else {
      const rawText = escapeAssText(String(seg.text || ''));
      const textOut = uppercase ? rawText.toUpperCase() : rawText;
      if (textOut.trim()) {
        lines.push(
          `Dialogue: 1,${formatAssTime(startRel)},${formatAssTime(endRel)},Default,,0,0,0,,${textOut}`
        );
      }
    }
  }

  return header + lines.join('\n') + '\n';
}

async function stopActiveHlsMonitor() {
  if (!activeHlsMonitor) return;
  const mon = activeHlsMonitor;
  activeHlsMonitor = null;
  if (mon.stallWatchdog) {
    clearInterval(mon.stallWatchdog);
  }
  try {
    mon.watcher?.close();
  } catch {
    // ignore
  }
  try {
    mon.ffmpegProc.kill('SIGTERM');
  } catch {
    // ignore
  }
  broadcastWs('monitor:stopped', { monitorId: mon.id });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 120 * 1024 * 1024 },
});

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  wss = new WebSocketServer({ server: httpServer, path: '/ws/live-monitor' });

  wss.on('connection', (socket) => {
    socket.send(
      JSON.stringify({
        event: 'monitor:connected',
        activeHlsMonitorId: activeHlsMonitor?.id || null,
        timestamp: new Date().toISOString(),
      })
    );
  });

  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const customYtClientId = String(
      process.env.YOUTUBE_OAUTH_CLIENT_ID || process.env.VITE_YOUTUBE_OAUTH_CLIENT_ID || ''
    ).trim();
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY),
      hasTwitchOAuth: Boolean(
        process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET
      ),
      youtubeOAuthClientId: customYtClientId || null,
      activeHlsMonitor: activeHlsMonitor
        ? { id: activeHlsMonitor.id, streamUrl: activeHlsMonitor.streamUrl }
        : null,
    });
  });

  // Lightweight HTML landing page for refreshing an expired Cloud Run / preview edge auth cookie
  // without reloading the active Live Stream Monitor tab or losing recorded clips.
  app.get('/api/session-refresh', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>FrameCut Backend Reconnected</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#090A0D;color:#fff;font-family:system-ui,-apple-system,sans-serif;text-align:center;padding:24px;}
    .card{max-width:420px;background:#12141A;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:28px;}
    h1{margin:0 0 8px;font-size:20px;color:#B8FF3B;}
    p{margin:0 0 18px;font-size:14px;color:#cbd5e1;line-height:1.5;}
    button{background:#B8FF3B;color:#090A0D;border:none;border-radius:8px;padding:10px 18px;font-weight:700;cursor:pointer;font-size:13px;}
  </style>
</head>
<body>
  <div class="card">
    <h1>Backend Session Reconnected</h1>
    <p>Your preview session cookie has been refreshed. Your Live Monitor tab will automatically resume processing failed windows.</p>
    <button onclick="window.close()">Close Tab</button>
  </div>
  <script>
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        var ch = new BroadcastChannel('framecut_backend_session');
        ch.postMessage({ type: 'BACKEND_SESSION_REFRESHED', ts: Date.now() });
        ch.close();
      }
    } catch (e) {}
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: 'BACKEND_SESSION_REFRESHED' }, window.location.origin);
      }
    } catch (e) {}
    setTimeout(function () { try { window.close(); } catch (e) {} }, 900);
  </script>
</body>
</html>`);
  });

  // =========================================================================
  // 1. Standard FrameCut Transcription, Analysis, TTS, Hook Rewrite Routes
  // =========================================================================

  app.post('/api/transcribe', upload.single('media'), async (req: Request, res: Response) => {
    try {
      const file = req.file;
      if (!file) {
        return res.status(400).json({ error: 'No media file provided for transcription.' });
      }

      const durationSec = Math.max(10, Number(req.body.durationSec) || 60);
      const lengthPreference = String(req.body.lengthPreference || 'auto');
      const topicFocus = req.body.topicFocus ? String(req.body.topicFocus) : undefined;
      const sourceTitle = req.body.sourceTitle ? String(req.body.sourceTitle) : file.originalname;
      const gameName = req.body.gameName ? String(req.body.gameName).trim() : undefined;
      const streamerName = req.body.streamerName ? String(req.body.streamerName).trim() : undefined;
      const rawLang = String(req.body.captionLanguage || 'auto');
      const captionLanguage = ['auto', 'hinglish', 'hindi', 'english'].includes(rawLang)
        ? (rawLang as 'auto' | 'hinglish' | 'hindi' | 'english')
        : 'auto';
      const mode = String(req.body.mode || 'deep') === 'fast' ? 'fast' : 'deep';
      const clipCount = Number(req.body.clipCount) > 0 ? Math.min(12, Math.max(1, Number(req.body.clipCount))) : undefined;
      const minLenSec = Number(req.body.minLenSec) > 0 ? Number(req.body.minLenSec) : undefined;
      const maxLenSec = Number(req.body.maxLenSec) > 0 ? Number(req.body.maxLenSec) : undefined;

      const cleanMime = (file.mimetype || 'audio/wav').split(';')[0].trim() || 'audio/wav';
      const asr = await transcribeAudioWithTimestamps(file.buffer, cleanMime, durationSec, {
        captionLanguage,
        mode,
      });
      if (!asr.plainTranscript) {
        return res.status(422).json({
          error:
            'No spoken dialogue could be transcribed from this media file. Please verify the file has an audible speech track.',
        });
      }

      const analysis = await analyzeTranscriptWithGemini({
        transcript: asr.timestampedTranscript,
        durationSec: asr.durationSec,
        lengthPreference,
        topicFocus,
        sourceTitle,
        gameName,
        streamerName,
        maxClips: clipCount,
        minLenSec,
        maxLenSec,
        mode,
        audioBuffer: file.buffer,
        audioMimeType: file.mimetype || 'audio/wav',
        timedUtterances: asr.utterances,
        audioEnergySummary: asr.audioEnergySummary,
        energySpikes: asr.energySpikes,
        thinkingLevel: mode === 'fast' ? 'low' : 'high',
      });

      return res.json({
        transcript: asr.plainTranscript,
        durationSec: asr.durationSec,
        ...analysis,
      });
    } catch (err: any) {
      console.error('Transcription error:', err);
      const status = isTransientError(err) ? 503 : 500;
      return res.status(status).json({
        error: extractReadableError(err, 'Failed to transcribe and analyze uploaded media.'),
        retryable: status === 503,
      });
    }
  });

  app.post('/api/analyze-transcript', async (req: Request, res: Response) => {
    try {
      const transcript = String(req.body?.transcript || '').trim();
      if (transcript.length < 40) {
        return res.status(400).json({
          error: 'Please provide at least a couple of sentences of transcript or script to extract clips.',
        });
      }

      const wordCount = transcript.split(/\s+/).filter(Boolean).length;
      const estimatedDuration = Math.max(30, Math.round((wordCount / 145) * 60));
      const durationSec =
        Number(req.body?.durationSec) > 0 ? Number(req.body.durationSec) : estimatedDuration;
      const lengthPreference = String(req.body?.lengthPreference || 'auto');
      const topicFocus = req.body?.topicFocus ? String(req.body.topicFocus) : undefined;
      const sourceTitle = req.body?.sourceTitle ? String(req.body.sourceTitle) : undefined;
      const gameName = req.body?.gameName ? String(req.body.gameName).trim() : undefined;
      const streamerName = req.body?.streamerName ? String(req.body.streamerName).trim() : undefined;
      const mode = String(req.body?.mode || 'deep') === 'fast' ? 'fast' : 'deep';
      const clipCount = Number(req.body?.clipCount) > 0 ? Math.min(12, Math.max(1, Number(req.body.clipCount))) : undefined;
      const minLenSec = Number(req.body?.minLenSec) > 0 ? Number(req.body.minLenSec) : undefined;
      const maxLenSec = Number(req.body?.maxLenSec) > 0 ? Number(req.body.maxLenSec) : undefined;

      const analysis = await analyzeTranscriptWithGemini({
        transcript,
        durationSec,
        lengthPreference,
        topicFocus,
        sourceTitle,
        gameName,
        streamerName,
        maxClips: clipCount,
        minLenSec,
        maxLenSec,
        mode,
        thinkingLevel: mode === 'fast' ? 'low' : 'high',
      });

      return res.json({
        transcript,
        durationSec,
        ...analysis,
      });
    } catch (err: any) {
      console.error('Analyze transcript error:', err);
      const status = isTransientError(err) ? 503 : 500;
      return res.status(status).json({
        error: extractReadableError(err, 'Failed to analyze transcript.'),
        retryable: status === 503,
      });
    }
  });

  app.post('/api/fetch-url-info', async (req: Request, res: Response) => {
    try {
      const url = String(req.body?.url || '').trim();
      if (!url) {
        return res.status(400).json({ error: 'Please provide a video URL.' });
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        return res.status(400).json({ error: 'Invalid URL format. Include https://.' });
      }

      const isYoutube =
        parsedUrl.hostname.includes('youtube.com') || parsedUrl.hostname.includes('youtu.be');
      const isVimeo = parsedUrl.hostname.includes('vimeo.com');

      let oembedEndpoint = '';
      if (isYoutube) {
        oembedEndpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`;
      } else if (isVimeo) {
        oembedEndpoint = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`;
      }

      if (!oembedEndpoint) {
        return res.json({
          title: parsedUrl.hostname,
          author: 'External Video Source',
          thumbnailUrl: '',
          provider: parsedUrl.hostname,
        });
      }

      const response = await fetch(oembedEndpoint);
      if (!response.ok) {
        return res.status(404).json({
          error: 'Could not retrieve metadata for that video link. Check that the video is public.',
        });
      }
      const data: any = await response.json();

      // For YouTube links, attempt automatic public caption extraction for 1-click "Make Clips"
      let autoTranscript = '';
      let durationSec = 0;
      let captionTrackLang = '';
      if (isYoutube) {
        try {
          const watchRes = await fetch(url, {
            signal: AbortSignal.timeout(7000),
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              'Accept-Language': 'en-US,en;q=0.9,hi;q=0.8',
            },
          });
          if (watchRes.ok) {
            const html = await watchRes.text();
            const lenMatch = /"lengthSeconds"\s*:\s*"(\d+)"/.exec(html);
            if (lenMatch?.[1]) {
              durationSec = Number(lenMatch[1]) || 0;
            }
            const tracksIdx = html.indexOf('"captionTracks":');
            if (tracksIdx > 0) {
              const slice = html.slice(tracksIdx + '"captionTracks":'.length, tracksIdx + 12000);
              const arrEnd = slice.indexOf(']');
              if (arrEnd > 0) {
                const tracks: any[] = JSON.parse(slice.slice(0, arrEnd + 1));
                const preferred =
                  tracks.find((t) => String(t?.languageCode || '').startsWith('en')) ||
                  tracks.find((t) => String(t?.languageCode || '').startsWith('hi')) ||
                  tracks[0];
                if (preferred?.baseUrl) {
                  captionTrackLang = String(preferred.languageCode || '');
                  const capUrl = `${preferred.baseUrl}&fmt=json3`;
                  const capRes = await fetch(capUrl, { signal: AbortSignal.timeout(6000) });
                  if (capRes.ok) {
                    const capJson: any = await capRes.json();
                    const events: any[] = Array.isArray(capJson?.events) ? capJson.events : [];
                    const lines: string[] = [];
                    for (const ev of events) {
                      const tMs = Number(ev?.tStartMs);
                      const dMs = Number(ev?.dDurationMs) || 2000;
                      const segs: any[] = Array.isArray(ev?.segs) ? ev.segs : [];
                      const txt = segs
                        .map((s) => String(s?.utf8 || ''))
                        .join('')
                        .replace(/\s+/g, ' ')
                        .trim();
                      if (!txt || txt === '[Music]' || txt === '[Applause]') continue;
                      if (Number.isFinite(tMs)) {
                        const s = tMs / 1000;
                        const e = (tMs + dMs) / 1000;
                        lines.push(`[${formatTimestampTag(s)} - ${formatTimestampTag(e)}] Speaker: ${txt}`);
                        if (e > durationSec) durationSec = Math.ceil(e);
                      } else {
                        lines.push(txt);
                      }
                    }
                    if (lines.length > 0) {
                      autoTranscript = lines.join('\n').slice(0, 32000);
                    }
                  }
                }
              }
            }
          }
        } catch {
          // Non-fatal: user can still paste transcript or open in Auto-Capture
        }
      }

      return res.json({
        title: data.title || 'Imported Video',
        author: data.author_name || 'Creator',
        thumbnailUrl: data.thumbnail_url || '',
        provider: data.provider_name || 'Video',
        durationSec: durationSec || undefined,
        autoTranscript: autoTranscript || undefined,
        captionTrackLang: captionTrackLang || undefined,
      });
    } catch (err: any) {
      console.error('URL info error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to fetch URL info.' });
    }
  });

  app.post('/api/generate-voiceover', async (req: Request, res: Response) => {
    try {
      const segments = Array.isArray(req.body?.segments) ? req.body.segments : [];
      const fallbackText = String(req.body?.text || '').trim();

      if (segments.length === 0 && !fallbackText) {
        return res.status(400).json({ error: 'No dialogue text provided for studio audio generation.' });
      }

      const ai = getAiClient();
      const speakers = Array.from(
        new Set(segments.map((s: any) => String(s.speaker || '').trim()).filter(Boolean))
      ) as string[];

      if (speakers.length >= 2) {
        const speakerA = speakers[0];
        const speakerB = speakers[1];
        const parts = segments.map((seg: any) => {
          const spk = String(seg.speaker || speakerA).trim() === speakerB ? speakerB : speakerA;
          return {
            text: `${spk}: ${String(seg.text || '').trim()}`,
            speechMetadata: {
              speaker: spk,
              style:
                spk === speakerA
                  ? 'Clear, authoritative podcast host with natural conversational pacing'
                  : 'Insightful, energetic tech founder speaking naturally',
            },
          };
        });

        const ttsResponse = await ai.models.generateContent({
          model: 'gemini-3.8-flash-tts',
          contents: [{ role: 'user', parts }],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              multiSpeakerVoiceConfig: {
                speakerVoiceConfigs: [
                  { speaker: speakerA, voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } } },
                  { speaker: speakerB, voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
                ],
              },
            },
          },
        });

        const base64Audio = ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (!base64Audio) throw new Error('Audio model returned no WAV data.');
        return res.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
      } else {
        const scriptText =
          segments.length > 0
            ? segments.map((s: any) => String(s.text || '').trim()).join(' ')
            : fallbackText;

        const ttsResponse = await ai.models.generateContent({
          model: 'gemini-3.8-flash-lite-tts',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: scriptText,
                  speechMetadata: {
                    style: 'Crisp, engaging short-form video presenter, articulate and confident',
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
            },
          },
        });

        const base64Audio = ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (!base64Audio) throw new Error('Audio model returned no WAV data.');
        return res.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
      }
    } catch (err: any) {
      console.error('Voiceover generation error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to generate studio audio.' });
    }
  });

  app.post('/api/rewrite-hook', async (req: Request, res: Response) => {
    try {
      const clipTitle = String(req.body?.title || '');
      const currentHook = String(req.body?.hookLine || '');
      const transcript = String(req.body?.transcript || '');
      const goal = String(req.body?.goal || 'punchier');

      const ai = getAiClient();
      const callRewrite = (model: string, thinkingLevel: ThinkingLevel) =>
        ai.models.generateContent({
          model,
          contents: `Rewrite the opening hook and social media packaging for this short-form video clip.
Goal: Make it ${goal}.
Current Title: ${clipTitle}
Current Hook: ${currentHook}
Clip Dialogue: ${transcript}`,
          config: {
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel },
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                hookLine: { type: Type.STRING },
                youtubeTitle: { type: Type.STRING },
                tiktokCaption: { type: Type.STRING },
                linkedinPost: { type: Type.STRING },
                hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: [
                'title',
                'hookLine',
                'youtubeTitle',
                'tiktokCaption',
                'linkedinPost',
                'hashtags',
              ],
            },
          },
        });

      let response;
      try {
        response = await withRetry(
          () => callRewrite('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL),
          2,
          1000
        );
      } catch (err: any) {
        recordModelQuotaFailure('gemini-3.1-flash-lite', err);
        if (!isModelOnCooldown('gemini-4-hydrogen') && (isTransientError(err) || parseQuotaError(err).isQuota)) {
          response = await withRetry(
            () => callRewrite('gemini-4-hydrogen', ThinkingLevel.LOW),
            1,
            1000
          );
        } else {
          throw err;
        }
      }

      const parsed = JSON.parse((response.text ?? '{}').trim());
      return res.json(parsed);
    } catch (err: any) {
      console.error('Rewrite hook error:', err);
      const q = parseQuotaError(err);
      const status = q.isQuota ? 429 : isTransientError(err) ? 503 : 500;
      return res.status(status).json({
        error: extractReadableError(err, 'Failed to rewrite hook.'),
        retryable: !q.isDaily && (status === 429 || status === 503),
        retryAfterSec: q.isPerMinute ? q.retryAfterSec : undefined,
      });
    }
  });

  app.post('/api/generate-thumbnail-plan', async (req: Request, res: Response) => {
    try {
      const clipTitle = String(req.body?.title || 'Viral Gaming Moment').trim();
      const hookLine = String(req.body?.hookLine || '').trim();
      const gameName = String(req.body?.gameName || '').trim();
      const streamerName = String(req.body?.streamerName || '').trim();
      const peakLabel = String(req.body?.peakLabel || '').trim();
      const variationSeed = Number(req.body?.variationSeed) || Math.floor(Math.random() * 10000);

      const ai = getAiClient();
      const prompt = [
        `You are an elite MrBeast / gaming YouTube Shorts thumbnail art director.`,
        `Design a UNIQUE, scroll-stopping, ultra-high-CTR YouTube thumbnail concept for this specific Short (variation #${variationSeed}).`,
        `Clip Title: ${clipTitle}`,
        hookLine ? `Hook Line: ${hookLine}` : '',
        gameName ? `Game: ${gameName}` : '',
        streamerName ? `Streamer: ${streamerName}` : '',
        peakLabel ? `Peak Moment: ${peakLabel}` : '',
        `Rules:`,
        `- headlineTop: 1 to 3 ultra-punchy uppercase words creating curiosity (max 18 chars, e.g., "1 HP CLUTCH", "NO WAY!!", "INSTANT KARMA").`,
        `- headlineAccent: 1 to 2 huge explosive words for the highlight line (max 16 chars, e.g., "IMPOSSIBLE!", "HE SURVIVED", "1000 IQ").`,
        `- badgeText: Short corner label naming the game and/or streamer (max 28 chars, e.g., "GTA 6 • TECHNO GAMERZ").`,
        `- accentHex: Pick one vivid high-CTR hex color suited to the mood (#B8FF3B, #FF3B5C, #FFB800, #00E5FF, or #FF5E00).`,
        `- layoutStyle: Choose one of "explosive-bottom", "neon-frame", or "split-impact". Vary it across videos!`,
        `- frameOffsetPct: Choose a number between 35 and 82 representing the best percent point in the clip to freeze-frame the climax.`,
      ]
        .filter(Boolean)
        .join('\n');

      const callPlan = (model: string, thinkingLevel: ThinkingLevel) =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel },
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                headlineTop: { type: Type.STRING },
                headlineAccent: { type: Type.STRING },
                badgeText: { type: Type.STRING },
                accentHex: { type: Type.STRING },
                layoutStyle: { type: Type.STRING },
                frameOffsetPct: { type: Type.INTEGER },
              },
              required: [
                'headlineTop',
                'headlineAccent',
                'badgeText',
                'accentHex',
                'layoutStyle',
                'frameOffsetPct',
              ],
            },
          },
        });

      let response: any;
      try {
        response = await withRetry(
          () => callPlan('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL),
          1,
          900
        );
      } catch (err: any) {
        recordModelQuotaFailure('gemini-3.1-flash-lite', err);
        if (!isModelOnCooldown('gemini-4-hydrogen') && (isTransientError(err) || parseQuotaError(err).isQuota)) {
          response = await withRetry(
            () => callPlan('gemini-4-hydrogen', ThinkingLevel.LOW),
            1,
            900
          );
        } else {
          throw err;
        }
      }

      const raw = JSON.parse((response?.text ?? '{}').trim() || '{}');
      const allowedHex = /^#[0-9a-fA-F]{6}$/.test(String(raw.accentHex || ''))
        ? String(raw.accentHex)
        : '#B8FF3B';
      const layout = ['explosive-bottom', 'neon-frame', 'split-impact'].includes(raw.layoutStyle)
        ? raw.layoutStyle
        : 'explosive-bottom';

      return res.json({
        headlineTop: String(raw.headlineTop || peakLabel || 'WAIT FOR IT')
          .toUpperCase()
          .slice(0, 22),
        headlineAccent: String(raw.headlineAccent || 'INSANE PLAY!')
          .toUpperCase()
          .slice(0, 18),
        badgeText: String(
          raw.badgeText || [gameName, streamerName].filter(Boolean).join(' • ') || 'VIRAL SHORT'
        )
          .toUpperCase()
          .slice(0, 32),
        accentHex: allowedHex,
        layoutStyle: layout,
        frameOffsetPct: Math.min(85, Math.max(20, Math.round(Number(raw.frameOffsetPct) || 62))),
      });
    } catch (err: any) {
      console.error('Thumbnail plan error:', err);
      const status = isTransientError(err) ? 503 : 500;
      return res.status(status).json({
        error: extractReadableError(err, 'Failed to generate thumbnail design.'),
      });
    }
  });

  app.post('/api/detect-facecam', async (req: Request, res: Response) => {
    try {
      const imageBase64 = String(req.body?.imageBase64 || '').trim();
      const mimeType = String(req.body?.mimeType || 'image/jpeg').trim();
      if (!imageBase64 || imageBase64.length < 100) {
        return res.status(400).json({ error: 'Missing image frame for facecam detection.' });
      }
      if (imageBase64.length > 6 * 1024 * 1024) {
        return res.status(413).json({ error: 'Image frame too large.' });
      }

      const ai = getAiClient();
      const prompt = [
        'Inspect this 16:9 gaming livestream or video screenshot and locate the real-life streamer webcam / facecam overlay.',
        'Streamers often place their facecam at ANY edge or corner of the screen: far-left center edge, far-right center edge, top-center edge, bottom-center edge, any of the 4 corners, or slightly offset anywhere along an edge (rectangular, rounded, framed, or green-screened).',
        'Return the exact normalized bounding box of the webcam / streamer facecam in 0.0 to 1.0 coordinates relative to the full image width and height:',
        '- x: left edge (0.0 = far left, 1.0 = far right)',
        '- y: top edge (0.0 = very top, 1.0 = very bottom)',
        '- w: width (fraction of image width, typically 0.14 to 0.40)',
        '- h: height (fraction of image height, typically 0.16 to 0.50)',
        'Include the streamer head and shoulders cleanly inside the box (add a small 4-6% breathing margin if green-screened).',
        'Do NOT mistake in-game 3D characters, minimaps, or HUD icons for a real human webcam facecam. If there is genuinely no streamer webcam anywhere in the frame, set found=false.',
        'Also set edgeLabel to one of: "top-left", "top-center", "top-right", "left-center", "right-center", "bottom-left", "bottom-center", "bottom-right", or "custom-edge".',
      ].join('\n');

      const callDetect = (model: string, thinkingLevel: ThinkingLevel) =>
        ai.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: mimeType.startsWith('image/') ? mimeType : 'image/jpeg',
                  data: imageBase64,
                },
              },
              { text: prompt },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel },
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                found: { type: Type.BOOLEAN },
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                w: { type: Type.NUMBER },
                h: { type: Type.NUMBER },
                edgeLabel: { type: Type.STRING },
                confidence: { type: Type.NUMBER },
                reason: { type: Type.STRING },
              },
              required: ['found', 'x', 'y', 'w', 'h', 'edgeLabel', 'confidence'],
            },
          },
        });

      let response: any;
      try {
        response = await withRetry(
          () => callDetect('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL),
          1,
          800
        );
      } catch (err: any) {
        recordModelQuotaFailure('gemini-3.1-flash-lite', err);
        if (!isModelOnCooldown('gemini-4-hydrogen') && (isTransientError(err) || parseQuotaError(err).isQuota)) {
          response = await withRetry(
            () => callDetect('gemini-4-hydrogen', ThinkingLevel.LOW),
            1,
            800
          );
        } else {
          throw err;
        }
      }

      const raw = JSON.parse((response?.text ?? '{}').trim() || '{}');
      if (!raw.found) {
        return res.json({
          found: false,
          reason: String(raw.reason || 'No streamer facecam found in this frame.'),
        });
      }

      // Normalize if model returned 0..1000 or 0..100 scale instead of 0..1
      let rx = Number(raw.x);
      let ry = Number(raw.y);
      let rw = Number(raw.w);
      let rh = Number(raw.h);
      const maxVal = Math.max(rx || 0, ry || 0, rw || 0, rh || 0);
      if (maxVal > 100) {
        rx /= 1000;
        ry /= 1000;
        rw /= 1000;
        rh /= 1000;
      } else if (maxVal > 1.05) {
        rx /= 100;
        ry /= 100;
        rw /= 100;
        rh /= 100;
      }

      const w = Math.min(0.6, Math.max(0.12, Number.isFinite(rw) ? rw : 0.28));
      const h = Math.min(0.65, Math.max(0.14, Number.isFinite(rh) ? rh : 0.36));
      const x = Math.min(1 - w, Math.max(0, Number.isFinite(rx) ? rx : 0));
      const y = Math.min(1 - h, Math.max(0, Number.isFinite(ry) ? ry : 0));

      return res.json({
        found: true,
        box: {
          x: Number(x.toFixed(4)),
          y: Number(y.toFixed(4)),
          w: Number(w.toFixed(4)),
          h: Number(h.toFixed(4)),
        },
        edgeLabel: String(raw.edgeLabel || 'edge'),
        confidence: Math.min(1, Math.max(0, Number(raw.confidence) || 0.85)),
      });
    } catch (err: any) {
      console.error('Facecam detect error:', err);
      const quotaInfo = parseQuotaError(err);
      const status = quotaInfo.isQuota ? 429 : isTransientError(err) ? 503 : 500;
      return res.status(status).json({
        error: extractReadableError(err, 'Failed to auto-detect facecam position.'),
      });
    }
  });

  // =========================================================================
  // 2. YouTube Channel Linking, Live Broadcast Detection & Resumable Upload
  // =========================================================================

  function extractYouTubeAuthHeader(req: Request): string {
    const customHeader = String(req.headers['x-youtube-access-token'] || '').trim();
    if (customHeader) {
      return customHeader.startsWith('Bearer ') ? customHeader : `Bearer ${customHeader}`;
    }
    const bodyToken = String(req.body?.youtubeAccessToken || '').trim();
    if (bodyToken) {
      return bodyToken.startsWith('Bearer ') ? bodyToken : `Bearer ${bodyToken}`;
    }
    const authHeader = String(req.headers.authorization || '').trim();
    if (authHeader.startsWith('Bearer ')) {
      return authHeader;
    }
    return '';
  }

  app.get('/api/channels/youtube/me', async (req: Request, res: Response) => {
    try {
      const authHeader = extractYouTubeAuthHeader(req);
      if (!authHeader) {
        return res.status(401).json({ error: 'Missing YouTube OAuth access token.' });
      }

      const ytRes = await fetch(
        'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
        { headers: { Authorization: authHeader } }
      );
      const { data: ytData, rawText, isHtml } = await readJsonSafe(ytRes);
      if (!ytRes.ok) {
        const apiMessage = ytData?.error?.message || '';
        const reason = ytData?.error?.errors?.[0]?.reason || '';
        const projectMatch = /project(?:s\/|\s+)(\d+)/i.exec(apiMessage);
        const projectNum = projectMatch?.[1] || '800749015118';

        if (
          reason === 'accessNotConfigured' ||
          apiMessage.includes('has not been used in project') ||
          apiMessage.includes('it is disabled')
        ) {
          return res.status(403).json({
            error:
              'YouTube Data API v3 is not enabled on this Google Cloud project yet. Enable it once in Google Cloud Console, wait 1 minute, then click Sign in with Google again.',
            helpUrl: `https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=${projectNum}`,
          });
        }

        if (
          ytRes.status === 403 &&
          (reason === 'insufficientPermissions' ||
            apiMessage.toLowerCase().includes('insufficient') ||
            apiMessage.toLowerCase().includes('scope'))
        ) {
          return res.status(403).json({
            error:
              'YouTube permissions were not granted during Google Sign-In. Click Sign in with Google again and make sure both YouTube permission checkboxes are checked.',
          });
        }

        return res.status(ytRes.status).json({
          error:
            apiMessage ||
            (isHtml
              ? `YouTube API returned an unexpected HTTP ${ytRes.status} HTML error.`
              : rawText.slice(0, 200) || 'Failed to read linked YouTube channel.'),
        });
      }

      const channel = ytData?.items?.[0];
      if (!channel) {
        let googleEmail = '';
        try {
          const uiRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: authHeader },
          });
          const { data: uiData } = await readJsonSafe(uiRes);
          googleEmail = uiData?.email ? String(uiData.email) : '';
        } catch {
          // non-fatal
        }

        return res.status(404).json({
          error: googleEmail
            ? `Signed in as ${googleEmail}, but no YouTube channel was found on that Google account. Create a channel or sign in again choosing a Brand Account that owns your YouTube channel.`
            : 'No YouTube channel found on this Google account. Create a channel or pick a Brand Account that has one.',
          helpUrl: 'https://www.youtube.com/create_channel',
        });
      }

      return res.json({
        channelId: channel.id,
        title: channel.snippet?.title || 'YouTube Channel',
        thumbnailUrl: channel.snippet?.thumbnails?.default?.url || '',
        subscriberCount: channel.statistics?.subscriberCount || '0',
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to verify YouTube channel.' });
    }
  });

  app.post('/api/channels/youtube/live-check', async (req: Request, res: Response) => {
    try {
      const streamInput = String(req.body?.url || '').trim();
      const authHeader = extractYouTubeAuthHeader(req);

      // 1) Check connected user's active live broadcasts if signed in
      let ownActiveBroadcast: any = null;
      if (authHeader) {
        try {
          const lbRes = await fetch(
            'https://www.googleapis.com/youtube/v3/liveBroadcasts?broadcastStatus=active&part=snippet,status',
            { headers: { Authorization: authHeader } }
          );
          if (lbRes.ok) {
            const { data: lbData } = await readJsonSafe(lbRes);
            ownActiveBroadcast = lbData?.items?.[0] || null;
          }
        } catch {
          // Non-fatal
        }
      }

      if (!streamInput && ownActiveBroadcast) {
        const ownTitle = ownActiveBroadcast.snippet?.title || 'Active YouTube Live Stream';
        const ownChannel = cleanStreamerName(ownActiveBroadcast.snippet?.channelTitle || '');
        return res.json({
          platform: 'youtube',
          isLive: true,
          title: ownTitle,
          channelName: ownChannel || 'Linked Channel',
          streamerName: ownChannel,
          gameName: detectGameFromText(ownTitle),
          watchUrl: `https://www.youtube.com/watch?v=${ownActiveBroadcast.id}`,
          thumbnailUrl: ownActiveBroadcast.snippet?.thumbnails?.high?.url || '',
        });
      }

      if (!streamInput) {
        return res.status(400).json({ error: 'Provide a YouTube Live URL or @handle.' });
      }

      let targetUrl = streamInput;
      if (!targetUrl.startsWith('http')) {
        const clean = targetUrl.replace(/^@/, '');
        targetUrl = `https://www.youtube.com/@${clean}/live`;
      }

      const pageRes = await fetch(targetUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      });
      const html = await pageRes.text();
      const isLive =
        html.includes('"isLiveNow":true') ||
        html.includes('"isLive":true') ||
        Boolean(ownActiveBroadcast);

      const titleMatch = /<title>(.*?)<\/title>/i.exec(html);
      const rawTitle = titleMatch?.[1]?.replace(/\s*-\s*YouTube$/i, '').trim() || targetUrl;
      const canonicalMatch = /<link rel="canonical" href="([^"]+)"/i.exec(html);
      const watchUrl = canonicalMatch?.[1] || targetUrl;

      let thumbnailUrl = '';
      let streamerName = '';
      try {
        const oembed = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`
        );
        if (oembed.ok) {
          const od: any = await oembed.json();
          thumbnailUrl = od.thumbnail_url || '';
          if (od.author_name) {
            streamerName = cleanStreamerName(String(od.author_name));
          }
        }
      } catch {
        // ignore
      }

      // Fallback streamer extraction from YouTube page JSON/HTML or @handle input
      if (!streamerName) {
        const ownerMatch =
          /"ownerChannelName"\s*:\s*"([^"]+)"/.exec(html) ||
          /"author"\s*:\s*"([^"]+)"/.exec(html) ||
          /<link itemprop="name" content="([^"]+)"/i.exec(html);
        if (ownerMatch?.[1]) {
          streamerName = cleanStreamerName(
            ownerMatch[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"')
          );
        }
      }
      if (!streamerName) {
        streamerName = cleanStreamerName(inferStreamerFromInput(streamInput));
      }

      // Extract game name from YouTube Gaming metadata card or stream title
      let gameName = '';
      const ytGameCardMatch =
        /"richMetadataRenderer"\s*:\s*\{[^}]*?"style"\s*:\s*"RICH_METADATA_RENDERER_STYLE_BOX_ART"[^}]*?"title"\s*:\s*\{"simpleText"\s*:\s*"([^"]+)"\}/.exec(
          html
        ) ||
        /"title"\s*:\s*\{"simpleText"\s*:\s*"([^"]+)"\}[^]{0,300}?"RICH_METADATA_RENDERER_STYLE_BOX_ART"/.exec(
          html
        );
      if (ytGameCardMatch?.[1]) {
        gameName = ytGameCardMatch[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"').trim();
      }
      if (!gameName) {
        gameName = detectGameFromText(rawTitle);
      }

      return res.json({
        platform: 'youtube',
        isLive,
        mediaType: isLive ? 'live' : 'vod',
        title: rawTitle,
        streamerName,
        gameName,
        watchUrl,
        thumbnailUrl,
        ownActiveBroadcast: Boolean(ownActiveBroadcast),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch YouTube video/stream info.' });
    }
  });

  // Universal metadata fetcher for pre-recorded videos & live streams on ANY platform
  // (Kick, Rumble, Vimeo, Dailymotion, Twitch VODs, YouTube VODs, X, Facebook, Instagram, podcasts, etc.)
  app.post('/api/channels/media-info', async (req: Request, res: Response) => {
    try {
      const rawInput = String(req.body?.url || '').trim();
      if (!rawInput) {
        return res.status(400).json({ error: 'Paste a video or stream URL from any platform.' });
      }
      const normalizedUrl = /^https?:\/\//i.test(rawInput) ? rawInput : `https://${rawInput}`;
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(normalizedUrl);
      } catch {
        return res.status(400).json({ error: 'Invalid URL format. Paste a full https:// video link.' });
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return res.status(400).json({ error: 'Only http:// and https:// URLs are supported.' });
      }

      // Block loopback / private / link-local / cloud metadata hosts (SSRF protection)
      const host = parsedUrl.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host === '0.0.0.0' ||
        host === '::1' ||
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
      ) {
        return res.status(400).json({ error: 'Local or private network URLs cannot be fetched by the server.' });
      }

      const decodeEntities = (s: string) =>
        s
          .replace(/&amp;/gi, '&')
          .replace(/&quot;/gi, '"')
          .replace(/&#39;|&apos;/gi, "'")
          .replace(/&lt;/gi, '<')
          .replace(/&gt;/gi, '>')
          .trim();

      const platformLabel = host.replace(/^www\./, '').split('.')[0] || 'web';

      // Fast oEmbed lookup for YouTube / Vimeo when applicable
      let title = '';
      let thumbnailUrl = '';
      let streamerName = '';
      let isLive = false;

      if (host.includes('youtube.com') || host.includes('youtu.be')) {
        try {
          const oe = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(parsedUrl.toString())}&format=json`,
            { signal: AbortSignal.timeout(6000) }
          );
          if (oe.ok) {
            const od: any = await oe.json();
            title = String(od.title || '').trim();
            thumbnailUrl = String(od.thumbnail_url || '').trim();
            streamerName = cleanStreamerName(String(od.author_name || ''));
          }
        } catch {
          // fallback to HTML scrape below
        }
      } else if (host.includes('vimeo.com')) {
        try {
          const oe = await fetch(
            `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(parsedUrl.toString())}`,
            { signal: AbortSignal.timeout(6000) }
          );
          if (oe.ok) {
            const od: any = await oe.json();
            title = String(od.title || '').trim();
            thumbnailUrl = String(od.thumbnail_url || '').trim();
            streamerName = cleanStreamerName(String(od.author_name || ''));
          }
        } catch {
          // fallback to HTML scrape below
        }
      }

      // Fetch page HTML for OpenGraph / Twitter / JSON-LD metadata
      try {
        const pageRes = await fetch(parsedUrl.toString(), {
          signal: AbortSignal.timeout(8000),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml',
          },
        });
        if (pageRes.ok) {
          const html = (await pageRes.text()).slice(0, 260_000);
          const pickMeta = (prop: string): string => {
            const m =
              new RegExp(
                `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`,
                'i'
              ).exec(html) ||
              new RegExp(
                `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`,
                'i'
              ).exec(html);
            return m?.[1] ? decodeEntities(m[1]) : '';
          };

          if (!title) {
            const ogTitle = pickMeta('og:title') || pickMeta('twitter:title');
            const tagTitle = /<title[^>]*>([^<]+)<\/title>/i.exec(html)?.[1] || '';
            title = decodeEntities(ogTitle || tagTitle)
              .replace(/\s*[-|]\s*(YouTube|Twitch|Kick|Rumble|Vimeo|Dailymotion|X|Facebook|Instagram)$/i, '')
              .trim();
          }
          if (!thumbnailUrl) {
            thumbnailUrl = pickMeta('og:image') || pickMeta('twitter:image') || '';
          }
          if (!streamerName) {
            const authorMeta =
              pickMeta('author') ||
              pickMeta('twitter:creator') ||
              /"ownerChannelName"\s*:\s*"([^"]+)"/.exec(html)?.[1] ||
              /"author"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/.exec(html)?.[1] ||
              /"displayName"\s*:\s*"([^"]+)"/.exec(html)?.[1] ||
              '';
            if (authorMeta) {
              streamerName = cleanStreamerName(
                authorMeta.replace(/^@/, '').replace(/\\u0026/g, '&').replace(/\\"/g, '"')
              );
            }
          }
          isLive =
            html.includes('"isLiveNow":true') ||
            html.includes('"isLiveBroadcast":true') ||
            html.includes('"is_live":true');
        }
      } catch {
        // Sites that block server scraping (Instagram, X, etc.) still work 100% via Tab / Window capture!
      }

      if (!streamerName) {
        streamerName = cleanStreamerName(inferStreamerFromInput(parsedUrl.toString()));
      }
      const finalTitle = title || `${platformLabel.toUpperCase()} Video (${parsedUrl.pathname.slice(0, 36) || host})`;
      const gameName = detectGameFromText(finalTitle);

      return res.json({
        platform: 'any-video',
        platformName: platformLabel,
        isLive,
        mediaType: isLive ? 'live' : 'vod',
        title: finalTitle,
        streamerName,
        gameName,
        watchUrl: parsedUrl.toString(),
        thumbnailUrl,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch video info.' });
    }
  });

  app.post(
    '/api/render-clip-mp4',
    upload.fields([
      { name: 'video', maxCount: 1 },
      { name: 'thumbnail', maxCount: 1 },
    ]),
    async (req: Request, res: Response) => {
      let tempDir = '';
      try {
        const filesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
        const file = filesMap?.video?.[0];
        const thumbFile = filesMap?.thumbnail?.[0];
        if (!file || file.buffer.length < 256) {
          return res.status(400).json({ error: 'No source video provided for rendering.' });
        }

        const aspectRatio = String(req.body.aspectRatio || '9:16');
        const reframeMode = String(req.body.reframeMode || 'fill');
        const reframeFocusX = Math.min(100, Math.max(0, Number(req.body.reframeFocusX ?? 50)));
        const facecamPosition = String(req.body.facecamPosition || 'bottom-left');
        const reqStartSec = Math.max(0, Number(req.body.startSec) || 0);
        const reqEndSec = Math.max(reqStartSec + 1.5, Number(req.body.endSec) || reqStartSec + 15);

        let segments: any[] = [];
        let captionTheme: any = {};
        let viralEdit: any = null;
        let customFacecamBox: { x: number; y: number; w: number; h: number } | null = null;
        let customGameplayBox: { x: number; y: number; w: number; h: number } | null = null;
        try {
          segments = JSON.parse(String(req.body.segmentsJson || '[]'));
        } catch {
          segments = [];
        }
        try {
          captionTheme = JSON.parse(String(req.body.captionThemeJson || '{}'));
        } catch {
          captionTheme = {};
        }
        try {
          if (req.body.viralEditJson) {
            viralEdit = JSON.parse(String(req.body.viralEditJson));
          }
        } catch {
          viralEdit = null;
        }
        try {
          if (req.body.facecamBoxJson) {
            const fb = JSON.parse(String(req.body.facecamBoxJson));
            if (fb && typeof fb.w === 'number' && typeof fb.h === 'number') {
              const w = Math.min(1, Math.max(0.12, fb.w));
              const h = Math.min(1, Math.max(0.12, fb.h));
              const x = Math.min(1 - w, Math.max(0, Number(fb.x) || 0));
              const y = Math.min(1 - h, Math.max(0, Number(fb.y) || 0));
              customFacecamBox = { x, y, w, h };
            }
          }
        } catch {
          customFacecamBox = null;
        }
        try {
          if (req.body.gameplayBoxJson) {
            const gb = JSON.parse(String(req.body.gameplayBoxJson));
            if (gb && typeof gb.w === 'number' && typeof gb.h === 'number') {
              const w = Math.min(1, Math.max(0.12, gb.w));
              const h = Math.min(1, Math.max(0.12, gb.h));
              const x = Math.min(1 - w, Math.max(0, Number(gb.x) || 0));
              const y = Math.min(1 - h, Math.max(0, Number(gb.y) || 0));
              customGameplayBox = { x, y, w, h };
            }
          }
        } catch {
          customGameplayBox = null;
        }

        const dims =
          aspectRatio === '9:16'
            ? { width: 720, height: 1280 }
            : aspectRatio === '1:1'
            ? { width: 1080, height: 1080 }
            : { width: 1280, height: 720 };

        const inspected = inspectMediaBuffer(file.buffer);
        if (inspected.format === 'invalid') {
          return res.status(422).json({
            error:
              inspected.reason ||
              'Source video clip was truncated or corrupted (missing valid WebM/MP4 header).',
          });
        }

        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-render-'));
        const ext = inspected.format === 'mp4' ? 'mp4' : 'webm';
        const inPath = path.join(tempDir, `input.${ext}`);
        const outPath = path.join(tempDir, 'rendered.mp4');
        const assPath = path.join(tempDir, 'captions.ass');
        fs.writeFileSync(inPath, inspected.buffer);

        let coverPath = '';
        if (thumbFile && thumbFile.buffer.length > 512) {
          const tExt = (thumbFile.mimetype || '').includes('png') ? 'png' : 'jpg';
          coverPath = path.join(tempDir, `cover.${tExt}`);
          fs.writeFileSync(coverPath, thumbFile.buffer);
        }

        const probe = await probeMediaStreams(inPath);
        let safeStart = reqStartSec;
        let clipDur = Math.max(1.5, reqEndSec - reqStartSec);

        if (probe.durationSec > 0) {
          safeStart = Math.max(0, Math.min(reqStartSec, Math.max(0, probe.durationSec - 2)));
          const safeEnd = Math.max(
            safeStart + 1.5,
            Math.min(reqEndSec, probe.durationSec)
          );
          clipDur = Math.max(1.5, Math.min(probe.durationSec - safeStart, safeEnd - safeStart));
          if (clipDur < 1.5) {
            safeStart = 0;
            clipDur = Math.max(1.0, Math.min(probe.durationSec, reqEndSec - reqStartSec));
          }
        }

        const OUTRO_SEC = 3;
        const outroAssPath = path.join(tempDir, 'outro.ass');
        const W = dims.width;
        const H = dims.height;
        const focusRatio = (reframeFocusX / 100).toFixed(3);
        const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
        const escapedOutroAss = outroAssPath.replace(/\\/g, '/').replace(/:/g, '\\:');

        const rawAccentHex = String(captionTheme?.accentColor || '#B8FF3B')
          .replace('#', '')
          .trim();
        const safeAccentHex = /^[0-9a-fA-F]{6}$/.test(rawAccentHex) ? rawAccentHex : 'B8FF3B';
        const accentAss = hexToAssColor(`#${safeAccentHex}`);
        const titleSize = aspectRatio === '9:16' ? 68 : aspectRatio === '1:1' ? 76 : 74;
        const subSize = aspectRatio === '9:16' ? 28 : 32;
        const outroCtaText =
          escapeAssText(String(viralEdit?.ctaLine || '')) || 'Thanks for watching!';
        const outroHeading =
          aspectRatio === '9:16'
            ? `{\\fad(350,200)\\fscx88\\fscy88\\t(0,260,\\fscx100\\fscy100)}LIKE, SHARE\\N{\\c${accentAss}&}& SUBSCRIBE`
            : `{\\fad(350,200)\\fscx88\\fscy88\\t(0,260,\\fscx100\\fscy100)}LIKE, SHARE {\\c${accentAss}&}& SUBSCRIBE`;

        const outroAssContent = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: OutroTitle,DejaVu Sans,${titleSize},&H00FFFFFF,${accentAss},&H00000000,&H80000000,-1,0,0,0,100,100,2,0,1,3,2,5,48,48,0,1
Style: OutroSub,DejaVu Sans,${subSize},&H00CBD5E1,${accentAss},&H00000000,&H80000000,0,0,0,0,100,100,1,0,1,2,1,2,48,48,${Math.round(H * 0.34)},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:03.00,OutroTitle,,0,0,0,,${outroHeading}
Dialogue: 0,0:00:00.25,0:00:03.00,OutroSub,,0,0,0,,{\\fad(350,200)}${outroCtaText}
`;
        fs.writeFileSync(outroAssPath, outroAssContent, 'utf-8');

        const runRenderPass = async (
          passStart: number,
          passDur: number,
          useSourceAudio: boolean,
          burnSubs: boolean,
          applyViralFx: boolean
        ): Promise<Buffer> => {
          const useViralFx = Boolean(applyViralFx && viralEdit && viralEdit.enabled !== false);
          let hasAssOverlay =
            burnSubs &&
            ((Array.isArray(segments) && segments.length > 0) ||
              (useViralFx && Boolean(viralEdit?.hookBanner || viralEdit?.peakMoment?.label)));

          if (hasAssOverlay) {
            const assContent = buildAssSubtitles({
              segments: Array.isArray(segments) ? segments : [],
              clipStartSec: passStart,
              clipDurationSec: passDur,
              width: dims.width,
              height: dims.height,
              captionTheme,
              viralEdit: useViralFx ? viralEdit : undefined,
            });
            hasAssOverlay = assContent.includes('Dialogue:');
            if (hasAssOverlay) {
              fs.writeFileSync(assPath, assContent, 'utf-8');
            }
          }

          // Step 1: Frame-accurate trim + reframe to W x H @ 30fps (resets PTS to 0.000s cleanly)
          const vTrim = `[0:v]trim=start=${passStart.toFixed(3)}:duration=${passDur.toFixed(3)},setpts=PTS-STARTPTS[vtrim]`;
          const gradeSuffix = useViralFx ? `,eq=contrast=1.04:saturation=1.08` : '';
          let baseChain = '';
          const resolveFacecamBox = (): { x: number; y: number; w: number; h: number } | null => {
            if (facecamPosition === 'none') return null;
            if ((facecamPosition === 'custom' || facecamPosition === 'auto') && customFacecamBox) {
              return customFacecamBox;
            }
            switch (facecamPosition) {
              case 'top-left':
                return { x: 0.0, y: 0.0, w: 0.28, h: 0.36 };
              case 'top-centre':
                return { x: 0.36, y: 0.0, w: 0.28, h: 0.36 };
              case 'top-right':
                return { x: 0.72, y: 0.0, w: 0.28, h: 0.36 };
              case 'mid-left':
                return { x: 0.0, y: 0.31, w: 0.28, h: 0.38 };
              case 'mid-right':
                return { x: 0.72, y: 0.31, w: 0.28, h: 0.38 };
              case 'bottom-right':
                return { x: 0.72, y: 0.64, w: 0.28, h: 0.36 };
              case 'bottom-centre':
                return { x: 0.36, y: 0.64, w: 0.28, h: 0.36 };
              case 'bottom-left':
              case 'auto':
              default:
                return { x: 0.0, y: 0.64, w: 0.28, h: 0.36 };
            }
          };
          const faceBox = reframeMode === 'face-gameplay' && aspectRatio === '9:16' ? resolveFacecamBox() : null;

          if (faceBox) {
            // NeonClipping Facecam + Gameplay 9:16 stacked vertical layout (36% top facecam + 64% bottom gameplay)
            const topH = Math.round((H * 0.36) / 2) * 2;
            const botH = H - topH;
            const gameBox =
              facecamPosition === 'custom' && customGameplayBox
                ? customGameplayBox
                : facecamPosition === 'mid-left'
                ? { x: 0.24, y: 0.05, w: 0.72, h: 0.90 }
                : facecamPosition === 'mid-right'
                ? { x: 0.04, y: 0.05, w: 0.72, h: 0.90 }
                : facecamPosition === 'top-centre'
                ? { x: 0.16, y: 0.16, w: 0.68, h: 0.82 }
                : facecamPosition === 'bottom-centre'
                ? { x: 0.16, y: 0.02, w: 0.68, h: 0.82 }
                : { x: 0.16, y: 0.05, w: 0.68, h: 0.90 };
            baseChain =
              `${vTrim};[vtrim]split=2[fc][gm];` +
              `[fc]crop=iw*${faceBox.w.toFixed(4)}:ih*${faceBox.h.toFixed(4)}:iw*${faceBox.x.toFixed(4)}:ih*${faceBox.y.toFixed(4)},scale=${W}:${topH}:force_original_aspect_ratio=increase,crop=${W}:${topH},setsar=1[vface];` +
              `[gm]crop=iw*${gameBox.w.toFixed(4)}:ih*${gameBox.h.toFixed(4)}:iw*${gameBox.x.toFixed(4)}:ih*${gameBox.y.toFixed(4)},scale=${W}:${botH}:force_original_aspect_ratio=increase,crop=${W}:${botH},setsar=1[vgame];` +
              `[vface][vgame]vstack=inputs=2,fps=30,setsar=1${gradeSuffix}[vbase]`;
          } else if (reframeMode === 'fit-blur') {
            baseChain = `${vTrim};[vtrim]split=2[bg][fg];[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:5,eq=brightness=-0.12[bgb];[fg]scale=${W}:${H}:force_original_aspect_ratio=decrease[fgf];[bgb][fgf]overlay=(W-w)/2:(H-h)/2,fps=30,setsar=1${gradeSuffix}[vbase]`;
          } else if (reframeMode === 'split' && aspectRatio === '9:16') {
            const halfH = Math.floor(H / 2);
            baseChain = `${vTrim};[vtrim]split=2[left][right];[left]crop=iw*0.55:ih:0:0,scale=${W}:${halfH}:force_original_aspect_ratio=increase,crop=${W}:${halfH},setsar=1[top];[right]crop=iw*0.55:ih:iw*0.45:0,scale=${W}:${halfH}:force_original_aspect_ratio=increase,crop=${W}:${halfH},setsar=1[bot];[top][bot]vstack=inputs=2,fps=30,setsar=1${gradeSuffix}[vbase]`;
          } else {
            baseChain = `${vTrim};[vtrim]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(iw-${W})*${focusRatio}:(ih-${H})/2,fps=30,setsar=1${gradeSuffix}[vbase]`;
          }

          // Step 2: Optional Peak Viral Moment Punch-In Zoom (1.14x zoom + vibrant highlight pop during peak)
          let postZoomLabel = 'vbase';
          let zoomChain = '';
          if (useViralFx && viralEdit?.peakMoment) {
            let pStartRel = Number(viralEdit.peakMoment.startSec) - passStart;
            let pEndRel = Number(viralEdit.peakMoment.endSec) - passStart;
            if (pStartRel < 0 && Number(viralEdit.peakMoment.startSec) >= 0 && Number(viralEdit.peakMoment.startSec) < passDur) {
              pStartRel = Number(viralEdit.peakMoment.startSec);
              pEndRel = Number(viralEdit.peakMoment.endSec);
            }
            if (
              Number.isFinite(pStartRel) &&
              Number.isFinite(pEndRel) &&
              pStartRel >= 0.4 &&
              pEndRel <= passDur - 0.4 &&
              pEndRel - pStartRel >= 1.0
            ) {
              const zW = Math.round((W * 1.14) / 2) * 2;
              const zH = Math.round((H * 1.14) / 2) * 2;
              zoomChain =
                `;[vbase]split=3[vp1][vp2][vp3];` +
                `[vp1]trim=start=0:end=${pStartRel.toFixed(3)},setpts=PTS-STARTPTS,setsar=1[vpre];` +
                `[vp2]trim=start=${pStartRel.toFixed(3)}:end=${pEndRel.toFixed(3)},setpts=PTS-STARTPTS,scale=${zW}:${zH}:flags=bicubic,crop=${W}:${H}:(iw-${W})*${focusRatio}:(ih-${H})/2,setsar=1,eq=contrast=1.06:saturation=1.18:brightness=0.02[vpeak];` +
                `[vp3]trim=start=${pEndRel.toFixed(3)}:end=${passDur.toFixed(3)},setpts=PTS-STARTPTS,setsar=1[vpost];` +
                `[vpre][vpeak][vpost]concat=n=3:v=1:a=0[vzoom]`;
              postZoomLabel = 'vzoom';
            }
          }

          // Step 3: Optional Retention Progress Bar + ASS subtitles/hook/peak overlays
          let postBarLabel = postZoomLabel;
          let barChain = '';
          if (useViralFx) {
            barChain =
              `;color=c=0x${safeAccentHex}:s=${W}x8:r=30:d=${passDur.toFixed(3)}[pbar];` +
              `[${postZoomLabel}][pbar]overlay=x='-${W}+(${W}*t/${passDur.toFixed(3)})':y=${H - 8}:shortest=1[vbar]`;
            postBarLabel = 'vbar';
          }

          const subSuffix = hasAssOverlay ? `ass='${escapedAss}',` : '';
          const finalizeMain = `;[${postBarLabel}]${subSuffix}fps=30,format=yuv420p,setsar=1[vmain]`;

          // Broadcast audio normalization makes quiet stream speech loud & crisp on YouTube Shorts
          const audioNorm = useViralFx ? ',dynaudnorm=f=150:g=15:p=0.92:m=6' : '';
          const audioMain = useSourceAudio
            ? `[0:a:0]atrim=start=${passStart.toFixed(3)}:duration=${passDur.toFixed(3)},asetpts=PTS-STARTPTS${audioNorm},aformat=sample_rates=44100:channel_layouts=stereo[amain]`
            : `anullsrc=channel_layout=stereo:sample_rate=44100,atrim=duration=${passDur.toFixed(3)},asetpts=PTS-STARTPTS[amain]`;

          const outroVideo = `color=c=0x090A0D:s=${W}x${H}:r=30:d=${OUTRO_SEC},ass='${escapedOutroAss}',format=yuv420p,setsar=1[voutro]`;
          const outroAudio = `anullsrc=channel_layout=stereo:sample_rate=44100,atrim=duration=${OUTRO_SEC},asetpts=PTS-STARTPTS[aoutro]`;

          // Optional 0.28s opening AI Shorts Cover Frame at frame 0 (burned BEFORE [vmain] so captions stay 100% speech-synced!)
          const COVER_SEC = 0.28;
          const hasCover = Boolean(coverPath && fs.existsSync(coverPath));
          const coverChain = hasCover
            ? `;[1:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=30,format=yuv420p,setsar=1[vcover];anullsrc=channel_layout=stereo:sample_rate=44100,atrim=duration=${COVER_SEC},asetpts=PTS-STARTPTS[acover]`
            : '';
          const concatChain = hasCover
            ? `[vcover][acover][vmain][amain][voutro][aoutro]concat=n=3:v=1:a=1[vout][aout]`
            : `[vmain][amain][voutro][aoutro]concat=n=2:v=1:a=1[vout][aout]`;

          const filterComplex = `${baseChain}${zoomChain}${barChain}${finalizeMain};${audioMain};${outroVideo};${outroAudio}${coverChain};${concatChain}`;

          const ffArgs: string[] = ['-y', '-fflags', '+genpts', '-i', inPath];
          if (hasCover) {
            ffArgs.push('-loop', '1', '-t', String(COVER_SEC), '-i', coverPath);
          }
          ffArgs.push(
            '-filter_complex',
            filterComplex,
            '-map',
            '[vout]',
            '-map',
            '[aout]',
            '-c:v',
            'libx264',
            '-profile:v',
            'main',
            '-level',
            '4.0',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-r',
            '30',
            '-vsync',
            'cfr',
            '-g',
            '60',
            '-c:a',
            'aac',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            outPath
          );

          await runFfmpeg(ffArgs);
          return fs.existsSync(outPath) ? fs.readFileSync(outPath) : Buffer.alloc(0);
        };

        let mp4Buf: Buffer = Buffer.alloc(0);
        try {
          mp4Buf = await runRenderPass(safeStart, clipDur, probe.hasAudio, true, true);
        } catch (firstErr) {
          console.warn('Primary viral MP4 render pass failed, retrying clean pass:', firstErr);
        }

        // Fallback 0: if viral filtergraph failed on unusual stream, render clean pass with subtitles
        if (mp4Buf.length < 2048) {
          try {
            mp4Buf = await runRenderPass(safeStart, clipDur, probe.hasAudio, true, false);
          } catch (fb0Err) {
            console.warn('Clean MP4 render pass failed, retrying start=0:', fb0Err);
          }
        }

        // Fallback 1: if seeked window produced empty MP4 (e.g. truncated live chunk), render from 0s
        if (mp4Buf.length < 2048 && safeStart > 0) {
          try {
            safeStart = 0;
            mp4Buf = await runRenderPass(0, clipDur, probe.hasAudio, true, false);
          } catch (fb1Err) {
            console.warn('Fallback MP4 render (start=0) failed:', fb1Err);
          }
        }

        // Fallback 2: if source audio stream caused empty/failed trim, synthesize silent stereo track
        if (mp4Buf.length < 2048 && probe.hasAudio) {
          mp4Buf = await runRenderPass(0, clipDur, false, true, false);
        }

        if (mp4Buf.length < 1024) {
          throw new Error('Rendered MP4 output was empty.');
        }

        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('X-Clip-Duration', (clipDur + OUTRO_SEC).toFixed(2));
        return res.send(mp4Buf);
      } catch (err: any) {
        console.error('Render MP4 error:', err);
        return res.status(500).json({ error: err?.message || 'Failed to render MP4 clip.' });
      } finally {
        if (tempDir) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }
    }
  );

  app.post(
    '/api/transcode-mp4',
    upload.single('video'),
    async (req: Request, res: Response) => {
      let tempDir = '';
      try {
        const file = req.file;
        if (!file || file.buffer.length < 256) {
          return res.status(400).json({ error: 'No valid video clip provided.' });
        }
        const inspected = inspectMediaBuffer(file.buffer);
        if (inspected.format === 'invalid') {
          return res.status(422).json({
            error:
              inspected.reason ||
              'Recorded clip video was truncated or corrupted (missing valid WebM/MP4 header). Click Upload YT to re-render or record a new clip.',
          });
        }

        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-mp4-'));
        const ext =
          inspected.format === 'mp4'
            ? 'mp4'
            : inspected.format === 'ogg'
            ? 'ogg'
            : 'webm';
        const inPath = path.join(tempDir, `input.${ext}`);
        const outPath = path.join(tempDir, 'output.mp4');
        fs.writeFileSync(inPath, inspected.buffer);

        const probe = await probeMediaStreams(inPath);
        const runTranscode = async (useSourceAudio: boolean): Promise<Buffer> => {
          const ffArgs: string[] = ['-y', '-fflags', '+genpts', '-i', inPath];
          if (!useSourceAudio) {
            ffArgs.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
          }
          ffArgs.push(
            '-map',
            '0:v:0',
            '-map',
            useSourceAudio ? '0:a:0' : '1:a:0',
            '-c:v',
            'libx264',
            '-profile:v',
            'main',
            '-level',
            '4.0',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-r',
            '30',
            '-vsync',
            'cfr',
            '-g',
            '60',
            '-c:a',
            'aac',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-b:a',
            '128k',
            '-shortest',
            '-movflags',
            '+faststart',
            outPath
          );
          await runFfmpeg(ffArgs);
          return fs.existsSync(outPath) ? fs.readFileSync(outPath) : Buffer.alloc(0);
        };

        let mp4Buf: Buffer = Buffer.alloc(0);
        try {
          mp4Buf = await runTranscode(probe.hasAudio);
        } catch (tcErr: any) {
          const errStr = String(tcErr?.message || '');
          // If input was already a valid MP4 container, return it directly rather than failing
          if (inspected.format === 'mp4' && inspected.buffer.length >= 8192) {
            res.setHeader('Content-Type', 'video/mp4');
            return res.send(inspected.buffer);
          }
          if (/ebml|invalid data|truncating packet|moov atom not found/i.test(errStr)) {
            return res.status(422).json({
              error:
                'Recorded clip video was truncated or corrupted (invalid WebM/MP4 container header). Click Upload YT to automatically re-render from source or capture a fresh clip.',
            });
          }
          throw tcErr;
        }
        if (mp4Buf.length < 2048 && probe.hasAudio) {
          mp4Buf = await runTranscode(false);
        }
        if (mp4Buf.length < 1024) {
          throw new Error('Transcoded MP4 output was empty.');
        }

        res.setHeader('Content-Type', 'video/mp4');
        return res.send(mp4Buf);
      } catch (err: any) {
        const msg = String(err?.message || 'MP4 transcode failed.');
        if (/ebml|invalid data|truncating packet|moov atom not found/i.test(msg)) {
          return res.status(422).json({
            error:
              'Recorded clip video was truncated or corrupted (invalid WebM/MP4 header). Click Upload YT to re-render cleanly.',
          });
        }
        return res.status(500).json({ error: msg });
      } finally {
        if (tempDir) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }
    }
  );

  app.post(
    '/api/upload/youtube',
    upload.single('video'),
    async (req: Request, res: Response) => {
      let tempDir = '';
      try {
        const authHeader = extractYouTubeAuthHeader(req);
        if (!authHeader) {
          return res.status(401).json({
            error: 'Please connect your YouTube channel before uploading clips.',
          });
        }
        const file = req.file;
        if (!file) {
          return res.status(400).json({ error: 'No rendered video clip provided for upload.' });
        }

        const title = String(req.body.title || 'FrameCut Live Highlight #Shorts').slice(0, 100);
        const description = String(
          req.body.description || 'Clipped & captioned automatically with FrameCut.'
        ).slice(0, 4900);
        const tagsRaw = String(req.body.tags || 'Shorts,LiveClip');
        const tags = tagsRaw
          .split(',')
          .map((t) => t.trim().replace(/^#/, ''))
          .filter(Boolean)
          .slice(0, 15);
        const privacyStatus = ['private', 'unlisted', 'public'].includes(
          String(req.body.privacyStatus)
        )
          ? String(req.body.privacyStatus)
          : 'private';

        // Transcode WebM -> MP4 (H.264 + AAC) via ffmpeg for universal YouTube Shorts compatibility
        let uploadBuffer = file.buffer;
        let uploadMime = file.mimetype || 'video/webm';

        if (!uploadMime.includes('mp4')) {
          tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-yt-'));
          const inPath = path.join(tempDir, 'input.webm');
          const outPath = path.join(tempDir, 'output.mp4');
          fs.writeFileSync(inPath, file.buffer);
          try {
            await runFfmpeg([
              '-y',
              '-fflags',
              '+genpts',
              '-i',
              inPath,
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-pix_fmt',
              'yuv420p',
              '-c:a',
              'aac',
              '-b:a',
              '128k',
              '-movflags',
              '+faststart',
              outPath,
            ]);
            uploadBuffer = fs.readFileSync(outPath);
            uploadMime = 'video/mp4';
          } catch (ffErr) {
            console.warn('ffmpeg transcode fallback to raw webm:', ffErr);
          }
        }

        const metadata = {
          snippet: {
            title,
            description,
            tags,
            categoryId: '22',
          },
          status: {
            privacyStatus,
            selfDeclaredMadeForKids: false,
          },
        };

        // Step 1: Initiate YouTube Resumable Upload session
        const initRes = await fetch(
          'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
          {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/json; charset=UTF-8',
              'X-Upload-Content-Length': String(uploadBuffer.length),
              'X-Upload-Content-Type': uploadMime,
            },
            body: JSON.stringify(metadata),
          }
        );

        if (!initRes.ok) {
          const { data: errJson, rawText, isHtml } = await readJsonSafe(initRes);
          return res.status(initRes.status).json({
            error:
              errJson?.error?.message ||
              (isHtml
                ? `YouTube returned HTTP ${initRes.status} while starting upload. Verify YouTube Data API v3 is enabled and your channel can upload.`
                : rawText.slice(0, 200) ||
                  'YouTube rejected the upload request. Verify your channel has upload access.'),
          });
        }

        const uploadSessionUrl = initRes.headers.get('location');
        if (!uploadSessionUrl) {
          throw new Error('YouTube did not return a resumable upload session URL.');
        }

        // Step 2: Upload video bytes
        const putRes = await fetch(uploadSessionUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': uploadMime,
            'Content-Length': String(uploadBuffer.length),
          },
          body: new Uint8Array(uploadBuffer),
        });

        const { data: uploaded, rawText: putText, isHtml: putIsHtml } = await readJsonSafe(putRes);
        if (!putRes.ok) {
          return res.status(putRes.status).json({
            error:
              uploaded?.error?.message ||
              (putIsHtml
                ? `YouTube upload transfer returned HTTP ${putRes.status}.`
                : putText.slice(0, 200) || 'Failed while transferring video bytes to YouTube.'),
          });
        }

        const videoId = uploaded.id;
        const result = {
          platform: 'youtube',
          videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          shortsUrl: `https://www.youtube.com/shorts/${videoId}`,
          privacyStatus,
        };

        broadcastWs('upload:completed', {
          platform: 'youtube',
          title,
          url: result.url,
        });

        return res.json(result);
      } catch (err: any) {
        console.error('YouTube upload error:', err);
        return res.status(500).json({ error: err?.message || 'YouTube upload failed.' });
      } finally {
        if (tempDir) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }
    }
  );

  // =========================================================================
  // 3. Twitch 3P OAuth, Live Stream Detection & Clip Publishing
  // =========================================================================

  app.get('/api/auth/twitch/url', (req: Request, res: Response) => {
    const clientId = (process.env.TWITCH_CLIENT_ID || '').trim();
    if (!clientId) {
      return res.status(400).json({
        error:
          'TWITCH_CLIENT_ID is not configured in Secrets. Add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in AI Studio Settings > Secrets to link Twitch.',
      });
    }
    const redirectUri = `${getAppBaseUrl(req)}/auth/twitch/callback`;
    const state = crypto.randomBytes(16).toString('hex');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'clips:edit user:read:email',
      state,
    });
    res.json({ url: `https://id.twitch.tv/oauth2/authorize?${params.toString()}` });
  });

  const twitchCallbackHandler = async (req: Request, res: Response) => {
    try {
      const code = String(req.query.code || '');
      const clientId = (process.env.TWITCH_CLIENT_ID || '').trim();
      const clientSecret = (process.env.TWITCH_CLIENT_SECRET || '').trim();
      const redirectUri = `${getAppBaseUrl(req)}/auth/twitch/callback`;

      if (!code || !clientId || !clientSecret) {
        return res.status(400).send('Missing Twitch OAuth code or server credentials.');
      }

      const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
      });
      const { data: tokenData } = await readJsonSafe(tokenRes);
      if (!tokenRes.ok || !tokenData?.access_token) {
        return res
          .status(400)
          .send(`Twitch token exchange failed: ${tokenData?.message || 'Unknown error'}`);
      }

      const userRes = await fetch('https://api.twitch.tv/helix/users', {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          'Client-Id': clientId,
        },
      });
      const { data: userData } = await readJsonSafe(userRes);
      const user = userData?.data?.[0];
      if (!user) {
        return res.status(400).send('Unable to read Twitch user profile.');
      }

      const sid = crypto.randomBytes(24).toString('hex');
      twitchSessions.set(sid, {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        userId: user.id,
        login: user.login,
        displayName: user.display_name,
        profileImageUrl: user.profile_image_url,
      });

      res.cookie('framecut_twitch_sid', sid, {
        httpOnly: true,
        secure: true,
        sameSite: 'none',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      return res.send(`<!doctype html>
<html>
  <body style="background:#090A0D;color:#fff;font-family:sans-serif;padding:24px;">
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'TWITCH_OAUTH_SUCCESS' }, '*');
        window.close();
      } else {
        window.location.href = '/';
      }
    </script>
    <p>Twitch connected. You can close this window.</p>
  </body>
</html>`);
    } catch (err: any) {
      return res.status(500).send(`Twitch OAuth error: ${err?.message || 'Unknown'}`);
    }
  };

  app.get(['/auth/twitch/callback', '/auth/twitch/callback/'], twitchCallbackHandler);

  app.get('/api/auth/twitch/me', async (req: Request, res: Response) => {
    const cookies = parseCookies(req);
    const sid = cookies.framecut_twitch_sid;
    const session = sid ? twitchSessions.get(sid) : undefined;
    if (!session) {
      return res.json({ connected: false });
    }

    let isLive = false;
    let streamTitle = '';
    const clientId = (process.env.TWITCH_CLIENT_ID || '').trim();
    if (clientId) {
      try {
        const sRes = await fetch(
          `https://api.twitch.tv/helix/streams?user_id=${encodeURIComponent(session.userId)}`,
          {
            headers: {
              Authorization: `Bearer ${session.accessToken}`,
              'Client-Id': clientId,
            },
          }
        );
        if (sRes.ok) {
          const { data: sData } = await readJsonSafe(sRes);
          const stream = sData?.data?.[0];
          if (stream) {
            isLive = stream.type === 'live';
            streamTitle = stream.title || '';
          }
        }
      } catch {
        // non-fatal
      }
    }

    return res.json({
      connected: true,
      channel: {
        id: session.userId,
        login: session.login,
        displayName: session.displayName,
        profileImageUrl: session.profileImageUrl,
        isLive,
        streamTitle,
      },
    });
  });

  app.post('/api/auth/twitch/logout', (req: Request, res: Response) => {
    const cookies = parseCookies(req);
    if (cookies.framecut_twitch_sid) {
      twitchSessions.delete(cookies.framecut_twitch_sid);
    }
    res.clearCookie('framecut_twitch_sid', { sameSite: 'none', secure: true });
    res.json({ ok: true });
  });

  app.post('/api/channels/twitch/live-check', async (req: Request, res: Response) => {
    try {
      const raw = String(req.body?.channel || '').trim();
      const vodMatch = /twitch\.tv\/videos\/(\d+)/i.exec(raw);
      if (vodMatch?.[1]) {
        const vodUrl = `https://www.twitch.tv/videos/${vodMatch[1]}`;
        let title = `Twitch VOD #${vodMatch[1]}`;
        let streamerName = '';
        let gameName = '';
        let thumbnailUrl = '';
        try {
          const pageRes = await fetch(vodUrl, {
            signal: AbortSignal.timeout(8000),
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            },
          });
          if (pageRes.ok) {
            const html = await pageRes.text();
            const ogTitle = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1];
            const ogImg = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1];
            const ownerMatch = /"displayName"\s*:\s*"([^"]+)"/.exec(html);
            const gameMatch = /"game"\s*:\s*\{[^}]*"displayName"\s*:\s*"([^"]+)"/.exec(html);
            if (ogTitle) title = ogTitle.replace(/\s*-\s*Twitch$/i, '').trim();
            if (ogImg) thumbnailUrl = ogImg;
            if (ownerMatch?.[1]) streamerName = cleanStreamerName(ownerMatch[1]);
            gameName = gameMatch?.[1] || detectGameFromText(title);
          }
        } catch {
          // non-fatal
        }
        return res.json({
          platform: 'twitch',
          login: streamerName || `vod-${vodMatch[1]}`,
          isLive: false,
          mediaType: 'vod',
          title,
          streamerName,
          gameName,
          watchUrl: vodUrl,
          thumbnailUrl,
        });
      }

      const login = raw
        .replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '')
        .split(/[/?#]/)[0]
        .trim()
        .toLowerCase();

      if (!login) {
        return res.status(400).json({ error: 'Provide a Twitch channel URL, VOD link, or username.' });
      }

      const cookies = parseCookies(req);
      const session = cookies.framecut_twitch_sid
        ? twitchSessions.get(cookies.framecut_twitch_sid)
        : undefined;
      const clientId = (process.env.TWITCH_CLIENT_ID || '').trim();

      if (session && clientId) {
        const sRes = await fetch(
          `https://api.twitch.tv/helix/streams?user_login=${encodeURIComponent(login)}`,
          {
            headers: {
              Authorization: `Bearer ${session.accessToken}`,
              'Client-Id': clientId,
            },
          }
        );
        if (sRes.ok) {
          const { data: sData } = await readJsonSafe(sRes);
          const st = sData?.data?.[0];
          let broadcasterId = st?.user_id || '';
          if (!broadcasterId) {
            const uRes = await fetch(
              `https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`,
              {
                headers: {
                  Authorization: `Bearer ${session.accessToken}`,
                  'Client-Id': clientId,
                },
              }
            );
            if (uRes.ok) {
              const { data: uData } = await readJsonSafe(uRes);
              broadcasterId = uData?.data?.[0]?.id || '';
            }
          }
          return res.json({
            platform: 'twitch',
            login,
            broadcasterId,
            isLive: Boolean(st && st.type === 'live'),
            title: st?.title || `${login} on Twitch`,
            streamerName: cleanStreamerName(st?.user_name || login) || login,
            gameName: st?.game_name || detectGameFromText(st?.title || ''),
            viewerCount: st?.viewer_count || 0,
            thumbnailUrl: st?.thumbnail_url
              ? st.thumbnail_url.replace('{width}', '640').replace('{height}', '360')
              : '',
            watchUrl: `https://www.twitch.tv/${login}`,
          });
        }
      }

      // Public metadata fallback when Twitch OAuth is not yet linked
      const pageRes = await fetch(`https://www.twitch.tv/${encodeURIComponent(login)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      });
      const html = await pageRes.text();
      const isLive = html.includes('"isLiveBroadcast":true');
      const descMatch = /<meta\s+name="description"\s+content="([^"]+)"/i.exec(html);
      const descText = descMatch?.[1] || '';
      const twitchGameMatch = /"game"\s*:\s*\{[^}]*"displayName"\s*:\s*"([^"]+)"/.exec(html);
      const fallbackGame = twitchGameMatch?.[1] || detectGameFromText(descText);
      const twitchNameMatch = /"displayName"\s*:\s*"([^"]+)"/.exec(html);
      const streamerName = cleanStreamerName(twitchNameMatch?.[1] || login) || login;
      return res.json({
        platform: 'twitch',
        login,
        isLive,
        title: descText ? descText.slice(0, 120) : `${streamerName} — Twitch Stream`,
        streamerName,
        gameName: fallbackGame,
        watchUrl: `https://www.twitch.tv/${login}`,
        thumbnailUrl: '',
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to check Twitch live status.' });
    }
  });

  app.post('/api/upload/twitch-clip', async (req: Request, res: Response) => {
    try {
      const cookies = parseCookies(req);
      const sid = cookies.framecut_twitch_sid;
      const session = sid ? twitchSessions.get(sid) : undefined;
      const clientId = (process.env.TWITCH_CLIENT_ID || '').trim();

      if (!session || !clientId) {
        return res.status(401).json({
          error: 'Link your Twitch channel first to publish clips via Twitch Helix API.',
        });
      }

      let broadcasterId = String(req.body?.broadcasterId || '').trim();
      let targetLogin = session.login;
      const targetChannel = String(req.body?.targetChannel || '').trim();

      if (!broadcasterId && targetChannel) {
        const cleanLogin = targetChannel
          .replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '')
          .split(/[/?#]/)[0]
          .trim()
          .toLowerCase();
        if (cleanLogin) {
          targetLogin = cleanLogin;
          const uRes = await fetch(
            `https://api.twitch.tv/helix/users?login=${encodeURIComponent(cleanLogin)}`,
            {
              headers: {
                Authorization: `Bearer ${session.accessToken}`,
                'Client-Id': clientId,
              },
            }
          );
          if (uRes.ok) {
            const { data: uData } = await readJsonSafe(uRes);
            if (uData?.data?.[0]?.id) {
              broadcasterId = String(uData.data[0].id);
            }
          }
        }
      }

      if (!broadcasterId) {
        broadcasterId = session.userId;
      }

      const clipRes = await fetch(
        `https://api.twitch.tv/helix/clips?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            'Client-Id': clientId,
          },
        }
      );
      const { data: clipData, rawText: clipRaw, isHtml: clipIsHtml } = await readJsonSafe(clipRes);
      if (!clipRes.ok) {
        const msg = String(clipData?.message || '');
        if (clipRes.status === 404 || msg.toLowerCase().includes('offline')) {
          return res.status(400).json({
            error: `Twitch channel @${targetLogin} is offline. Twitch's API cannot upload MP4 files directly—it only clips an actively live Twitch stream. Your MP4 clip is still ready for YouTube & .MP4 download.`,
          });
        }
        return res.status(clipRes.status).json({
          error:
            msg ||
            (clipIsHtml
              ? `Twitch Helix API returned HTTP ${clipRes.status}. Please retry.`
              : clipRaw.slice(0, 200) ||
                'Twitch clip creation requires the target Twitch broadcaster channel to be actively streaming.'),
        });
      }

      const created = clipData?.data?.[0];
      if (!created) {
        throw new Error('Twitch returned no clip record.');
      }

      const result = {
        platform: 'twitch',
        clipId: created.id,
        url: created.edit_url || `https://clips.twitch.tv/${created.id}`,
      };
      broadcastWs('upload:completed', {
        platform: 'twitch',
        title: req.body?.title || 'Twitch Live Clip',
        url: result.url,
      });

      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Twitch clip publish failed.' });
    }
  });

  // =========================================================================
  // 4. Live Stream Monitor: Rolling Browser Chunk + Server HLS ffmpeg Recorder
  // =========================================================================

  app.post(
    '/api/live/process-chunk',
    upload.single('audio'),
    async (req: Request, res: Response) => {
      try {
        const file = req.file;
        if (!file) {
          return res.status(400).json({ error: 'No live chunk audio provided.' });
        }

        const chunkIndex = Number(req.body.chunkIndex) || 1;
        const durationSec = Math.max(8, Number(req.body.durationSec) || 30);
        const minViralityScore = Number(req.body.minViralityScore) || 70;
        const topicKeywords = req.body.topicKeywords ? String(req.body.topicKeywords) : undefined;
        const streamTitle = req.body.streamTitle ? String(req.body.streamTitle) : 'Live Stream';
        const gameName = req.body.gameName ? String(req.body.gameName).trim() : undefined;
        const streamerName = req.body.streamerName ? String(req.body.streamerName).trim() : undefined;
        const rawLang = String(req.body.captionLanguage || 'auto');
        const captionLanguage = ['auto', 'hinglish', 'hindi', 'english'].includes(rawLang)
          ? (rawLang as 'auto' | 'hinglish' | 'hindi' | 'english')
          : 'auto';
        const mode = String(req.body.mode || 'deep') === 'fast' ? 'fast' : 'deep';

        broadcastWs('chunk:transcribing', { chunkIndex, streamTitle });

        const cleanMime = (file.mimetype || 'audio/wav').split(';')[0].trim() || 'audio/wav';
        const asr = await transcribeAudioWithTimestamps(file.buffer, cleanMime, durationSec, {
          captionLanguage,
          mode,
        });

        const wordCount = (asr.plainTranscript || '').split(/\s+/).filter(Boolean).length;
        const hasStrongEnergySpike = asr.energySpikes.some((sp) => sp.boostDb >= 5.2);
        if (!asr.plainTranscript || (wordCount < 10 && !hasStrongEnergySpike)) {
          broadcastWs('chunk:skipped', {
            chunkIndex,
            reason: 'Low-activity / quiet segment skipped (no strong viral hook).',
          });
          return res.json({
            skipped: true,
            reason: 'Low-activity / quiet segment skipped (no strong viral hook).',
            transcript: asr.plainTranscript || '',
          });
        }

        const analysis = await analyzeTranscriptWithGemini({
          transcript: asr.timestampedTranscript,
          durationSec: asr.durationSec,
          lengthPreference: asr.durationSec >= 75 ? 'auto' : 'short',
          topicFocus: topicKeywords,
          sourceTitle: `${streamTitle} (Window #${chunkIndex})`,
          gameName,
          streamerName,
          maxClips: asr.durationSec >= 65 ? 2 : 1,
          mode,
          audioBuffer: file.buffer,
          audioMimeType: cleanMime,
          timedUtterances: asr.utterances,
          audioEnergySummary: asr.audioEnergySummary,
          energySpikes: asr.energySpikes,
          thinkingLevel: mode === 'fast' ? 'low' : 'medium',
        });

        const rawClips = Array.isArray(analysis.clips) ? analysis.clips : [];
        if (rawClips.length === 0) {
          broadcastWs('chunk:skipped', {
            chunkIndex,
            reason: 'No standalone highlight detected in this rolling window.',
          });
          return res.json({
            skipped: true,
            reason: 'No standalone highlight detected.',
            transcript: asr.plainTranscript,
          });
        }

        // Keep either a linked Part 1 + Part 2 pair (both parts!) OR the single highest-scoring complete clip
        const twoPartPair = rawClips.filter((c: any) => c.totalParts === 2);
        const selectedClips =
          twoPartPair.length >= 2
            ? twoPartPair
                .slice(0, 2)
                .sort((a: any, b: any) => (a.partNumber || 1) - (b.partNumber || 1))
            : [rawClips[0]];

        const topClip = selectedClips[0];
        const topScore = Math.max(...selectedClips.map((c: any) => c.virality?.overall || 0));
        const meetsThreshold = topScore >= minViralityScore;
        broadcastWs('clip:detected', {
          chunkIndex,
          title: topClip.title,
          viralityScore: topScore,
          partCount: selectedClips.length,
          meetsThreshold,
        });

        return res.json({
          skipped: false,
          meetsThreshold,
          transcript: asr.plainTranscript,
          clip: topClip,
          clips: selectedClips,
        });
      } catch (err: any) {
        console.error('Live chunk process error:', err);
        const q = parseQuotaError(err);
        const message = extractReadableError(err, 'Failed to process live stream chunk.');
        const status = q.isQuota ? 429 : isTransientError(err) ? 503 : 500;
        // Return structured quota info so the browser respects per-minute retryDelay instead of spamming
        return res.status(status).json({
          error: message,
          retryable: !q.isDaily && (status === 429 || status === 503),
          retryAfterSec: q.isPerMinute ? Math.min(62, Math.max(10, q.retryAfterSec)) : undefined,
        });
      }
    }
  );

  app.post('/api/live/start-hls', async (req: Request, res: Response) => {
    try {
      const streamUrl = String(req.body?.streamUrl || '').trim();
      const chunkDurationSec = Math.min(120, Math.max(15, Number(req.body?.chunkDurationSec) || 120));
      const minViralityScore = Number(req.body?.minViralityScore) || 72;
      const topicKeywords = req.body?.topicKeywords ? String(req.body.topicKeywords) : undefined;
      const gameName = req.body?.gameName ? String(req.body.gameName).trim() : undefined;
      const streamerName = req.body?.streamerName ? String(req.body.streamerName).trim() : undefined;
      const streamTitle = req.body?.streamTitle ? String(req.body.streamTitle).trim() : undefined;
      const rawLang = String(req.body?.captionLanguage || 'auto');
      const captionLanguage = ['auto', 'hinglish', 'hindi', 'english'].includes(rawLang)
        ? (rawLang as 'auto' | 'hinglish' | 'hindi' | 'english')
        : 'auto';
      const mode = String(req.body?.mode || 'deep') === 'fast' ? 'fast' : 'deep';

      if (!streamUrl) {
        return res.status(400).json({ error: 'Provide an HLS (.m3u8) or media stream URL.' });
      }

      await stopActiveHlsMonitor();

      const monitorId = `hls-${Date.now()}`;
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-hls-'));
      const outPattern = path.join(tempDir, 'chunk_%04d.mp4');

      const ffmpegProc = spawn('ffmpeg', [
        '-y',
        '-i',
        streamUrl,
        '-f',
        'segment',
        '-segment_time',
        String(chunkDurationSec),
        '-reset_timestamps',
        '1',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-c:a',
        'aac',
        outPattern,
      ]);

      let stderrTail = '';
      let lastStreamActivityAt = Date.now();
      let stoppedByStall = false;
      ffmpegProc.stderr?.on('data', (d) => {
        const text = d.toString();
        stderrTail = (stderrTail + text).slice(-600);
        if (text.includes('frame=') || text.includes('time=') || text.includes('Opening ')) {
          lastStreamActivityAt = Date.now();
        }
      });

      const monitor: ActiveHlsMonitor = {
        id: monitorId,
        streamUrl,
        chunkDurationSec,
        minViralityScore,
        topicKeywords,
        gameName,
        streamerName,
        streamTitle,
        tempDir,
        ffmpegProc,
        processedFiles: new Set(),
        chunkFiles: new Map(),
      };
      activeHlsMonitor = monitor;

      // Auto-stop if an HLS live stream goes offline or stalls without sending #EXT-X-ENDLIST
      monitor.stallWatchdog = setInterval(() => {
        if (!activeHlsMonitor || activeHlsMonitor.id !== monitorId) {
          if (monitor.stallWatchdog) clearInterval(monitor.stallWatchdog);
          return;
        }
        if (Date.now() - lastStreamActivityAt >= 25_000) {
          stoppedByStall = true;
          if (monitor.stallWatchdog) clearInterval(monitor.stallWatchdog);
          try {
            ffmpegProc.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      }, 5000);

      const processCompletedChunk = async (fileName: string, allowAfterStop = false) => {
        if (!allowAfterStop && (!activeHlsMonitor || activeHlsMonitor.id !== monitorId)) return;
        if (monitor.processedFiles.has(fileName)) return;
        monitor.processedFiles.add(fileName);

        const mp4Path = path.join(tempDir, fileName);
        if (!fs.existsSync(mp4Path)) return;
        const wavPath = mp4Path.replace(/\.mp4$/, '.wav');

        const chunkId = `${monitorId}-${fileName.replace('.mp4', '')}`;
        liveChunkFiles.set(chunkId, mp4Path);

        try {
          await runFfmpeg([
            '-y',
            '-i',
            mp4Path,
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-f',
            'wav',
            wavPath,
          ]);
          const wavBuf = fs.readFileSync(wavPath);
          const asr = await transcribeAudioWithTimestamps(wavBuf, 'audio/wav', chunkDurationSec, {
            captionLanguage,
            mode,
          });
          if (!asr.plainTranscript || asr.plainTranscript.split(/\s+/).length < 5) {
            broadcastWs('chunk:skipped', {
              chunkIndex: monitor.processedFiles.size,
              reason: 'Silent HLS segment skipped.',
            });
            return;
          }
          const analysis = await analyzeTranscriptWithGemini({
            transcript: asr.timestampedTranscript,
            durationSec: asr.durationSec,
            lengthPreference: asr.durationSec >= 75 ? 'auto' : 'short',
            topicFocus: topicKeywords,
            sourceTitle: `${streamTitle || 'HLS Stream'} #${monitor.processedFiles.size}`,
            gameName,
            streamerName,
            maxClips: asr.durationSec >= 65 ? 2 : 1,
            mode,
            audioBuffer: wavBuf,
            audioMimeType: 'audio/wav',
            timedUtterances: asr.utterances,
            audioEnergySummary: asr.audioEnergySummary,
            energySpikes: asr.energySpikes,
            thinkingLevel: mode === 'fast' ? 'low' : 'medium',
          });
          const rawClips = Array.isArray(analysis.clips) ? analysis.clips : [];
          const twoPartPair = rawClips.filter((c: any) => c.totalParts === 2);
          const selectedClips =
            twoPartPair.length >= 2
              ? twoPartPair
                  .slice(0, 2)
                  .sort((a: any, b: any) => (a.partNumber || 1) - (b.partNumber || 1))
              : rawClips.slice(0, 1);

          if (selectedClips.length > 0) {
            const topScore = Math.max(...selectedClips.map((c: any) => c.virality?.overall || 0));
            const meetsThreshold = topScore >= minViralityScore;
            for (const clip of selectedClips) {
              broadcastWs('hls:clip-ready', {
                chunkId,
                chunkIndex: monitor.processedFiles.size,
                videoUrl: `/api/live/chunk/${chunkId}`,
                clip,
                meetsThreshold,
              });
            }
          }
        } catch (err: any) {
          broadcastWs('monitor:error', {
            message: extractReadableError(err, 'Failed analyzing HLS stream segment.'),
          });
        }
      };

      // When ffmpeg creates chunk_0001.mp4, chunk_0000.mp4 is finalized and safe to process
      let previousFile: string | null = null;
      monitor.watcher = fs.watch(tempDir, (_eventType, filename) => {
        if (!filename || !filename.endsWith('.mp4')) return;
        lastStreamActivityAt = Date.now();
        if (previousFile && previousFile !== filename) {
          const finished = previousFile;
          previousFile = filename;
          void processCompletedChunk(finished);
        } else if (!previousFile) {
          previousFile = filename;
        }
      });

      ffmpegProc.on('close', (code) => {
        if (monitor.stallWatchdog) {
          clearInterval(monitor.stallWatchdog);
        }
        try {
          monitor.watcher?.close();
        } catch {
          // ignore
        }
        if (previousFile) {
          void processCompletedChunk(previousFile, true);
        }
        if (activeHlsMonitor?.id === monitorId) {
          activeHlsMonitor = null;
          broadcastWs('monitor:stopped', {
            monitorId,
            reason: stoppedByStall
              ? 'Stream ended (no new frames received). Auto-recording stopped.'
              : code === 0
              ? 'Stream/video ended. Auto-recording stopped.'
              : `Stream capture stopped (${stderrTail.slice(-160)})`,
          });
        }
      });

      broadcastWs('monitor:started', { monitorId, streamUrl });
      return res.json({ monitorId, streamUrl, chunkDurationSec });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to start HLS stream monitor.' });
    }
  });

  app.post('/api/live/stop-hls', async (_req: Request, res: Response) => {
    await stopActiveHlsMonitor();
    res.json({ ok: true });
  });

  app.get('/api/live/chunk/:chunkId', (req: Request, res: Response) => {
    const filePath = liveChunkFiles.get(String(req.params.chunkId));
    if (!filePath || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Live chunk not found.' });
    }
    return res.sendFile(filePath);
  });

  // Always return JSON for unknown /api/* routes instead of falling through to SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    return res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global Express JSON error middleware (catches multer file limits, bad JSON, etc.)
  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const isMulter = err?.name === 'MulterError';
    const status = isMulter
      ? err.code === 'LIMIT_FILE_SIZE'
        ? 413
        : 400
      : Number(err?.status || err?.statusCode || 500);
    const message =
      isMulter && err.code === 'LIMIT_FILE_SIZE'
        ? 'Uploaded media exceeds the 120 MB server limit. Keep live clip windows to 20s–120s.'
        : extractReadableError(err, 'Unexpected server error.');
    if (req.path.startsWith('/api')) {
      return res.status(status).json({ error: message });
    }
    return res.status(status).send(message);
  });

  // =========================================================================
  // 5. Vite Middleware (Dev) or Static Dist (Prod)
  // =========================================================================

  if (!isProduction) {
    // Start initializing Vite in parallel so HTTP port 3000 opens immediately
    // and never hits container startup / health-check timeouts on cold boot.
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          watch: process.env.DISABLE_HMR === 'true' ? null : undefined,
        },
        appType: 'spa',
      })
    );
    vitePromise.catch((err) => {
      console.error('Vite middleware initialization error:', err);
    });
    app.use((req: Request, res: Response, next: NextFunction) => {
      vitePromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch((err) => next(err));
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.requestTimeout = 300_000;
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 70_000;

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`FrameCut server listening on http://0.0.0.0:${PORT}`);
  });
}

process.on('uncaughtException', (err) => {
  console.error('Uncaught server exception (kept alive):', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (kept alive):', reason);
});

startServer().catch((err) => {
  console.error('Failed to start FrameCut server:', err);
  process.exit(1);
});
