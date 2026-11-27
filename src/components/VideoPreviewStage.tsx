import React, { useEffect, useRef } from 'react';
import { Play, Pause, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import type {
  AspectRatio,
  CaptionSegment,
  CaptionThemeConfig,
  ClipCandidate,
  CropBox,
  FacecamPosition,
  ReframeMode,
} from '../types/studio';
import { formatTimecode } from '../utils/timecode';
import { getFacecamCropBox, getGameplayCropBox } from '../utils/facecamLayout';

interface VideoPreviewStageProps {
  videoUrl?: string;
  coverImageUrl?: string;
  clip: ClipCandidate;
  aspectRatio: AspectRatio;
  reframeMode: ReframeMode;
  reframeFocusX: number;
  facecamPosition?: FacecamPosition;
  facecamBox?: CropBox;
  gameplayBox?: CropBox;
  captionTheme: CaptionThemeConfig;
  showSafeZone: boolean;
  currentTime: number;
  isPlaying: boolean;
  isMuted: boolean;
  onTimeUpdate: (timeSec: number) => void;
  onTogglePlay: () => void;
  onRestart: () => void;
  onToggleMute: () => void;
  onSeek: (timeSec: number) => void;
  onChangeBounds: (startSec: number, endSec: number) => void;
}

export const VideoPreviewStage: React.FC<VideoPreviewStageProps> = ({
  videoUrl,
  coverImageUrl,
  clip,
  aspectRatio,
  reframeMode,
  reframeFocusX,
  facecamPosition,
  facecamBox,
  gameplayBox,
  captionTheme,
  showSafeZone,
  currentTime,
  isPlaying,
  isMuted,
  onTimeUpdate,
  onTogglePlay,
  onRestart,
  onToggleMute,
  onSeek,
  onChangeBounds,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const facecamVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const clipDuration = Math.max(1, clip.endSec - clip.startSec);
  const relativeTime = Math.max(0, Math.min(clipDuration, currentTime - clip.startSec));

  const viralEdit = clip.viralEdit;
  const viralEnabled = Boolean(viralEdit && viralEdit.enabled !== false);
  const inHookWindow = Boolean(
    viralEnabled &&
      viralEdit?.hookBanner &&
      relativeTime <= Math.min(3.2, clipDuration * 0.4)
  );
  const inPeak = Boolean(
    viralEnabled &&
      viralEdit?.peakMoment &&
      currentTime >= viralEdit.peakMoment.startSec &&
      currentTime <= viralEdit.peakMoment.endSec
  );
  const inTeaser = Boolean(
    viralEnabled &&
      viralEdit?.retentionTeaser &&
      !inHookWindow &&
      !inPeak &&
      clipDuration >= 14 &&
      relativeTime >= clipDuration * 0.36 &&
      relativeTime <= clipDuration * 0.36 + 2.4
  );
  const progressPct = Math.max(0, Math.min(100, (relativeTime / clipDuration) * 100));

  // Sync HTML5 video playback (and facecam stacked mirror) when videoUrl is present
  useEffect(() => {
    const vid = videoRef.current;
    const faceVid = facecamVideoRef.current;
    if (!vid || !videoUrl) return;
    vid.muted = isMuted;
    if (faceVid) faceVid.muted = true;
    if (isPlaying) {
      if (vid.currentTime < clip.startSec || vid.currentTime >= clip.endSec) {
        vid.currentTime = clip.startSec;
      }
      if (faceVid) {
        faceVid.currentTime = vid.currentTime;
        void faceVid.play().catch(() => {});
      }
      void vid.play().catch(() => {});
    } else {
      vid.pause();
      faceVid?.pause();
    }
  }, [isPlaying, videoUrl, isMuted, clip.id, reframeMode]);

  // Keep video elements synced on manual seek
  useEffect(() => {
    const vid = videoRef.current;
    const faceVid = facecamVideoRef.current;
    if (!vid || !videoUrl) return;
    if (Math.abs(vid.currentTime - currentTime) > 0.35) {
      vid.currentTime = currentTime;
    }
    if (faceVid && Math.abs(faceVid.currentTime - currentTime) > 0.25) {
      faceVid.currentTime = currentTime;
    }
  }, [currentTime, videoUrl, reframeMode]);

  // Sync Gemini TTS WAV audio for sample/transcript clips
  useEffect(() => {
    const aud = audioRef.current;
    if (!aud || videoUrl || !clip.audioBase64) return;
    aud.muted = isMuted;
    if (isPlaying) {
      const targetRel = Math.max(0, currentTime - clip.startSec);
      if (Math.abs(aud.currentTime - targetRel) > 0.4) {
        aud.currentTime = Math.min(targetRel, aud.duration || targetRel);
      }
      void aud.play().catch(() => {});
    } else {
      aud.pause();
    }
  }, [isPlaying, clip.audioBase64, videoUrl, isMuted]);

  // Synthetic clock when playing sample/transcript project without <video>
  useEffect(() => {
    if (videoUrl || !isPlaying) return;
    let rafId = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;

      const aud = audioRef.current;
      if (aud && clip.audioBase64 && !aud.paused && Number.isFinite(aud.currentTime)) {
        const mapped = clip.startSec + aud.currentTime;
        if (mapped >= clip.endSec || aud.ended) {
          onTimeUpdate(clip.startSec);
          aud.currentTime = 0;
        } else {
          onTimeUpdate(mapped);
        }
      } else {
        const next = currentTime + dt;
        if (next >= clip.endSec) {
          onTimeUpdate(clip.startSec);
        } else {
          onTimeUpdate(next);
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [videoUrl, isPlaying, currentTime, clip.startSec, clip.endSec, clip.audioBase64, onTimeUpdate]);

  const activeSegment: CaptionSegment | undefined = clip.segments.find(
    (seg) => currentTime >= seg.startSec && currentTime <= seg.endSec
  );

  const stageAspectClass =
    aspectRatio === '9:16'
      ? 'aspect-[9/16] w-[286px] sm:w-[310px]'
      : aspectRatio === '1:1'
      ? 'aspect-square w-[360px] sm:w-[400px]'
      : 'aspect-video w-full max-w-[600px]';

  const captionVerticalClass =
    captionTheme.position === 'top'
      ? 'top-[14%]'
      : captionTheme.position === 'middle'
      ? 'top-1/2 -translate-y-1/2'
      : 'bottom-[16%]';

  const buildCropMediaStyle = (box: CropBox): React.CSSProperties => ({
    position: 'absolute',
    maxWidth: 'none',
    width: `${(1 / box.w) * 100}%`,
    height: `${(1 / box.h) * 100}%`,
    left: `${-(box.x / box.w) * 100}%`,
    top: `${-(box.y / box.h) * 100}%`,
    objectFit: 'cover',
  });

  const activeFaceBox =
    reframeMode === 'face-gameplay' && aspectRatio === '9:16'
      ? getFacecamCropBox(facecamPosition || clip.facecamPosition || 'bottom-left', facecamBox || clip.facecamBox)
      : null;
  const activeGameBox = getGameplayCropBox(
    facecamPosition || clip.facecamPosition || 'bottom-left',
    gameplayBox || clip.gameplayBox
  );

  const renderMediaLayer = () => {
    if (videoUrl) {
      if (activeFaceBox) {
        return (
          <div className="flex h-full w-full flex-col bg-black">
            <div className="relative h-[36%] w-full overflow-hidden border-b border-white/20">
              <video
                ref={facecamVideoRef}
                src={videoUrl}
                muted
                playsInline
                style={buildCropMediaStyle(activeFaceBox)}
              />
            </div>
            <div className="relative h-[64%] w-full overflow-hidden">
              <video
                ref={videoRef}
                src={videoUrl}
                playsInline
                onTimeUpdate={(e) => {
                  const t = e.currentTarget.currentTime;
                  if (t >= clip.endSec) {
                    e.currentTarget.currentTime = clip.startSec;
                    if (facecamVideoRef.current) {
                      facecamVideoRef.current.currentTime = clip.startSec;
                    }
                    onTimeUpdate(clip.startSec);
                  } else {
                    if (
                      facecamVideoRef.current &&
                      Math.abs(facecamVideoRef.current.currentTime - t) > 0.2
                    ) {
                      facecamVideoRef.current.currentTime = t;
                    }
                    onTimeUpdate(t);
                  }
                }}
                style={buildCropMediaStyle(activeGameBox)}
              />
            </div>
          </div>
        );
      }

      if (reframeMode === 'fit-blur') {
        return (
          <>
            <video
              src={videoUrl}
              muted
              playsInline
              className="absolute inset-0 h-full w-full object-cover blur-2xl scale-110 opacity-45 pointer-events-none"
            />
            <video
              ref={videoRef}
              src={videoUrl}
              playsInline
              onTimeUpdate={(e) => {
                const t = e.currentTarget.currentTime;
                if (t >= clip.endSec) {
                  e.currentTarget.currentTime = clip.startSec;
                  onTimeUpdate(clip.startSec);
                } else {
                  onTimeUpdate(t);
                }
              }}
              className="relative z-10 h-full w-full object-contain"
            />
          </>
        );
      }

      return (
        <video
          ref={videoRef}
          src={videoUrl}
          playsInline
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            if (t >= clip.endSec) {
              e.currentTarget.currentTime = clip.startSec;
              onTimeUpdate(clip.startSec);
            } else {
              onTimeUpdate(t);
            }
          }}
          style={{ objectPosition: `${reframeFocusX}% 50%` }}
          className="h-full w-full object-cover"
        />
      );
    }

    // Studio Cover Frame (for Sample / Transcript Projects)
    const subtleScale = isPlaying ? 1 + (relativeTime / clipDuration) * 0.05 : 1;

    if (activeFaceBox && coverImageUrl) {
      return (
        <div className="flex h-full w-full flex-col bg-black">
          <div className="relative h-[36%] w-full overflow-hidden border-b border-white/20">
            <img
              src={coverImageUrl}
              alt={clip.title}
              referrerPolicy="no-referrer"
              style={buildCropMediaStyle(activeFaceBox)}
            />
          </div>
          <div className="relative h-[64%] w-full overflow-hidden">
            <img
              src={coverImageUrl}
              alt={clip.title}
              referrerPolicy="no-referrer"
              style={buildCropMediaStyle(activeGameBox)}
            />
          </div>
        </div>
      );
    }

    if (reframeMode === 'split' && aspectRatio === '9:16' && coverImageUrl) {
      return (
        <div className="flex h-full w-full flex-col gap-0.5 bg-black">
          <div className="relative h-1/2 w-full overflow-hidden">
            <img
              src={coverImageUrl}
              alt={clip.title}
              referrerPolicy="no-referrer"
              style={{ objectPosition: '18% 35%', transform: `scale(${subtleScale})` }}
              className="h-full w-full object-cover transition-transform duration-150"
            />
          </div>
          <div className="relative h-1/2 w-full overflow-hidden">
            <img
              src={coverImageUrl}
              alt={clip.title}
              referrerPolicy="no-referrer"
              style={{ objectPosition: '82% 35%', transform: `scale(${subtleScale})` }}
              className="h-full w-full object-cover transition-transform duration-150"
            />
          </div>
        </div>
      );
    }

    if (reframeMode === 'fit-blur' && coverImageUrl) {
      return (
        <>
          <img
            src={coverImageUrl}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute inset-0 h-full w-full object-cover blur-2xl scale-110 opacity-45"
          />
          <img
            src={coverImageUrl}
            alt={clip.title}
            referrerPolicy="no-referrer"
            className="relative z-10 h-full w-full object-contain"
          />
        </>
      );
    }

    if (coverImageUrl) {
      return (
        <img
          src={coverImageUrl}
          alt={clip.title}
          referrerPolicy="no-referrer"
          style={{
            objectPosition: `${reframeFocusX}% 40%`,
            transform: `scale(${subtleScale})`,
          }}
          className="h-full w-full object-cover transition-transform duration-150"
        />
      );
    }

    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-[#161A25] to-[#090A0D] p-6 text-center">
        <p className="font-display text-lg font-semibold text-white max-w-[24ch]">
          {clip.title}
        </p>
      </div>
    );
  };

  return (
    <div className="flex flex-col items-center justify-center w-full">
      {clip.audioBase64 && !videoUrl && (
        <audio
          ref={audioRef}
          src={`data:audio/wav;base64,${clip.audioBase64}`}
          preload="auto"
        />
      )}

      {/* Video Frame */}
      <div
        className={`relative overflow-hidden rounded-xl border border-white/15 bg-black shadow-2xl ${stageAspectClass}`}
      >
        <div
          className={`h-full w-full transition-all duration-200 ${
            inPeak
              ? 'scale-[1.12] contrast-105 saturate-125'
              : viralEnabled
              ? 'contrast-[1.03] saturate-[1.08]'
              : ''
          }`}
        >
          {renderMediaLayer()}
        </div>

        {/* Contrast scrim for legible captions */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-1/2 bg-gradient-to-t from-black/80 via-black/30 to-transparent"
        />

        {/* Viral Opening Hook Banner (0 - 3.2s) */}
        {inHookWindow && viralEdit?.hookBanner && (
          <div className="pointer-events-none absolute inset-x-3 top-4 z-20 flex justify-center">
            <div className="rounded-lg border border-[#B8FF3B]/70 bg-black/85 px-3 py-1.5 text-center shadow-xl backdrop-blur-sm">
              <span className="font-display text-xs font-extrabold uppercase tracking-wide text-[#B8FF3B]">
                {viralEdit.hookBanner}
              </span>
            </div>
          </div>
        )}

        {/* Mid-Clip Curiosity Retention Teaser */}
        {inTeaser && viralEdit?.retentionTeaser && (
          <div className="pointer-events-none absolute inset-x-3 top-4 z-20 flex justify-center">
            <div className="rounded-lg border border-white/30 bg-black/85 px-3 py-1.5 text-center shadow-xl backdrop-blur-sm">
              <span className="font-display text-[11px] font-extrabold uppercase tracking-wide text-white">
                {viralEdit.retentionTeaser}
              </span>
            </div>
          </div>
        )}

        {/* Peak Moment Callout Badge */}
        {inPeak && viralEdit?.peakMoment?.label && (
          <div className="pointer-events-none absolute inset-x-3 top-14 z-20 flex justify-center">
            <div className="rounded-md bg-[#FF3B5C] px-2.5 py-1 text-center shadow-lg">
              <span className="font-display text-[11px] font-black uppercase tracking-wider text-white">
                {viralEdit.peakMoment.label}
              </span>
            </div>
          </div>
        )}

        {/* Animated Word-by-Word Captions */}
        {activeSegment && (
          <div
            className={`pointer-events-none absolute inset-x-4 z-20 flex flex-col items-center text-center ${captionVerticalClass}`}
          >
            {captionTheme.showSpeakerLabel && activeSegment.speaker && (
              <span
                className="mb-1.5 font-mono-tabular text-[10px] font-semibold tracking-wider uppercase"
                style={{ color: captionTheme.accentColor }}
              >
                {activeSegment.speaker}
              </span>
            )}
            <div
              className={`flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 leading-tight ${
                captionTheme.styleId === 'broadcast-box'
                  ? 'rounded-lg bg-black/85 px-3.5 py-2'
                  : ''
              }`}
              style={{
                fontSize: `${Math.round(
                  (captionTheme.styleId === 'mrbeast'
                    ? 22
                    : captionTheme.styleId === 'clean'
                    ? 18
                    : 20) * captionTheme.fontScale
                )}px`,
                fontFamily:
                  captionTheme.styleId === 'minimal-editorial' || captionTheme.styleId === 'clean'
                    ? 'var(--font-sans)'
                    : 'var(--font-display)',
                fontWeight:
                  captionTheme.styleId === 'minimal-editorial' || captionTheme.styleId === 'clean'
                    ? 700
                    : captionTheme.styleId === 'mrbeast' || captionTheme.styleId === 'impact'
                    ? 900
                    : 800,
              }}
            >
              {(activeSegment.words.length > 0
                ? activeSegment.words
                : activeSegment.text.split(/\s+/).map((w) => ({
                    text: w,
                    startSec: activeSegment.startSec,
                    endSec: activeSegment.endSec,
                    emphasis: false,
                  }))
              ).map((word, idx) => {
                const isWordActive =
                  currentTime >= word.startSec && currentTime <= word.endSec;
                const isSpoken = currentTime > word.endSec;
                const display = captionTheme.uppercase
                  ? word.text.toUpperCase()
                  : word.text;

                if (captionTheme.styleId === 'karaoke') {
                  return (
                    <span
                      key={`${idx}-${word.text}`}
                      className="rounded px-1.5 py-0.5 transition-colors duration-75"
                      style={{
                        backgroundColor: isWordActive
                          ? captionTheme.accentColor
                          : 'transparent',
                        color: isWordActive
                          ? '#090A0D'
                          : isSpoken
                          ? '#FFFFFF'
                          : 'rgba(255,255,255,0.65)',
                      }}
                    >
                      {display}
                    </span>
                  );
                }

                const isPopStyle =
                  captionTheme.styleId === 'bold-pop' ||
                  captionTheme.styleId === 'gta-neon' ||
                  captionTheme.styleId === 'hormozi' ||
                  captionTheme.styleId === 'mrbeast' ||
                  captionTheme.styleId === 'impact';
                const highlight = isWordActive || (word.emphasis && isPopStyle);

                const textShadow =
                  captionTheme.styleId === 'gta-neon'
                    ? highlight
                      ? `0 0 14px ${captionTheme.accentColor}, 0 2px 0 #12041A, 0 -2px 0 #12041A, 2px 0 0 #12041A, -2px 0 0 #12041A`
                      : '0 2px 0 #12041A, 0 -2px 0 #12041A, 2px 0 0 #12041A, -2px 0 0 #12041A, 0 4px 12px rgba(0,0,0,0.9)'
                    : captionTheme.styleId === 'mrbeast'
                    ? '0 3px 0 #000, 0 -3px 0 #000, 3px 0 0 #000, -3px 0 0 #000, 2px 2px 0 #000, -2px -2px 0 #000, 0 6px 12px rgba(0,0,0,0.95)'
                    : isPopStyle
                    ? '0 2px 0 #000, 0 -2px 0 #000, 2px 0 0 #000, -2px 0 0 #000, 0 4px 10px rgba(0,0,0,0.9)'
                    : '0 2px 8px rgba(0,0,0,0.85)';

                return (
                  <span
                    key={`${idx}-${word.text}`}
                    className="transition-transform duration-75"
                    style={{
                      color: highlight ? captionTheme.accentColor : '#FFFFFF',
                      transform:
                        isWordActive && isPopStyle
                          ? captionTheme.styleId === 'mrbeast' || captionTheme.styleId === 'gta-neon'
                            ? 'scale(1.12)'
                            : 'scale(1.08)'
                          : 'scale(1)',
                      textShadow,
                    }}
                  >
                    {display}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Retention Progress Bar */}
        {viralEnabled && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-1.5 bg-white/15">
            <div
              className="h-full transition-[width] duration-75"
              style={{
                width: `${progressPct}%`,
                backgroundColor: captionTheme.accentColor || '#B8FF3B',
              }}
            />
          </div>
        )}

        {/* Safe Zone Overlay Guide */}
        {showSafeZone && aspectRatio === '9:16' && (
          <div className="pointer-events-none absolute inset-0 z-30 border-y-[52px] border-r-[48px] border-l-[12px] border-amber-400/20">
            <div className="h-full w-full border border-dashed border-amber-300/60" />
          </div>
        )}
      </div>

      {/* Transport & Trim Controls */}
      <div className="mt-5 w-full max-w-[540px] rounded-xl border border-white/10 bg-[#12141A] p-4">
        <div className="flex items-center justify-between gap-4 mb-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#B8FF3B] text-[#090A0D] hover:bg-[#c8ff63] transition-colors shrink-0"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={onRestart}
              aria-label="Restart clip"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#090A0D] text-slate-300 hover:text-white transition-colors shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#090A0D] text-slate-300 hover:text-white transition-colors shrink-0"
            >
              {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>
          </div>

          <div className="font-mono-tabular text-xs text-slate-300">
            <span className="text-white font-medium">{formatTimecode(relativeTime, true)}</span>
            <span className="text-slate-500 mx-1">/</span>
            <span>{formatTimecode(clipDuration, true)}</span>
          </div>
        </div>

        {/* Scrubber */}
        <input
          type="range"
          aria-label="Clip playback scrubber"
          min={clip.startSec}
          max={clip.endSec}
          step={0.05}
          value={Math.min(clip.endSec, Math.max(clip.startSec, currentTime))}
          onChange={(e) => onSeek(Number(e.target.value))}
          className="w-full accent-[#B8FF3B] cursor-pointer"
        />

        {/* In / Out Trim Controls */}
        <div className="mt-3 grid grid-cols-2 gap-3 pt-3 border-t border-white/10">
          <label className="flex items-center justify-between gap-2 text-xs text-slate-400">
            <span>Trim Start</span>
            <div className="flex items-center gap-1.5 font-mono-tabular text-white">
              <button
                type="button"
                onClick={() =>
                  onChangeBounds(Math.max(0, clip.startSec - 1), clip.endSec)
                }
                className="rounded border border-white/10 bg-[#090A0D] px-1.5 py-0.5 hover:border-white/25"
              >
                -1s
              </button>
              <span>{formatTimecode(clip.startSec)}</span>
              <button
                type="button"
                onClick={() =>
                  onChangeBounds(
                    Math.min(clip.endSec - 4, clip.startSec + 1),
                    clip.endSec
                  )
                }
                className="rounded border border-white/10 bg-[#090A0D] px-1.5 py-0.5 hover:border-white/25"
              >
                +1s
              </button>
            </div>
          </label>

          <label className="flex items-center justify-between gap-2 text-xs text-slate-400">
            <span>Trim End</span>
            <div className="flex items-center gap-1.5 font-mono-tabular text-white">
              <button
                type="button"
                onClick={() =>
                  onChangeBounds(
                    clip.startSec,
                    Math.max(clip.startSec + 4, clip.endSec - 1)
                  )
                }
                className="rounded border border-white/10 bg-[#090A0D] px-1.5 py-0.5 hover:border-white/25"
              >
                -1s
              </button>
              <span>{formatTimecode(clip.endSec)}</span>
              <button
                type="button"
                onClick={() => onChangeBounds(clip.startSec, clip.endSec + 1)}
                className="rounded border border-white/10 bg-[#090A0D] px-1.5 py-0.5 hover:border-white/25"
              >
                +1s
              </button>
            </div>
          </label>
        </div>
      </div>
    </div>
  );
};
