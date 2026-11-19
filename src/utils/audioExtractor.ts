/**
 * Extracts a compact 16kHz mono PCM WAV file from a browser File (MP4, WebM, MOV, MP3, WAV, M4A)
 * so large 1080p video files upload in seconds for Gemini transcription.
 */

export async function getMediaDuration(file: File, fallbackSec = 60): Promise<number> {
  return new Promise((resolve) => {
    const isAudio = file.type.startsWith('audio/');
    const el = document.createElement(isAudio ? 'audio' : 'video');
    const url = URL.createObjectURL(file);
    let settled = false;
    const finish = (dur: number) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(dur) && dur > 0 ? dur : fallbackSec);
    };

    const timer = window.setTimeout(() => finish(fallbackSec), 2000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        clearTimeout(timer);
        finish(el.duration);
        return;
      }
      // MediaRecorder WebM blobs often report Infinity until sought to end
      el.ontimeupdate = () => {
        el.ontimeupdate = null;
        clearTimeout(timer);
        finish(el.duration);
      };
      el.currentTime = 1e10;
    };
    el.onerror = () => {
      clearTimeout(timer);
      finish(fallbackSec);
    };
    el.src = url;
  });
}

function encodeWav16kMono(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export async function prepareMediaForTranscription(
  file: File,
  fallbackDurationSec = 60
): Promise<{ blob: Blob; filename: string; durationSec: number }> {
  let durationSec = await getMediaDuration(file, fallbackDurationSec);

  // Try decoding and downsampling to 16kHz mono WAV (approx 1.9 MB/min)
  try {
    const arrayBuffer = await file.arrayBuffer();
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    await ctx.close();

    if (Number.isFinite(decoded.duration) && decoded.duration > 0) {
      durationSec = decoded.duration;
    }

    // Limit to 12 minutes max for safe memory/payload (~22 MB WAV)
    const maxSec = Math.min(decoded.duration, 720);
    const targetSampleRate = 16000;
    const frameCount = Math.max(1, Math.floor(maxSec * targetSampleRate));

    const offline = new OfflineAudioContext(1, frameCount, targetSampleRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);

    const rendered = await offline.startRendering();
    const channelData = rendered.getChannelData(0);
    const wavBlob = encodeWav16kMono(channelData, targetSampleRate);

    return {
      blob: wavBlob,
      filename: `${file.name.replace(/\.[^/.]+$/, '')}.wav`,
      durationSec,
    };
  } catch {
    // Fallback: send original file if <= 25MB
    if (file.size <= 25 * 1024 * 1024) {
      return {
        blob: file,
        filename: file.name,
        durationSec,
      };
    }
    throw new Error(
      'Unable to extract audio track from this video codec in-browser, and the raw file exceeds 25 MB. Try an MP4/WebM with AAC/Opus audio or a file under 25 MB.'
    );
  }
}
