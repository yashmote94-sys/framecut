import type {
  AspectRatio,
  CaptionSegment,
  CaptionThemeConfig,
  ReframeMode,
} from '../types/studio';

interface ExportRenderOptions {
  videoUrl?: string;
  coverImageUrl?: string;
  audioBase64?: string;
  startSec: number;
  endSec: number;
  aspectRatio: AspectRatio;
  reframeMode: ReframeMode;
  reframeFocusX: number;
  segments: CaptionSegment[];
  captionTheme: CaptionThemeConfig;
  title: string;
  onProgress: (pct: number) => void;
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

  const baseSize = Math.round((width < 800 ? 40 : 44) * theme.fontScale);
  const fontFamily =
    theme.styleId === 'minimal-editorial'
      ? '"Plus Jakarta Sans", system-ui, sans-serif'
      : '"Outfit", system-ui, sans-serif';
  const weight = theme.styleId === 'minimal-editorial' ? '600' : '800';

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

      if (theme.styleId === 'bold-pop') {
        ctx.lineWidth = Math.max(5, Math.round(baseSize * 0.16));
        ctx.strokeStyle = 'rgba(0,0,0,0.92)';
        ctx.lineJoin = 'round';
        ctx.strokeText(word.text, cursorX, y);
      } else if (theme.styleId === 'minimal-editorial') {
        ctx.shadowColor = 'rgba(0,0,0,0.75)';
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 3;
      }

      if (theme.styleId === 'karaoke' && word.active) {
        ctx.fillStyle = '#090A0D';
      } else if (word.active || (word.emphasis && theme.styleId === 'bold-pop')) {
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
        if (srcBlob.size > 256 && srcBlob.size <= 29 * 1024 * 1024) {
          options.onProgress(32);
          const form = new FormData();
          const ext = (srcBlob.type || '').includes('mp4') ? 'mp4' : 'webm';
          form.append('video', srcBlob, `source.${ext}`);
          form.append('startSec', String(Math.max(0, options.startSec)));
          form.append('endSec', String(Math.max(options.startSec + 1.5, options.endSec)));
          form.append('aspectRatio', options.aspectRatio);
          form.append('reframeMode', options.reframeMode);
          form.append('reframeFocusX', String(options.reframeFocusX ?? 50));
          form.append('segmentsJson', JSON.stringify(options.segments || []));
          form.append('captionThemeJson', JSON.stringify(options.captionTheme || {}));

          const renderRes = await fetch('/api/render-clip-mp4', {
            method: 'POST',
            body: form,
          });
          options.onProgress(82);

          if (renderRes.ok) {
            const mp4Blob = await renderRes.blob();
            if (mp4Blob.size >= 2048) {
              const hdrDur = Number(renderRes.headers.get('X-Clip-Duration'));
              const fallbackDur = Math.max(1.5, options.endSec - options.startSec);
              options.onProgress(100);
              return {
                blob: mp4Blob,
                mimeType: 'video/mp4',
                durationSec: Number.isFinite(hdrDur) && hdrDur > 0 ? hdrDur : fallbackDur,
              };
            }
          } else {
            const errJson: any = await renderRes.json().catch(() => null);
            console.warn('Server MP4 render failed, using canvas fallback:', errJson?.error || renderRes.status);
          }
        }
      }
    } catch (srvErr) {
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

    const drawSingleFrame = (elapsed: number) => {
      const currentClipTime = safeStartSec + elapsed;
      ctx.fillStyle = '#090A0D';
      ctx.fillRect(0, 0, width, height);

      const mediaSrc = videoEl || coverImg;
      if (mediaSrc) {
        const srcW = videoEl ? videoEl.videoWidth : coverImg?.naturalWidth || 1280;
        const srcH = videoEl ? videoEl.videoHeight : coverImg?.naturalHeight || 720;

        if (srcW > 0 && srcH > 0) {
          if (options.reframeMode === 'fit-blur') {
            ctx.save();
            ctx.filter = 'blur(28px) brightness(0.45)';
            const coverScale = Math.max(width / srcW, height / srcH);
            const bw = srcW * coverScale;
            const bh = srcH * coverScale;
            ctx.drawImage(mediaSrc, (width - bw) / 2, (height - bh) / 2, bw, bh);
            ctx.restore();

            const fitScale = Math.min(width / srcW, height / srcH);
            const fw = srcW * fitScale;
            const fh = srcH * fitScale;
            ctx.drawImage(mediaSrc, (width - fw) / 2, (height - fh) / 2, fw, fh);
          } else if (options.reframeMode === 'split' && options.aspectRatio === '9:16') {
            const halfH = height / 2;
            const halfScale = Math.max(width / (srcW * 0.55), halfH / srcH);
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
            const zoom = videoEl ? 1 : 1 + (elapsed / clipDuration) * 0.06;
            const scale = Math.max(width / srcW, height / srcH) * zoom;
            const dw = srcW * scale;
            const dh = srcH * scale;
            const extraW = Math.max(0, dw - width);
            const offsetX = -(extraW * (options.reframeFocusX / 100));
            const offsetY = (height - dh) / 2;
            ctx.drawImage(mediaSrc, offsetX, offsetY, dw, dh);
          }
        }
      }

      const grad = ctx.createLinearGradient(0, height * 0.5, 0, height);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.68)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, height * 0.5, width, height * 0.5);

      drawCaptionsOnCanvas(
        ctx,
        width,
        height,
        currentClipTime,
        options.segments,
        options.captionTheme
      );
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

    await new Promise<void>((resolve) => {
      const tick = () => {
        const elapsed = (performance.now() - startWall) / 1000;
        const pct = Math.min(92, Math.round((elapsed / clipDuration) * 92));
        options.onProgress(pct);

        drawSingleFrame(elapsed);

        const finishedByVideo =
          elapsed > 0.5 && videoEl && (videoEl.currentTime >= safeEndSec || videoEl.ended);
        const finishedByTime = elapsed >= clipDuration;

        if (finishedByVideo || finishedByTime) {
          if (frameTimerId !== null) {
            window.clearInterval(frameTimerId);
            frameTimerId = null;
          }
          resolve();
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
    if (rawBlob.size < 512) {
      throw new Error('Rendered video clip was empty.');
    }

    // Transcode canvas WebM to YouTube-compliant CFR MP4 when under server upload limit
    let finalBlob = rawBlob;
    let finalMime = mimeType;
    if (rawBlob.size <= 29 * 1024 * 1024) {
      try {
        const form = new FormData();
        form.append('video', rawBlob, 'clip.webm');
        const tcRes = await fetch('/api/transcode-mp4', { method: 'POST', body: form });
        if (tcRes.ok) {
          const mp4Blob = await tcRes.blob();
          if (mp4Blob.size >= 2048) {
            finalBlob = mp4Blob;
            finalMime = 'video/mp4';
          }
        }
      } catch {
        // fallback to WebM for local download; YouTube upload still enforces transcoding
      }
    }

    options.onProgress(100);
    return { blob: finalBlob, mimeType: finalMime, durationSec: clipDuration };
  } finally {
    if (frameTimerId !== null) {
      window.clearInterval(frameTimerId);
    }
    if (audioCtx) {
      await audioCtx.close().catch(() => {});
    }
  }
}
