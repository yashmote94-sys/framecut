import type {
  CaptionLanguage,
  CaptionStyleId,
  CropBox,
  FacecamPosition,
  ReframeMode,
} from '../types/studio';

export const FACECAM_PRESETS: {
  id: FacecamPosition;
  label: string;
  shortLabel: string;
}[] = [
  { id: 'auto', label: 'Auto AI Detect', shortLabel: '✦ Auto AI' },
  { id: 'top-left', label: 'Top-left', shortLabel: '↖ Top-left' },
  { id: 'top-centre', label: 'Top-center', shortLabel: '↑ Top-center' },
  { id: 'top-right', label: 'Top-right', shortLabel: '↗ Top-right' },
  { id: 'mid-left', label: 'Left-center edge', shortLabel: '← Mid-left' },
  { id: 'mid-right', label: 'Right-center edge', shortLabel: 'Mid-right →' },
  { id: 'bottom-left', label: 'Bottom-left', shortLabel: '↙ Bot-left' },
  { id: 'bottom-centre', label: 'Bottom-center', shortLabel: '↓ Bot-center' },
  { id: 'bottom-right', label: 'Bottom-right', shortLabel: '↘ Bot-right' },
  { id: 'none', label: 'No facecam', shortLabel: 'No cam' },
];

/**
 * 3x3 visual screen-perimeter grid matching a 16:9 frame:
 * Row 1: Top-left, Top-center, Top-right
 * Row 2: Mid-left edge, Auto AI Detect, Mid-right edge
 * Row 3: Bottom-left, Bottom-center, Bottom-right
 */
export const FACECAM_EDGE_GRID: {
  id: FacecamPosition;
  label: string;
  shortLabel: string;
}[] = [
  { id: 'top-left', label: 'Top-left corner', shortLabel: '↖ Top-L' },
  { id: 'top-centre', label: 'Top-center edge', shortLabel: '↑ Top-C' },
  { id: 'top-right', label: 'Top-right corner', shortLabel: '↗ Top-R' },
  { id: 'mid-left', label: 'Left-center edge', shortLabel: '← Mid-L' },
  { id: 'auto', label: 'Auto AI detect anywhere on edges', shortLabel: '✦ Auto AI' },
  { id: 'mid-right', label: 'Right-center edge', shortLabel: 'Mid-R →' },
  { id: 'bottom-left', label: 'Bottom-left corner', shortLabel: '↙ Bot-L' },
  { id: 'bottom-centre', label: 'Bottom-center edge', shortLabel: '↓ Bot-C' },
  { id: 'bottom-right', label: 'Bottom-right corner', shortLabel: '↘ Bot-R' },
];

export const LAYOUT_OPTIONS: {
  id: ReframeMode;
  label: string;
  desc: string;
}[] = [
  { id: 'face-gameplay', label: 'Face + Gameplay', desc: 'Facecam on top, game below' },
  { id: 'fit-blur', label: 'Blurred Fill', desc: 'Keep wider frame over blur' },
  { id: 'fill', label: 'Fill Screen', desc: 'Bold centre crop' },
  { id: 'split', label: 'Dual Split', desc: 'Left & right stacked split' },
];

export const CAPTION_STYLE_PRESETS: {
  id: CaptionStyleId;
  label: string;
  desc: string;
  defaultAccent: string;
}[] = [
  {
    id: 'gta-neon',
    label: 'GTA Neon',
    desc: 'Vibrant neon pink/cyan glow with spoken-word pop',
    defaultAccent: '#FF3E9D',
  },
  {
    id: 'hormozi',
    label: 'Hormozi',
    desc: 'Heavy viral punchline pop with high-contrast word highlight',
    defaultAccent: '#B8FF3B',
  },
  {
    id: 'mrbeast',
    label: 'MrBeast',
    desc: 'Ultra-thick outlined impact text with golden emphasis',
    defaultAccent: '#FACC15',
  },
  {
    id: 'impact',
    label: 'Impact',
    desc: 'Classic bold gaming uppercase with heavy black stroke',
    defaultAccent: '#38BDF8',
  },
  {
    id: 'clean',
    label: 'Clean',
    desc: 'Crisp modern editorial subtitle with soft shadow',
    defaultAccent: '#FFFFFF',
  },
  {
    id: 'karaoke',
    label: 'Karaoke Fill',
    desc: 'Solid accent pill highlights every spoken word',
    defaultAccent: '#B8FF3B',
  },
  {
    id: 'broadcast-box',
    label: 'Broadcast Box',
    desc: 'Translucent studio backdrop behind crisp captions',
    defaultAccent: '#B8FF3B',
  },
];

