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
  tempDir: string;
  ffmpegProc: ChildProcess;
  watcher?: fs.FSWatcher;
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

function isTransientError(err: any): boolean {
  const msg = String(err?.message || '');
  const status = Number(err?.status || err?.code || 0);
  return (
    status === 429 ||
    status === 503 ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('429')
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      if (!isTransientError(err) || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 600 * attempt));
    }
  }
  throw lastError;
}

function extractReadableError(err: any, fallback: string): string {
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
            youtubeTitle: { type: Type.STRING },
            tiktokCaption: { type: Type.STRING },
            linkedinPost: { type: Type.STRING },
            hashtags: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            segments: {
              type: Type.ARRAY,
              description: 'Timed caption phrases covering the entire clip from startSec to endSec.',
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
            'hashtags',
            'segments',
          ],
        },
      },
    },
    required: ['projectTitle', 'speakerCount', 'clips'],
  };
}

function hydrateWordTimings(rawData: any, durationSec: number) {
  const clips = Array.isArray(rawData?.clips) ? rawData.clips : [];
  return {
    projectTitle: rawData?.projectTitle || 'Untitled Video Project',
    speakerCount: Math.max(1, Number(rawData?.speakerCount) || 1),
    clips: clips.map((clip: any, idx: number) => {
      const startSec = Math.max(0, Number(clip.startSec) || 0);
      const rawEnd = Number(clip.endSec) || startSec + Math.min(30, durationSec);
      const endSec = Math.min(Math.max(startSec + 4, rawEnd), Math.max(durationSec, rawEnd));

      const rawSegments = Array.isArray(clip.segments) ? clip.segments : [];
      const segments = rawSegments.map((seg: any, segIdx: number) => {
        const sStart = Math.max(startSec, Number(seg.startSec) || startSec);
        const sEnd = Math.max(sStart + 0.4, Number(seg.endSec) || sStart + 2.5);
        const text = String(seg.text || '').trim();
        const tokens = text.split(/\s+/).filter(Boolean);
        const totalChars = tokens.reduce((acc, w) => acc + w.length, 0) || 1;
        const emphasisTarget = String(seg.emphasisWord || '').toLowerCase().replace(/[^a-z0-9]/g, '');

        let cursor = sStart;
        const span = sEnd - sStart;
        const words = tokens.map((word) => {
          const weight = Math.max(1, word.length) / totalChars;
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

        return {
          id: `seg-${idx + 1}-${segIdx + 1}`,
          speaker: seg.speaker || 'Speaker',
          startSec: Number(sStart.toFixed(2)),
          endSec: Number(sEnd.toFixed(2)),
          text,
          words,
        };
      });

      const layout =
        clip.recommendedLayout === 'fit-blur' || clip.recommendedLayout === 'split'
          ? clip.recommendedLayout
          : 'fill';

      const rawTitle = String(clip.youtubeTitle || clip.title || '')
        .replace(/\s*#shorts\b/gi, '')
        .trim();

      return {
        id: `clip-${Date.now()}-${idx + 1}`,
        index: idx + 1,
        title: String(clip.title || `Clip ${idx + 1}`),
        hookLine: String(clip.hookLine || ''),
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        virality: {
          overall: Math.min(99, Math.max(40, Math.round(Number(clip.viralityOverall) || 65))),
          hook: Math.min(99, Math.max(40, Math.round(Number(clip.hookScore) || 65))),
          flow: Math.min(99, Math.max(40, Math.round(Number(clip.flowScore) || 65))),
          engagement: Math.min(99, Math.max(40, Math.round(Number(clip.engagementScore) || 65))),
          trend: Math.min(99, Math.max(40, Math.round(Number(clip.trendScore) || 65))),
          rationale: String(clip.rationale || ''),
        },
        reframeFocusX: Math.min(100, Math.max(0, Math.round(Number(clip.reframeFocusX) ?? 50))),
        recommendedLayout: layout,
        segments,
        social: {
          youtubeTitle: rawTitle || String(clip.title || `Clip ${idx + 1}`),
          tiktokCaption: String(clip.tiktokCaption || ''),
          linkedinPost: String(clip.linkedinPost || ''),
          hashtags: Array.isArray(clip.hashtags)
            ? clip.hashtags.map((h: any) => String(h).replace(/^#/, ''))
            : ['shorts', 'livestream', 'clips'],
        },
        starred: idx === 0,
      };
    }),
  };
}

function buildClipAnalysisPrompt(params: {
  transcript: string;
  durationSec: number;
  lengthPreference: string;
  topicFocus?: string;
  sourceTitle?: string;
  maxClips?: number;
  hasAudioAttachment?: boolean;
}) {
  const lengthGuide =
    params.lengthPreference === 'short'
      ? '12 to 30 seconds per clip'
      : params.lengthPreference === 'medium'
      ? '28 to 55 seconds per clip'
      : params.lengthPreference === 'long'
      ? '55 to 90 seconds per clip'
      : '15 to 55 seconds per clip (matched to natural setup -> peak -> payoff boundaries)';

  return [
    `You are an elite viral short-form producer (OpusClip / MrBeast Shorts / top Twitch & YouTube Shorts editor).`,
    `Analyze the ${params.hasAudioAttachment ? 'attached audio track AND ' : ''}transcript to extract ${
      params.maxClips === 1 ? 'the single highest-potential' : '2 to 4'
    } standalone viral clips.`,
    params.sourceTitle ? `Source Title: ${params.sourceTitle}` : '',
    `Exact Segment Duration: ${params.durationSec.toFixed(1)} seconds. Keep startSec and endSec strictly within [0, ${params.durationSec.toFixed(1)}].`,
    `Target Clip Length: ${lengthGuide}.`,
    params.topicFocus ? `Prioritize topics/keywords: ${params.topicFocus}` : '',
    `\nVIRAL SELECTION & SCORING RULES (BE STRICT & HONEST):`,
    `- Hunt for genuine emotional spikes: shock, clutch plays, hilarious fails, sudden plot twists, heated debates, unforgettable punchlines, or bold high-stakes confessions.`,
    `- Use vocal energy, laughter, volume surges, surprise gasps, and comedic pauses when audio is attached to pinpoint the exact startSec (cut out dead air before the hook!) and endSec (include the full reaction/payoff).`,
    `- Strict Virality Scoring Rubric (NEVER inflate boring filler):`,
    `  * 90-99: Explosive standalone moment with an instant 2-second scroll-stopping hook, clear stakes, and huge replay/share value.`,
    `  * 75-89: Strong interesting moment with genuine tension, humor, or takeaway.`,
    `  * 40-72: Routine gameplay chatter, incomplete context, low energy, or weak hook. Score routine windows honestly below 70 so auto-upload only ships bangers.`,
    `- Titles & Social Copy: Write specific, curiosity-gap titles grounded in what actually happened (avoid generic clichés like "Epic Gaming Moment"). Do NOT include "#Shorts" inside youtubeTitle.`,
    `- Captions: Break spoken dialogue inside [startSec, endSec] into punchy 2-6 word caption chunks with accurate contiguous startSec/endSec timestamps and pick the single strongest emphasisWord per segment.`,
    `\nTRANSCRIPT:\n${params.transcript}`,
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
  maxClips?: number;
  audioBuffer?: Buffer;
  audioMimeType?: string;
  thinkingLevel?: 'low' | 'medium';
}) {
  const ai = getAiClient();
  const hasAudioAttachment = Boolean(params.audioBuffer && params.audioBuffer.length > 0 && params.audioBuffer.length <= 18 * 1024 * 1024);
  const prompt = buildClipAnalysisPrompt({ ...params, hasAudioAttachment });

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

  const callModel = (model: string, thinkingLevel: ThinkingLevel) =>
    Promise.race([
      ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction:
            'You are a world-class viral short-form video editor and content strategist. Always produce strictly valid JSON matching the schema, with tight non-overlapping timestamps inside the segment duration and honest virality calibration.',
          responseMimeType: 'application/json',
          responseSchema: getClipAnalysisSchema(),
          thinkingConfig: { thinkingLevel },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Gemini analysis timed out (503)')), 45000)
      ),
    ]);

  const targetThinking =
    params.thinkingLevel === 'low' ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM;

  let response;
  try {
    response = await callModel('gemini-4-hydrogen', targetThinking);
  } catch (err: any) {
    if (isTransientError(err) || String(err?.message || '').includes('timed out')) {
      response = await withRetry(() =>
        callModel('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL)
      );
    } else {
      throw err;
    }
  }

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText);
  return hydrateWordTimings(parsed, params.durationSec);
}

async function transcribeAudioBuffer(buffer: Buffer, mimeType: string): Promise<string> {
  const ai = getAiClient();
  const base64Data = buffer.toString('base64');

  let transcript = '';
  try {
    const transcribeResponse = await withRetry(() =>
      ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64Data,
              },
            },
            {
              text: 'Transcribe this audio.',
            },
          ],
        },
      })
    );

    transcript = (transcribeResponse.text ?? '').trim();
    if (!transcript) {
      const partsText = (transcribeResponse.candidates?.[0]?.content?.parts || [])
        .map((p: any) => p?.text || '')
        .join(' ')
        .trim();
      transcript = partsText;
    }
  } catch (err) {
    console.warn('gemini-3.5-transcribe failed, falling back to gemini-3.1-flash-lite:', extractReadableError(err, 'error'));
  }

  if (!transcript) {
    const fallbackRes = await withRetry(() =>
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64Data,
              },
            },
            {
              text: 'Transcribe all spoken words verbatim. If there is only silence or background noise with no speech, return an empty string.',
            },
          ],
        },
        config: { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
      })
    );
    transcript = (fallbackRes.text ?? '').trim();
  }
  return transcript;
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

