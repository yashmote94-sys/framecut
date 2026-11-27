import type {
  AspectRatio,
  CaptionSegment,
  CaptionThemeConfig,
  CropBox,
  FacecamPosition,
  ReframeMode,
  ViralEditPlan,
} from '../types/studio';
import { getFacecamCropBox, getGameplayCropBox } from './facecamLayout';

interface ExportRenderOptions {
  videoUrl?: string;
  coverImageUrl?: string;
  audioBase64?: string;
  startSec: number;
  endSec: number;
  aspectRatio: AspectRatio;
  reframeMode: ReframeMode;
  reframeFocusX: number;
  facecamPosition?: FacecamPosition;
  facecamBox?: CropBox;
  gameplayBox?: CropBox;
  segments: CaptionSegment[];
  captionTheme: CaptionThemeConfig;
  viralEdit?: ViralEditPlan;
  thumbnailCoverBlob?: Blob;
  title: string;
  onProgress: (pct: number) => void;
}

export async function detectBlobMediaFormat(
  blob: Blob | null | undefined
): Promise<'mp4' | 'webm' | 'invalid'> {
  if (!blob || blob.size < 512) return 'invalid';
  try {
    const headLen = Math.min(4096, blob.size);
    const bytes = new Uint8Array(await blob.slice(0, headLen).arrayBuffer());
    if (bytes.length < 12) return 'invalid';

    // Reject HTML/JSON error pages disguised as media
    if (
      bytes[0] === 0x3c /* '<' */ ||
      (bytes[0] === 0x7b /* '{' */ && bytes[1] === 0x22 /* '"' */)
    ) {
      return 'invalid';
    }

    // MP4 / MOV ISO BMFF box header at offset 4 ('ftyp', 'moov', 'mdat', 'free', 'wide')
    const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (box === 'ftyp' || box === 'moov' || box === 'mdat' || box === 'free' || box === 'wide') {
      return 'mp4';
    }

    // WebM / Matroska EBML header (0x1A 0x45 0xDF 0xA3) at start or within first 4 KB
    for (let i = 0; i <= bytes.length - 4; i++) {
      if (
        bytes[i] === 0x1a &&
        bytes[i + 1] === 0x45 &&
        bytes[i + 2] === 0xdf &&
        bytes[i + 3] === 0xa3
      ) {
        return 'webm';
      }
    }

    return 'invalid';
  } catch {
    return 'invalid';
  }
}

