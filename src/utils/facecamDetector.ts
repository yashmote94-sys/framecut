import type { CropBox } from '../types/studio';
import { clampCropBox } from './facecamLayout';
import { parseApiResponse } from './safeFetch';

export interface FacecamDetectionResult {
  found: boolean;
  box?: CropBox;
  edgeLabel?: string;
  confidence?: number;
  reason?: string;
}

function captureFrameBase64FromElement(
  el: HTMLVideoElement | HTMLImageElement
): string | null {
  const isVideo = el instanceof HTMLVideoElement;
  const srcW = isVideo ? el.videoWidth : el.naturalWidth;
  const srcH = isVideo ? el.videoHeight : el.naturalHeight;
  if (!srcW || !srcH || srcW < 64 || srcH < 64) return null;

  const targetW = 640;
  const targetH = Math.max(180, Math.round((srcH / srcW) * targetW));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.drawImage(el, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    const commaIdx = dataUrl.indexOf(',');
    return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : null;
  } catch {
    return null;
  }
}

async function callDetectFacecamApi(imageBase64: string): Promise<FacecamDetectionResult> {
  const res = await fetch('/api/detect-facecam', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64,
      mimeType: 'image/jpeg',
    }),
  });
  const parsed = await parseApiResponse<any>(res);
  if (!parsed.ok) {
    return {
      found: false,
      reason: parsed.error || 'Could not analyze frame for facecam.',
    };
  }
  const data = parsed.data;
  if (!data?.found || !data?.box) {
    return {
      found: false,
      reason: data?.reason || 'No facecam overlay detected in this frame.',
    };
  }
  return {
    found: true,
    box: clampCropBox({
      x: Number(data.box.x),
      y: Number(data.box.y),
      w: Number(data.box.w),
      h: Number(data.box.h),
    }),
    edgeLabel: String(data.edgeLabel || 'edge'),
    confidence: Number(data.confidence) || 0.85,
  };
}

/**
 * Detects the streamer's webcam / facecam bounding box anywhere along any screen edge
 * from a live <video> element or loaded <img> element.
 */
export async function detectFacecamFromElement(
  el: HTMLVideoElement | HTMLImageElement | null
): Promise<FacecamDetectionResult> {
  if (!el) {
    return { found: false, reason: 'No active video frame available yet.' };
  }
  const base64 = captureFrameBase64FromElement(el);
  if (!base64) {
    return { found: false, reason: 'Video frame is not ready yet — wait 1 second and try again.' };
  }
  return callDetectFacecamApi(base64);
}

/**
 * Loads a sample frame from a video URL (blob or local URL) and runs AI facecam edge detection.
 */
export async function detectFacecamFromVideoUrl(
  videoUrl: string,
  seekSec?: number
): Promise<FacecamDetectionResult> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    let settled = false;
    const finish = (result: FacecamDetectionResult) => {
      if (settled) return;
      settled = true;
      video.pause();
      video.removeAttribute('src');
      video.load();
      resolve(result);
    };

    const timeout = window.setTimeout(() => {
      finish({ found: false, reason: 'Timed out loading frame for facecam detection.' });
    }, 9000);

    const runCapture = async () => {
      window.clearTimeout(timeout);
      try {
        const res = await detectFacecamFromElement(video);
        finish(res);
      } catch (err: any) {
        finish({ found: false, reason: err?.message || 'Facecam detection failed.' });
      }
    };

    video.onloadeddata = () => {
      const targetTime =
        seekSec !== undefined && Number.isFinite(seekSec)
          ? seekSec
          : Number.isFinite(video.duration) && video.duration > 2
          ? Math.min(video.duration * 0.25, 3.0)
          : 0.4;
      if (targetTime > 0.1 && Number.isFinite(video.duration) && targetTime < video.duration) {
        video.onseeked = () => void runCapture();
        try {
          video.currentTime = targetTime;
        } catch {
          void runCapture();
        }
      } else {
        void runCapture();
      }
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      finish({ found: false, reason: 'Could not decode video frame for facecam detection.' });
    };

    video.src = videoUrl;
  });
}