export const CAPTION_LANGUAGE_OPTIONS: {
  id: CaptionLanguage;
  label: string;
  hint: string;
}[] = [
  { id: 'auto', label: 'Auto (Hindi → Hinglish)', hint: 'Hindi speech in Roman Hinglish, English in English' },
  { id: 'hinglish', label: 'Hinglish', hint: 'Always write spoken Hindi in Roman letters' },
  { id: 'hindi', label: 'हिन्दी (Hindi)', hint: 'Devanagari Hindi script captions' },
  { id: 'english', label: 'English', hint: 'Clean English captions' },
];

export function clampCropBox(box: CropBox): CropBox {
  const w = Math.min(1, Math.max(0.1, Number(box.w) || 0.28));
  const h = Math.min(1, Math.max(0.1, Number(box.h) || 0.36));
  const x = Math.min(1 - w, Math.max(0, Number(box.x) || 0));
  const y = Math.min(1 - h, Math.max(0, Number(box.y) || 0));
  return {
    x: Number(x.toFixed(4)),
    y: Number(y.toFixed(4)),
    w: Number(w.toFixed(4)),
    h: Number(h.toFixed(4)),
  };
}

/**
 * Returns normalized 0..1 source crop box for the streamer's webcam in a 16:9 frame.
 * Supports all 8 screen edge & corner positions, AI auto-detected boxes, and custom user-drawn boxes.
 */
export function getFacecamCropBox(
  position: FacecamPosition | undefined,
  customBox?: CropBox
): CropBox | null {
  if (!position || position === 'none') return null;
  if ((position === 'custom' || position === 'auto') && customBox) {
    return clampCropBox(customBox);
  }
  switch (position) {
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
    case 'bottom-left':
      return { x: 0.0, y: 0.64, w: 0.28, h: 0.36 };
    case 'bottom-centre':
      return { x: 0.36, y: 0.64, w: 0.28, h: 0.36 };
    case 'bottom-right':
      return { x: 0.72, y: 0.64, w: 0.28, h: 0.36 };
    case 'auto':
    default:
      return { x: 0.0, y: 0.64, w: 0.28, h: 0.36 };
  }
}

/**
 * Returns normalized 0..1 source crop box for the gameplay area (center-focused 16:9 action zone).
 * Slightly shifts away from mid-left / mid-right edge cams so the gameplay pane avoids duplicating the webcam.
 */
export function getGameplayCropBox(
  position: FacecamPosition | undefined,
  customBox?: CropBox
): CropBox {
  if (position === 'custom' && customBox) {
    return clampCropBox(customBox);
  }
  if (position === 'mid-left') {
    return { x: 0.24, y: 0.05, w: 0.72, h: 0.90 };
  }
  if (position === 'mid-right') {
    return { x: 0.04, y: 0.05, w: 0.72, h: 0.90 };
  }
  if (position === 'top-centre') {
    return { x: 0.16, y: 0.16, w: 0.68, h: 0.82 };
  }
  if (position === 'bottom-centre') {
    return { x: 0.16, y: 0.02, w: 0.68, h: 0.82 };
  }
  // Center gameplay region that frames the main action cleanly in the bottom 64% vertical pane
  return { x: 0.16, y: 0.05, w: 0.68, h: 0.90 };
}