function getDimensions(aspectRatio: AspectRatio): { width: number; height: number } {
  if (aspectRatio === '9:16') return { width: 720, height: 1280 };
  if (aspectRatio === '1:1') return { width: 1080, height: 1080 };
  return { width: 1280, height: 720 };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function drawCaptionsOnCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  currentTimeSec: number,
  segments: CaptionSegment[],
  theme: CaptionThemeConfig
) {
  const activeSeg = segments.find(
    (s) => currentTimeSec >= s.startSec && currentTimeSec <= s.endSec
  );
  if (!activeSeg) return;

  const styleBoost = theme.styleId === 'mrbeast' ? 1.12 : theme.styleId === 'clean' ? 0.92 : 1;
  const baseSize = Math.round((width < 800 ? 40 : 44) * theme.fontScale * styleBoost);
  const fontFamily =
    theme.styleId === 'minimal-editorial' || theme.styleId === 'clean'
      ? '"Plus Jakarta Sans", system-ui, sans-serif'
      : '"Outfit", system-ui, sans-serif';
  const weight =
    theme.styleId === 'minimal-editorial' || theme.styleId === 'clean'
      ? '700'
      : theme.styleId === 'mrbeast' || theme.styleId === 'impact'
      ? '900'
      : '800';

  ctx.save();
  ctx.font = `${weight} ${baseSize}px ${fontFamily}`;
  ctx.textBaseline = 'middle';

  const maxLineWidth = width * 0.84;
  const words = activeSeg.words.length
    ? activeSeg.words
    : activeSeg.text.split(/\s+/).map((w) => ({
        text: w,
        startSec: activeSeg.startSec,
        endSec: activeSeg.endSec,
        emphasis: false,
      }));

  // Group into wrapped lines
  type LineWord = { text: string; active: boolean; spoken: boolean; emphasis?: boolean; width: number };
  const lines: LineWord[][] = [];
  let currentLine: LineWord[] = [];
  let currentWidth = 0;
  const spaceW = ctx.measureText(' ').width * 1.1;

  for (const w of words) {
    const label = theme.uppercase ? w.text.toUpperCase() : w.text;
    const wWidth = ctx.measureText(label).width;
    const active = currentTimeSec >= w.startSec && currentTimeSec <= w.endSec;
    const spoken = currentTimeSec > w.endSec;

    if (currentLine.length > 0 && currentWidth + spaceW + wWidth > maxLineWidth) {
      lines.push(currentLine);
      currentLine = [{ text: label, active, spoken, emphasis: w.emphasis, width: wWidth }];
      currentWidth = wWidth;
    } else {
      currentLine.push({ text: label, active, spoken, emphasis: w.emphasis, width: wWidth });
      currentWidth += (currentLine.length > 1 ? spaceW : 0) + wWidth;
    }
  }
  if (currentLine.length > 0) lines.push(currentLine);

  const lineHeight = baseSize * 1.28;
  const totalHeight = lines.length * lineHeight;
  let anchorY = height * 0.76;
  if (theme.position === 'top') anchorY = height * 0.22;
  if (theme.position === 'middle') anchorY = height * 0.52;

  const startY = anchorY - totalHeight / 2 + lineHeight / 2;

  // Broadcast box backdrop
  if (theme.styleId === 'broadcast-box') {
    const maxW = Math.max(
      ...lines.map((ln) => ln.reduce((s, w) => s + w.width, 0) + (ln.length - 1) * spaceW)
    );
    ctx.fillStyle = 'rgba(9, 10, 13, 0.86)';
    drawRoundedRect(
      ctx,
      width / 2 - maxW / 2 - 22,
      startY - lineHeight / 2 - 12,
      maxW + 44,
      totalHeight + 24,
      12
    );
    ctx.fill();
  }

  // Speaker label if enabled
  if (theme.showSpeakerLabel && activeSeg.speaker) {
    ctx.save();
    ctx.font = `600 ${Math.round(baseSize * 0.44)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = theme.accentColor;
    ctx.textAlign = 'center';
    ctx.fillText(activeSeg.speaker.toUpperCase(), width / 2, startY - lineHeight * 0.85);
    ctx.restore();
  }

  lines.forEach((line, lineIdx) => {
    const totalLineW =
      line.reduce((acc, item) => acc + item.width, 0) + Math.max(0, line.length - 1) * spaceW;
    let cursorX = width / 2 - totalLineW / 2;
    const y = startY + lineIdx * lineHeight;

    line.forEach((word) => {
      if (theme.styleId === 'karaoke' && word.active) {
        ctx.fillStyle = theme.accentColor;
        drawRoundedRect(
          ctx,
          cursorX - 8,
          y - baseSize * 0.58,
          word.width + 16,
          baseSize * 1.16,
          8
        );
        ctx.fill();
      }

      const isStrokedStyle =
        theme.styleId === 'bold-pop' ||
        theme.styleId === 'gta-neon' ||
        theme.styleId === 'hormozi' ||
        theme.styleId === 'mrbeast' ||
        theme.styleId === 'impact';

      if (isStrokedStyle) {
        ctx.lineWidth =
          theme.styleId === 'mrbeast'
            ? Math.max(8, Math.round(baseSize * 0.22))
            : Math.max(5, Math.round(baseSize * 0.16));
        ctx.strokeStyle = theme.styleId === 'gta-neon' ? '#12041A' : 'rgba(0,0,0,0.95)';
        ctx.lineJoin = 'round';
        if (theme.styleId === 'gta-neon' && (word.active || word.emphasis)) {
          ctx.shadowColor = theme.accentColor;
          ctx.shadowBlur = 22;
        } else {
          ctx.shadowColor = 'rgba(0,0,0,0.85)';
          ctx.shadowBlur = 8;
          ctx.shadowOffsetY = 4;
        }
        ctx.strokeText(word.text, cursorX, y);
      } else if (theme.styleId === 'minimal-editorial' || theme.styleId === 'clean') {
        ctx.shadowColor = 'rgba(0,0,0,0.78)';
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 3;
      }

      if (theme.styleId === 'karaoke' && word.active) {
        ctx.fillStyle = '#090A0D';
      } else if (word.active || (word.emphasis && isStrokedStyle)) {
        ctx.fillStyle = theme.accentColor;
      } else if (theme.styleId === 'karaoke' && !word.spoken) {
        ctx.fillStyle = 'rgba(255,255,255,0.68)';
      } else {
        ctx.fillStyle = '#FFFFFF';
      }

      ctx.fillText(word.text, cursorX, y);
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      cursorX += word.width + spaceW;
    });
  });

  ctx.restore();
}

export async function renderAndExportClip(
  options: ExportRenderOptions
): Promise<{ blob: Blob; mimeType: string; durationSec: number }> {
  // Primary path for real video clips: render cleanly on the server with ffmpeg
  // (30fps CFR H.264/AAC MP4 + ASS captions) so background-tab throttling never produces corrupt WebMs.
  if (options.videoUrl) {
    try {
      options.onProgress(12);
      const srcRes = await fetch(options.videoUrl);
      if (srcRes.ok) {
        const srcBlob = await srcRes.blob();
        const srcFormat = await detectBlobMediaFormat(srcBlob);
        if (srcFormat === 'invalid') {
          throw new Error(
            'Source recording was incomplete or corrupted (missing WebM/MP4 header). Please capture a fresh clip.'
          );
        }
        if (srcBlob.size > 256 && srcBlob.size <= 31 * 1024 * 1024) {
          options.onProgress(32);
          const buildForm = () => {
            const form = new FormData();
            const ext = srcFormat === 'mp4' ? 'mp4' : 'webm';
            form.append('video', srcBlob, `source.${ext}`);
            form.append('startSec', String(Math.max(0, options.startSec)));
            form.append('endSec', String(Math.max(options.startSec + 1.5, options.endSec)));
            form.append('aspectRatio', options.aspectRatio);
            form.append('reframeMode', options.reframeMode);
            form.append('reframeFocusX', String(options.reframeFocusX ?? 50));
            if (options.facecamPosition) {
              form.append('facecamPosition', options.facecamPosition);
            }
            if (options.facecamBox) {
              form.append('facecamBoxJson', JSON.stringify(options.facecamBox));
            }
            if (options.gameplayBox) {
              form.append('gameplayBoxJson', JSON.stringify(options.gameplayBox));
            }
            form.append('segmentsJson', JSON.stringify(options.segments || []));
            form.append('captionThemeJson', JSON.stringify(options.captionTheme || {}));
            if (options.viralEdit) {
              form.append('viralEditJson', JSON.stringify(options.viralEdit));
            }
            if (options.thumbnailCoverBlob && options.thumbnailCoverBlob.size > 512) {
              form.append('thumbnail', options.thumbnailCoverBlob, 'cover.jpg');
            }
            return form;
          };

          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              const renderRes = await fetch('/api/render-clip-mp4', {
                method: 'POST',
                credentials: 'same-origin',
                body: buildForm(),
              });
              options.onProgress(82);

              const contentType = (renderRes.headers.get('content-type') || '').toLowerCase();
              if (renderRes.ok && contentType.includes('video/mp4')) {
                const mp4Blob = await renderRes.blob();
                const outFormat = await detectBlobMediaFormat(mp4Blob);
                if (mp4Blob.size >= 8192 && outFormat === 'mp4') {
                  const hdrDur = Number(renderRes.headers.get('X-Clip-Duration'));
                  const fallbackDur = Math.max(1.5, options.endSec - options.startSec) + 3;
                  options.onProgress(100);
                  return {
                    blob: mp4Blob,
                    mimeType: 'video/mp4',
                    durationSec: Number.isFinite(hdrDur) && hdrDur > 0 ? hdrDur : fallbackDur,
                  };
                }
              } else if (contentType.includes('text/html')) {
                // Temporary proxy "Starting Server..." wakeup page — wait for /api/health JSON before retrying
                for (let w = 0; w < 8; w++) {
                  await new Promise((r) => setTimeout(r, 2000));
                  const hRes = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' }).catch(() => null);
                  const hType = (hRes?.headers.get('content-type') || '').toLowerCase();
                  if (hRes?.ok && hType.includes('application/json')) break;
                }
                continue;
              } else {
                const errJson: any = await renderRes.json().catch(() => null);
                console.warn(
                  `Server MP4 render attempt ${attempt} failed:`,
                  errJson?.error || renderRes.status
                );
                if (renderRes.status === 422) {
                  throw new Error(
                    errJson?.error || 'Source recording was truncated or corrupted.'
                  );
                }
              }
            } catch (attemptErr: any) {
              if (
                attempt === 3 ||
                String(attemptErr?.message || '').toLowerCase().includes('corrupted')
              ) {
                throw attemptErr;
              }
            }
            await new Promise((r) => setTimeout(r, 1800));
          }
        }
      }
    } catch (srvErr: any) {
      if (String(srvErr?.message || '').toLowerCase().includes('corrupted')) {
        throw srvErr;
      }
      console.warn('Server MP4 render error, using canvas fallback:', srvErr);
    }
  }

  const { width, height } = getDimensions(options.aspectRatio);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable in this browser.');

  let safeStartSec = Math.max(0, options.startSec);
  let safeEndSec = Math.max(safeStartSec + 2, options.endSec);
  let clipDuration = Math.max(2, safeEndSec - safeStartSec);
  const stream = canvas.captureStream(30);

  let audioCtx: AudioContext | null = null;
  let audioSourceNode: AudioBufferSourceNode | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let audioEl: HTMLAudioElement | null = null;
  let coverImg: HTMLImageElement | null = null;
  let frameTimerId: number | null = null;

  try {
    if (options.videoUrl) {
      videoEl = document.createElement('video');
      if (!options.videoUrl.startsWith('blob:') && !options.videoUrl.startsWith('data:')) {
        videoEl.crossOrigin = 'anonymous';
      }
      videoEl.preload = 'auto';
      videoEl.playsInline = true;
      // Muted video guarantees play() works in async background live-monitor loops
      videoEl.muted = true;
      videoEl.src = options.videoUrl;

      await new Promise<void>((resolve, reject) => {
        if (!videoEl) return reject(new Error('Missing video element.'));
        const timer = window.setTimeout(
          () => reject(new Error('Timed out loading source video for export.')),
          10000
        );
        videoEl.onloadeddata = () => {
          clearTimeout(timer);
          resolve();
        };
        videoEl.onerror = () => {
          clearTimeout(timer);
          reject(new Error('Could not load source video for export.'));
        };
      });

      // Resolve Infinity duration on browser MediaRecorder WebM blobs
      let actualDuration = videoEl.duration;
      if (!Number.isFinite(actualDuration) || actualDuration <= 0) {
        await new Promise<void>((resolve) => {
          if (!videoEl) return resolve();
          const timer = window.setTimeout(resolve, 1500);
          const onTime = () => {
            videoEl?.removeEventListener('timeupdate', onTime);
            clearTimeout(timer);
            resolve();
          };
          videoEl.addEventListener('timeupdate', onTime);
          videoEl.currentTime = 1e10;
        });
        actualDuration = Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? videoEl.duration
          : clipDuration;
      }

      safeStartSec = Math.max(0, Math.min(options.startSec, Math.max(0, actualDuration - 2)));
      safeEndSec = Math.max(safeStartSec + 1.5, Math.min(options.endSec, actualDuration));
      clipDuration = Math.max(1.5, safeEndSec - safeStartSec);

      // Seek to safeStartSec cleanly (even when safeStartSec === 0 after 1e10 trick)
      if (Math.abs(videoEl.currentTime - safeStartSec) > 0.05) {
        await new Promise<void>((resolve) => {
          if (!videoEl) return resolve();
          const timer = window.setTimeout(resolve, 1500);
          const onSeeked = () => {
            videoEl?.removeEventListener('seeked', onSeeked);
            clearTimeout(timer);
            resolve();
          };
          videoEl.addEventListener('seeked', onSeeked);
          videoEl.currentTime = safeStartSec;
        });
      }

      // Extract synchronized audio via decodeAudioData so muted videoEl doesn't silence export
      try {
        const res = await fetch(options.videoUrl);
        const buf = await res.arrayBuffer();
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtx = new AudioCtx();
        const decoded = await audioCtx.decodeAudioData(buf);
        const dest = audioCtx.createMediaStreamDestination();
        audioSourceNode = audioCtx.createBufferSource();
        audioSourceNode.buffer = decoded;
        audioSourceNode.connect(dest);
        dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      } catch {
        // Fallback: unmuted element capture if user gesture is present
        try {
          if (videoEl) {
            videoEl.muted = false;
            const AudioCtx =
              window.AudioContext ||
              (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            audioCtx = audioCtx || new AudioCtx();
            const source = audioCtx.createMediaElementSource(videoEl);
            const dest = audioCtx.createMediaStreamDestination();
            source.connect(dest);
            dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
          }
        } catch {
          if (videoEl) videoEl.muted = true;
        }
      }
    } else {
      if (options.coverImageUrl) {
        coverImg = new Image();
        coverImg.crossOrigin = 'anonymous';
        coverImg.src = options.coverImageUrl;
        await new Promise<void>((resolve) => {
          if (!coverImg) return resolve();
          coverImg.onload = () => resolve();
          coverImg.onerror = () => resolve();
        });
      }

      if (options.audioBase64) {
        audioEl = new Audio(`data:audio/wav;base64,${options.audioBase64}`);
        await new Promise<void>((resolve) => {
          if (!audioEl) return resolve();
          audioEl.oncanplaythrough = () => resolve();
          audioEl.onerror = () => resolve();
        });
        try {
          audioCtx = new AudioContext();
          const source = audioCtx.createMediaElementSource(audioEl);
          const dest = audioCtx.createMediaStreamDestination();
          source.connect(dest);
          dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
        } catch {
          // Ignore audio capture failure
        }
      }
    }

    const OUTRO_DURATION_SEC = 3;

    const drawOutroFrame = (outroElapsed: number) => {
      const alpha = Math.min(1, outroElapsed / 0.35);
      const accent = options.captionTheme?.accentColor || '#B8FF3B';

      ctx.fillStyle = '#090A0D';
      ctx.fillRect(0, 0, width, height);

      // Subtle radial glow behind CTA
      const glow = ctx.createRadialGradient(
        width / 2,
        height / 2,
        10,
        width / 2,
        height / 2,
        Math.max(width, height) * 0.45
      );
      glow.addColorStop(0, 'rgba(184, 255, 59, 0.14)');
      glow.addColorStop(1, 'rgba(9, 10, 13, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const titleSize = options.aspectRatio === '9:16' ? 58 : 66;
      ctx.font = `800 ${titleSize}px "Outfit", system-ui, sans-serif`;

      if (options.aspectRatio === '9:16') {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText('LIKE, SHARE', width / 2, height * 0.45);
        ctx.fillStyle = accent;
        ctx.fillText('& SUBSCRIBE', width / 2, height * 0.45 + titleSize * 1.25);
      } else {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText('LIKE, SHARE & SUBSCRIBE', width / 2, height * 0.47);
      }

      // Accent underline bar
      ctx.fillStyle = accent;
      drawRoundedRect(ctx, width / 2 - 56, height * 0.58, 112, 5, 3);
      ctx.fill();

      ctx.font = `500 ${options.aspectRatio === '9:16' ? 24 : 28}px "Plus Jakarta Sans", system-ui, sans-serif`;
      ctx.fillStyle = '#CBD5E1';
      ctx.fillText(options.viralEdit?.ctaLine || 'Thanks for watching!', width / 2, height * 0.64);
      ctx.restore();
    };

    const drawSingleFrame = (elapsed: number) => {
      const currentClipTime = safeStartSec + elapsed;
      ctx.fillStyle = '#090A0D';
      ctx.fillRect(0, 0, width, height);

      const viralEnabled = Boolean(options.viralEdit && options.viralEdit.enabled !== false);
      const peak = viralEnabled ? options.viralEdit?.peakMoment : undefined;
      const inPeak = Boolean(
        peak && currentClipTime >= peak.startSec && currentClipTime <= peak.endSec
      );
      const peakZoomBoost = inPeak ? 1.14 : 1.0;

      const mediaSrc = videoEl || coverImg;
      if (mediaSrc) {
        const srcW = videoEl ? videoEl.videoWidth : coverImg?.naturalWidth || 1280;
        const srcH = videoEl ? videoEl.videoHeight : coverImg?.naturalHeight || 720;

        if (srcW > 0 && srcH > 0) {
          ctx.save();
          if (viralEnabled) {
            ctx.filter = inPeak
              ? 'contrast(1.1) saturate(1.22) brightness(1.03)'
              : 'contrast(1.04) saturate(1.08)';
          }
          const faceBox =
            options.reframeMode === 'face-gameplay' && options.aspectRatio === '9:16'
              ? getFacecamCropBox(options.facecamPosition || 'bottom-left', options.facecamBox)
              : null;

          if (faceBox) {
            const topH = Math.round(height * 0.36);
            const botH = height - topH;
            const gameBox = getGameplayCropBox(
              options.facecamPosition || 'bottom-left',
              options.gameplayBox
            );
            const drawPaneCover = (
              box: CropBox,
              dx: number,
              dy: number,
              dw: number,
              dh: number,
              zoomFactor: number
            ) => {
              const sx = box.x * srcW;
              const sy = box.y * srcH;
              const sw = Math.max(16, box.w * srcW);
              const sh = Math.max(16, box.h * srcH);
              const scale = Math.max(dw / sw, dh / sh) * zoomFactor;
              const rw = sw * scale;
              const rh = sh * scale;
              ctx.save();
              ctx.beginPath();
              ctx.rect(dx, dy, dw, dh);
              ctx.clip();
              ctx.drawImage(mediaSrc, sx, sy, sw, sh, dx + (dw - rw) / 2, dy + (dh - rh) / 2, rw, rh);
              ctx.restore();
            };

            drawPaneCover(faceBox, 0, 0, width, topH - 1, 1);
            drawPaneCover(gameBox, 0, topH + 1, width, botH - 1, peakZoomBoost);
            ctx.fillStyle = 'rgba(255,255,255,0.18)';
            ctx.fillRect(0, topH - 1, width, 2);
          } else if (options.reframeMode === 'fit-blur') {
            ctx.save();
            ctx.filter = 'blur(28px) brightness(0.45)';
            const coverScale = Math.max(width / srcW, height / srcH);
            const bw = srcW * coverScale;
            const bh = srcH * coverScale;
            ctx.drawImage(mediaSrc, (width - bw) / 2, (height - bh) / 2, bw, bh);
            ctx.restore();

            const fitScale = Math.min(width / srcW, height / srcH) * peakZoomBoost;
            const fw = srcW * fitScale;
            const fh = srcH * fitScale;
            ctx.drawImage(mediaSrc, (width - fw) / 2, (height - fh) / 2, fw, fh);
          } else if (options.reframeMode === 'split' && options.aspectRatio === '9:16') {
            const halfH = height / 2;
            const halfScale = Math.max(width / (srcW * 0.55), halfH / srcH) * peakZoomBoost;
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, width, halfH - 2);
            ctx.clip();
            ctx.drawImage(mediaSrc, 0, 0, srcW * 0.55, srcH, 0, 0, width, srcH * halfScale);
            ctx.restore();

            ctx.save();
            ctx.beginPath();
            ctx.rect(0, halfH + 2, width, halfH - 2);
            ctx.clip();
            ctx.drawImage(
              mediaSrc,
              srcW * 0.45,
              0,
              srcW * 0.55,
              srcH,
              0,
              halfH + 2,
              width,
              srcH * halfScale
            );
            ctx.restore();
          } else {
            const zoom = (videoEl ? 1 : 1 + (elapsed / clipDuration) * 0.06) * peakZoomBoost;
            const scale = Math.max(width / srcW, height / srcH) * zoom;
            const dw = srcW * scale;
            const dh = srcH * scale;
            const extraW = Math.max(0, dw - width);
            const offsetX = -(extraW * (options.reframeFocusX / 100));
            const offsetY = (height - dh) / 2;
            ctx.drawImage(mediaSrc, offsetX, offsetY, dw, dh);
          }
          ctx.restore();
        }
      }

      const grad = ctx.createLinearGradient(0, height * 0.5, 0, height);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.68)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, height * 0.5, width, height * 0.5);

      const accent = options.captionTheme?.accentColor || '#B8FF3B';

      // Viral Opening Hook Banner (0.0s - 3.2s)
      if (viralEnabled && options.viralEdit?.hookBanner && elapsed <= Math.min(3.2, clipDuration * 0.4)) {
        const hookText = options.viralEdit.hookBanner.toUpperCase();
        ctx.save();
        ctx.font = `800 ${width < 800 ? 30 : 36}px "Outfit", system-ui, sans-serif`;
        const tw = Math.min(width * 0.86, ctx.measureText(hookText).width + 40);
        const bx = (width - tw) / 2;
        const by = height * 0.08;
        ctx.fillStyle = 'rgba(9, 10, 13, 0.85)';
        drawRoundedRect(ctx, bx, by, tw, 56, 12);
        ctx.fill();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(hookText, width / 2, by + 28, width * 0.82);
        ctx.restore();
      }

      // Peak Viral Moment Highlight Callout
      if (inPeak && peak?.label) {
        const badgeText = `>> ${peak.label.toUpperCase()} <<`;
        ctx.save();
        ctx.font = `900 ${width < 800 ? 32 : 38}px "Outfit", system-ui, sans-serif`;
        const bw = Math.min(width * 0.84, ctx.measureText(badgeText).width + 44);
        const bx = (width - bw) / 2;
        const by = height * 0.16;
        ctx.fillStyle = accent;
        drawRoundedRect(ctx, bx, by, bw, 54, 12);
        ctx.fill();
        ctx.fillStyle = '#090A0D';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, width / 2, by + 27, width * 0.8);
        ctx.restore();
      }

      // Support both absolute (safeStartSec + elapsed) and clip-relative (elapsed) caption timestamps
      const segs = options.segments || [];
      const minSeg = segs.length ? Math.min(...segs.map((s) => s.startSec)) : 0;
      const maxSeg = segs.length ? Math.max(...segs.map((s) => s.endSec)) : 0;
      const segsAreRelative =
        safeStartSec > 2 && minSeg < safeStartSec - 1 && maxSeg <= clipDuration + 3;

      drawCaptionsOnCanvas(
        ctx,
        width,
        height,
        segsAreRelative ? elapsed : currentClipTime,
        segs,
        options.captionTheme
      );

      // Viral Retention Progress Bar along bottom edge
      if (viralEnabled) {
        const pct = Math.max(0, Math.min(1, elapsed / Math.max(0.5, clipDuration)));
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(0, height - 8, width, 8);
        ctx.fillStyle = accent;
        ctx.fillRect(0, height - 8, width * pct, 8);
      }
    };

    // Draw initial frame before recorder starts so frame 0 is never blank
    drawSingleFrame(0);

    const preferredTypes = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    const mimeType =
      preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || 'video/webm';

    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 2_500_000,
    });

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const donePromise = new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: mimeType }));
      };
    });

    recorder.start(250);
    if (audioCtx && audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }
    if (videoEl) {
      try {
        await videoEl.play();
      } catch {
        videoEl.muted = true;
        await videoEl.play();
      }
    }
    if (audioSourceNode) {
      const audioOffset = Math.min(safeStartSec, Math.max(0, (audioSourceNode.buffer?.duration || 0) - 0.5));
      audioSourceNode.start(0, audioOffset, clipDuration);
    }
    if (audioEl) {
      await audioEl.play().catch(() => {});
    }

    const startWall = performance.now();
    const totalDuration = clipDuration + OUTRO_DURATION_SEC;
    let outroStarted = false;
    let outroStartWall = 0;

    await new Promise<void>((resolve) => {
      const tick = () => {
        const now = performance.now();
        const elapsed = (now - startWall) / 1000;

        if (!outroStarted) {
          const finishedByVideo =
            elapsed > 0.5 && videoEl && (videoEl.currentTime >= safeEndSec || videoEl.ended);
          const finishedByTime = elapsed >= clipDuration;

          if (finishedByVideo || finishedByTime) {
            outroStarted = true;
            outroStartWall = now;
            if (videoEl) videoEl.pause();
            if (audioEl) audioEl.pause();
            try {
              audioSourceNode?.stop();
            } catch {
              // already stopped
            }
            drawOutroFrame(0);
          } else {
            const pct = Math.min(82, Math.round((elapsed / totalDuration) * 92));
            options.onProgress(pct);
            drawSingleFrame(elapsed);
          }
        } else {
          const outroElapsed = (now - outroStartWall) / 1000;
          const pct = Math.min(92, Math.round(((clipDuration + outroElapsed) / totalDuration) * 92));
          options.onProgress(pct);
          drawOutroFrame(outroElapsed);

          if (outroElapsed >= OUTRO_DURATION_SEC) {
            if (frameTimerId !== null) {
              window.clearInterval(frameTimerId);
              frameTimerId = null;
            }
            resolve();
          }
        }
      };

      // Use setInterval rather than requestAnimationFrame so background tabs keep rendering frames
      frameTimerId = window.setInterval(tick, 33);
    });

    if (videoEl) videoEl.pause();
    if (audioEl) audioEl.pause();
    try {
      audioSourceNode?.stop();
    } catch {
      // already stopped
    }
    recorder.stop();
    const rawBlob = await donePromise;
    const rawFormat = await detectBlobMediaFormat(rawBlob);
    if (rawBlob.size < 8192 || rawFormat === 'invalid') {
      throw new Error(
        'Browser render produced an incomplete video while the tab was throttled. Click Retry to render cleanly on the server.'
      );
    }

    // Transcode canvas WebM to YouTube-compliant CFR MP4 when under server upload limit
    let finalBlob = rawBlob;
    let finalMime = mimeType;
    if (rawBlob.size <= 31 * 1024 * 1024) {
      try {
        const form = new FormData();
        form.append('video', rawBlob, 'clip.webm');
        const tcRes = await fetch('/api/transcode-mp4', {
          method: 'POST',
          credentials: 'same-origin',
          body: form,
        });
        const tcType = (tcRes.headers.get('content-type') || '').toLowerCase();
        if (tcRes.ok && tcType.includes('video/mp4')) {
          const mp4Blob = await tcRes.blob();
          const outFmt = await detectBlobMediaFormat(mp4Blob);
          if (mp4Blob.size >= 8192 && outFmt === 'mp4') {
            finalBlob = mp4Blob;
            finalMime = 'video/mp4';
          }
        }
      } catch {
        // fallback to validated WebM for local download; YouTube upload still enforces transcoding
      }
    }

    options.onProgress(100);
    return { blob: finalBlob, mimeType: finalMime, durationSec: totalDuration };
  } finally {
    if (frameTimerId !== null) {
      window.clearInterval(frameTimerId);
    }
    if (audioCtx) {
      await audioCtx.close().catch(() => {});
    }
  }
}
