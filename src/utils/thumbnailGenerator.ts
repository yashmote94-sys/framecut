import type { CropBox, FacecamPosition, ReframeMode } from '../types/studio';
import { getFacecamCropBox, getGameplayCropBox } from './facecamLayout';

export interface ThumbnailDesignPlan {
  headlineTop: string;
  headlineAccent: string;
  badgeText: string;
  accentHex: string;
  layoutStyle: 'explosive-bottom' | 'neon-frame' | 'split-impact';
  frameOffsetPct: number;
}

export interface GenerateThumbnailOptions {
  videoUrl?: string;
  coverImageUrl?: string;
  /** Optional custom facecam photo override (data URL / blob URL / image URL) */
  facecamImageUrl?: string;
  /** Where the streamer's webcam sits in the 16:9 video frame */
  facecamPosition?: FacecamPosition;
  /** Custom normalized 0..1 facecam crop box (when facecamPosition === 'custom') */
  facecamBox?: CropBox;
  /** Custom normalized 0..1 gameplay crop box */
  gameplayBox?: CropBox;
  /** Reframe layout mode (used to detect portrait face-gameplay split sources) */
  reframeMode?: ReframeMode;
  title: string;
  hookLine?: string;
  hookBanner?: string;
  peakLabel?: string;
  gameName?: string;
  streamerName?: string;
  aspectRatio?: '9:16' | '1:1' | '16:9';
  partNumber?: number;
  totalParts?: number;
  /** Optional relative peak timestamp in seconds inside the video */
  peakRelativeSec?: number;
  /** Optional total duration of the video in seconds */
  clipDurationSec?: number;
  /** Unique seed so each clip or regeneration creates a fresh variant */
  variationSeed?: number;
}