async function probeMediaStreams(filePath: string): Promise<{
  durationSec: number;
  hasAudio: boolean;
  hasVideo: boolean;
}> {
  return new Promise((resolve) => {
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

function buildAssSubtitles(params: {
  segments: any[];
  clipStartSec: number;
  width: number;
  height: number;
  captionTheme: any;
}): string {
  const { segments, clipStartSec, width, height, captionTheme } = params;
  const theme = captionTheme || {};
  const styleId = theme.styleId || 'bold-pop';
  const uppercase = theme.uppercase !== false;
  const fontScale = Math.min(1.4, Math.max(0.8, Number(theme.fontScale) || 1));
  const accentAss = hexToAssColor(theme.accentColor || '#B8FF3B');
  const fontSize = Math.round((width < 800 ? 48 : 52) * fontScale);

  let alignment = 2; // bottom center
  let marginV = Math.round(height * 0.16);
  if (theme.position === 'top') {
    alignment = 8;
    marginV = Math.round(height * 0.14);
  } else if (theme.position === 'middle') {
    alignment = 5;
    marginV = 0;
  }

  const borderStyle = styleId === 'broadcast-box' ? 3 : 1;
  const outline = styleId === 'minimal-editorial' ? 2 : 4;
  const backColour = styleId === 'broadcast-box' ? '&H99090A0D' : '&H80000000';
  const primaryColour = styleId === 'karaoke' ? accentAss : '&H00FFFFFF';
  const secondaryColour = styleId === 'karaoke' ? '&H00FFFFFF' : accentAss;

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,${fontSize},${primaryColour},${secondaryColour},&H00000000,${backColour},-1,0,0,0,100,100,0,0,${borderStyle},${outline},2,${alignment},44,44,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines: string[] = [];
  for (const seg of segments || []) {
    const startRel = Math.max(0, Number(seg.startSec) - clipStartSec);
    const endRel = Math.max(startRel + 0.35, Number(seg.endSec) - clipStartSec);
    const words = Array.isArray(seg.words) && seg.words.length > 0 ? seg.words : null;

    let textOut = '';
    if (words && styleId === 'karaoke') {
      textOut = words
        .map((w: any) => {
          const wDurCs = Math.max(5, Math.round((Number(w.endSec) - Number(w.startSec)) * 100));
          const label = (uppercase ? String(w.text || '').toUpperCase() : String(w.text || ''))
            .replace(/[{}]/g, '');
          return `{\\kf${wDurCs}}${label}`;
        })
        .join(' ');
    } else if (words && styleId === 'bold-pop') {
      textOut = words
        .map((w: any) => {
          const rawLabel = (uppercase ? String(w.text || '').toUpperCase() : String(w.text || ''))
            .replace(/[{}]/g, '');
          return w.emphasis ? `{\\c${accentAss}}${rawLabel}{\\c&H00FFFFFF&}` : rawLabel;
        })
        .join(' ');
    } else {
      const rawText = String(seg.text || '').trim().replace(/[{}]/g, '');
      textOut = uppercase ? rawText.toUpperCase() : rawText;
    }

    if (textOut.trim()) {
      lines.push(
        `Dialogue: 0,${formatAssTime(startRel)},${formatAssTime(endRel)},Default,,0,0,0,,${textOut}`
      );
    }
  }

  return header + lines.join('\n') + '\n';
}

async function stopActiveHlsMonitor() {
  if (!activeHlsMonitor) return;
  const mon = activeHlsMonitor;
  activeHlsMonitor = null;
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
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY),
      hasTwitchOAuth: Boolean(
        process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET
      ),
      activeHlsMonitor: activeHlsMonitor
        ? { id: activeHlsMonitor.id, streamUrl: activeHlsMonitor.streamUrl }
        : null,
    });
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

      const transcript = await transcribeAudioBuffer(
        file.buffer,
        file.mimetype || 'audio/wav'
      );
      if (!transcript) {
        return res.status(422).json({
          error:
            'No spoken dialogue could be transcribed from this media file. Please verify the file has an audible speech track.',
        });
      }

      const analysis = await analyzeTranscriptWithGemini({
        transcript,
        durationSec,
        lengthPreference,
        topicFocus,
        sourceTitle,
        audioBuffer: file.buffer,
        audioMimeType: file.mimetype || 'audio/wav',
      });

      return res.json({
        transcript,
        durationSec,
        ...analysis,
      });
    } catch (err: any) {
      console.error('Transcription error:', err);
      return res.status(500).json({
        error: extractReadableError(err, 'Failed to transcribe and analyze uploaded media.'),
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

      const analysis = await analyzeTranscriptWithGemini({
        transcript,
        durationSec,
        lengthPreference,
        topicFocus,
        sourceTitle,
      });

      return res.json({
        transcript,
        durationSec,
        ...analysis,
      });
    } catch (err: any) {
      console.error('Analyze transcript error:', err);
      return res.status(500).json({
        error: extractReadableError(err, 'Failed to analyze transcript.'),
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
      return res.json({
        title: data.title || 'Imported Video',
        author: data.author_name || 'Creator',
        thumbnailUrl: data.thumbnail_url || '',
        provider: data.provider_name || 'Video',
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
        response = await callRewrite('gemini-4-hydrogen', ThinkingLevel.LOW);
      } catch (err: any) {
        if (isTransientError(err)) {
          response = await withRetry(() =>
            callRewrite('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL)
          );
        } else {
          throw err;
        }
      }

      const parsed = JSON.parse((response.text ?? '{}').trim());
      return res.json(parsed);
    } catch (err: any) {
      console.error('Rewrite hook error:', err);
      return res.status(500).json({
        error: extractReadableError(err, 'Failed to rewrite hook.'),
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
        return res.json({
          platform: 'youtube',
          isLive: true,
          title: ownActiveBroadcast.snippet?.title || 'Active YouTube Live Stream',
          channelName: 'Linked Channel',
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
      try {
        const oembed = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`
        );
        if (oembed.ok) {
          const od: any = await oembed.json();
          thumbnailUrl = od.thumbnail_url || '';
        }
      } catch {
        // ignore
      }

      return res.json({
        platform: 'youtube',
        isLive,
        title: rawTitle,
        watchUrl,
        thumbnailUrl,
        ownActiveBroadcast: Boolean(ownActiveBroadcast),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to check YouTube live status.' });
    }
  });

  app.post(
    '/api/render-clip-mp4',
    upload.single('video'),
    async (req: Request, res: Response) => {
      let tempDir = '';
      try {
        const file = req.file;
        if (!file || file.buffer.length < 256) {
          return res.status(400).json({ error: 'No source video provided for rendering.' });
        }

        const aspectRatio = String(req.body.aspectRatio || '9:16');
        const reframeMode = String(req.body.reframeMode || 'fill');
        const reframeFocusX = Math.min(100, Math.max(0, Number(req.body.reframeFocusX ?? 50)));
        const reqStartSec = Math.max(0, Number(req.body.startSec) || 0);
        const reqEndSec = Math.max(reqStartSec + 1.5, Number(req.body.endSec) || reqStartSec + 15);

        let segments: any[] = [];
        let captionTheme: any = {};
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

        const dims =
          aspectRatio === '9:16'
            ? { width: 720, height: 1280 }
            : aspectRatio === '1:1'
            ? { width: 1080, height: 1080 }
            : { width: 1280, height: 720 };

        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-render-'));
        const ext = (file.mimetype || '').includes('mp4') ? 'mp4' : 'webm';
        const inPath = path.join(tempDir, `input.${ext}`);
        const outPath = path.join(tempDir, 'rendered.mp4');
        const assPath = path.join(tempDir, 'captions.ass');
        fs.writeFileSync(inPath, file.buffer);

        const probe = await probeMediaStreams(inPath);
        let safeStart = reqStartSec;
        let clipDur = Math.max(1.5, reqEndSec - reqStartSec);

        if (probe.durationSec > 0) {
          safeStart = Math.max(0, Math.min(reqStartSec, Math.max(0, probe.durationSec - 2)));
          const safeEnd = Math.max(safeStart + 1.5, Math.min(reqEndSec, probe.durationSec));
          clipDur = Math.max(1.5, safeEnd - safeStart);
        }

        const hasSubs = Array.isArray(segments) && segments.length > 0;
        if (hasSubs) {
          const assContent = buildAssSubtitles({
            segments,
            clipStartSec: safeStart,
            width: dims.width,
            height: dims.height,
            captionTheme,
          });
          fs.writeFileSync(assPath, assContent, 'utf-8');
        }

        const W = dims.width;
        const H = dims.height;
        const focusRatio = (reframeFocusX / 100).toFixed(3);
        const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');

        let videoFilter = '';
        if (reframeMode === 'fit-blur') {
          videoFilter = `[0:v]split=2[bg][fg];[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:5,eq=brightness=-0.12[bgb];[fg]scale=${W}:${H}:force_original_aspect_ratio=decrease[fgf];[bgb][fgf]overlay=(W-w)/2:(H-h)/2${
            hasSubs ? `,ass='${escapedAss}'` : ''
          }[vout]`;
        } else if (reframeMode === 'split' && aspectRatio === '9:16') {
          const halfH = Math.floor(H / 2);
          videoFilter = `[0:v]split=2[left][right];[left]crop=iw*0.55:ih:0:0,scale=${W}:${halfH}:force_original_aspect_ratio=increase,crop=${W}:${halfH}[top];[right]crop=iw*0.55:ih:iw*0.45:0,scale=${W}:${halfH}:force_original_aspect_ratio=increase,crop=${W}:${halfH}[bot];[top][bot]vstack=inputs=2${
            hasSubs ? `,ass='${escapedAss}'` : ''
          }[vout]`;
        } else {
          videoFilter = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(iw-${W})*${focusRatio}:(ih-${H})/2${
            hasSubs ? `,ass='${escapedAss}'` : ''
          }[vout]`;
        }

        const ffArgs: string[] = [
          '-y',
          '-fflags',
          '+genpts',
          '-ss',
          safeStart.toFixed(3),
          '-t',
          clipDur.toFixed(3),
          '-i',
          inPath,
        ];

        if (!probe.hasAudio) {
          ffArgs.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
        }

        ffArgs.push(
          '-filter_complex',
          videoFilter,
          '-map',
          '[vout]',
          '-map',
          probe.hasAudio ? '0:a:0' : '1:a:0',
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
        const mp4Buf = fs.readFileSync(outPath);
        if (mp4Buf.length < 1024) {
          throw new Error('Rendered MP4 output was empty.');
        }

        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('X-Clip-Duration', clipDur.toFixed(2));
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
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-mp4-'));
        const ext = (file.mimetype || '').includes('mp4') ? 'mp4' : 'webm';
        const inPath = path.join(tempDir, `input.${ext}`);
        const outPath = path.join(tempDir, 'output.mp4');
        fs.writeFileSync(inPath, file.buffer);

        const probe = await probeMediaStreams(inPath);
        const ffArgs: string[] = ['-y', '-fflags', '+genpts', '-i', inPath];
        if (!probe.hasAudio) {
          ffArgs.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
        }
        ffArgs.push(
          '-map',
          '0:v:0',
          '-map',
          probe.hasAudio ? '0:a:0' : '1:a:0',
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
        const mp4Buf = fs.readFileSync(outPath);
        res.setHeader('Content-Type', 'video/mp4');
        return res.send(mp4Buf);
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'MP4 transcode failed.' });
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
      const login = raw
        .replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '')
        .split(/[/?#]/)[0]
        .trim()
        .toLowerCase();

      if (!login) {
        return res.status(400).json({ error: 'Provide a Twitch channel URL or username.' });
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
            gameName: st?.game_name || '',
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
      return res.json({
        platform: 'twitch',
        login,
        isLive,
        title: `${login} — Twitch Stream`,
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

        broadcastWs('chunk:transcribing', { chunkIndex, streamTitle });

        const transcript = await transcribeAudioBuffer(
          file.buffer,
          file.mimetype || 'audio/wav'
        );

        if (!transcript || transcript.split(/\s+/).filter(Boolean).length < 5) {
          broadcastWs('chunk:skipped', {
            chunkIndex,
            reason: 'Insufficient spoken dialogue in this rolling window.',
          });
          return res.json({
            skipped: true,
            reason: 'Insufficient spoken dialogue in this rolling window.',
            transcript: transcript || '',
          });
        }

        const analysis = await analyzeTranscriptWithGemini({
          transcript,
          durationSec,
          lengthPreference: durationSec >= 90 ? 'auto' : 'short',
          topicFocus: topicKeywords,
          sourceTitle: `${streamTitle} (Live Window #${chunkIndex})`,
          maxClips: 1,
          audioBuffer: file.buffer,
          audioMimeType: file.mimetype || 'audio/wav',
          thinkingLevel: 'low',
        });

        const topClip = analysis.clips?.[0];
        if (!topClip) {
          broadcastWs('chunk:skipped', {
            chunkIndex,
            reason: 'No standalone highlight detected in this rolling window.',
          });
          return res.json({
            skipped: true,
            reason: 'No standalone highlight detected.',
            transcript,
          });
        }

        const meetsThreshold = topClip.virality.overall >= minViralityScore;
        broadcastWs('clip:detected', {
          chunkIndex,
          title: topClip.title,
          viralityScore: topClip.virality.overall,
          meetsThreshold,
        });

        return res.json({
          skipped: false,
          meetsThreshold,
          transcript,
          clip: topClip,
        });
      } catch (err: any) {
        console.error('Live chunk process error:', err);
        const message = extractReadableError(err, 'Failed to process live stream chunk.');
        broadcastWs('monitor:error', { message });
        return res.status(500).json({ error: message });
      }
    }
  );

  app.post('/api/live/start-hls', async (req: Request, res: Response) => {
    try {
      const streamUrl = String(req.body?.streamUrl || '').trim();
      const chunkDurationSec = Math.min(120, Math.max(15, Number(req.body?.chunkDurationSec) || 120));
      const minViralityScore = Number(req.body?.minViralityScore) || 72;
      const topicKeywords = req.body?.topicKeywords ? String(req.body.topicKeywords) : undefined;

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
      ffmpegProc.stderr?.on('data', (d) => {
        stderrTail = (stderrTail + d.toString()).slice(-600);
      });

      const monitor: ActiveHlsMonitor = {
        id: monitorId,
        streamUrl,
        chunkDurationSec,
        minViralityScore,
        topicKeywords,
        tempDir,
        ffmpegProc,
        processedFiles: new Set(),
        chunkFiles: new Map(),
      };
      activeHlsMonitor = monitor;

      const processCompletedChunk = async (fileName: string) => {
        if (!activeHlsMonitor || activeHlsMonitor.id !== monitorId) return;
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
          const transcript = await transcribeAudioBuffer(wavBuf, 'audio/wav');
          if (!transcript || transcript.split(/\s+/).length < 5) {
            broadcastWs('chunk:skipped', {
              chunkIndex: monitor.processedFiles.size,
              reason: 'Silent HLS segment skipped.',
            });
            return;
          }
          const analysis = await analyzeTranscriptWithGemini({
            transcript,
            durationSec: chunkDurationSec,
            lengthPreference: chunkDurationSec >= 90 ? 'auto' : 'short',
            topicFocus: topicKeywords,
            sourceTitle: `HLS Live Stream #${monitor.processedFiles.size}`,
            maxClips: 1,
            audioBuffer: wavBuf,
            audioMimeType: 'audio/wav',
            thinkingLevel: 'low',
          });
          const clip = analysis.clips?.[0];
          if (clip) {
            broadcastWs('hls:clip-ready', {
              chunkId,
              chunkIndex: monitor.processedFiles.size,
              videoUrl: `/api/live/chunk/${chunkId}`,
              clip,
              meetsThreshold: clip.virality.overall >= minViralityScore,
            });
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
        if (previousFile && previousFile !== filename) {
          const finished = previousFile;
          previousFile = filename;
          void processCompletedChunk(finished);
        } else if (!previousFile) {
          previousFile = filename;
        }
      });

      ffmpegProc.on('close', (code) => {
        if (previousFile) {
          void processCompletedChunk(previousFile);
        }
        if (activeHlsMonitor?.id === monitorId) {
          activeHlsMonitor = null;
          broadcastWs('monitor:stopped', {
            monitorId,
            reason: code === 0 ? 'Stream ended.' : `Stream capture stopped (${stderrTail.slice(-160)})`,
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
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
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