interface ResolvedImageRegion {
  el: HTMLVideoElement | HTMLImageElement;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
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

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || '#B8FF3B').replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `rgba(184, 255, 59, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getElementDimensions(el: HTMLVideoElement | HTMLImageElement): { w: number; h: number } {
  if (el instanceof HTMLVideoElement) {
    return { w: el.videoWidth, h: el.videoHeight };
  }
  return { w: el.naturalWidth, h: el.naturalHeight };
}

/**
 * Draws a source sub-rectangle (sx, sy, sw, sh) cover-fitted cleanly inside (dx, dy, dw, dh)
 * without stretching. `verticalBias` (0..1) controls vertical framing (0.35 favors faces/eyes).
 */
function drawCoverRegion(
  ctx: CanvasRenderingContext2D,
  region: ResolvedImageRegion,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  verticalBias = 0.5
) {
  const { el, sx, sy, sw, sh } = region;
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;

  const srcRatio = sw / sh;
  const dstRatio = dw / dh;

  let cropX = sx;
  let cropY = sy;
  let cropW = sw;
  let cropH = sh;

  if (srcRatio > dstRatio) {
    // Source is wider than target box: crop horizontally centered
    cropW = sh * dstRatio;
    cropX = sx + (sw - cropW) / 2;
  } else {
    // Source is taller than target box: crop vertically using bias
    cropH = sw / dstRatio;
    cropY = sy + (sh - cropH) * verticalBias;
  }

  ctx.drawImage(el, cropX, cropY, cropW, cropH, dx, dy, dw, dh);
}

/**
 * Resolves the streamer's facecam photo region from:
 * 1) User-uploaded custom facecam photo (`customFacecamEl`), OR
 * 2) The configured webcam corner of a landscape 16:9 peak video frame (`getFacecamCropBox`), OR
 * 3) The top 36% facecam band of an already-rendered 9:16 `face-gameplay` Short.
 */
function resolveFacecamRegion(
  sourceEl: HTMLVideoElement | HTMLImageElement | null,
  customFacecamEl: HTMLImageElement | null,
  options: GenerateThumbnailOptions
): ResolvedImageRegion | null {
  if (customFacecamEl) {
    const { w, h } = getElementDimensions(customFacecamEl);
    if (w > 0 && h > 0) {
      return { el: customFacecamEl, sx: 0, sy: 0, sw: w, sh: h };
    }
  }

  if (!sourceEl) return null;
  if (options.facecamPosition === 'none') return null;

  const { w: srcW, h: srcH } = getElementDimensions(sourceEl);
  if (srcW <= 0 || srcH <= 0) return null;

  // Already-rendered portrait Short (9:16): top 36% holds the facecam in face-gameplay layout
  if (srcH > srcW) {
    if (options.reframeMode && options.reframeMode !== 'face-gameplay') return null;
    return {
      el: sourceEl,
      sx: 0,
      sy: 0,
      sw: srcW,
      sh: Math.max(1, srcH * 0.36),
    };
  }

  // Landscape video frame: extract the streamer's webcam corner
  const effectivePos: FacecamPosition = options.facecamPosition || 'bottom-left';
  const box = getFacecamCropBox(effectivePos, options.facecamBox);
  if (!box) return null;

  return {
    el: sourceEl,
    sx: box.x * srcW,
    sy: box.y * srcH,
    sw: Math.max(1, box.w * srcW),
    sh: Math.max(1, box.h * srcH),
  };
}

/**
 * Resolves the gameplay peak region so the background highlights the main action
 * without awkwardly duplicating the corner webcam box.
 */
function resolveGameplayRegion(
  sourceEl: HTMLVideoElement | HTMLImageElement | null,
  hasFacecamOverlay: boolean,
  options: GenerateThumbnailOptions
): ResolvedImageRegion | null {
  if (!sourceEl) return null;
  const { w: srcW, h: srcH } = getElementDimensions(sourceEl);
  if (srcW <= 0 || srcH <= 0) return null;

  if (srcH > srcW && hasFacecamOverlay && (!options.reframeMode || options.reframeMode === 'face-gameplay')) {
    return {
      el: sourceEl,
      sx: 0,
      sy: srcH * 0.36,
      sw: srcW,
      sh: Math.max(1, srcH * 0.64),
    };
  }

  if (srcW >= srcH && hasFacecamOverlay) {
    const gBox = getGameplayCropBox(options.facecamPosition || 'bottom-left', options.gameplayBox);
    return {
      el: sourceEl,
      sx: gBox.x * srcW,
      sy: gBox.y * srcH,
      sw: Math.max(1, gBox.w * srcW),
      sh: Math.max(1, gBox.h * srcH),
    };
  }

  return { el: sourceEl, sx: 0, sy: 0, sw: srcW, sh: srcH };
}

async function fetchAiThumbnailPlan(options: GenerateThumbnailOptions): Promise<ThumbnailDesignPlan> {
  const seed = options.variationSeed ?? Math.floor(Math.random() * 100_000);
  try {
    const res = await fetch('/api/generate-thumbnail-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        title: options.title,
        hookLine: options.hookLine || options.hookBanner || '',
        gameName: options.gameName || '',
        streamerName: options.streamerName || '',
        peakLabel: options.peakLabel || '',
        variationSeed: seed,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.headlineTop && data?.headlineAccent) {
        return data as ThumbnailDesignPlan;
      }
    }
  } catch {
    // Fallback to deterministic high-CTR layout if AI call is temporarily busy
  }

  const accents = ['#B8FF3B', '#FF3E9D', '#FFB800', '#00E5FF', '#FF5E00'];
  const layouts: ThumbnailDesignPlan['layoutStyle'][] = [
    'explosive-bottom',
    'neon-frame',
    'split-impact',
  ];
  const words = (options.hookBanner || options.title || 'INSANE MOMENT')
    .replace(/[^a-zA-Z0-9\s!?'-]/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const topWords = words.slice(0, Math.min(3, Math.max(1, Math.ceil(words.length / 2)))).join(' ');
  const accentWords =
    options.peakLabel ||
    words.slice(Math.min(3, Math.ceil(words.length / 2)), 5).join(' ') ||
    'MUST WATCH!';

  return {
    headlineTop: (topWords || 'WAIT FOR IT').toUpperCase().slice(0, 20),
    headlineAccent: accentWords.toUpperCase().slice(0, 16),
    badgeText: ([options.gameName, options.streamerName].filter(Boolean).join(' • ') || 'VIRAL SHORT')
      .toUpperCase()
      .slice(0, 30),
    accentHex: accents[seed % accents.length],
    layoutStyle: layouts[seed % layouts.length],
    frameOffsetPct: 58,
  };
}

async function captureVideoFrame(
  videoUrl: string,
  targetTimeSec?: number,
  fallbackPct = 58
): Promise<HTMLVideoElement | null> {
  return new Promise((resolve) => {
    const vid = document.createElement('video');
    if (!videoUrl.startsWith('blob:') && !videoUrl.startsWith('data:')) {
      vid.crossOrigin = 'anonymous';
    }
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.src = videoUrl;

    let done = false;
    const finish = (val: HTMLVideoElement | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(val);
    };

    const timer = window.setTimeout(() => finish(vid.readyState >= 2 ? vid : null), 4500);

    vid.onerror = () => finish(null);
    vid.onloadeddata = () => {
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 0;
      // Avoid seeking into the 3-second outro screen at the end of rendered MP4s
      const playableDur = dur > 4.5 ? dur - 3.3 : dur;
      let seekTo =
        typeof targetTimeSec === 'number' && Number.isFinite(targetTimeSec) && targetTimeSec >= 0.2
          ? targetTimeSec
          : playableDur > 0
          ? playableDur * (fallbackPct / 100)
          : 1.0;

      if (playableDur > 0.6) {
        seekTo = Math.min(playableDur - 0.3, Math.max(0.25, seekTo));
      }

      if (Math.abs(vid.currentTime - seekTo) < 0.15) {
        finish(vid);
        return;
      }

      vid.onseeked = () => finish(vid);
      try {
        vid.currentTime = seekTo;
      } catch {
        finish(vid);
      }
    };
  });
}

async function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (!url.startsWith('blob:') && !url.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function renderThumbnailCanvas(
  W: number,
  H: number,
  sourceEl: HTMLVideoElement | HTMLImageElement | null,
  customFacecamEl: HTMLImageElement | null,
  plan: ThumbnailDesignPlan,
  options: GenerateThumbnailOptions,
  partBadge?: string
): Promise<{ blob: Blob; dataUrl: string }> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable for thumbnail rendering.');

  const isPortrait = H > W;
  const isSquare = W === H;
  const facecamRegion = resolveFacecamRegion(sourceEl, customFacecamEl, options);
  const hasFacecam = Boolean(facecamRegion);
  const gameplayRegion = resolveGameplayRegion(sourceEl, hasFacecam, options);

  // 1. Dark cinematic base
  ctx.fillStyle = '#090A0D';
  ctx.fillRect(0, 0, W, H);

  // 2. Background & Facecam Composition
  if (isPortrait && hasFacecam && facecamRegion) {
    // 9:16 SHORTS COVER WITH TOP FACECAM REACTION PHOTO (42%) + BOTTOM GAMEPLAY (58%)
    const splitY = Math.round(H * 0.42);

    // Top 42%: Crisp Facecam Reaction Photo
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, splitY);
    ctx.clip();
    ctx.filter = 'contrast(1.12) saturate(1.18) brightness(1.06)';
    drawCoverRegion(ctx, facecamRegion, 0, 0, W, splitY, 0.34);
    ctx.restore();

    // Subtle top edge gradient for badge readability without obscuring face
    const topFade = ctx.createLinearGradient(0, 0, 0, 140);
    topFade.addColorStop(0, 'rgba(9, 10, 13, 0.62)');
    topFade.addColorStop(1, 'rgba(9, 10, 13, 0)');
    ctx.fillStyle = topFade;
    ctx.fillRect(0, 0, W, 140);

    // Bottom 58%: Action-Packed Gameplay Peak Frame
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, splitY, W, H - splitY);
    ctx.clip();
    if (gameplayRegion) {
      ctx.filter = 'contrast(1.14) saturate(1.26) brightness(1.02)';
      drawCoverRegion(ctx, gameplayRegion, 0, splitY, W, H - splitY, 0.5);
    } else {
      const bgGrad = ctx.createRadialGradient(W * 0.5, splitY + 260, 40, W * 0.5, splitY + 320, W * 0.85);
      bgGrad.addColorStop(0, hexToRgba(plan.accentHex, 0.32));
      bgGrad.addColorStop(1, '#090A0D');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, splitY, W, H - splitY);
    }
    ctx.restore();

    // Strong lower vignette over gameplay so headline pops effortlessly
    const botVig = ctx.createLinearGradient(0, splitY, 0, H);
    botVig.addColorStop(0, 'rgba(9, 10, 13, 0.22)');
    botVig.addColorStop(0.42, 'rgba(9, 10, 13, 0.42)');
    botVig.addColorStop(1, 'rgba(9, 10, 13, 0.94)');
    ctx.fillStyle = botVig;
    ctx.fillRect(0, splitY, W, H - splitY);

    // Neon energy divider line between Facecam & Gameplay
    ctx.save();
    ctx.fillStyle = plan.accentHex;
    ctx.shadowColor = hexToRgba(plan.accentHex, 0.95);
    ctx.shadowBlur = 22;
    ctx.fillRect(0, splitY - 4, W, 8);
    ctx.restore();
  } else {
    // 1280x720 (YouTube Thumbnail) or 1080x1080 (Square) or Classic No-Facecam Portrait
    if (gameplayRegion) {
      // Blurred atmospheric fill
      ctx.save();
      ctx.filter = 'blur(26px) saturate(1.35) contrast(1.12) brightness(0.55)';
      drawCoverRegion(ctx, gameplayRegion, -W * 0.04, -H * 0.04, W * 1.08, H * 1.08, 0.5);
      ctx.restore();

      // Crisp gameplay peak hero frame
      ctx.save();
      ctx.filter = 'contrast(1.14) saturate(1.26) brightness(1.03)';
      if (!isPortrait && !hasFacecam && gameplayRegion.sh > gameplayRegion.sw) {
        const heroH = H * 1.04;
        const heroW = (gameplayRegion.sw / gameplayRegion.sh) * heroH;
        const heroX = plan.layoutStyle === 'split-impact' ? W - heroW - 40 : (W - heroW) / 2;
        ctx.shadowColor = hexToRgba(plan.accentHex, 0.55);
        ctx.shadowBlur = 36;
        drawCoverRegion(ctx, gameplayRegion, heroX, (H - heroH) / 2, heroW, heroH, 0.5);
      } else {
        drawCoverRegion(ctx, gameplayRegion, 0, 0, W, H, 0.5);
      }
      ctx.restore();
    } else {
      const bgGrad = ctx.createRadialGradient(W * 0.65, H * 0.35, 40, W * 0.5, H * 0.5, W * 0.75);
      bgGrad.addColorStop(0, hexToRgba(plan.accentHex, 0.34));
      bgGrad.addColorStop(1, '#090A0D');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);
    }

    // High-contrast cinematic vignette
    const vig = ctx.createLinearGradient(0, 0, 0, H);
    vig.addColorStop(0, 'rgba(9, 10, 13, 0.50)');
    vig.addColorStop(0.45, 'rgba(9, 10, 13, 0.16)');
    vig.addColorStop(1, 'rgba(9, 10, 13, 0.90)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);

    // Left dark gradient when placing Facecam Reaction Photo on right side (16:9 or 1:1)
    if (!isPortrait && (hasFacecam || plan.layoutStyle === 'split-impact')) {
      const leftGrad = ctx.createLinearGradient(0, 0, W * 0.72, 0);
      leftGrad.addColorStop(0, 'rgba(9, 10, 13, 0.92)');
      leftGrad.addColorStop(0.58, 'rgba(9, 10, 13, 0.56)');
      leftGrad.addColorStop(1, 'rgba(9, 10, 13, 0.06)');
      ctx.fillStyle = leftGrad;
      ctx.fillRect(0, 0, W, H);
    }

    // Prominent Framed Facecam Reaction Photo Card on the Right Side (16:9 & 1:1)
    if (!isPortrait && hasFacecam && facecamRegion) {
      const cardW = isSquare ? 400 : 440;
      const cardH = isSquare ? 420 : 510;
      const cardX = W - cardW - (isSquare ? 42 : 44);
      const cardY = isSquare ? 46 : Math.round((H - cardH) / 2) + 18;
      const cardRadius = 28;
      const cx = cardX + cardW / 2;
      const cy = cardY + cardH / 2;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.025); // subtle energetic gaming-thumbnail tilt
      ctx.translate(-cardW / 2, -cardH / 2);

      // Outer glowing neon drop shadow behind facecam card
      ctx.save();
      ctx.shadowColor = hexToRgba(plan.accentHex, 0.85);
      ctx.shadowBlur = 38;
      ctx.fillStyle = '#090A0D';
      drawRoundedRect(ctx, 0, 0, cardW, cardH, cardRadius);
      ctx.fill();
      ctx.restore();

      // Clipped crisp facecam photo
      ctx.save();
      drawRoundedRect(ctx, 0, 0, cardW, cardH, cardRadius);
      ctx.clip();
      ctx.filter = 'contrast(1.12) saturate(1.18) brightness(1.06)';
      drawCoverRegion(ctx, facecamRegion, 0, 0, cardW, cardH, 0.34);

      // Subtle bottom inner shade on facecam card for streamer label contrast
      const faceShade = ctx.createLinearGradient(0, cardH * 0.65, 0, cardH);
      faceShade.addColorStop(0, 'rgba(9, 10, 13, 0)');
      faceShade.addColorStop(1, 'rgba(9, 10, 13, 0.68)');
      ctx.filter = 'none';
      ctx.fillStyle = faceShade;
      ctx.fillRect(0, cardH * 0.65, cardW, cardH * 0.35);
      ctx.restore();

      // Double viral frame: crisp white inner border + neon accent outer border
      ctx.lineWidth = 10;
      ctx.strokeStyle = '#FFFFFF';
      drawRoundedRect(ctx, 0, 0, cardW, cardH, cardRadius);
      ctx.stroke();

      ctx.lineWidth = 5;
      ctx.strokeStyle = plan.accentHex;
      drawRoundedRect(ctx, -4, -4, cardW + 8, cardH + 8, cardRadius + 3);
      ctx.stroke();

      // Optional compact streamer tag docked on bottom of facecam card
      const camLabel = (options.streamerName || 'LIVE CAM').toUpperCase().slice(0, 18);
      ctx.font = '800 22px "Outfit", system-ui, sans-serif';
      const labelW = Math.min(cardW - 36, ctx.measureText(camLabel).width + 36);
      const labelH = 40;
      const lx = (cardW - labelW) / 2;
      const ly = cardH - labelH - 16;
      ctx.fillStyle = 'rgba(9, 10, 13, 0.88)';
      drawRoundedRect(ctx, lx, ly, labelW, labelH, 10);
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = plan.accentHex;
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(camLabel, cardW / 2, ly + labelH / 2 + 1);

      ctx.restore();
    }
  }

  // 3. Neon energy border
  if (plan.layoutStyle === 'neon-frame') {
    ctx.save();
    ctx.strokeStyle = plan.accentHex;
    ctx.lineWidth = isPortrait ? 10 : 12;
    ctx.shadowColor = hexToRgba(plan.accentHex, 0.85);
    ctx.shadowBlur = 22;
    ctx.strokeRect(12, 12, W - 24, H - 24);
    ctx.restore();
  } else {
    ctx.fillStyle = plan.accentHex;
    ctx.fillRect(0, H - 10, W, 10);
  }

  // 4. Top-left Game & Streamer Badge (+ optional Part 1 / Part 2 pill)
  const topOffset = isPortrait ? 34 : 36;
  const leftOffset = isPortrait ? 30 : 44;
  if (plan.badgeText) {
    ctx.save();
    ctx.font = `800 ${isPortrait ? 22 : 28}px "Outfit", system-ui, sans-serif`;
    const maxBadgeW = !isPortrait && hasFacecam ? W * 0.56 : W - leftOffset * 2;
    const badgeW = Math.min(maxBadgeW, ctx.measureText(plan.badgeText).width + 42);
    const badgeH = isPortrait ? 46 : 56;
    ctx.fillStyle = 'rgba(9, 10, 13, 0.88)';
    drawRoundedRect(ctx, leftOffset, topOffset, badgeW, badgeH, 12);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = plan.accentHex;
    ctx.stroke();

    ctx.fillStyle = plan.accentHex;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(plan.badgeText, leftOffset + 20, topOffset + badgeH / 2 + 1, badgeW - 36);
    ctx.restore();
  }

  if (partBadge) {
    ctx.save();
    ctx.font = `900 ${isPortrait ? 26 : 32}px "Outfit", "Impact", system-ui, sans-serif`;
    const pw = ctx.measureText(partBadge).width + 40;
    const ph = isPortrait ? 48 : 56;
    const px = isPortrait ? W - pw - leftOffset : hasFacecam ? leftOffset : W - pw - 44;
    const py = isPortrait ? topOffset : hasFacecam ? topOffset + 68 : topOffset;
    ctx.fillStyle = '#FF3B5C';
    drawRoundedRect(ctx, px, py, pw, ph, 12);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(partBadge, px + pw / 2, py + ph / 2 + 1);
    ctx.restore();
  }

  // 5. High-CTR Stroked Headline Typography (positioned clear of the Facecam Photo)
  const fitFontSize = (text: string, maxPx: number, maxWidth: number): number => {
    let size = maxPx;
    while (size > 38) {
      ctx.font = `900 ${size}px "Outfit", "Impact", system-ui, sans-serif`;
      if (ctx.measureText(text).width <= maxWidth) return size;
      size -= 4;
    }
    return size;
  };

  ctx.save();
  const useLeftLayout = !isPortrait && (hasFacecam || plan.layoutStyle === 'split-impact');
  const textX = useLeftLayout ? 48 : W / 2;
  const maxTextW = useLeftLayout
    ? isSquare
      ? W - 96
      : W - 535
    : W - (isPortrait ? 58 : 110);
  ctx.textAlign = useLeftLayout ? 'left' : 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  const topSize = fitFontSize(
    plan.headlineTop,
    isPortrait ? 76 : useLeftLayout ? 88 : 98,
    maxTextW
  );
  const accentSize = fitFontSize(
    plan.headlineAccent,
    isPortrait ? 92 : useLeftLayout ? 106 : 122,
    maxTextW
  );

  const topY = isPortrait
    ? hasFacecam
      ? H * 0.67
      : H * 0.62
    : isSquare
    ? H * 0.68
    : useLeftLayout
    ? H * 0.48
    : H * 0.67;
  const accentY = topY + Math.max(topSize, accentSize) * 0.94;

  // Headline Top (crisp white + heavy black 3D outline)
  ctx.font = `900 ${topSize}px "Outfit", "Impact", system-ui, sans-serif`;
  ctx.lineWidth = isPortrait ? 14 : 18;
  ctx.strokeStyle = '#000000';
  ctx.shadowColor = 'rgba(0,0,0,0.9)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 8;
  ctx.strokeText(plan.headlineTop, textX, topY);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(plan.headlineTop, textX, topY);

  // Headline Accent (neon accent pop + heavy black outline)
  ctx.font = `900 ${accentSize}px "Outfit", "Impact", system-ui, sans-serif`;
  ctx.lineWidth = isPortrait ? 16 : 20;
  ctx.strokeStyle = '#000000';
  ctx.shadowColor = hexToRgba(plan.accentHex, 0.55);
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  ctx.strokeText(plan.headlineAccent, textX, accentY);
  ctx.fillStyle = plan.accentHex;
  ctx.fillText(plan.headlineAccent, textX, accentY);
  ctx.restore();

  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode thumbnail JPEG.'))),
      'image/jpeg',
      0.9
    );
  });

  return { blob, dataUrl };
}

/**
 * Generates BOTH:
 * 1) A 1280x720 high-CTR YouTube API thumbnail with prominent Facecam Reaction Photo (blob / dataUrl)
 * 2) An aspect-matched Shorts Cover Frame (720x1280 for 9:16 with top Facecam + bottom Gameplay)
 *    embedded at frame 0 so YouTube Shorts' mobile feed & Shorts tab display the exact custom thumbnail!
 */
export async function generateClipThumbnail(
  options: GenerateThumbnailOptions
): Promise<{
  blob: Blob;
  dataUrl: string;
  coverBlob: Blob;
  coverDataUrl: string;
  plan: ThumbnailDesignPlan;
}> {
  const [plan, customFacecamEl] = await Promise.all([
    fetchAiThumbnailPlan(options),
    options.facecamImageUrl ? loadImage(options.facecamImageUrl) : Promise.resolve(null),
  ]);

  let sourceEl: HTMLVideoElement | HTMLImageElement | null = null;
  if (options.videoUrl) {
    sourceEl = await captureVideoFrame(
      options.videoUrl,
      options.peakRelativeSec,
      plan.frameOffsetPct
    );
  }
  if (!sourceEl && options.coverImageUrl) {
    sourceEl = await loadImage(options.coverImageUrl);
  }

  const partBadge =
    options.totalParts && options.totalParts > 1 && options.partNumber
      ? `PART ${options.partNumber}`
      : undefined;

  // 1. Standard 1280x720 YouTube Data API v3 thumbnail (with prominent Facecam Reaction Card)
  const ytThumb = await renderThumbnailCanvas(
    1280,
    720,
    sourceEl,
    customFacecamEl,
    plan,
    options,
    partBadge
  );

  // 2. Aspect-matched Shorts cover frame embedded at frame 0 of the rendered MP4
  const ratio = options.aspectRatio || '9:16';
  const coverThumb =
    ratio === '16:9'
      ? ytThumb
      : ratio === '1:1'
      ? await renderThumbnailCanvas(1080, 1080, sourceEl, customFacecamEl, plan, options, partBadge)
      : await renderThumbnailCanvas(720, 1280, sourceEl, customFacecamEl, plan, options, partBadge);

  return {
    blob: ytThumb.blob,
    dataUrl: ytThumb.dataUrl,
    coverBlob: coverThumb.blob,
    coverDataUrl: coverThumb.dataUrl,
    plan,
  };
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}
