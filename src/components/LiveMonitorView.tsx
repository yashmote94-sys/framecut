import React, { useEffect, useRef, useState } from 'react';
import {
  Radio,
  Square,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Loader2,
  UploadCloud,
  Download,
  Scissors,
  Tv,
  Youtube,
  Subtitles,
  RefreshCw,
  Copy,
  Check,
  Image as ImageIcon,
  ListOrdered,
  Crop,
  Sparkles,
} from 'lucide-react';
import type {
  AspectRatio,
  CaptionLanguage,
  CaptionStyleId,
  CaptionThemeConfig,
  ClipAnalysisMode,
  ClipCandidate,
  CropBox,
  ExportedClipItem,
  FacecamPosition,
  LinkedTwitchChannel,
  LinkedYouTubeChannel,
  LiveClipResult,
  LiveFeedEvent,
  ReframeMode,
  StreamPlatform,
  StudioProject,
} from '../types/studio';
import {
  CAPTION_LANGUAGE_OPTIONS,
  CAPTION_STYLE_PRESETS,
  FACECAM_EDGE_GRID,
  LAYOUT_OPTIONS,
  clampCropBox,
  getFacecamCropBox,
} from '../utils/facecamLayout';
import {
  detectFacecamFromElement,
  detectFacecamFromVideoUrl,
} from '../utils/facecamDetector';
import { prepareMediaForTranscription } from '../utils/audioExtractor';
import { detectBlobMediaFormat, renderAndExportClip } from '../utils/videoExporter';
import { parseApiResponse } from '../utils/safeFetch';
import { formatDurationCompact, generateSrt } from '../utils/timecode';
import {
  buildYouTubeDescription,
  detectGameFromText,
  inferStreamerFromInput,
  mergeVideoHashtags,
} from '../utils/hashtags';
import {
  ensureFreshYouTubeToken,
  fetchOwnActiveYouTubeBroadcast,
  fetchYouTubeChannelDirect,
  getYouTubeAccessToken,
  getYouTubeTokenMinutesRemaining,
  initYouTubeAuth,
  isYouTubeAuthExpiredError,
  isYouTubeTokenExpired,
  onYouTubeChannelChanged,
  onYouTubeTokenExpired,
  onYouTubeTokenRenewed,
  refreshYouTubeToken,
  signInWithYouTube,
  signOutYouTube,
  trySilentRefreshYouTubeToken,
  uploadVideoToYouTubeDirect,
  uploadYouTubeThumbnailDirect,
} from '../utils/youtubeAuth';
import { dataUrlToBlob, generateClipThumbnail } from '../utils/thumbnailGenerator';

interface LiveMonitorViewProps {
  captionTheme: CaptionThemeConfig;
  onUpdateCaptionTheme: (theme: CaptionThemeConfig) => void;
  onClipExported: (item: ExportedClipItem) => void;
  onOpenClipInEditor: (project: StudioProject) => void;
  onMonitoringStateChange: (active: boolean) => void;
}

interface PendingConfirmAction {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
}

export const LiveMonitorView: React.FC<LiveMonitorViewProps> = ({
  captionTheme,
  onUpdateCaptionTheme,
  onClipExported,
  onOpenClipInEditor,
  onMonitoringStateChange,
}) => {
  // Linked channels state
  const [ytChannel, setYtChannel] = useState<LinkedYouTubeChannel | null>(null);
  const [ytConnecting, setYtConnecting] = useState(false);
  const [ytError, setYtError] = useState<{ message: string; helpUrl?: string } | null>(null);
  const [ytSessionExpired, setYtSessionExpired] = useState(false);
  const [ytMinutesLeft, setYtMinutesLeft] = useState<number>(0);
  const [ytAutoRenewEnabled, setYtAutoRenewEnabled] = useState(true);
  const [ytAutoRenewing, setYtAutoRenewing] = useState(false);
  const [ytAutoRenewCount, setYtAutoRenewCount] = useState(0);
  const [ytAutoRenewPopupBlocked, setYtAutoRenewPopupBlocked] = useState(false);
  const [ytAutoRenewNote, setYtAutoRenewNote] = useState<string | null>(null);
  const [retryingAllFailed, setRetryingAllFailed] = useState(false);
  const [backendAuthExpired, setBackendAuthExpired] = useState(false);
  const [failedChunkCount, setFailedChunkCount] = useState(0);
  const [twitchChannel, setTwitchChannel] = useState<LinkedTwitchChannel | null>(null);
  const [twitchConnecting, setTwitchConnecting] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [capturePolicyBlocked, setCapturePolicyBlocked] = useState(false);
  const isEmbeddedIframe =
    typeof window !== 'undefined' && (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

  // Stream monitor configuration
  const [platform, setPlatform] = useState<StreamPlatform>('youtube');
  const [streamInput, setStreamInput] = useState('');
  const [hlsUrl, setHlsUrl] = useState('');
  const [captureSource, setCaptureSource] = useState<'tab-capture' | 'hls-ffmpeg'>('tab-capture');
  const [chunkDurationSec, setChunkDurationSec] = useState(120);
  const [minViralityScore, setMinViralityScore] = useState(72);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [reframeMode, setReframeMode] = useState<ReframeMode>('face-gameplay');
  const [facecamPosition, setFacecamPosition] = useState<FacecamPosition>('auto');
  const [customFacecamBox, setCustomFacecamBox] = useState<CropBox | null>(null);
  const [isDrawingFacecam, setIsDrawingFacecam] = useState(false);
  const [facecamDragStart, setFacecamDragStart] = useState<{ x: number; y: number } | null>(null);
  const [detectingFacecam, setDetectingFacecam] = useState(false);
  const [facecamDetectHint, setFacecamDetectHint] = useState<string | null>(null);
  const [analysisMode, setAnalysisMode] = useState<ClipAnalysisMode>('deep');
  const [streamerName, setStreamerName] = useState('');
  const [gameName, setGameName] = useState('');
  const [topicKeywords, setTopicKeywords] = useState('');
  const [autoCaption, setAutoCaption] = useState(true);
  const [viralEditsEnabled, setViralEditsEnabled] = useState(true);
  const [autoThumbnail, setAutoThumbnail] = useState(true);
  const [autoStopOnEnd, setAutoStopOnEnd] = useState(true);
  const [endCountdownSec, setEndCountdownSec] = useState<number | null>(null);
  const [customFacecamPhotoUrl, setCustomFacecamPhotoUrl] = useState<string | null>(null);
  const [autoUploadYouTube, setAutoUploadYouTube] = useState(false);
  const [maxShortsToUpload, setMaxShortsToUpload] = useState<number | null>(10);
  const [stopRecordingAtUploadLimit, setStopRecordingAtUploadLimit] = useState(false);
  const [uploadingQueue, setUploadingQueue] = useState(false);
  const [queueUploadProgress, setQueueUploadProgress] = useState<string | null>(null);
  const [autoUploadTwitch, setAutoUploadTwitch] = useState(false);
  const [youtubePrivacy, setYoutubePrivacy] = useState<'private' | 'unlisted' | 'public'>('private');
  const [regeneratingThumbId, setRegeneratingThumbId] = useState<string | null>(null);
  const [uploadingThumbId, setUploadingThumbId] = useState<string | null>(null);
  const [copiedCommentId, setCopiedCommentId] = useState<string | null>(null);

  // Stream / pre-recorded video metadata
  const [checkingLive, setCheckingLive] = useState(false);
  const [streamMeta, setStreamMeta] = useState<{
    isLive: boolean;
    mediaType?: 'live' | 'vod';
    platformName?: string;
    title: string;
    watchUrl: string;
    thumbnailUrl?: string;
    viewerCount?: number;
    broadcasterId?: string;
    streamerName?: string;
    gameName?: string;
  } | null>(null);

  // Runtime monitor state
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [events, setEvents] = useState<LiveFeedEvent[]>([]);
  const [liveClips, setLiveClips] = useState<LiveClipResult[]>([]);
  const [confirmAction, setConfirmAction] = useState<PendingConfirmAction | null>(null);

  // Refs for tab capture & rolling recorder
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const stopFlagRef = useRef(false);
  const activeStopChunkRef = useRef<(() => void) | null>(null);
  const currentChunkActiveSecRef = useRef(0);
  const autoStoppedByEndRef = useRef(false);
  const autoStopCleanupRef = useRef<(() => void) | null>(null);
  const facecamPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const chunkCounterRef = useRef(0);
  const failedChunksRef = useRef<Map<number, { videoBlob: Blob; audioBlob?: Blob | null }>>(
    new Map()
  );
  const autoUploadYtRef = useRef(autoUploadYouTube);
  const ytAutoRenewEnabledRef = useRef(ytAutoRenewEnabled);
  const ytAutoRenewPopupBlockedRef = useRef(ytAutoRenewPopupBlocked);
  const lastSilentRenewAttemptAtRef = useRef(0);
  const lastGestureRenewAtRef = useRef(0);
  const retryingAllFailedRef = useRef(false);
  const maxShortsToUploadRef = useRef<number | null>(maxShortsToUpload);
  const stopRecordingAtUploadLimitRef = useRef(stopRecordingAtUploadLimit);
  const liveClipsRef = useRef<LiveClipResult[]>(liveClips);
  const reservedAutoUploadsRef = useRef<Set<string>>(new Set());
  const stopQueueUploadRef = useRef(false);
  const autoUploadTwRef = useRef(autoUploadTwitch);
  const ytPrivacyRef = useRef(youtubePrivacy);
  const ytChannelRef = useRef(ytChannel);
  const twitchChannelRef = useRef(twitchChannel);
  const platformRef = useRef(platform);
  const streamInputRef = useRef(streamInput);
  const streamMetaRef = useRef(streamMeta);
  const streamerNameRef = useRef(streamerName);
  const gameNameRef = useRef(gameName);
  const autoCaptionRef = useRef(autoCaption);
  const viralEditsEnabledRef = useRef(viralEditsEnabled);
  const autoThumbnailRef = useRef(autoThumbnail);
  const autoStopOnEndRef = useRef(autoStopOnEnd);
  const customFacecamPhotoUrlRef = useRef(customFacecamPhotoUrl);
  const captionThemeRef = useRef(captionTheme);
  const aspectRatioRef = useRef(aspectRatio);
  const reframeModeRef = useRef(reframeMode);
  const facecamPositionRef = useRef(facecamPosition);
  const customFacecamBoxRef = useRef<CropBox | null>(customFacecamBox);
  const autoDetectedFacecamSessionRef = useRef(false);
  const previewOverlayRef = useRef<HTMLDivElement | null>(null);
  const miniPadRef = useRef<HTMLDivElement | null>(null);
  const analysisModeRef = useRef(analysisMode);
  const minViralityScoreRef = useRef(minViralityScore);
  const topicKeywordsRef = useRef(topicKeywords);

  useEffect(() => {
    autoUploadYtRef.current = autoUploadYouTube;
    ytAutoRenewEnabledRef.current = ytAutoRenewEnabled;
    ytAutoRenewPopupBlockedRef.current = ytAutoRenewPopupBlocked;
    maxShortsToUploadRef.current = maxShortsToUpload;
    stopRecordingAtUploadLimitRef.current = stopRecordingAtUploadLimit;
    liveClipsRef.current = liveClips;
    autoUploadTwRef.current = autoUploadTwitch;
    ytPrivacyRef.current = youtubePrivacy;
    ytChannelRef.current = ytChannel;
    twitchChannelRef.current = twitchChannel;
    platformRef.current = platform;
    streamInputRef.current = streamInput;
    streamMetaRef.current = streamMeta;
    streamerNameRef.current = streamerName;
    gameNameRef.current = gameName;
    autoCaptionRef.current = autoCaption;
    viralEditsEnabledRef.current = viralEditsEnabled;
    autoThumbnailRef.current = autoThumbnail;
    autoStopOnEndRef.current = autoStopOnEnd;
    customFacecamPhotoUrlRef.current = customFacecamPhotoUrl;
    captionThemeRef.current = captionTheme;
    aspectRatioRef.current = aspectRatio;
    reframeModeRef.current = reframeMode;
    facecamPositionRef.current = facecamPosition;
    customFacecamBoxRef.current = customFacecamBox;
    analysisModeRef.current = analysisMode;
    minViralityScoreRef.current = minViralityScore;
    topicKeywordsRef.current = topicKeywords;
  }, [
    autoUploadYouTube,
    ytAutoRenewEnabled,
    ytAutoRenewPopupBlocked,
    maxShortsToUpload,
    stopRecordingAtUploadLimit,
    liveClips,
    autoUploadTwitch,
    youtubePrivacy,
    ytChannel,
    twitchChannel,
    platform,
    streamInput,
    streamMeta,
    streamerName,
    gameName,
    autoCaption,
    viralEditsEnabled,
    autoThumbnail,
    autoStopOnEnd,
    customFacecamPhotoUrl,
    captionTheme,
    aspectRatio,
    reframeMode,
    facecamPosition,
    customFacecamBox,
    analysisMode,
    minViralityScore,
    topicKeywords,
  ]);

  const pushEvent = (
    stage: LiveFeedEvent['stage'],
    message: string,
    extra?: Partial<LiveFeedEvent>
  ) => {
    setEvents((prev) => [
      {
        id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toLocaleTimeString(),
        stage,
        message,
        ...extra,
      },
      ...prev.slice(0, 49),
    ]);
  };

  // Load YouTube & Twitch linked status on mount (direct Google API via CORS avoids proxy 403)
  const fetchLinkedYouTubeChannel = async (token: string, email?: string) => {
    const channel = await fetchYouTubeChannelDirect(token, email);
    setYtError(null);
    setYtSessionExpired(false);
    setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
    setYtChannel(channel);
  };

  const fetchLinkedTwitchChannel = async () => {
    try {
      const res = await fetch('/api/auth/twitch/me');
      const parsed = await parseApiResponse(res);
      if (parsed.ok && parsed.data?.connected && parsed.data?.channel) {
        setTwitchChannel(parsed.data.channel);
      } else {
        setTwitchChannel(null);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const unsub = initYouTubeAuth(
      (user, token) => {
        void fetchLinkedYouTubeChannel(token, user.email || undefined).catch((err: any) => {
          setYtError({ message: err?.message || 'Could not verify YouTube channel.', helpUrl: err?.helpUrl });
        });
      },
      () => {
        setYtChannel(null);
        setYtSessionExpired(false);
        setYtMinutesLeft(0);
        setAutoUploadYouTube(false);
      }
    );
    const unsubExpired = onYouTubeTokenExpired(() => {
      setYtSessionExpired(true);
      setYtMinutesLeft(0);
    });
    const unsubRenewed = onYouTubeTokenRenewed(() => {
      setYtSessionExpired(false);
      setYtAutoRenewPopupBlocked(false);
      setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
      setYtAutoRenewCount((c) => c + 1);
    });
    const unsubChannel = onYouTubeChannelChanged((channel) => {
      setYtChannel(channel);
      if (channel) {
        setYtError(null);
        setYtSessionExpired(false);
        setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
      } else {
        setYtSessionExpired(false);
        setYtMinutesLeft(0);
        setAutoUploadYouTube(false);
      }
    });
    void fetchLinkedTwitchChannel();

    const handlePopupMessage = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin &&
        !event.origin.endsWith('.run.app') &&
        !event.origin.includes('localhost')
      ) {
        return;
      }
      if (event.data?.type === 'TWITCH_OAUTH_SUCCESS') {
        void fetchLinkedTwitchChannel();
        pushEvent('monitor', 'Twitch channel linked successfully.');
      }
    };
    window.addEventListener('message', handlePopupMessage);

    return () => {
      unsub();
      unsubExpired();
      unsubRenewed();
      unsubChannel();
      window.removeEventListener('message', handlePopupMessage);
    };
  }, []);

  // Infinite-duration YouTube session keep-alive:
  // Automatically renews the 60-minute Google upload token silently ~10 minutes BEFORE expiry
  // so multi-hour streams keep auto-uploading Shorts continuously until the broadcast ends.
  useEffect(() => {
    if (!ytChannel) {
      setYtMinutesLeft(0);
      return;
    }

    const runProactiveRenewal = async (forceNow = false) => {
      const mins = getYouTubeTokenMinutesRemaining();
      setYtMinutesLeft(mins);
      const expired = isYouTubeTokenExpired();
      if (expired) {
        setYtSessionExpired(true);
      }

      if (!ytAutoRenewEnabledRef.current) return;
      if (!forceNow && !expired && mins > 10) return;

      const now = Date.now();
      if (!forceNow && now - lastSilentRenewAttemptAtRef.current < 90_000) return;
      lastSilentRenewAttemptAtRef.current = now;

      setYtAutoRenewing(true);
      try {
        const res = await trySilentRefreshYouTubeToken({ timeoutMs: 12_000 });
        if (res.ok && res.accessToken) {
          setYtSessionExpired(false);
          setYtAutoRenewPopupBlocked(false);
          setYtAutoRenewNote('Auto-renewed silently for another 60 minutes');
          setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
          pushEvent(
            'monitor',
            'YouTube session auto-renewed silently (+60m) — continuous Shorts uploads active.'
          );
          const queuedFailed = liveClipsRef.current.filter(
            (c) => c.status === 'upload-error' && !c.uploadUrl
          );
          if (queuedFailed.length > 0 && autoUploadYtRef.current) {
            pushEvent(
              'upload',
              `Session renewed — automatically resuming ${queuedFailed.length} queued Short(s)...`
            );
            void handleRetryAllFailedUploads(res.accessToken);
          }
        } else if (res.popupBlocked) {
          setYtAutoRenewPopupBlocked(true);
          setYtAutoRenewNote(
            'Browser blocked background auto-renew popup — allow popups for this site once for hands-free infinite sessions.'
          );
        }
      } finally {
        setYtAutoRenewing(false);
      }
    };

    void runProactiveRenewal(false);
    const id = window.setInterval(() => {
      void runProactiveRenewal(false);
    }, 20_000);

    // If background renewal was blocked while idle, the first click/tap on the page
    // (outside interactive buttons like Disconnect/Refresh) triggers silent renewal
    // and auto-uploads all queued Shorts!
    const handleGestureRenew = (evt: PointerEvent) => {
      if (!ytAutoRenewEnabledRef.current || !ytAutoRenewPopupBlockedRef.current) return;
      const target = evt.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, textarea')) return;
      const now = Date.now();
      if (now - lastGestureRenewAtRef.current < 30_000) return;
      const mins = getYouTubeTokenMinutesRemaining();
      if (isYouTubeTokenExpired() || mins <= 10) {
        lastGestureRenewAtRef.current = now;
        lastSilentRenewAttemptAtRef.current = 0;
        void runProactiveRenewal(true);
      }
    };
    window.addEventListener('pointerdown', handleGestureRenew, { passive: true });

    return () => {
      window.clearInterval(id);
      window.removeEventListener('pointerdown', handleGestureRenew);
    };
  }, [ytChannel]);

  // WebSocket live monitor channel with auto-reconnect & heartbeat
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let closedByUnmount = false;
    let attempt = 0;

    const connect = () => {
      if (closedByUnmount) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/live-monitor`);

      ws.onopen = () => {
        attempt = 0;
        setWsConnected(true);
        if (pingTimer) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ event: 'ping' }));
            } catch {
              // ignore
            }
          }
        }, 25_000);
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closedByUnmount) {
          const delay = Math.min(15_000, 1500 * Math.pow(2, attempt));
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.event === 'hls:clip-ready' && msg.clip) {
            void handleIncomingHlsClip(msg.chunkIndex, msg.videoUrl, msg.clip, msg.meetsThreshold);
          } else if (msg.event === 'upload:completed') {
            pushEvent('upload', `Uploaded "${msg.title}" to ${msg.platform}`, {
              uploadUrl: msg.url,
            });
          } else if (msg.event === 'chunk:skipped') {
            pushEvent('transcribe', `Window #${msg.chunkIndex}: ${msg.reason}`);
          } else if (msg.event === 'monitor:error') {
            pushEvent('error', msg.message || 'Live monitor error');
          } else if (msg.event === 'monitor:stopped') {
            setIsMonitoring(false);
            onMonitoringStateChange(false);
            pushEvent('monitor', msg.reason || 'Server HLS monitor stopped.');
          }
        } catch {
          // ignore malformed frame
        }
      };
    };

    connect();

    return () => {
      closedByUnmount = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      ws?.close();
    };
  }, []);

  // Probe /api/health with redirect:'manual' so expired Cloud Run / preview edge cookies
  // are distinguished cleanly from temporary "Starting Server..." wakeup HTML pages.
  const probeBackendHealth = async (): Promise<'ok' | 'starting' | 'auth-expired' | 'offline'> => {
    try {
      const r = await fetch('/api/health', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'manual',
      });
      if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400) || r.status === 401 || r.status === 403) {
        return 'auth-expired';
      }
      const health = await parseApiResponse<{ ok?: boolean }>(r);
      if (health.isServerStarting) return 'starting';
      if (health.isAuthHtml) return 'auth-expired';
      if (health.isHtml) return r.status === 200 || r.status >= 500 ? 'starting' : 'auth-expired';
      if (health.ok && health.data?.ok) return 'ok';
      return 'offline';
    } catch {
      return 'offline';
    }
  };

  // Auto-recover when the user completes /api/session-refresh in a new tab or returns focus to this tab
  useEffect(() => {
    const handleRestored = async () => {
      const state = await probeBackendHealth();
      if (state === 'ok') {
        setBackendAuthExpired((wasExpired) => {
          if (wasExpired) {
            pushEvent('monitor', 'Backend preview session restored! Retrying queued windows...');
          }
          return false;
        });
        if (failedChunksRef.current.size > 0) {
          const queued = Array.from(failedChunksRef.current.entries()).sort((a, b) => a[0] - b[0]);
          failedChunksRef.current.clear();
          setFailedChunkCount(0);
          for (const [idx, saved] of queued) {
            void processRecordedBrowserChunk(saved.videoBlob, idx, true, saved.audioBlob);
          }
        }
      }
    };

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('framecut_backend_session');
        bc.onmessage = (evt) => {
          if (evt.data?.type === 'BACKEND_SESSION_REFRESHED') {
            void handleRestored();
          }
        };
      }
    } catch {
      bc = null;
    }

    const onWindowMessage = (event: MessageEvent) => {
      if (event.origin === window.location.origin && event.data?.type === 'BACKEND_SESSION_REFRESHED') {
        void handleRestored();
      }
    };
    const onFocus = () => {
      if (backendAuthExpired || failedChunksRef.current.size > 0) {
        void handleRestored();
      }
    };

    window.addEventListener('message', onWindowMessage);
    window.addEventListener('focus', onFocus);
    return () => {
      bc?.close();
      window.removeEventListener('message', onWindowMessage);
      window.removeEventListener('focus', onFocus);
    };
  }, [backendAuthExpired]);

  // Keep backend warm during long 60s-120s recording windows & detect preview proxy session expiry early
  useEffect(() => {
    if (!isMonitoring) return;
    const keepWarm = async () => {
      const state = await probeBackendHealth();
      if (state === 'auth-expired') {
        setBackendAuthExpired(true);
      } else if (state === 'ok') {
        setBackendAuthExpired(false);
      }
    };
    void keepWarm();
    const id = window.setInterval(() => {
      void keepWarm();
    }, 25_000);
    return () => window.clearInterval(id);
  }, [isMonitoring]);

  // Stop active capture on unmount
  useEffect(() => {
    return () => {
      stopFlagRef.current = true;
      autoStopCleanupRef.current?.();
      autoStopCleanupRef.current = null;
      activeStopChunkRef.current?.();
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const handleConnectYouTube = async () => {
    setChannelError(null);
    setYtError(null);
    setYtAutoRenewPopupBlocked(false);
    setYtAutoRenewNote(null);
    setYtConnecting(true);
    try {
      const { user, accessToken } = await signInWithYouTube();
      await fetchLinkedYouTubeChannel(accessToken, user.email || undefined);
      setYtSessionExpired(false);
      setYtAutoRenewCount(0);
      setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
      pushEvent(
        'monitor',
        'YouTube channel connected — Infinite Stream Auto-Renew active (silently refreshes every ~50m).'
      );
    } catch (err: any) {
      const message = err?.message || 'Google sign-in failed.';
      setYtError({ message, helpUrl: err?.helpUrl });
      setChannelError(message);
      pushEvent('error', `YouTube link failed: ${message}`);
    } finally {
      setYtConnecting(false);
    }
  };

  const handleTestSilentAutoRenew = async () => {
    setChannelError(null);
    setYtAutoRenewing(true);
    setYtAutoRenewNote('Testing hands-free silent renewal...');
    try {
      const res = await trySilentRefreshYouTubeToken({ timeoutMs: 12_000 });
      if (res.ok && res.accessToken) {
        setYtSessionExpired(false);
        setYtAutoRenewPopupBlocked(false);
        setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
        setYtAutoRenewNote('Hands-free auto-renew verified! Token refreshed for a full 60 minutes.');
        pushEvent(
          'monitor',
          'Verified hands-free YouTube auto-renewal (+60m). Multi-hour streams will keep uploading automatically.'
        );
        const queuedFailed = liveClipsRef.current.filter(
          (c) => c.status === 'upload-error' && !c.uploadUrl
        );
        if (queuedFailed.length > 0) {
          void handleRetryAllFailedUploads(res.accessToken);
        }
      } else if (res.popupBlocked) {
        setYtAutoRenewPopupBlocked(true);
        setYtAutoRenewNote(
          'Popup blocked — click the popup icon in your browser address bar to "Always allow popups" for hands-free infinite sessions.'
        );
      } else {
        setYtAutoRenewNote(
          res.reason || 'Google asked for quick verification — click Refresh Session once.'
        );
      }
    } finally {
      setYtAutoRenewing(false);
    }
  };

  const handleRefreshYouTubeSession = async (retryFailedAfter = true) => {
    setChannelError(null);
    setYtError(null);
    setYtConnecting(true);
    try {
      // Try fast silent renewal first; fall back to interactive consent only if Google requires it
      let accessToken: string | undefined;
      let userEmail: string | undefined = ytChannel?.userEmail;
      const silent = await trySilentRefreshYouTubeToken({ timeoutMs: 8000 });
      if (silent.ok && silent.accessToken) {
        accessToken = silent.accessToken;
        userEmail = silent.email || userEmail;
      } else {
        const refreshed = await refreshYouTubeToken(true);
        accessToken = refreshed.accessToken;
        userEmail = refreshed.user.email || userEmail;
      }

      await fetchLinkedYouTubeChannel(accessToken, userEmail);
      setYtSessionExpired(false);
      setYtAutoRenewPopupBlocked(false);
      setYtAutoRenewNote('Session refreshed (+60m) · Infinite Auto-Renew active');
      setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
      pushEvent('monitor', 'YouTube upload session refreshed for another 60 minutes.');
      if (retryFailedAfter) {
        await handleRetryAllFailedUploads(accessToken);
      }
    } catch (err: any) {
      const message = err?.message || 'Could not refresh YouTube session.';
      setChannelError(message);
      pushEvent('error', `YouTube session refresh failed: ${message}`);
    } finally {
      setYtConnecting(false);
    }
  };

  const handleDisconnectYouTube = async () => {
    await signOutYouTube();
    setYtChannel(null);
    setYtError(null);
    setYtSessionExpired(false);
    setYtAutoRenewPopupBlocked(false);
    setYtAutoRenewNote(null);
    setYtAutoRenewCount(0);
    setYtMinutesLeft(0);
    setAutoUploadYouTube(false);
  };

  const handleConnectTwitch = async () => {
    setChannelError(null);
    setTwitchConnecting(true);
    try {
      const res = await fetch('/api/auth/twitch/url');
      const parsed = await parseApiResponse<{ url?: string }>(res);
      if (!parsed.ok || !parsed.data?.url) {
        throw new Error(parsed.error || 'Could not start Twitch connection.');
      }

      const popup = window.open(parsed.data.url, 'twitch_oauth_popup', 'width=600,height=720');
      if (!popup) {
        setChannelError('Popup blocked. Allow popups for this site to connect your Twitch channel.');
      }
    } catch (err: any) {
      setChannelError(err?.message || 'Twitch connection failed.');
    } finally {
      setTwitchConnecting(false);
    }
  };

  const handleDisconnectTwitch = async () => {
    await fetch('/api/auth/twitch/logout', { method: 'POST' });
    setTwitchChannel(null);
    setAutoUploadTwitch(false);
  };

  const handleCheckLiveStatus = async () => {
    setChannelError(null);
    setCheckingLive(true);
    try {
      if (platform === 'youtube') {
        const token = getYouTubeAccessToken();
        if (!streamInput.trim() && token) {
          const ownLive = await fetchOwnActiveYouTubeBroadcast(token);
          if (ownLive) {
            setStreamMeta({ ...ownLive, mediaType: 'live' });
            if (ownLive.streamerName && !streamerName.trim()) setStreamerName(ownLive.streamerName);
            if (ownLive.gameName && !gameName.trim()) setGameName(ownLive.gameName);
            pushEvent('monitor', `YouTube Live active: ${ownLive.title}`);
            return;
          }
        }
        const res = await fetch('/api/channels/youtube/live-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: streamInput.trim() }),
        });
        const parsed = await parseApiResponse(res);
        if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Could not fetch YouTube video/stream info.');
        setStreamMeta(parsed.data);
        const detectedStreamer = parsed.data.streamerName || inferStreamerFromInput(streamInput);
        const detectedGame = parsed.data.gameName || detectGameFromText(parsed.data.title);
        if (detectedStreamer) setStreamerName(detectedStreamer);
        if (detectedGame) setGameName(detectedGame);
        pushEvent(
          'monitor',
          parsed.data.isLive
            ? `YouTube Live active: ${parsed.data.title}`
            : `Pre-recorded YouTube video ready to capture: ${parsed.data.title}`
        );
      } else if (platform === 'twitch') {
        const res = await fetch('/api/channels/twitch/live-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: streamInput.trim() }),
        });
        const parsed = await parseApiResponse(res);
        if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Could not fetch Twitch channel/VOD info.');
        setStreamMeta(parsed.data);
        const detectedStreamer =
          parsed.data.streamerName || parsed.data.login || inferStreamerFromInput(streamInput);
        const detectedGame = parsed.data.gameName || detectGameFromText(parsed.data.title);
        if (detectedStreamer) setStreamerName(detectedStreamer);
        if (detectedGame) setGameName(detectedGame);
        pushEvent(
          'monitor',
          parsed.data.isLive
            ? `Twitch Live active: ${parsed.data.title}`
            : parsed.data.mediaType === 'vod'
            ? `Twitch VOD ready to capture: ${parsed.data.title}`
            : `Loaded ${parsed.data.title} — ready to capture any playing video/VOD`
        );
      } else if (platform === 'any-video') {
        const res = await fetch('/api/channels/media-info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: streamInput.trim() }),
        });
        const parsed = await parseApiResponse(res);
        if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Could not fetch video metadata.');
        setStreamMeta(parsed.data);
        const detectedStreamer = parsed.data.streamerName || inferStreamerFromInput(streamInput);
        const detectedGame = parsed.data.gameName || detectGameFromText(parsed.data.title);
        if (detectedStreamer) setStreamerName(detectedStreamer);
        if (detectedGame) setGameName(detectedGame);
        pushEvent(
          'monitor',
          parsed.data.isLive
            ? `Live stream detected: ${parsed.data.title}`
            : `Video ready to live-record & clip: ${parsed.data.title}`
        );
      }
    } catch (err: any) {
      setChannelError(err?.message || 'Failed to fetch video/stream info. You can still start Tab / Window capture directly.');
    } finally {
      setCheckingLive(false);
    }
  };

  // Upload a rendered clip Blob to YouTube directly via Google Data API v3
  const executeYouTubeUpload = async (
    item: LiveClipResult,
    options?: { allowInteractiveReauth?: boolean; overrideToken?: string }
  ): Promise<boolean> => {
    const allowReauth = Boolean(options?.allowInteractiveReauth);
    let token = options?.overrideToken || getYouTubeAccessToken();

    // Proactively renew token silently right before upload if expired or nearing expiry (<= 5 min)
    if (!options?.overrideToken && (!token || getYouTubeTokenMinutesRemaining() <= 5)) {
      const ensured = await ensureFreshYouTubeToken(5);
      if (ensured.token) {
        token = ensured.token;
        if (ensured.renewed) {
          setYtSessionExpired(false);
          setYtAutoRenewPopupBlocked(false);
          setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
          pushEvent('monitor', 'Silently auto-renewed YouTube upload token (+60m) before uploading.');
        }
      } else if (ensured.popupBlocked) {
        setYtAutoRenewPopupBlocked(true);
      }
    }

    if (!token) {
      if (allowReauth) {
        try {
          pushEvent('monitor', 'Refreshing Google/YouTube upload session...');
          const refreshed = await refreshYouTubeToken(true);
          token = refreshed.accessToken;
          await fetchLinkedYouTubeChannel(refreshed.accessToken, refreshed.user.email || undefined);
          setYtSessionExpired(false);
          setYtAutoRenewPopupBlocked(false);
          setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
        } catch (authErr: any) {
          setYtSessionExpired(true);
          setLiveClips((prev) =>
            prev.map((c) =>
              c.id === item.id
                ? {
                    ...c,
                    status: 'upload-error',
                    errorMessage:
                      authErr?.message ||
                      'Google sign-in was cancelled. Click "Upload YT" to reconnect and publish.',
                  }
                : c
            )
          );
          return false;
        }
      } else {
        setYtSessionExpired(true);
        setLiveClips((prev) =>
          prev.map((c) =>
            c.id === item.id
              ? {
                  ...c,
                  status: 'upload-error',
                  errorMessage: ytChannelRef.current
                    ? 'Queued — browser blocked silent auto-renew. Allow popups for this site or click anywhere / Refresh Session to auto-upload immediately.'
                    : 'YouTube channel not linked. Click "Sign in with Google" above first.',
                }
              : c
          )
        );
        pushEvent(
          'error',
          ytChannelRef.current
            ? 'Background auto-renew was blocked by browser popup blocker — Short safely queued. Allow popups for this site or click Refresh Session to resume.'
            : 'YouTube channel not linked.'
        );
        return false;
      }
    }

    setLiveClips((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, status: 'uploading', errorMessage: undefined } : c))
    );
    pushEvent('upload', `Uploading "${item.clip.title}" to YouTube (${ytPrivacyRef.current})...`);

    try {
      let targetUrl = item.captionedBlobUrl || item.rawVideoBlobUrl;
      let blob: Blob | null = null;
      let detectedFmt: 'mp4' | 'webm' | 'invalid' = 'invalid';

      try {
        const blobRes = await fetch(targetUrl);
        if (blobRes.ok) {
          blob = await blobRes.blob();
          detectedFmt = await detectBlobMediaFormat(blob);
        }
      } catch {
        blob = null;
        detectedFmt = 'invalid';
      }

      // Self-healing guard: if the clip has no rendered MP4 yet (or the cached blob was truncated/corrupted),
      // re-render a fresh CFR H.264/AAC MP4 cleanly from the source recording before uploading to YouTube!
      if ((!item.captionedBlobUrl || !blob || blob.size < 8192 || detectedFmt !== 'mp4') && item.rawVideoBlobUrl) {
        pushEvent(
          'caption',
          `Re-rendering clean MP4 Short for "${item.clip.title}" before YouTube upload...`
        );
        let coverBlobForHeal: Blob | undefined;
        if (item.thumbnailDataUrl) {
          try {
            coverBlobForHeal = await dataUrlToBlob(item.thumbnailDataUrl);
          } catch {
            coverBlobForHeal = undefined;
          }
        }
        const healed = await renderAndExportClip({
          videoUrl: item.rawVideoBlobUrl,
          startSec: item.clip.startSec,
          endSec: item.clip.endSec,
          aspectRatio: aspectRatioRef.current,
          reframeMode: reframeModeRef.current,
          reframeFocusX: item.clip.reframeFocusX,
          facecamPosition: facecamPositionRef.current,
          facecamBox: customFacecamBoxRef.current || undefined,
          segments: autoCaptionRef.current ? item.clip.segments : [],
          captionTheme: captionThemeRef.current,
          title: item.clip.title,
          viralEdit: item.clip.viralEdit
            ? { ...item.clip.viralEdit, enabled: viralEditsEnabledRef.current }
            : undefined,
          thumbnailCoverBlob: coverBlobForHeal,
          onProgress: () => {},
        });
        const healedFmt = await detectBlobMediaFormat(healed.blob);
        if (healed.blob.size < 8192 || healedFmt === 'invalid') {
          throw new Error(
            'Could not produce a valid MP4 video from this recording. Capture a fresh segment and retry.'
          );
        }
        blob = healed.blob;
        detectedFmt = healedFmt;
        targetUrl = URL.createObjectURL(healed.blob);
        setLiveClips((prev) =>
          prev.map((c) =>
            c.id === item.id
              ? {
                  ...c,
                  captionedBlobUrl: targetUrl,
                  captionedFileSize: healed.blob.size,
                  captionedMimeType: healed.mimeType,
                }
              : c
          )
        );
      }

      if (!blob || blob.size < 4096 || detectedFmt === 'invalid') {
        throw new Error(
          'Recorded clip video was empty or corrupted. Please capture a slightly longer segment and try again.'
        );
      }

      const activeGame =
        gameNameRef.current.trim() ||
        streamMetaRef.current?.gameName ||
        item.clip.detectedGame ||
        '';
      const activeStreamer =
        streamerNameRef.current.trim() ||
        streamMetaRef.current?.streamerName ||
        item.clip.detectedStreamer ||
        inferStreamerFromInput(streamInputRef.current);

      const mergedTags = mergeVideoHashtags({
        gameName: activeGame,
        streamerName: activeStreamer,
        aiHashtags: item.clip.social.hashtags,
        sourceTitle: streamMetaRef.current?.title || streamInputRef.current || '',
        clipTitle: item.clip.social.youtubeTitle || item.clip.title,
      });

      const description = buildYouTubeDescription({
        caption: item.clip.social.tiktokCaption,
        hashtags: mergedTags.hashtags,
        gameName: mergedTags.resolvedGame,
        streamerName: mergedTags.resolvedStreamer,
        fallbackText: item.clip.hookLine || item.clip.title,
        engagementQuestion: item.clip.social.pinnedComment,
        ctaLine: item.clip.viralEdit?.ctaLine,
      });

      // Ensure every uploaded Short gets its own unique AI-generated thumbnail
      let thumbnailBlob: Blob | undefined;
      let resolvedThumbDataUrl = item.thumbnailDataUrl;
      if (resolvedThumbDataUrl) {
        try {
          thumbnailBlob = await dataUrlToBlob(resolvedThumbDataUrl);
        } catch {
          thumbnailBlob = undefined;
        }
      }
      if (!thumbnailBlob && autoThumbnailRef.current) {
        try {
          pushEvent('upload', `Generating unique AI thumbnail for "${item.clip.title}"...`);
          const peakRel = item.clip.viralEdit?.peakMoment
            ? Math.max(0.5, item.clip.viralEdit.peakMoment.startSec - item.clip.startSec)
            : undefined;
          const useRawForThumb = Boolean(item.rawVideoBlobUrl);
          const generated = await generateClipThumbnail({
            videoUrl: item.rawVideoBlobUrl || targetUrl,
            facecamImageUrl: customFacecamPhotoUrlRef.current || undefined,
            facecamPosition: facecamPositionRef.current,
            facecamBox: customFacecamBoxRef.current || undefined,
            reframeMode: reframeModeRef.current,
            title: item.clip.social.youtubeTitle || item.clip.title,
            hookLine: item.clip.hookLine,
            hookBanner: item.clip.viralEdit?.hookBanner,
            peakLabel: item.clip.viralEdit?.peakMoment?.label,
            gameName: mergedTags.resolvedGame,
            streamerName: mergedTags.resolvedStreamer,
            aspectRatio: aspectRatioRef.current,
            partNumber: item.clip.partNumber,
            totalParts: item.clip.totalParts,
            peakRelativeSec: useRawForThumb
              ? item.clip.viralEdit?.peakMoment?.startSec ??
                item.clip.startSec + Math.max(0.8, (item.clip.endSec - item.clip.startSec) * 0.58)
              : peakRel,
            variationSeed: Date.now() + item.chunkIndex,
          });
          thumbnailBlob = generated.blob;
          resolvedThumbDataUrl = generated.dataUrl;
          setLiveClips((prev) =>
            prev.map((c) =>
              c.id === item.id ? { ...c, thumbnailDataUrl: generated.dataUrl } : c
            )
          );
        } catch {
          // Non-fatal: proceed with video upload even if thumbnail generation fails
        }
      }

      const runUpload = (activeToken: string) =>
        uploadVideoToYouTubeDirect({
          accessToken: activeToken,
          videoBlob: blob,
          title: item.clip.social.youtubeTitle || item.clip.title,
          description,
          tags: mergedTags.youtubeTags,
          privacyStatus: ytPrivacyRef.current,
          thumbnailBlob,
        });

      let uploaded;
      try {
        uploaded = await runUpload(token);
      } catch (firstErr: any) {
        if (isYouTubeAuthExpiredError(firstErr)) {
          // Always try hands-free silent renewal first on 401 before failing or prompting!
          const silent = await trySilentRefreshYouTubeToken({ timeoutMs: 10_000 });
          if (silent.ok && silent.accessToken) {
            setYtSessionExpired(false);
            setYtAutoRenewPopupBlocked(false);
            setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
            pushEvent('monitor', 'Auto-renewed YouTube token on 401 — retrying upload seamlessly...');
            uploaded = await runUpload(silent.accessToken);
          } else if (allowReauth) {
            pushEvent('monitor', 'YouTube session expired — refreshing Google token and retrying...');
            const refreshed = await refreshYouTubeToken(true);
            await fetchLinkedYouTubeChannel(refreshed.accessToken, refreshed.user.email || undefined);
            setYtSessionExpired(false);
            setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
            uploaded = await runUpload(refreshed.accessToken);
          } else {
            if (silent.popupBlocked) {
              setYtAutoRenewPopupBlocked(true);
            }
            throw firstErr;
          }
        } else {
          throw firstErr;
        }
      }

      const uploadUrl = uploaded.shortsUrl || uploaded.url || '';
      setLiveClips((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? {
                ...c,
                status: 'uploaded',
                uploadPlatform: 'youtube',
                uploadUrl,
                uploadVideoId: uploaded.videoId,
                thumbnailDataUrl: resolvedThumbDataUrl,
                thumbnailUploaded: uploaded.thumbnailUploaded,
                thumbnailError: uploaded.thumbnailError,
              }
            : c
        )
      );
      pushEvent(
        'upload',
        uploaded.thumbnailUploaded
          ? `Published "${item.clip.title}" + custom AI thumbnail to YouTube`
          : uploaded.thumbnailError
          ? `Published "${item.clip.title}" to YouTube (${uploaded.thumbnailError})`
          : `Published "${item.clip.title}" to YouTube`,
        {
          uploadUrl,
        }
      );
      return true;
    } catch (err: any) {
      const expired = isYouTubeAuthExpiredError(err);
      if (expired) {
        setYtSessionExpired(true);
      }
      const friendlyMsg = expired
        ? 'Your 1-hour YouTube login session expired. Click "Refresh Session" above or click "Upload YT" to reconnect & publish.'
        : err?.message || 'Upload failed';
      setLiveClips((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? { ...c, status: 'upload-error', errorMessage: friendlyMsg }
            : c
        )
      );
      pushEvent('error', `YouTube upload failed: ${friendlyMsg}`);
      return false;
    }
  };

  const handleRetryAllFailedUploads = async (freshToken?: string) => {
    if (retryingAllFailedRef.current) return;
    const failed = liveClipsRef.current.filter((c) => c.status === 'upload-error' && !c.uploadUrl);
    if (failed.length === 0) return;

    retryingAllFailedRef.current = true;
    setRetryingAllFailed(true);
    try {
      let token = freshToken || (await ensureFreshYouTubeToken(5)).token;
      if (!token) {
        const refreshed = await refreshYouTubeToken(true);
        token = refreshed.accessToken;
        await fetchLinkedYouTubeChannel(refreshed.accessToken, refreshed.user.email || undefined);
        setYtSessionExpired(false);
        setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
      }
      // Upload oldest-first so Part 1 publishes before Part 2
      for (const clipItem of [...failed].reverse()) {
        const ensured = await ensureFreshYouTubeToken(5);
        if (ensured.token) {
          token = ensured.token;
        }
        await executeYouTubeUpload(clipItem, {
          allowInteractiveReauth: false,
          overrideToken: token || undefined,
        });
        token = getYouTubeAccessToken() || token;
      }
    } catch (err: any) {
      setChannelError(err?.message || 'Could not reconnect Google to retry failed uploads.');
    } finally {
      retryingAllFailedRef.current = false;
      setRetryingAllFailed(false);
    }
  };

  const handleUploadShortsQueue = async (countOverride?: number | null) => {
    const chronological = [...liveClipsRef.current].reverse();
    const pendingWithNumbers = chronological
      .map((clip, i) => ({ clip, shortNumber: i + 1 }))
      .filter(
        ({ clip }) =>
          (clip.status === 'ready' || clip.status === 'upload-error') && !clip.uploadUrl
      );
    if (pendingWithNumbers.length === 0) return;

    const alreadyUploadedCount = liveClipsRef.current.filter((c) => c.status === 'uploaded').length;
    const effectiveLimit =
      countOverride !== undefined
        ? countOverride
        : maxShortsToUpload !== null
        ? Math.max(0, maxShortsToUpload - alreadyUploadedCount)
        : null;

    const batch =
      effectiveLimit === null
        ? pendingWithNumbers
        : effectiveLimit === 0
        ? pendingWithNumbers
        : pendingWithNumbers.slice(0, effectiveLimit);

    if (batch.length === 0) return;

    stopQueueUploadRef.current = false;
    setUploadingQueue(true);
    setChannelError(null);
    try {
      let token = (await ensureFreshYouTubeToken(5)).token;
      if (!token) {
        const refreshed = await refreshYouTubeToken(true).catch(() => signInWithYouTube());
        token = refreshed.accessToken;
        await fetchLinkedYouTubeChannel(refreshed.accessToken, refreshed.user.email || undefined);
        setYtSessionExpired(false);
        setYtMinutesLeft(getYouTubeTokenMinutesRemaining());
      }

      for (let i = 0; i < batch.length; i++) {
        if (stopQueueUploadRef.current) {
          pushEvent('monitor', `Paused numbered Shorts queue upload after ${i} of ${batch.length} Shorts.`);
          break;
        }
        const { clip: clipItem, shortNumber } = batch[i];
        setQueueUploadProgress(`Uploading Short #${shortNumber} (${i + 1}/${batch.length})...`);
        const ensured = await ensureFreshYouTubeToken(5);
        if (ensured.token) {
          token = ensured.token;
        }
        reservedAutoUploadsRef.current.add(clipItem.id);
        const ok = await executeYouTubeUpload(clipItem, {
          allowInteractiveReauth: true,
          overrideToken: token || undefined,
        });
        token = getYouTubeAccessToken() || token;
        if (!ok) {
          reservedAutoUploadsRef.current.delete(clipItem.id);
        }
      }
    } catch (err: any) {
      setChannelError(err?.message || 'Could not sign in to YouTube to upload Shorts queue.');
    } finally {
      setUploadingQueue(false);
      setQueueUploadProgress(null);
      stopQueueUploadRef.current = false;
    }
  };

  const handleUploadLiveThumbnailOnly = async (item: LiveClipResult) => {
    if (!item.uploadVideoId) return;
    setUploadingThumbId(item.id);
    try {
      let token = (await ensureFreshYouTubeToken(5)).token;
      if (!token) {
        const authRes = await signInWithYouTube();
        token = authRes.accessToken;
      }
      let thumbBlob: Blob;
      if (item.thumbnailDataUrl) {
        thumbBlob = await dataUrlToBlob(item.thumbnailDataUrl);
      } else {
        const gen = await generateClipThumbnail({
          videoUrl: item.rawVideoBlobUrl,
          facecamImageUrl: customFacecamPhotoUrlRef.current || undefined,
          facecamPosition: facecamPositionRef.current,
          facecamBox: customFacecamBoxRef.current || undefined,
          reframeMode: reframeModeRef.current,
          title: item.clip.social.youtubeTitle || item.clip.title,
          hookLine: item.clip.hookLine,
          hookBanner: item.clip.viralEdit?.hookBanner,
          peakLabel: item.clip.viralEdit?.peakMoment?.label,
          gameName: item.clip.detectedGame || gameNameRef.current.trim(),
          streamerName: item.clip.detectedStreamer || streamerNameRef.current.trim(),
          aspectRatio: aspectRatioRef.current,
          partNumber: item.clip.partNumber,
          totalParts: item.clip.totalParts,
          peakRelativeSec: item.clip.viralEdit?.peakMoment?.startSec,
          variationSeed: Date.now(),
        });
        thumbBlob = gen.blob;
        setLiveClips((prev) =>
          prev.map((c) => (c.id === item.id ? { ...c, thumbnailDataUrl: gen.dataUrl } : c))
        );
      }

      let res = await uploadYouTubeThumbnailDirect({
        accessToken: token,
        videoId: item.uploadVideoId,
        thumbnailBlob: thumbBlob,
      });

      // If existing Google token lacked the newly added youtube.force-ssl scope, re-auth once and retry immediately!
      if (!res.ok && res.needsReauth) {
        const reauth = await signInWithYouTube();
        res = await uploadYouTubeThumbnailDirect({
          accessToken: reauth.accessToken,
          videoId: item.uploadVideoId,
          thumbnailBlob: thumbBlob,
        });
      }

      setLiveClips((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? { ...c, thumbnailUploaded: res.ok, thumbnailError: res.error }
            : c
        )
      );
      pushEvent(
        res.ok ? 'upload' : 'error',
        res.ok
          ? `Uploaded custom AI thumbnail to YouTube for "${item.clip.title}"`
          : res.error || 'Thumbnail upload failed.'
      );
    } catch (err: any) {
      pushEvent('error', `Thumbnail upload failed: ${err?.message}`);
    } finally {
      setUploadingThumbId(null);
    }
  };

  const handleRegenerateLiveThumbnail = async (item: LiveClipResult) => {
    setRegeneratingThumbId(item.id);
    try {
      const activeGame =
        gameNameRef.current.trim() ||
        streamMetaRef.current?.gameName ||
        item.clip.detectedGame ||
        '';
      const activeStreamer =
        streamerNameRef.current.trim() ||
        streamMetaRef.current?.streamerName ||
        item.clip.detectedStreamer ||
        inferStreamerFromInput(streamInputRef.current);
      const generated = await generateClipThumbnail({
        videoUrl: item.rawVideoBlobUrl,
        facecamImageUrl: customFacecamPhotoUrlRef.current || undefined,
        facecamPosition: facecamPositionRef.current,
        facecamBox: customFacecamBoxRef.current || undefined,
        reframeMode: reframeModeRef.current,
        title: item.clip.social.youtubeTitle || item.clip.title,
        hookLine: item.clip.hookLine,
        hookBanner: item.clip.viralEdit?.hookBanner,
        peakLabel: item.clip.viralEdit?.peakMoment?.label,
        gameName: activeGame,
        streamerName: activeStreamer,
        aspectRatio: aspectRatioRef.current,
        partNumber: item.clip.partNumber,
        totalParts: item.clip.totalParts,
        peakRelativeSec: item.clip.viralEdit?.peakMoment?.startSec,
        variationSeed: Date.now() + Math.floor(Math.random() * 9999),
      });
      setLiveClips((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? { ...c, thumbnailDataUrl: generated.dataUrl, thumbnailUploaded: false }
            : c
        )
      );
    } catch (err: any) {
      pushEvent('error', `Thumbnail generation failed: ${err?.message}`);
    } finally {
      setRegeneratingThumbId(null);
    }
  };

  // Trigger a live Twitch clip on the monitored Twitch broadcaster (or linked broadcaster channel)
  const executeTwitchClip = async (item: LiveClipResult, youtubeAlreadyUploaded = false) => {
    if (!twitchChannelRef.current) return;
    if (!youtubeAlreadyUploaded) {
      setLiveClips((prev) =>
        prev.map((c) => (c.id === item.id ? { ...c, status: 'uploading', errorMessage: undefined } : c))
      );
    }
    pushEvent('upload', `Creating live Twitch clip for "${item.clip.title}"...`);
    try {
      const targetChannel =
        platformRef.current === 'twitch' && streamInputRef.current.trim()
          ? streamInputRef.current.trim()
          : undefined;
      const broadcasterId =
        platformRef.current === 'twitch' && streamMetaRef.current?.broadcasterId
          ? streamMetaRef.current.broadcasterId
          : !targetChannel
          ? twitchChannelRef.current.id
          : undefined;

      const res = await fetch('/api/upload/twitch-clip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          broadcasterId,
          targetChannel,
          title: item.clip.title,
        }),
      });
      const parsed = await parseApiResponse<{ url?: string }>(res);
      if (!parsed.ok || !parsed.data) {
        throw new Error(parsed.error || 'Twitch clip publish failed.');
      }

      if (!youtubeAlreadyUploaded) {
        setLiveClips((prev) =>
          prev.map((c) =>
            c.id === item.id
              ? { ...c, status: 'uploaded', uploadPlatform: 'twitch', uploadUrl: parsed.data?.url }
              : c
          )
        );
      }
      pushEvent('upload', `Published Twitch clip: ${parsed.data.url}`, { uploadUrl: parsed.data.url });
    } catch (err: any) {
      if (!youtubeAlreadyUploaded) {
        setLiveClips((prev) =>
          prev.map((c) =>
            c.id === item.id
              ? { ...c, status: 'upload-error', errorMessage: err?.message || 'Twitch clip failed' }
              : c
          )
        );
      }
      pushEvent('error', `Twitch clip skipped: ${err?.message}`);
    }
  };

  // Shared pipeline: takes a recorded chunk video URL + detected ClipCandidate, trims & renders MP4 (with optional burned captions), and auto-uploads
  const finalizeAndCaptionChunk = async (
    chunkIndex: number,
    rawVideoUrl: string,
    clip: ClipCandidate,
    meetsThreshold: boolean
  ) => {
    const resultId = `live-${Date.now()}-${chunkIndex}`;
    const srtContent = generateSrt(clip.segments, clip.startSec);

    const initialItem: LiveClipResult = {
      id: resultId,
      chunkIndex,
      createdAt: new Date().toISOString(),
      clip,
      rawVideoBlobUrl: rawVideoUrl,
      srtContent,
      status: meetsThreshold ? 'captioning' : 'skipped',
    };

    setLiveClips((prev) => [initialItem, ...prev]);

    if (!meetsThreshold) {
      pushEvent(
        'clip',
        `Window #${chunkIndex} scored ${clip.virality.overall}/100 (below ${minViralityScore} threshold)`
      );
      return;
    }

    let finalItem = initialItem;

    const useCaptions = autoCaptionRef.current;
    const useViralEdits = viralEditsEnabledRef.current;
    const currentRatio = aspectRatioRef.current;
    const currentReframe = reframeModeRef.current;
    const currentTheme = captionThemeRef.current;
    const effectiveViralEdit = clip.viralEdit
      ? { ...clip.viralEdit, enabled: useViralEdits }
      : undefined;

    pushEvent(
      'caption',
      useCaptions
        ? `Rendering ${currentRatio} MP4 Short${useViralEdits ? ' with viral highlights & ' : ' with '}synced captions for "${clip.title}"...`
        : `Trimming & encoding ${currentRatio} MP4 clip for "${clip.title}"...`
    );
    try {
      const exportGame =
        gameNameRef.current.trim() ||
        streamMetaRef.current?.gameName ||
        clip.detectedGame ||
        undefined;
      const exportStreamer =
        streamerNameRef.current.trim() ||
        streamMetaRef.current?.streamerName ||
        clip.detectedStreamer ||
        inferStreamerFromInput(streamInputRef.current) ||
        undefined;
      const exportMerged = mergeVideoHashtags({
        gameName: exportGame,
        streamerName: exportStreamer,
        aiHashtags: clip.social.hashtags,
        sourceTitle: streamMetaRef.current?.title || streamInputRef.current || '',
        clipTitle: clip.title,
      });

      // If Facecam Position is set to Auto AI, scan once per session to locate the streamer's webcam anywhere on screen edges
      if (
        (currentReframe === 'face-gameplay' || autoThumbnailRef.current) &&
        facecamPositionRef.current === 'auto' &&
        !customFacecamBoxRef.current &&
        !autoDetectedFacecamSessionRef.current
      ) {
        autoDetectedFacecamSessionRef.current = true;
        try {
          const sampleTime = Math.min(
            Math.max(0.5, clip.startSec + 1.5),
            Math.max(0.6, clip.endSec - 0.5)
          );
          const detected = await detectFacecamFromVideoUrl(rawVideoUrl, sampleTime);
          if (detected.found && detected.box) {
            customFacecamBoxRef.current = detected.box;
            setCustomFacecamBox(detected.box);
            setFacecamDetectHint(
              `AI locked on ${detected.edgeLabel || 'edge'} (${Math.round(detected.box.x * 100)}%, ${Math.round(detected.box.y * 100)}%)`
            );
            pushEvent(
              'monitor',
              `AI detected facecam at ${detected.edgeLabel || 'screen edge'} — framing this webcam area in all Shorts.`
            );
          }
        } catch {
          // Non-fatal: fallback edge preset will be used
        }
      }

      // Generate bespoke AI thumbnail + vertical 9:16 cover BEFORE rendering so frame 0 embeds the crisp Shorts thumbnail!
      let thumbnailDataUrl: string | undefined;
      let thumbnailCoverBlob: Blob | undefined;
      if (autoThumbnailRef.current) {
        try {
          const thumb = await generateClipThumbnail({
            videoUrl: rawVideoUrl,
            facecamImageUrl: customFacecamPhotoUrlRef.current || undefined,
            facecamPosition: facecamPositionRef.current,
            facecamBox: customFacecamBoxRef.current || undefined,
            reframeMode: currentReframe,
            title: clip.social.youtubeTitle || clip.title,
            hookLine: clip.hookLine,
            hookBanner: effectiveViralEdit?.hookBanner,
            peakLabel: effectiveViralEdit?.peakMoment?.label,
            gameName: exportMerged.resolvedGame || exportGame,
            streamerName: exportMerged.resolvedStreamer || exportStreamer,
            aspectRatio: currentRatio,
            partNumber: clip.partNumber,
            totalParts: clip.totalParts,
            peakRelativeSec:
              effectiveViralEdit?.peakMoment?.startSec ??
              clip.startSec + Math.max(0.8, (clip.endSec - clip.startSec) * 0.58),
            clipDurationSec: Math.max(1, clip.endSec - clip.startSec),
            variationSeed: Date.now() + chunkIndex * 37 + (clip.partNumber || 0) * 19,
          });
          thumbnailDataUrl = thumb.dataUrl;
          thumbnailCoverBlob = thumb.coverBlob;
        } catch {
          // Non-fatal
        }
      }

      let rendered: { blob: Blob; mimeType: string; durationSec: number } | null = null;
      let renderErr: any = null;
      for (let rAttempt = 1; rAttempt <= 2; rAttempt++) {
        try {
          rendered = await renderAndExportClip({
            videoUrl: rawVideoUrl,
            startSec: clip.startSec,
            endSec: clip.endSec,
            aspectRatio: currentRatio,
            reframeMode: currentReframe,
            reframeFocusX: clip.reframeFocusX,
            facecamPosition: facecamPositionRef.current,
            facecamBox: customFacecamBoxRef.current || undefined,
            segments: useCaptions ? clip.segments : [],
            captionTheme: currentTheme,
            title: clip.title,
            viralEdit: effectiveViralEdit,
            thumbnailCoverBlob,
            onProgress: () => {},
          });
          break;
        } catch (attemptErr: any) {
          renderErr = attemptErr;
          if (rAttempt === 1) {
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
      }
      if (!rendered) {
        throw renderErr || new Error('MP4 render failed.');
      }
      const captionedBlobUrl = URL.createObjectURL(rendered.blob);

      finalItem = {
        ...initialItem,
        captionedBlobUrl,
        captionedFileSize: rendered.blob.size,
        captionedMimeType: rendered.mimeType,
        thumbnailDataUrl,
        status: 'ready',
      };
      setLiveClips((prev) => prev.map((c) => (c.id === resultId ? finalItem : c)));

      onClipExported({
        id: `exp-${resultId}`,
        projectTitle: streamMetaRef.current?.title || 'Captured Video Auto-Clip',
        clipTitle: clip.social.youtubeTitle || clip.title,
        aspectRatio: currentRatio,
        durationSec: rendered.durationSec,
        viralityScore: clip.virality.overall,
        createdAt: new Date().toISOString(),
        blobUrl: captionedBlobUrl,
        fileSizeBytes: rendered.blob.size,
        mimeType: rendered.mimeType,
        srtContent,
        hashtags: exportMerged.hashtags,
        caption: clip.social.tiktokCaption,
        gameName: exportMerged.resolvedGame || exportGame,
        streamerName: exportMerged.resolvedStreamer || exportStreamer,
        reframeMode: currentReframe,
        facecamPosition: facecamPositionRef.current,
        facecamBox: customFacecamBoxRef.current || undefined,
        facecamImageUrl: customFacecamPhotoUrlRef.current || undefined,
        pinnedComment: clip.social.pinnedComment,
        ctaLine: effectiveViralEdit?.ctaLine,
        thumbnailDataUrl,
      });
      pushEvent(
        'caption',
        `MP4 Short ready (${formatDurationCompact(rendered.durationSec)})${thumbnailDataUrl ? ' + AI Shorts cover embedded' : ''}`
      );
    } catch (err: any) {
      const renderFailMsg = `MP4 render failed: ${err?.message || 'Unknown error'}. Click "Upload YT" to re-render & publish.`;
      pushEvent('error', renderFailMsg);
      finalItem = {
        ...initialItem,
        status: 'upload-error',
        errorMessage: renderFailMsg,
      };
      setLiveClips((prev) => prev.map((c) => (c.id === resultId ? finalItem : c)));
      return;
    }

    let ytUploaded = false;
    if (autoUploadYtRef.current && (getYouTubeAccessToken() || ytChannelRef.current)) {
      const limit = maxShortsToUploadRef.current;
      const alreadyUploadedOrActive = new Set<string>([
        ...reservedAutoUploadsRef.current,
        ...liveClipsRef.current
          .filter((c) => c.status === 'uploaded' || c.status === 'uploading')
          .map((c) => c.id),
      ]).size;

      if (limit !== null && alreadyUploadedOrActive >= limit) {
        pushEvent(
          'monitor',
          `Shorts upload limit reached (${limit} uploaded). Saved "${clip.title}" to your numbered list — increase the limit or click "Upload Next Shorts" anytime.`
        );
      } else {
        reservedAutoUploadsRef.current.add(resultId);
        const ok = await executeYouTubeUpload(finalItem);
        if (ok) {
          ytUploaded = true;
          const totalAfter = new Set<string>([
            ...reservedAutoUploadsRef.current,
            ...liveClipsRef.current.filter((c) => c.status === 'uploaded').map((c) => c.id),
            resultId,
          ]).size;
          if (limit !== null && totalAfter >= limit) {
            pushEvent('upload', `Upload list target reached: ${totalAfter}/${limit} Shorts uploaded to YouTube.`);
            if (stopRecordingAtUploadLimitRef.current && !stopFlagRef.current) {
              pushEvent('monitor', `Reached ${limit}-Short upload target — stopping auto-recording automatically.`);
              void handleStopMonitoring();
            }
          }
        } else {
          reservedAutoUploadsRef.current.delete(resultId);
        }
      }
    }
    if (autoUploadTwRef.current && twitchChannelRef.current) {
      await executeTwitchClip(finalItem, ytUploaded);
    }
  };

  const handleIncomingHlsClip = async (
    chunkIndex: number,
    videoUrl: string,
    clip: ClipCandidate,
    meetsThreshold: boolean
  ) => {
    pushEvent(
      'clip',
      `HLS Window #${chunkIndex}: "${clip.title}" (${clip.virality.overall}/100)`
    );
    await finalizeAndCaptionChunk(chunkIndex, videoUrl, clip, meetsThreshold);
  };

  // Rolling browser MediaRecorder loop for Tab / Stream capture
  // Captures video+audio for local clip export AND a tiny ~32kbps Opus audio-only track (~480KB/120s) for instant upload
  const recordSingleChunk = (
    stream: MediaStream,
    durationMs: number
  ): Promise<{ videoBlob: Blob; audioBlob: Blob | null } | null> => {
    return new Promise((resolve) => {
      if (stopFlagRef.current || !stream.active) {
        resolve(null);
        return;
      }

      const preferred = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ];
      const mimeType = preferred.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
      // Keep 90-120s high-motion gaming segments comfortably under ~20MB so server-side ffmpeg MP4 rendering always runs
      const targetBitrate = durationMs >= 85_000 ? 1_100_000 : 1_550_000;
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: targetBitrate });
      const parts: BlobPart[] = [];

      // Parallel ultra-compact audio-only recorder (~480KB per 120s vs ~4MB WAV / 22MB video WebM)
      let audioRecorder: MediaRecorder | null = null;
      const audioParts: BlobPart[] = [];
      let audioMime = 'audio/webm';
      try {
        const audioTracks = stream.getAudioTracks();
        if (audioTracks.length > 0) {
          const audioStream = new MediaStream(audioTracks);
          const preferredAudio = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
          const supportedAudio = preferredAudio.find((m) => MediaRecorder.isTypeSupported(m));
          if (supportedAudio) {
            audioMime = supportedAudio;
            audioRecorder = new MediaRecorder(audioStream, {
              mimeType: supportedAudio,
              audioBitsPerSecond: 32_000,
            });
            audioRecorder.ondataavailable = (e) => {
              if (e.data && e.data.size > 0) audioParts.push(e.data);
            };
          }
        }
      } catch {
        audioRecorder = null;
      }

      let videoDone = false;
      let audioDone = !audioRecorder;
      const finishIfReady = () => {
        if (!videoDone || !audioDone) return;
        if (parts.length === 0) {
          resolve(null);
          return;
        }
        const videoBlob = new Blob(parts, { type: mimeType });
        const cleanAudioMime = audioMime.split(';')[0] || 'audio/webm';
        const audioBlob =
          audioParts.length > 0 ? new Blob(audioParts, { type: cleanAudioMime }) : null;
        resolve({ videoBlob, audioBlob });
      };

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) parts.push(e.data);
      };
      recorder.onstop = () => {
        videoDone = true;
        finishIfReady();
      };
      if (audioRecorder) {
        audioRecorder.onstop = () => {
          audioDone = true;
          finishIfReady();
        };
      }

      let stopped = false;
      const cleanupTrackListeners = () => {
        if (activeStopChunkRef.current === stopAll) {
          activeStopChunkRef.current = null;
        }
        stream.getVideoTracks()[0]?.removeEventListener('ended', handleTrackEnded);
        stream.getAudioTracks()[0]?.removeEventListener('ended', handleTrackEnded);
      };

      const stopAll = () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        cleanupTrackListeners();
        if (recorder.state !== 'inactive') recorder.stop();
        if (audioRecorder && audioRecorder.state !== 'inactive') audioRecorder.stop();
      };

      const handleTrackEnded = () => {
        stopFlagRef.current = true;
        stopAll();
      };

      activeStopChunkRef.current = stopAll;
      recorder.start(500);
      audioRecorder?.start(500);

      const timer = window.setTimeout(stopAll, durationMs);

      stream.getVideoTracks()[0]?.addEventListener('ended', handleTrackEnded, { once: true });
      stream.getAudioTracks()[0]?.addEventListener('ended', handleTrackEnded, { once: true });
    });
  };

  // Multi-signal real-time detector that automatically stops recording as soon as the live stream
  // goes offline or the pre-recorded video finishes playing inside the captured tab.
  const startEndOfStreamDetector = (stream: MediaStream): (() => void) => {
    let cleanedUp = false;
    let triggered = false;
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let audioData: Float32Array<ArrayBuffer> | null = null;

    try {
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length > 0 && typeof AudioContext !== 'undefined') {
        audioCtx = new AudioContext();
        const source = audioCtx.createMediaStreamSource(new MediaStream(audioTracks));
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        audioData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      }
    } catch {
      audioCtx = null;
      analyser = null;
    }

    const diffCanvas = document.createElement('canvas');
    diffCanvas.width = 64;
    diffCanvas.height = 36;
    const diffCtx = diffCanvas.getContext('2d', { willReadFrequently: true });
    let prevFramePixels: Uint8ClampedArray | null = null;

    let elapsedSec = 0;
    let hasSeenPlayback = false;
    let frozenSilentSec = 0;
    let silentLowMotionSec = 0;
    let consecutiveOfflineChecks = 0;

    const triggerAutoStop = (reason: string) => {
      if (triggered || cleanedUp || stopFlagRef.current) return;
      triggered = true;
      autoStoppedByEndRef.current = true;
      stopFlagRef.current = true;
      setEndCountdownSec(null);
      pushEvent('monitor', `Auto-stopped recording: ${reason}`);
      activeStopChunkRef.current?.();
      // Give MediaRecorder a brief tick to finalize its last chunk before terminating tracks
      window.setTimeout(() => {
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      }, 450);
    };

    const monitorInterval = window.setInterval(() => {
      if (cleanedUp || stopFlagRef.current || !stream.active) return;
      elapsedSec += 1;

      if (audioCtx && audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {});
      }

      // 1) Measure live audio RMS amplitude
      let rms = 0;
      if (analyser && audioData) {
        analyser.getFloatTimeDomainData(audioData);
        let sumSq = 0;
        for (let i = 0; i < audioData.length; i++) {
          sumSq += audioData[i] * audioData[i];
        }
        rms = Math.sqrt(sumSq / audioData.length);
      }

      // 2) Measure frame-to-frame visual change (Mean Absolute Difference)
      let frameDiff = 99;
      const vidEl = previewVideoRef.current;
      if (diffCtx && vidEl && vidEl.readyState >= 2 && vidEl.videoWidth > 0) {
        try {
          diffCtx.drawImage(vidEl, 0, 0, diffCanvas.width, diffCanvas.height);
          const cur = diffCtx.getImageData(0, 0, diffCanvas.width, diffCanvas.height).data;
          if (prevFramePixels && prevFramePixels.length === cur.length) {
            let totalDiff = 0;
            let samples = 0;
            for (let i = 0; i < cur.length; i += 4) {
              totalDiff +=
                Math.abs(cur[i] - prevFramePixels[i]) +
                Math.abs(cur[i + 1] - prevFramePixels[i + 1]) +
                Math.abs(cur[i + 2] - prevFramePixels[i + 2]);
              samples += 3;
            }
            frameDiff = samples > 0 ? totalDiff / samples : 0;
          }
          prevFramePixels = new Uint8ClampedArray(cur);
        } catch {
          frameDiff = 99;
        }
      }

      const hasAudioActivity = rms >= 0.0045;
      const hasVisualMotion = frameDiff >= 1.6;
      if (hasAudioActivity || hasVisualMotion) {
        hasSeenPlayback = true;
        currentChunkActiveSecRef.current += 1;
      }

      if (!autoStopOnEndRef.current) {
        setEndCountdownSec(null);
        frozenSilentSec = 0;
        silentLowMotionSec = 0;
        return;
      }

      // Allow 25s startup grace if user hasn't pressed play yet
      const armed = hasSeenPlayback || elapsedSec >= 25;
      if (!armed) return;

      const isFrozenAndSilent = !hasAudioActivity && frameDiff < 1.5;
      const isEndScreenSilent = rms < 0.0035 && frameDiff < 4.5;

      if (isFrozenAndSilent) {
        frozenSilentSec += 1;
        silentLowMotionSec += 1;
      } else if (isEndScreenSilent) {
        frozenSilentSec = 0;
        silentLowMotionSec += 1;
      } else {
        frozenSilentSec = 0;
        silentLowMotionSec = 0;
        setEndCountdownSec(null);
      }

      if (frozenSilentSec >= 6 && frozenSilentSec < 12) {
        setEndCountdownSec(12 - frozenSilentSec);
      } else if (silentLowMotionSec >= 18 && silentLowMotionSec < 24) {
        setEndCountdownSec(24 - silentLowMotionSec);
      }

      if (frozenSilentSec >= 12) {
        triggerAutoStop('Video or stream ended (playback stopped & audio silent).');
      } else if (silentLowMotionSec >= 24) {
        triggerAutoStop('Video or stream ended (end-screen silence detected).');
      }
    }, 1000);

    // 3) Live stream offline API poll (for YouTube Live & Twitch Live URLs)
    const livePollInterval = window.setInterval(async () => {
      if (cleanedUp || stopFlagRef.current || !autoStopOnEndRef.current) return;
      const meta = streamMetaRef.current;
      const inputVal = streamInputRef.current.trim();
      const activePlatform = platformRef.current;
      if (!meta?.isLive || !inputVal) return;
      if (activePlatform !== 'youtube' && activePlatform !== 'twitch') return;

      try {
        const endpoint =
          activePlatform === 'youtube'
            ? '/api/channels/youtube/live-check'
            : '/api/channels/twitch/live-check';
        const body =
          activePlatform === 'youtube' ? { url: inputVal } : { channel: inputVal };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const parsed = await parseApiResponse<{ isLive?: boolean }>(res);
        if (parsed.ok && parsed.data) {
          if (parsed.data.isLive === false) {
            consecutiveOfflineChecks += 1;
            if (consecutiveOfflineChecks >= 2 || frozenSilentSec >= 4) {
              triggerAutoStop(
                `${activePlatform === 'youtube' ? 'YouTube' : 'Twitch'} live stream ended.`
              );
            }
          } else if (parsed.data.isLive === true) {
            consecutiveOfflineChecks = 0;
          }
        }
      } catch {
        // Non-fatal network glitch during poll
      }
    }, 30_000);

    return () => {
      cleanedUp = true;
      window.clearInterval(monitorInterval);
      window.clearInterval(livePollInterval);
      setEndCountdownSec(null);
      if (audioCtx) {
        void audioCtx.close().catch(() => {});
      }
    };
  };

  const waitForBackendReady = async (
    maxChecks = 15
  ): Promise<'ok' | 'auth-expired' | 'offline'> => {
    let sawAuthExpired = false;
    for (let i = 0; i < maxChecks; i++) {
      const state = await probeBackendHealth();
      if (state === 'ok') {
        setBackendAuthExpired(false);
        return 'ok';
      }
      if (state === 'auth-expired') {
        sawAuthExpired = true;
        setBackendAuthExpired(true);
        return 'auth-expired';
      }
      await new Promise((res) => setTimeout(res, 2500));
    }
    return sawAuthExpired ? 'auth-expired' : 'offline';
  };

  const processRecordedBrowserChunk = async (
    chunkBlob: Blob,
    chunkIndex: number,
    isManualRetry = false,
    preRecordedAudioBlob?: Blob | null
  ) => {
    const rawBlobUrl = URL.createObjectURL(chunkBlob);
    pushEvent(
      'record',
      isManualRetry
        ? `Retrying segment #${chunkIndex}...`
        : `Captured rolling segment #${chunkIndex} (${chunkDurationSec}s)`
    );

    try {
      let uploadAudioBlob: Blob;
      let uploadFilename: string;
      let measuredDurationSec = chunkDurationSec;

      if (preRecordedAudioBlob && preRecordedAudioBlob.size >= 1024) {
        uploadAudioBlob = preRecordedAudioBlob;
        uploadFilename = `live-chunk-${chunkIndex}.webm`;
      } else {
        const file = new File([chunkBlob], `live-chunk-${chunkIndex}.webm`, {
          type: chunkBlob.type || 'video/webm',
        });
        const prepared = await prepareMediaForTranscription(file, chunkDurationSec);
        uploadAudioBlob = prepared.blob;
        uploadFilename = prepared.filename;
        measuredDurationSec = prepared.durationSec;
      }

      const buildChunkForm = () => {
        const f = new FormData();
        f.append('audio', uploadAudioBlob, uploadFilename);
        f.append('chunkIndex', String(chunkIndex));
        f.append('durationSec', String(measuredDurationSec));
        f.append('minViralityScore', String(minViralityScoreRef.current));
        f.append('streamTitle', streamMetaRef.current?.title || streamInputRef.current || 'Captured Video');
        const resolvedGame =
          gameNameRef.current.trim() || streamMetaRef.current?.gameName || '';
        const resolvedStreamer =
          streamerNameRef.current.trim() ||
          streamMetaRef.current?.streamerName ||
          inferStreamerFromInput(streamInputRef.current);
        if (resolvedGame) f.append('gameName', resolvedGame);
        if (resolvedStreamer) f.append('streamerName', resolvedStreamer);
        if (topicKeywordsRef.current.trim()) f.append('topicKeywords', topicKeywordsRef.current.trim());
        f.append('captionLanguage', captionThemeRef.current.language || 'auto');
        f.append('mode', analysisModeRef.current);
        return f;
      };

      const isTransientMsg = (msg?: string) => {
        const lower = (msg || '').toLowerCase();
        return (
          lower.includes('high demand') ||
          lower.includes('unavailable') ||
          lower.includes('overloaded') ||
          lower.includes('try again later') ||
          lower.includes('timed out') ||
          lower.includes('starting server') ||
          lower.includes('server is starting') ||
          lower.includes('failed to fetch') ||
          lower.includes('network') ||
          lower.includes('load failed') ||
          lower.includes('503') ||
          lower.includes('429')
        );
      };

      let parsed: Awaited<ReturnType<typeof parseApiResponse<{
        skipped?: boolean;
        reason?: string;
        clip?: ClipCandidate;
        clips?: ClipCandidate[];
        meetsThreshold?: boolean;
      }>>> | null = null;

      const maxAttempts = 6;
      const retryDelaysMs = [2500, 4000, 6000, 8000, 10000];

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let isNetworkFailure = false;
        let isAuthRedirect = false;
        let isServerStarting = false;
        try {
          const res = await fetch('/api/live/process-chunk', {
            method: 'POST',
            credentials: 'same-origin',
            redirect: 'manual',
            body: buildChunkForm(),
          });
          if (
            res.type === 'opaqueredirect' ||
            (res.status >= 300 && res.status < 400) ||
            res.status === 401 ||
            res.status === 403
          ) {
            isAuthRedirect = true;
            parsed = {
              ok: false,
              status: res.status,
              data: null,
              error:
                'Backend preview session expired. Click "Reconnect Backend" above to resume without losing any recorded clips.',
              isHtml: true,
              isAuthHtml: true,
            };
          } else {
            parsed = await parseApiResponse(res);
            if (parsed.ok && parsed.data) {
              setBackendAuthExpired(false);
              break;
            }
            if (parsed.isServerStarting) {
              isServerStarting = true;
            } else if (parsed.isAuthHtml) {
              isAuthRedirect = true;
            } else if (parsed.isHtml) {
              // Probe /api/health to verify whether this HTML is a server wakeup or an expired session
              const healthState = await probeBackendHealth();
              if (healthState === 'auth-expired') {
                isAuthRedirect = true;
              } else {
                isServerStarting = true;
              }
            }
          }
        } catch (fetchErr: any) {
          isNetworkFailure = true;
          const healthState = await probeBackendHealth();
          if (healthState === 'auth-expired') {
            isAuthRedirect = true;
          } else if (healthState === 'starting') {
            isServerStarting = true;
          }
          parsed = {
            ok: false,
            status: 0,
            data: null,
            error: isAuthRedirect
              ? 'Backend preview session expired. Click "Reconnect Backend" above to resume without losing any recorded clips.'
              : fetchErr?.message || 'Network connection interrupted while uploading chunk.',
            isHtml: isAuthRedirect || isServerStarting,
            isServerStarting,
            isAuthHtml: isAuthRedirect,
          };
        }

        if (isAuthRedirect) {
          setBackendAuthExpired(true);
          break;
        }

        const isBackendWakeup =
          isNetworkFailure ||
          isServerStarting ||
          Boolean(parsed?.isHtml) ||
          parsed?.status === 0 ||
          parsed?.status === 502 ||
          parsed?.status === 504;

        // If server explicitly marked a daily quota error as non-retryable, stop spamming immediately
        if (parsed?.retryable === false && !isBackendWakeup) {
          break;
        }

        const isTransient =
          isBackendWakeup ||
          parsed?.status === 429 ||
          parsed?.status === 503 ||
          isTransientMsg(parsed?.error);

        if (!isTransient || attempt === maxAttempts) break;

        const retryAfterMs =
          typeof parsed?.retryAfterSec === 'number' && parsed.retryAfterSec > 0
            ? Math.min(65_000, (parsed.retryAfterSec + 2) * 1000)
            : null;
        const delayMs = retryAfterMs ?? (retryDelaysMs[attempt - 1] ?? 10000);
        const reasonLabel = isServerStarting
          ? 'Server starting up — waiting for backend'
          : isBackendWakeup
          ? 'Reconnecting to backend'
          : parsed?.status === 429
          ? `Rate limit reached — cooling down ${Math.round(delayMs / 1000)}s`
          : 'AI model busy (high demand)';
        pushEvent(
          'transcribe',
          `Window #${chunkIndex}: ${reasonLabel}, retrying automatically (${attempt}/${maxAttempts - 1})...`
        );

        if (isBackendWakeup) {
          // Wait patiently for server/proxy to finish booting & return healthy JSON before re-uploading audio
          const readyState = await waitForBackendReady(15);
          if (readyState === 'auth-expired') {
            parsed = {
              ok: false,
              status: 401,
              data: null,
              error:
                'Backend preview session expired. Click "Reconnect Backend" above to resume without losing any recorded clips.',
              isHtml: true,
              isAuthHtml: true,
            };
            break;
          }
        } else {
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }

      if (!parsed || !parsed.ok || !parsed.data) {
        throw new Error(parsed?.error || 'Chunk analysis failed.');
      }

      failedChunksRef.current.delete(chunkIndex);
      setFailedChunkCount(failedChunksRef.current.size);

      const data = parsed.data;
      const detectedClips =
        Array.isArray(data.clips) && data.clips.length > 0
          ? data.clips
          : data.clip
          ? [data.clip]
          : [];

      if (data.skipped || detectedClips.length === 0) {
        pushEvent('transcribe', `Window #${chunkIndex}: ${data.reason || 'No highlight found'}`);
        return;
      }

      if (detectedClips.length > 1) {
        pushEvent(
          'clip',
          `Detected 2-Part Story Series: "${detectedClips[0].title}" & "${detectedClips[1].title}"`
        );
      } else {
        pushEvent(
          'clip',
          `Detected "${detectedClips[0].title}" — ${detectedClips[0].virality.overall}/100`
        );
      }

      for (const clipItem of detectedClips) {
        await finalizeAndCaptionChunk(
          chunkIndex,
          rawBlobUrl,
          clipItem,
          Boolean(data.meetsThreshold)
        );
      }
    } catch (err: any) {
      // Keep up to 15 failed chunks so long stream interruptions never lose captured highlights
      failedChunksRef.current.set(chunkIndex, {
        videoBlob: chunkBlob,
        audioBlob: preRecordedAudioBlob ?? null,
      });
      if (failedChunksRef.current.size > 15) {
        const oldestKey = failedChunksRef.current.keys().next().value;
        if (oldestKey !== undefined) failedChunksRef.current.delete(oldestKey);
      }
      setFailedChunkCount(failedChunksRef.current.size);
      pushEvent('error', `Window #${chunkIndex} failed: ${err?.message}`, {
        retryChunkIndex: chunkIndex,
      });
    }
  };

  const handleRetryFailedChunk = (chunkIndex: number) => {
    const saved = failedChunksRef.current.get(chunkIndex);
    if (!saved) return;
    failedChunksRef.current.delete(chunkIndex);
    setFailedChunkCount(failedChunksRef.current.size);
    void processRecordedBrowserChunk(saved.videoBlob, chunkIndex, true, saved.audioBlob);
  };

  const handleVerifyAndRetryBackend = async () => {
    const state = await probeBackendHealth();
    if (state === 'ok') {
      setBackendAuthExpired(false);
      pushEvent('monitor', 'Backend connection verified! Retrying queued windows...');
      const queued = Array.from(failedChunksRef.current.entries()).sort((a, b) => a[0] - b[0]);
      failedChunksRef.current.clear();
      setFailedChunkCount(0);
      for (const [idx, saved] of queued) {
        void processRecordedBrowserChunk(saved.videoBlob, idx, true, saved.audioBlob);
      }
    } else {
      setBackendAuthExpired(true);
      pushEvent(
        'error',
        'Backend preview session is still expired. Click "Reconnect Backend" first to refresh the session cookie.'
      );
    }
  };

  const handleStartMonitoring = async () => {
    setChannelError(null);
    setCapturePolicyBlocked(false);
    stopFlagRef.current = false;
    chunkCounterRef.current = 0;
    autoDetectedFacecamSessionRef.current = false;
    if (facecamPositionRef.current === 'auto') {
      setCustomFacecamBox(null);
      customFacecamBoxRef.current = null;
      setFacecamDetectHint(null);
    }

    if (captureSource === 'hls-ffmpeg') {
      if (!hlsUrl.trim()) {
        setChannelError('Enter an HLS (.m3u8) stream URL for server-side ffmpeg recording.');
        return;
      }
      try {
        const res = await fetch('/api/live/start-hls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            streamUrl: hlsUrl.trim(),
            chunkDurationSec,
            minViralityScore,
            topicKeywords: topicKeywords.trim() || undefined,
            gameName: gameName.trim() || streamMeta?.gameName || undefined,
            streamerName:
              streamerName.trim() ||
              streamMeta?.streamerName ||
              inferStreamerFromInput(streamInput) ||
              undefined,
            streamTitle: streamMeta?.title || undefined,
            captionLanguage: captionThemeRef.current.language || 'auto',
            mode: analysisModeRef.current,
          }),
        });
        const parsed = await parseApiResponse(res);
        if (!parsed.ok) throw new Error(parsed.error || 'Failed to start HLS monitor.');
        setIsMonitoring(true);
        onMonitoringStateChange(true);
        pushEvent('monitor', `Started server ffmpeg HLS monitor (${chunkDurationSec}s rolling windows)`);
      } catch (err: any) {
        setChannelError(err?.message || 'Could not start HLS monitor.');
      }
      return;
    }

    // Browser Tab / Window Live Stream Capture
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: true,
      });

      if (stream.getAudioTracks().length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        setChannelError(
          'No audio track captured. Please check "Share tab audio" or "Share system audio" when selecting the live stream window.'
        );
        return;
      }

      mediaStreamRef.current = stream;
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        void previewVideoRef.current.play().catch(() => {});
      }

      setIsMonitoring(true);
      onMonitoringStateChange(true);
      autoStoppedByEndRef.current = false;
      setEndCountdownSec(null);
      autoStopCleanupRef.current?.();
      autoStopCleanupRef.current = startEndOfStreamDetector(stream);
      pushEvent(
        'monitor',
        `Live capture started (${chunkDurationSec}s rolling windows${
          autoStopOnEndRef.current ? ' · auto-stops when stream/video ends' : ''
        })`
      );

      // Continuous rolling capture loop while live
      void (async () => {
        while (!stopFlagRef.current && stream.active) {
          const idx = ++chunkCounterRef.current;
          currentChunkActiveSecRef.current = 0;
          const captured = await recordSingleChunk(stream, chunkDurationSec * 1000);
          if (captured && captured.videoBlob.size > 0) {
            // If auto-stop ended this partial chunk on a silent end-screen with <8s of real playback, skip it
            if (autoStoppedByEndRef.current && currentChunkActiveSecRef.current < 8) {
              pushEvent('monitor', `Skipped silent end-screen tail on window #${idx}.`);
            } else {
              void processRecordedBrowserChunk(
                captured.videoBlob,
                idx,
                false,
                captured.audioBlob
              );
            }
          }
        }
        autoStopCleanupRef.current?.();
        autoStopCleanupRef.current = null;
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        if (previewVideoRef.current) {
          previewVideoRef.current.srcObject = null;
        }
        setEndCountdownSec(null);
        setIsMonitoring(false);
        onMonitoringStateChange(false);
        if (!autoStoppedByEndRef.current) {
          pushEvent('monitor', 'Live stream capture stopped.');
        }
      })();
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        const msg = String(err?.message || '');
        if (
          msg.toLowerCase().includes('permissions policy') ||
          msg.toLowerCase().includes('display-capture')
        ) {
          setCapturePolicyBlocked(true);
          setChannelError(
            'Screen/tab capture is blocked inside the embedded preview iframe. Open FrameCut in a standalone browser tab to use Live Tab / Window capture (or switch to Server HLS Stream).'
          );
        } else {
          setChannelError(msg || 'Screen/tab capture permission was cancelled.');
        }
      }
    }
  };

  const handleStopMonitoring = async () => {
    stopFlagRef.current = true;
    autoStoppedByEndRef.current = false;
    autoStopCleanupRef.current?.();
    autoStopCleanupRef.current = null;
    activeStopChunkRef.current?.();
    setEndCountdownSec(null);
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = null;
    }
    if (captureSource === 'hls-ffmpeg') {
      await fetch('/api/live/stop-hls', { method: 'POST' }).catch(() => {});
    }
    setIsMonitoring(false);
    onMonitoringStateChange(false);
    pushEvent('monitor', 'Stopped live stream monitoring.');
  };

  const handleToggleAutoUploadYouTube = (checked: boolean) => {
    if (!checked) {
      setAutoUploadYouTube(false);
      return;
    }
    if (!ytChannel) {
      setChannelError('Connect your YouTube channel first before enabling auto-upload.');
      return;
    }
    setConfirmAction({
      title: `Enable automatic uploads to ${ytChannel.title}?`,
      description: `Every live clip scoring ${minViralityScore}/100 or higher will be captioned and automatically uploaded to your YouTube channel (${ytChannel.title}) as ${youtubePrivacy.toUpperCase()}.`,
      confirmLabel: 'Enable Auto-Upload',
      onConfirm: () => {
        setAutoUploadYouTube(true);
        setConfirmAction(null);
      },
    });
  };

  const handleRequestManualYouTubeUpload = (item: LiveClipResult) => {
    const needsReconnect = !ytChannel || ytSessionExpired || isYouTubeTokenExpired();
    setConfirmAction({
      title: needsReconnect
        ? `Reconnect Google & Upload "${item.clip.title}"?`
        : `Upload "${item.clip.title}" to YouTube?`,
      description: needsReconnect
        ? `Your 1-hour Google/YouTube login session expired (or is disconnected). Clicking below will open Google Sign-In to refresh your upload token and publish this ${aspectRatio} Short as "${youtubePrivacy}".`
        : `This will upload the rendered ${aspectRatio} video clip to ${ytChannel?.title || 'YouTube'} with privacy set to "${youtubePrivacy}".`,
      confirmLabel: needsReconnect ? 'Reconnect & Upload' : 'Confirm & Upload',
      onConfirm: async () => {
        setConfirmAction(null);
        await executeYouTubeUpload(item, { allowInteractiveReauth: true });
      },
    });
  };

  const handleAutoDetectLiveFacecam = async () => {
    setDetectingFacecam(true);
    setFacecamDetectHint('Scanning screen edges for facecam...');
    try {
      let result;
      if (
        isMonitoring &&
        captureSource === 'tab-capture' &&
        previewVideoRef.current &&
        previewVideoRef.current.videoWidth > 0
      ) {
        result = await detectFacecamFromElement(previewVideoRef.current);
      } else if (liveClips[0]?.rawVideoBlobUrl) {
        result = await detectFacecamFromVideoUrl(liveClips[0].rawVideoBlobUrl);
      } else {
        setFacecamDetectHint('Start capture first — AI will auto-detect your facecam as soon as video starts.');
        setFacecamPosition('auto');
        return;
      }

      if (result.found && result.box) {
        setCustomFacecamBox(result.box);
        customFacecamBoxRef.current = result.box;
        setFacecamPosition('auto');
        autoDetectedFacecamSessionRef.current = true;
        setFacecamDetectHint(
          `Locked on ${result.edgeLabel || 'edge'} (X:${Math.round(result.box.x * 100)}% Y:${Math.round(result.box.y * 100)}%)`
        );
        pushEvent(
          'monitor',
          `AI detected facecam at ${result.edgeLabel || 'screen edge'} — Shorts will frame this exact webcam area.`
        );
      } else {
        setFacecamDetectHint(
          result.reason || 'No webcam found — pick any edge button or click Draw Box.'
        );
      }
    } catch (err: any) {
      setFacecamDetectHint(err?.message || 'Facecam scan failed — pick an edge button or Draw Box.');
    } finally {
      setDetectingFacecam(false);
    }
  };

  const getNormalizedBoxPoint = (
    e: React.PointerEvent<HTMLDivElement>,
    containerEl: HTMLDivElement | null
  ) => {
    const rect = containerEl?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const commitDrawnFacecamBox = (
    p1: { x: number; y: number },
    p2: { x: number; y: number }
  ) => {
    const box = clampCropBox({
      x: Math.min(p1.x, p2.x),
      y: Math.min(p1.y, p2.y),
      w: Math.max(0.12, Math.abs(p2.x - p1.x)),
      h: Math.max(0.12, Math.abs(p2.y - p1.y)),
    });
    setCustomFacecamBox(box);
    customFacecamBoxRef.current = box;
    setFacecamPosition('custom');
    setFacecamDetectHint(
      `Custom box locked (X:${Math.round(box.x * 100)}% Y:${Math.round(box.y * 100)}% · ${Math.round(box.w * 100)}%×${Math.round(box.h * 100)}%)`
    );
  };

  const handleOpenInEditor = (item: LiveClipResult) => {
    const project: StudioProject = {
      id: `live-proj-${item.id}`,
      title: streamMeta?.title || `Live Highlight #${item.chunkIndex}`,
      sourceType: 'upload',
      videoUrl: item.rawVideoBlobUrl,
      durationSec: Math.max(10, item.clip.endSec),
      speakerCount: 1,
      createdAt: item.createdAt,
      fullTranscript: item.clip.segments.map((s) => s.text).join(' '),
      defaultLayout: reframeMode,
      facecamPosition,
      defaultFacecamBox: customFacecamBox || undefined,
      clips: [
        {
          ...item.clip,
          recommendedLayout: reframeMode,
          facecamPosition,
          facecamBox: customFacecamBox || undefined,
        },
      ],
    };
    onOpenClipInEditor(project);
  };

  return (
    <main className="mx-auto max-w-[1520px] px-6 py-8">
      {/* Header */}
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Live & Pre-Recorded Auto-Clipper & Publisher
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl">
            Capture any live stream or pre-recorded video from YouTube, Twitch, Kick, Rumble, Instagram, X, podcasts, or any browser tab — auto-record rolling segments, generate viral AI Shorts with synced captions & custom thumbnails, and upload directly to YouTube.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs font-mono-tabular text-slate-400">
          <span
            className={`h-2 w-2 rounded-full ${
              wsConnected ? 'bg-[#16A34A]' : 'bg-slate-600'
            }`}
          />
          <span>{wsConnected ? 'Live Socket Connected' : 'Connecting Socket'}</span>
        </div>
      </div>

      {channelError && (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
          <span className="inline-flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 text-red-400 mt-0.5 shrink-0" />
            <span>{channelError}</span>
          </span>
          <div className="flex items-center gap-3 shrink-0">
            {capturePolicyBlocked && typeof window !== 'undefined' && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md bg-[#B8FF3B] px-3 py-1 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63]"
              >
                Open in New Tab
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            <button
              type="button"
              onClick={() => {
                setChannelError(null);
                setCapturePolicyBlocked(false);
              }}
              className="text-xs underline hover:text-white shrink-0"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {backendAuthExpired && (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-100"
        >
          <span className="inline-flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 text-red-300 mt-0.5 shrink-0" />
            <span>
              <strong>Backend Preview Session Expired (~1-hour browser cookie limit):</strong> Your live stream capture and {failedChunkCount > 0 ? `${failedChunkCount} queued window(s)` : 'clips'} are safely preserved. Click <strong>Reconnect Backend</strong> to refresh the preview cookie in a new tab (auto-closes and resumes automatically!).
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href="/api/session-refresh"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#B8FF3B] px-3.5 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Reconnect Backend
            </a>
            <button
              type="button"
              onClick={() => void handleVerifyAndRetryBackend()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-[#12141A] px-3 py-2 text-xs font-medium text-white hover:border-white/40"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              I Reconnected · Retry{failedChunkCount > 0 ? ` (${failedChunkCount})` : ''}
            </button>
          </div>
        </div>
      )}

      {ytSessionExpired && ytChannel && (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
        >
          <span className="inline-flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 text-amber-300 mt-0.5 shrink-0" />
            <span>
              <strong>YouTube Auto-Renew Paused by Browser:</strong>{' '}
              {ytAutoRenewPopupBlocked
                ? 'Allow popups for this site in your browser address bar so the token auto-renews silently every 50 minutes for unlimited multi-hour streams. All clips are safely queued below.'
                : 'Google requires a quick 1-click session refresh to resume continuous uploads. All clips are safely queued below.'}
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {liveClips.some((c) => c.status === 'upload-error' && !c.uploadUrl) ? (
              <button
                type="button"
                disabled={ytConnecting || retryingAllFailed}
                onClick={() => void handleRefreshYouTubeSession(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#B8FF3B] px-3.5 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${ytConnecting || retryingAllFailed ? 'animate-spin' : ''}`} />
                Resume &amp; Upload Queued ({liveClips.filter((c) => c.status === 'upload-error' && !c.uploadUrl).length})
              </button>
            ) : (
              <button
                type="button"
                disabled={ytConnecting}
                onClick={() => void handleRefreshYouTubeSession(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#B8FF3B] px-3.5 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${ytConnecting ? 'animate-spin' : ''}`} />
                Resume Unlimited Session
              </button>
            )}
          </div>
        </div>
      )}

      {/* Row 1: Linked Publishing Channels */}
      <section className="mb-8 grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* YouTube Channel Card */}
        <div className="rounded-xl border border-white/10 bg-[#12141A] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 bg-[#090A0D] text-red-400 shrink-0">
                {ytChannel?.thumbnailUrl ? (
                  <img
                    src={ytChannel.thumbnailUrl}
                    alt={ytChannel.title}
                    referrerPolicy="no-referrer"
                    className="h-11 w-11 rounded-lg object-cover"
                  />
                ) : (
                  <Youtube className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <p className="font-display text-sm font-semibold text-white truncate">
                  {ytChannel ? ytChannel.title : 'YouTube Channel'}
                </p>
                <p className="text-xs text-slate-400 truncate">
                  {ytChannel ? (
                    ytSessionExpired ? (
                      <span className="text-amber-300 font-medium">
                        Auto-renew paused · Click Resume to continue uploading
                      </span>
                    ) : ytAutoRenewing ? (
                      <span className="text-[#B8FF3B] font-medium">
                        Auto-renewing session silently...
                      </span>
                    ) : (
                      `Connected · ${ytChannel.subscriberCount} subscribers${
                        ytAutoRenewEnabled
                          ? ` · ∞ Auto-Renew${ytAutoRenewCount > 0 ? ` (${ytAutoRenewCount}×)` : ''}${
                              ytMinutesLeft > 0 ? ` · next in ${Math.max(1, ytMinutesLeft - 10)}m` : ''
                            }`
                          : ytMinutesLeft > 0
                          ? ` · ~${ytMinutesLeft}m left`
                          : ''
                      }`
                    )
                  ) : (
                    'Link Google account to monitor broadcasts & upload Shorts'
                  )}
                </p>
              </div>
            </div>

            {ytChannel ? (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={ytConnecting || ytAutoRenewing}
                  onClick={() => void handleRefreshYouTubeSession(true)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors ${
                    ytSessionExpired
                      ? 'bg-[#B8FF3B] text-[#090A0D] hover:bg-[#c8ff63]'
                      : 'border border-white/15 bg-[#191D26] text-slate-200 hover:border-white/30'
                  }`}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${ytConnecting || ytAutoRenewing ? 'animate-spin' : ''}`} />
                  {ytSessionExpired ? 'Resume Session' : 'Renew Now'}
                </button>
                <button
                  type="button"
                  onClick={handleDisconnectYouTube}
                  className="rounded-lg border border-white/15 bg-[#090A0D] px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap shrink-0"
                >
                  Disconnect
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={ytConnecting}
                onClick={handleConnectYouTube}
                className="inline-flex items-center gap-2.5 rounded-lg bg-white px-3.5 py-2 text-xs font-medium text-[#1F1F1F] hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <svg className="h-4 w-4" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                {ytConnecting ? 'Connecting...' : 'Sign in with Google'}
              </button>
            )}
          </div>

          {ytChannel && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-[11px]">
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer flex-1 min-w-[200px]">
                <input
                  type="checkbox"
                  checked={ytAutoRenewEnabled}
                  onChange={(e) => setYtAutoRenewEnabled(e.target.checked)}
                  className="accent-[#B8FF3B] h-3.5 w-3.5 shrink-0"
                />
                <span>
                  <strong className="text-white">Infinite Stream Auto-Renew</strong>{' '}
                  <span className="text-slate-400">
                    (auto-refreshes token every ~50m until stream ends — allow popups for this site once for hands-free mode)
                  </span>
                </span>
              </label>
              <button
                type="button"
                disabled={ytAutoRenewing || ytConnecting}
                onClick={() => void handleTestSilentAutoRenew()}
                className="shrink-0 rounded-md border border-[#B8FF3B]/40 bg-[#B8FF3B]/10 px-2.5 py-1 text-[11px] font-medium text-[#B8FF3B] hover:bg-[#B8FF3B]/20 disabled:opacity-50"
              >
                {ytAutoRenewing ? 'Renewing...' : 'Test Auto-Renew'}
              </button>
              {ytAutoRenewNote && (
                <p
                  className={`w-full text-[11px] ${
                    ytAutoRenewPopupBlocked ? 'text-amber-300' : 'text-[#B8FF3B]/90'
                  }`}
                >
                  {ytAutoRenewNote}
                </p>
              )}
            </div>
          )}

          {ytError && !ytChannel && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200 space-y-1.5">
              <p>{ytError.message}</p>
              {ytError.helpUrl && (
                <a
                  href={ytError.helpUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#B8FF3B] hover:underline"
                >
                  Open setup page
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}
        </div>

        {/* Twitch Channel Card */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#12141A] p-5">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 bg-[#090A0D] text-[#A970FF] shrink-0">
              {twitchChannel?.profileImageUrl ? (
                <img
                  src={twitchChannel.profileImageUrl}
                  alt={twitchChannel.displayName}
                  referrerPolicy="no-referrer"
                  className="h-11 w-11 rounded-lg object-cover"
                />
              ) : (
                <Tv className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <p className="font-display text-sm font-semibold text-white truncate">
                {twitchChannel ? twitchChannel.displayName : 'Twitch Channel'}
              </p>
              <p className="text-xs text-slate-400 truncate">
                {twitchChannel
                  ? `@${twitchChannel.login} · ${twitchChannel.isLive ? 'Currently Live' : 'Offline'}`
                  : 'Link Twitch account to detect streams & publish live clips'}
              </p>
            </div>
          </div>

          {twitchChannel ? (
            <button
              type="button"
              onClick={handleDisconnectTwitch}
              className="rounded-lg border border-white/15 bg-[#090A0D] px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap shrink-0"
            >
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              disabled={twitchConnecting}
              onClick={handleConnectTwitch}
              className="rounded-lg border border-white/15 bg-[#191D26] px-4 py-2 text-xs font-semibold text-white hover:border-white/30 whitespace-nowrap shrink-0"
            >
              {twitchConnecting ? 'Connecting...' : 'Connect Twitch'}
            </button>
          )}
        </div>
      </section>

      {/* Row 2: Live Monitor Setup & Real-Time Preview + Pipeline Feed */}
      <section className="mb-10 grid grid-cols-1 lg:grid-cols-[440px_minmax(0,1fr)] gap-6 items-start">
        {/* Left: Source Config & Automation Rules */}
        <div className="rounded-xl border border-white/10 bg-[#12141A] p-5 space-y-5">
          <div>
            <span className="block text-xs font-medium text-slate-300 mb-2">
              Video / Stream Platform (Live or Pre-Recorded)
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
              {(
                [
                  { id: 'youtube', label: 'YouTube' },
                  { id: 'twitch', label: 'Twitch' },
                  { id: 'any-video', label: 'Any Platform' },
                  { id: 'hls', label: 'HLS / Direct' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPlatform(p.id)}
                  className={`rounded-md py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    platform === p.id
                      ? 'bg-[#1D212B] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {platform !== 'hls' ? (
            <div>
              <label
                htmlFor="live-stream-target"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                {platform === 'youtube'
                  ? 'YouTube Video, VOD, or Live URL (optional)'
                  : platform === 'twitch'
                  ? 'Twitch Channel, VOD URL, or Username (optional)'
                  : 'Any Platform Video / Stream URL (optional)'}
              </label>
              <div className="flex gap-2">
                <input
                  id="live-stream-target"
                  type="text"
                  value={streamInput}
                  onChange={(e) => setStreamInput(e.target.value)}
                  placeholder={
                    platform === 'youtube'
                      ? 'youtube.com/watch?v=... or @channel/live'
                      : platform === 'twitch'
                      ? 'twitch.tv/videos/... or channelname'
                      : 'Kick, Rumble, X, Instagram, Vimeo, podcast URL...'
                  }
                  className="flex-1 min-w-0 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCheckLiveStatus}
                  disabled={checkingLive}
                  className="rounded-lg border border-white/15 bg-[#191D26] px-3 py-2 text-xs font-medium text-white hover:border-white/30 whitespace-nowrap shrink-0"
                >
                  {checkingLive ? 'Loading...' : 'Fetch Info'}
                </button>
              </div>
              {streamMeta && (
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs">
                  <span className="truncate text-slate-200">{streamMeta.title}</span>
                  <span
                    className={`font-mono-tabular shrink-0 ${
                      streamMeta.isLive ? 'text-[#16A34A]' : 'text-[#B8FF3B]'
                    }`}
                  >
                    {streamMeta.isLive ? 'LIVE NOW' : 'VIDEO READY'}
                  </span>
                </div>
              )}
              <p className="mt-1.5 text-[11px] text-slate-500">
                Optional: paste a link and click Fetch Info to auto-fill creator & game hashtags, or leave blank and capture any playing video tab/window directly.
              </p>
            </div>
          ) : (
            <div>
              <label
                htmlFor="hls-stream-url"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Direct HLS (.m3u8) or Public Video URL
              </label>
              <input
                id="hls-stream-url"
                type="url"
                value={hlsUrl}
                onChange={(e) => setHlsUrl(e.target.value)}
                placeholder="https://example.com/stream.m3u8 or direct .mp4 URL"
                className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
              />
            </div>
          )}

          {/* Creator / Streamer & Game Metadata for Automatic Hashtags */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="live-streamer-name"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Creator / Streamer Name
              </label>
              <input
                id="live-streamer-name"
                type="text"
                value={streamerName}
                onChange={(e) => setStreamerName(e.target.value)}
                placeholder="e.g. Techno Gamerz"
                className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="live-game-name"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Game / Topic
              </label>
              <input
                id="live-game-name"
                type="text"
                value={gameName}
                onChange={(e) => setGameName(e.target.value)}
                placeholder="e.g. GTA 6, BGMI, Podcast"
                className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
              />
            </div>
            <p className="col-span-2 text-[11px] text-slate-500 -mt-1.5">
              Auto-filled via Fetch Info or detected from speech. Automatically added as YouTube hashtags (e.g. #GTA6 #TechnoGamerz #Shorts).
            </p>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-300 mb-2">
              Recording Source
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
              <button
                type="button"
                onClick={() => setCaptureSource('tab-capture')}
                className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                  captureSource === 'tab-capture'
                    ? 'bg-[#1D212B] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Any Tab / Video Window
              </button>
              <button
                type="button"
                onClick={() => setCaptureSource('hls-ffmpeg')}
                className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                  captureSource === 'hls-ffmpeg'
                    ? 'bg-[#1D212B] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Server HLS / Direct URL
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {captureSource === 'tab-capture'
                ? isEmbeddedIframe
                  ? 'Running inside preview iframe: open FrameCut in a standalone browser tab to capture any playing video tab or window.'
                  : 'Play ANY live stream or pre-recorded video (YouTube, Twitch VOD, Kick, Rumble, Instagram, X, local player, etc.), pick that tab/window with "Share tab audio" checked, and clips will be recorded & uploaded automatically.'
                : 'Runs ffmpeg directly on the server for public .m3u8 HLS or direct media stream URLs.'}
            </p>
            {isEmbeddedIframe && captureSource === 'tab-capture' && typeof window !== 'undefined' && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#B8FF3B] hover:underline"
              >
                Open standalone browser tab for Tab / Video capture
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="chunk-sec"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Clip Window
              </label>
              <select
                id="chunk-sec"
                value={chunkDurationSec}
                onChange={(e) => setChunkDurationSec(Number(e.target.value))}
                disabled={isMonitoring}
                className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs text-white font-mono-tabular focus:border-[#B8FF3B] focus:outline-none"
              >
                <option value={20}>20s Rolling</option>
                <option value={30}>30s Rolling</option>
                <option value={45}>45s Rolling</option>
                <option value={60}>60s Rolling</option>
                <option value={90}>90s Rolling</option>
                <option value={120}>120s Rolling</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="min-score"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Min Virality Score
              </label>
              <select
                id="min-score"
                value={minViralityScore}
                onChange={(e) => setMinViralityScore(Number(e.target.value))}
                className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs text-white font-mono-tabular focus:border-[#B8FF3B] focus:outline-none"
              >
                <option value={65}>65 / 100</option>
                <option value={72}>72 / 100</option>
                <option value={80}>80 / 100</option>
                <option value={88}>88 / 100</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="block text-xs font-medium text-slate-300 mb-1.5">
                Output Frame
              </span>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
                {(['9:16', '1:1', '16:9'] as AspectRatio[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setAspectRatio(r)}
                    className={`rounded py-1 text-[11px] font-mono-tabular ${
                      aspectRatio === r ? 'bg-[#1D212B] text-[#B8FF3B]' : 'text-slate-400'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="yt-privacy"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                YouTube Privacy
              </label>
              <select
                id="yt-privacy"
                value={youtubePrivacy}
                onChange={(e) =>
                  setYoutubePrivacy(e.target.value as 'private' | 'unlisted' | 'public')
                }
                className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
              >
                <option value="private">Private (Draft)</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public Immediately</option>
              </select>
            </div>
          </div>

          {/* NeonClipping Layout, Facecam Corner & Viral Captions */}
          <div className="rounded-lg border border-white/10 bg-[#090A0D] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">
                Shorts Layout & Viral Captions
              </span>
              <div className="flex items-center gap-1 rounded-md border border-white/10 bg-[#12141A] p-0.5">
                {(
                  [
                    { id: 'deep', label: 'Deep' },
                    { id: 'fast', label: 'Fast' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setAnalysisMode(m.id)}
                    className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                      analysisMode === m.id
                        ? 'bg-[#B8FF3B] text-[#090A0D]'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-[11px] text-slate-400 mb-1.5">
                9:16 Video Layout
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {LAYOUT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setReframeMode(opt.id)}
                    className={`rounded-md border px-2.5 py-1.5 text-left transition-colors ${
                      reframeMode === opt.id
                        ? 'border-[#B8FF3B]/70 bg-[#191D26] text-[#B8FF3B]'
                        : 'border-white/10 bg-[#12141A] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <span className="block text-[11px] font-semibold">{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {(reframeMode === 'face-gameplay' || autoThumbnail) && (
              <div className="space-y-2">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-[11px] text-slate-400">
                      Facecam Position (All 8 Screen Edges, Auto AI, or Draw Box)
                    </span>
                  </div>
                  {/* 3x3 Visual Screen-Edge Selector */}
                  <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/10 bg-[#090A0D] p-1.5">
                    {FACECAM_EDGE_GRID.map((preset) => {
                      const active = facecamPosition === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          title={preset.label}
                          onClick={() => {
                            setFacecamPosition(preset.id);
                            if (preset.id !== 'auto' && preset.id !== 'custom') {
                              setFacecamDetectHint(null);
                            }
                          }}
                          className={`rounded-md border px-1.5 py-1.5 text-[10px] font-medium transition-colors text-center ${
                            active
                              ? preset.id === 'auto'
                                ? 'border-[#B8FF3B]/80 bg-[#B8FF3B]/15 text-[#B8FF3B] font-semibold'
                                : 'border-[#FF3E9D]/80 bg-[#FF3E9D]/15 text-[#FF3E9D] font-semibold'
                              : 'border-white/10 bg-[#12141A] text-slate-300 hover:border-white/25 hover:text-white'
                          }`}
                        >
                          {preset.shortLabel}
                        </button>
                      );
                    })}
                  </div>

                  {/* Action row: Draw Custom Edge Box, AI Detect Now, No Facecam */}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setIsDrawingFacecam((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                        isDrawingFacecam || facecamPosition === 'custom'
                          ? 'border-[#FF3E9D]/80 bg-[#FF3E9D]/15 text-[#FF3E9D]'
                          : 'border-white/10 bg-[#12141A] text-slate-300 hover:border-white/25 hover:text-white'
                      }`}
                    >
                      <Crop className="h-3 w-3" />
                      {isDrawingFacecam ? 'Done Drawing' : 'Draw Edge Box'}
                    </button>

                    <button
                      type="button"
                      disabled={detectingFacecam}
                      onClick={() => void handleAutoDetectLiveFacecam()}
                      className="inline-flex items-center gap-1 rounded-md border border-[#B8FF3B]/40 bg-[#B8FF3B]/10 px-2 py-1 text-[10px] font-medium text-[#B8FF3B] hover:bg-[#B8FF3B]/20 disabled:opacity-50"
                    >
                      {detectingFacecam ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      {detectingFacecam ? 'Scanning...' : 'AI Detect Now'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setFacecamPosition('none');
                        setIsDrawingFacecam(false);
                        setFacecamDetectHint(null);
                      }}
                      className={`ml-auto rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                        facecamPosition === 'none'
                          ? 'border-white/40 bg-white/15 text-white'
                          : 'border-white/10 bg-[#12141A] text-slate-400 hover:text-white'
                      }`}
                    >
                      No Cam
                    </button>
                  </div>

                  {facecamDetectHint && (
                    <p className="mt-1 text-[10px] text-[#B8FF3B]/90 leading-snug">
                      {facecamDetectHint}
                    </p>
                  )}

                  {/* Interactive 16:9 mini edge-box pad when drawing before capture starts */}
                  {isDrawingFacecam && (!isMonitoring || captureSource !== 'tab-capture') && (
                    <div className="mt-2 rounded-lg border border-[#FF3E9D]/40 bg-[#090A0D] p-2">
                      <p className="text-[10px] text-slate-400 mb-1.5">
                        Drag anywhere along the edges of this 16:9 screen guide to set your exact facecam box (or drag directly on the Live Feed once capture starts):
                      </p>
                      {(() => {
                        const activeBox = getFacecamCropBox(
                          facecamPosition === 'none' ? 'custom' : facecamPosition,
                          customFacecamBox || undefined
                        );
                        return (
                          <div
                            ref={miniPadRef}
                            onPointerDown={(e) => {
                              e.currentTarget.setPointerCapture(e.pointerId);
                              setFacecamDragStart(getNormalizedBoxPoint(e, miniPadRef.current));
                            }}
                            onPointerMove={(e) => {
                              if (!facecamDragStart) return;
                              commitDrawnFacecamBox(
                                facecamDragStart,
                                getNormalizedBoxPoint(e, miniPadRef.current)
                              );
                            }}
                            onPointerUp={(e) => {
                              if (facecamDragStart) {
                                commitDrawnFacecamBox(
                                  facecamDragStart,
                                  getNormalizedBoxPoint(e, miniPadRef.current)
                                );
                                setFacecamDragStart(null);
                              }
                            }}
                            className="relative aspect-video w-full rounded border border-white/15 bg-[#12141A] select-none cursor-crosshair overflow-hidden"
                          >
                            {streamMeta?.thumbnailUrl && (
                              <img
                                src={streamMeta.thumbnailUrl}
                                alt="Stream frame guide"
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover opacity-50 pointer-events-none"
                              />
                            )}
                            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-25">
                              {Array.from({ length: 9 }).map((_, idx) => (
                                <div key={idx} className="border border-white/20" />
                              ))}
                            </div>
                            {activeBox && (
                              <div
                                style={{
                                  left: `${activeBox.x * 100}%`,
                                  top: `${activeBox.y * 100}%`,
                                  width: `${activeBox.w * 100}%`,
                                  height: `${activeBox.h * 100}%`,
                                }}
                                className="pointer-events-none absolute rounded border-2 border-[#FF3E9D] bg-[#FF3E9D]/25 flex items-center justify-center"
                              >
                                <span className="rounded bg-black/80 px-1 py-0.5 text-[9px] font-bold text-[#FF3E9D]">
                                  FACECAM
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>

                {/* Optional custom Facecam Photo for Thumbnails (defaults to live video facecam crop) */}
                <div className="flex items-center justify-between gap-2 rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    {customFacecamPhotoUrl ? (
                      <img
                        src={customFacecamPhotoUrl}
                        alt="Custom facecam thumbnail"
                        className="h-7 w-7 rounded object-cover border border-[#FF3E9D]/70 shrink-0"
                      />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5 text-[#FF3E9D] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <span className="block text-[10px] font-semibold text-white truncate">
                        Thumbnail Facecam Photo
                      </span>
                      <span className="block text-[10px] text-slate-400 truncate">
                        {customFacecamPhotoUrl
                          ? 'Custom facecam photo active'
                          : 'Auto-cropped from video facecam'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      ref={facecamPhotoInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          if (typeof reader.result === 'string') {
                            setCustomFacecamPhotoUrl(reader.result);
                          }
                        };
                        reader.readAsDataURL(file);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => facecamPhotoInputRef.current?.click()}
                      className="rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-white/10 transition-colors"
                    >
                      {customFacecamPhotoUrl ? 'Change' : 'Upload Photo'}
                    </button>
                    {customFacecamPhotoUrl && (
                      <button
                        type="button"
                        onClick={() => setCustomFacecamPhotoUrl(null)}
                        className="rounded border border-white/10 px-1.5 py-1 text-[10px] text-slate-400 hover:text-white transition-colors"
                        title="Switch back to auto-cropped video facecam"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="live-caption-style"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Caption Style
                </label>
                <select
                  id="live-caption-style"
                  value={captionTheme.styleId}
                  onChange={(e) => {
                    const nextId = e.target.value as CaptionStyleId;
                    const preset = CAPTION_STYLE_PRESETS.find((p) => p.id === nextId);
                    onUpdateCaptionTheme({
                      ...captionTheme,
                      styleId: nextId,
                      accentColor: preset?.defaultAccent || captionTheme.accentColor,
                    });
                  }}
                  className="w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-[11px] text-white focus:border-[#B8FF3B] focus:outline-none"
                >
                  {CAPTION_STYLE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="live-caption-lang"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Caption Language
                </label>
                <select
                  id="live-caption-lang"
                  value={captionTheme.language || 'auto'}
                  onChange={(e) =>
                    onUpdateCaptionTheme({
                      ...captionTheme,
                      language: e.target.value as CaptionLanguage,
                    })
                  }
                  className="w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-[11px] text-white focus:border-[#B8FF3B] focus:outline-none"
                >
                  {CAPTION_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="live-keywords"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Highlight Keywords (optional)
            </label>
            <input
              id="live-keywords"
              type="text"
              value={topicKeywords}
              onChange={(e) => setTopicKeywords(e.target.value)}
              placeholder="e.g. launch, clutch, announcement, Q&A"
              className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
            />
          </div>

          <div className="space-y-2.5 pt-2 border-t border-white/10">
            <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
              <span>Auto-Render Burned Captions</span>
              <input
                type="checkbox"
                checked={autoCaption}
                onChange={(e) => setAutoCaption(e.target.checked)}
                className="accent-[#B8FF3B] h-4 w-4"
              />
            </label>

            <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer gap-2">
              <span>
                Viral Highlight Edits
                <span className="block text-[10px] text-slate-500">
                  Hook banner, 1.14x peak zoom, retention bar & audio boost
                </span>
              </span>
              <input
                type="checkbox"
                checked={viralEditsEnabled}
                onChange={(e) => setViralEditsEnabled(e.target.checked)}
                className="accent-[#B8FF3B] h-4 w-4 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer gap-2">
              <span>
                Auto-Generate &amp; Upload AI Thumbnail
                <span className="block text-[10px] text-slate-500">
                  Adds streamer Facecam photo + viral headline to every Short thumbnail
                </span>
              </span>
              <input
                type="checkbox"
                checked={autoThumbnail}
                onChange={(e) => setAutoThumbnail(e.target.checked)}
                className="accent-[#B8FF3B] h-4 w-4 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer gap-2">
              <span>
                Auto-Stop When Stream / Video Ends
                <span className="block text-[10px] text-slate-500">
                  Stops recording automatically on playback end, silence/freeze, or stream offline
                </span>
              </span>
              <input
                type="checkbox"
                checked={autoStopOnEnd}
                onChange={(e) => setAutoStopOnEnd(e.target.checked)}
                className="accent-[#B8FF3B] h-4 w-4 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
              <span>Auto-Upload Clips to Linked YouTube</span>
              <input
                type="checkbox"
                checked={autoUploadYouTube}
                onChange={(e) => handleToggleAutoUploadYouTube(e.target.checked)}
                className="accent-[#B8FF3B] h-4 w-4"
              />
            </label>

            {/* Number of Shorts to Upload List Selector (1, 2, 3, 5, 10, 15, All) */}
            <div className="rounded-lg border border-white/10 bg-[#090A0D] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
                  <ListOrdered className="h-3.5 w-3.5 text-[#B8FF3B]" />
                  Shorts to Upload Count
                </span>
                <span className="font-mono-tabular text-[11px] text-[#B8FF3B]">
                  {liveClips.filter((c) => c.status === 'uploaded').length}
                  {maxShortsToUpload !== null ? ` / ${maxShortsToUpload}` : ' / ∞'} uploaded
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {([1, 2, 3, 5, 10, 15, null] as Array<number | null>).map((preset) => {
                  const active = maxShortsToUpload === preset;
                  return (
                    <button
                      key={preset === null ? 'all' : preset}
                      type="button"
                      onClick={() => setMaxShortsToUpload(preset)}
                      className={`rounded-md px-2 py-1 font-mono-tabular text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-[#B8FF3B] text-[#090A0D] font-semibold'
                          : 'border border-white/10 bg-[#12141A] text-slate-300 hover:border-white/25 hover:text-white'
                      }`}
                    >
                      {preset === null ? 'All' : preset}
                    </button>
                  );
                })}
                <input
                  type="number"
                  min={1}
                  max={99}
                  aria-label="Custom number of Shorts to upload"
                  placeholder="Custom"
                  value={maxShortsToUpload ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (!raw) {
                      setMaxShortsToUpload(null);
                      return;
                    }
                    const parsed = parseInt(raw, 10);
                    if (Number.isFinite(parsed) && parsed >= 1) {
                      setMaxShortsToUpload(Math.min(99, parsed));
                    }
                  }}
                  className="w-16 rounded-md border border-white/10 bg-[#12141A] px-2 py-1 font-mono-tabular text-[11px] text-white placeholder-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                />
              </div>

              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400 cursor-pointer pt-0.5">
                <span>Stop recording once upload limit is reached</span>
                <input
                  type="checkbox"
                  checked={stopRecordingAtUploadLimit}
                  disabled={maxShortsToUpload === null}
                  onChange={(e) => setStopRecordingAtUploadLimit(e.target.checked)}
                  className="accent-[#B8FF3B] h-3.5 w-3.5 shrink-0 disabled:opacity-40"
                />
              </label>
            </div>

            <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer gap-2">
              <span>
                Auto-Create Live Clip on Twitch
                <span className="block text-[10px] text-slate-500">
                  Clips the active live Twitch stream (Twitch API has no file upload)
                </span>
              </span>
              <input
                type="checkbox"
                checked={autoUploadTwitch}
                onChange={(e) => {
                  if (e.target.checked && !twitchChannel) {
                    setChannelError('Connect your Twitch channel first.');
                    return;
                  }
                  setAutoUploadTwitch(e.target.checked);
                }}
                className="accent-[#B8FF3B] h-4 w-4 shrink-0"
              />
            </label>
          </div>

          {!isMonitoring ? (
            <button
              type="button"
              onClick={handleStartMonitoring}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#B8FF3B] px-4 py-2.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] transition-colors"
            >
              <Radio className="h-4 w-4" />
              Start Auto-Recording & Clipping
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStopMonitoring}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-red-500 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-600 transition-colors"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Auto-Recording
            </button>
          )}
        </div>

        {/* Right: Capture Video Feed & Real-Time Pipeline Events */}
        <div className="space-y-5">
          <div className="overflow-hidden rounded-xl border border-white/10 bg-[#12141A]">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <div className="flex items-center gap-2.5 text-xs font-medium text-white">
                <span
                  className={`h-2 w-2 rounded-full ${
                    isMonitoring ? 'bg-red-500 animate-pulse' : 'bg-slate-600'
                  }`}
                />
                <span>
                  {isMonitoring
                    ? `Auto-Recording Active · ${chunkDurationSec}s Rolling Windows`
                    : 'Live & Video Capture Feed'}
                </span>
                {isMonitoring && endCountdownSec !== null && (
                  <span className="rounded bg-amber-500/20 border border-amber-400/40 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                    Playback ended? Auto-stopping in {endCountdownSec}s
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {isMonitoring && captureSource === 'tab-capture' && facecamPosition !== 'none' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsDrawingFacecam((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                        isDrawingFacecam
                          ? 'border-[#FF3E9D] bg-[#FF3E9D]/20 text-[#FF3E9D]'
                          : 'border-white/15 bg-[#090A0D] text-slate-300 hover:text-white'
                      }`}
                    >
                      <Crop className="h-3 w-3" />
                      {isDrawingFacecam ? 'Finish Facecam Box' : 'Draw Facecam Box'}
                    </button>
                    <button
                      type="button"
                      disabled={detectingFacecam}
                      onClick={() => void handleAutoDetectLiveFacecam()}
                      className="inline-flex items-center gap-1 rounded-md border border-[#B8FF3B]/40 bg-[#B8FF3B]/10 px-2 py-1 text-[11px] font-medium text-[#B8FF3B] hover:bg-[#B8FF3B]/20 disabled:opacity-50"
                    >
                      {detectingFacecam ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      AI Detect Cam
                    </button>
                  </>
                )}
                <span className="font-mono-tabular text-xs text-slate-400">
                  {aspectRatio} · {reframeMode}
                </span>
              </div>
            </div>

            <div
              ref={previewOverlayRef}
              onPointerDown={(e) => {
                if (!isDrawingFacecam || !isMonitoring || captureSource !== 'tab-capture') return;
                e.currentTarget.setPointerCapture(e.pointerId);
                setFacecamDragStart(getNormalizedBoxPoint(e, previewOverlayRef.current));
              }}
              onPointerMove={(e) => {
                if (!isDrawingFacecam || !facecamDragStart) return;
                commitDrawnFacecamBox(
                  facecamDragStart,
                  getNormalizedBoxPoint(e, previewOverlayRef.current)
                );
              }}
              onPointerUp={(e) => {
                if (isDrawingFacecam && facecamDragStart) {
                  commitDrawnFacecamBox(
                    facecamDragStart,
                    getNormalizedBoxPoint(e, previewOverlayRef.current)
                  );
                  setFacecamDragStart(null);
                }
              }}
              className={`relative aspect-video w-full bg-[#090A0D] flex items-center justify-center overflow-hidden ${
                isDrawingFacecam && isMonitoring && captureSource === 'tab-capture'
                  ? 'cursor-crosshair select-none'
                  : ''
              }`}
            >
              <video
                ref={previewVideoRef}
                muted
                playsInline
                className={`h-full w-full object-contain pointer-events-none ${
                  isMonitoring && captureSource === 'tab-capture' ? 'block' : 'hidden'
                }`}
              />
              {/* Live Facecam Crop Overlay so user sees exact webcam crop on any screen edge */}
              {isMonitoring &&
                captureSource === 'tab-capture' &&
                (reframeMode === 'face-gameplay' || autoThumbnail) &&
                facecamPosition !== 'none' &&
                (() => {
                  const box = getFacecamCropBox(facecamPosition, customFacecamBox || undefined);
                  if (!box) return null;
                  return (
                    <div
                      style={{
                        left: `${box.x * 100}%`,
                        top: `${box.y * 100}%`,
                        width: `${box.w * 100}%`,
                        height: `${box.h * 100}%`,
                      }}
                      className={`pointer-events-none absolute rounded-md border-2 transition-all ${
                        isDrawingFacecam
                          ? 'border-[#FF3E9D] bg-[#FF3E9D]/20'
                          : 'border-[#FF3E9D]/80 border-dashed bg-[#FF3E9D]/5'
                      }`}
                    >
                      <span className="absolute -top-5 left-0 rounded bg-[#FF3E9D] px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white whitespace-nowrap shadow">
                        {facecamPosition === 'custom'
                          ? 'Custom Facecam'
                          : facecamPosition === 'auto'
                          ? customFacecamBox
                            ? 'AI Locked Facecam'
                            : 'Auto AI Facecam'
                          : `Facecam (${facecamPosition})`}
                      </span>
                    </div>
                  );
                })()}
              {isDrawingFacecam && isMonitoring && captureSource === 'tab-capture' && (
                <div className="pointer-events-none absolute bottom-2.5 left-1/2 -translate-x-1/2 rounded-full bg-black/85 border border-[#FF3E9D]/60 px-3 py-1 text-[11px] font-medium text-[#FF3E9D] shadow">
                  Click &amp; drag directly over the streamer&apos;s facecam anywhere on screen
                </div>
              )}
              {(!isMonitoring || captureSource !== 'tab-capture') && (
                <div className="flex flex-col items-center justify-center p-6 text-center">
                  {streamMeta?.thumbnailUrl ? (
                    <img
                      src={streamMeta.thumbnailUrl}
                      alt={streamMeta.title}
                      referrerPolicy="no-referrer"
                      className="max-h-56 rounded-lg border border-white/10 mb-3 object-cover"
                    />
                  ) : (
                    <Radio className="h-8 w-8 text-slate-500 mb-3" />
                  )}
                  <p className="text-sm font-medium text-white">
                    {isMonitoring
                      ? 'Server HLS stream recording in progress'
                      : 'Ready to monitor live YouTube or Twitch broadcast'}
                  </p>
                  <p className="text-xs text-slate-400 mt-1 max-w-md">
                    Click Start Live Recording & Auto-Clipping to capture rolling segments, transcribe speech live, burn captions, and publish highlights automatically.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Pipeline Activity Feed */}
          <div className="rounded-xl border border-white/10 bg-[#12141A] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-white">
                Pipeline Activity
              </h2>
              <span className="font-mono-tabular text-xs text-slate-400">
                {events.length} events
              </span>
            </div>

            {events.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                Live transcription, clip detection, caption rendering, and upload events appear here in real time.
              </p>
            ) : (
              <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                {events.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-mono-tabular text-slate-500 mr-2">
                        {ev.timestamp}
                      </span>
                      <span
                        className={
                          ev.stage === 'error'
                            ? 'text-red-300'
                            : ev.stage === 'upload'
                            ? 'text-[#B8FF3B]'
                            : 'text-slate-200'
                        }
                      >
                        {ev.message}
                      </span>
                    </div>
                    {ev.uploadUrl && (
                      <a
                        href={ev.uploadUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[#B8FF3B] hover:underline shrink-0"
                      >
                        Open
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {ev.retryChunkIndex !== undefined &&
                      failedChunksRef.current.has(ev.retryChunkIndex) && (
                        <button
                          type="button"
                          onClick={() => handleRetryFailedChunk(ev.retryChunkIndex!)}
                          className="shrink-0 rounded border border-[#B8FF3B]/40 bg-[#B8FF3B]/10 px-2 py-0.5 text-[11px] font-medium text-[#B8FF3B] hover:bg-[#B8FF3B]/20"
                        >
                          Retry
                        </button>
                      )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Row 3: Live-Generated & Auto-Uploaded Clips */}
      <section>
        {(() => {
          const uploadedCount = liveClips.filter((c) => c.status === 'uploaded').length;
          const pendingList = [...liveClips]
            .reverse()
            .filter((c) => (c.status === 'ready' || c.status === 'upload-error') && !c.uploadUrl);
          const remainingLimitSlots =
            maxShortsToUpload !== null ? Math.max(0, maxShortsToUpload - uploadedCount) : null;
          const nextBatchCount =
            remainingLimitSlots === null
              ? pendingList.length
              : remainingLimitSlots > 0
              ? Math.min(remainingLimitSlots, pendingList.length)
              : pendingList.length;

          return (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-white">
                    Live-Clipped Highlights ({liveClips.length})
                  </h2>
                  <p className="text-xs text-slate-400">
                    Numbered Shorts upload list (#1, #2, #3...) — rendered with animated captions and ready for YouTube or Twitch.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {uploadingQueue ? (
                    <div className="inline-flex items-center gap-2 rounded-lg border border-[#B8FF3B]/40 bg-[#B8FF3B]/10 px-3 py-1.5 text-xs text-[#B8FF3B]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{queueUploadProgress || 'Uploading Shorts queue...'}</span>
                      <button
                        type="button"
                        onClick={() => {
                          stopQueueUploadRef.current = true;
                        }}
                        className="ml-1 rounded bg-red-500/20 px-2 py-0.5 text-[11px] font-semibold text-red-200 hover:bg-red-500/35"
                      >
                        Stop
                      </button>
                    </div>
                  ) : (
                    pendingList.length > 0 && (
                      <button
                        type="button"
                        disabled={retryingAllFailed || ytConnecting}
                        onClick={() => void handleUploadShortsQueue()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#B8FF3B] px-3.5 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-50"
                      >
                        <UploadCloud className="h-3.5 w-3.5" />
                        Upload Next {nextBatchCount} {nextBatchCount === 1 ? 'Short' : 'Shorts'} to YouTube
                      </button>
                    )
                  )}
                  {liveClips.some((c) => c.status === 'upload-error' && !c.uploadUrl) && !uploadingQueue && (
                    <button
                      type="button"
                      disabled={retryingAllFailed || ytConnecting}
                      onClick={() => void handleRetryAllFailedUploads()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#B8FF3B]/40 bg-[#12141A] px-3.5 py-2 text-xs font-semibold text-[#B8FF3B] hover:bg-[#B8FF3B]/10 disabled:opacity-50"
                    >
                      {retryingAllFailed ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Retry Failed ({liveClips.filter((c) => c.status === 'upload-error' && !c.uploadUrl).length})
                    </button>
                  )}
                </div>
              </div>

              {/* Numbered Shorts to Upload Queue Strip (#1, #2, #3 ... #10, #15) */}
              {liveClips.length > 0 && (
                <div className="mb-5 rounded-xl border border-white/10 bg-[#12141A] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ListOrdered className="h-4 w-4 text-[#B8FF3B]" />
                      <span className="text-xs font-semibold text-white">
                        Shorts Upload List
                      </span>
                      <span className="font-mono-tabular text-[11px] text-slate-400">
                        Uploaded {uploadedCount}
                        {maxShortsToUpload !== null ? ` / ${maxShortsToUpload}` : ''} · Queued {pendingList.length} · Total {liveClips.length}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 text-[11px]">
                      <span className="text-slate-500 mr-1">Target:</span>
                      {([1, 2, 3, 5, 10, 15, null] as Array<number | null>).map((preset) => (
                        <button
                          key={preset === null ? 'queue-all' : `queue-${preset}`}
                          type="button"
                          onClick={() => setMaxShortsToUpload(preset)}
                          className={`rounded px-1.5 py-0.5 font-mono-tabular transition-colors ${
                            maxShortsToUpload === preset
                              ? 'bg-[#B8FF3B] text-[#090A0D] font-semibold'
                              : 'border border-white/10 bg-[#090A0D] text-slate-400 hover:text-white'
                          }`}
                        >
                          {preset === null ? 'All' : preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-2">
                    {[...liveClips].reverse().map((clipItem, chronoIdx) => {
                      const shortNum = chronoIdx + 1;
                      const withinLimit = maxShortsToUpload === null || shortNum <= maxShortsToUpload;
                      const isUploaded = clipItem.status === 'uploaded';
                      const isUploading = clipItem.status === 'uploading';
                      const isError = clipItem.status === 'upload-error';
                      return (
                        <button
                          key={`queue-row-${clipItem.id}`}
                          type="button"
                          onClick={() => {
                            document
                              .getElementById(`live-short-card-${shortNum}`)
                              ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          }}
                          className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                            isUploaded
                              ? 'border-[#16A34A]/40 bg-[#16A34A]/10 hover:border-[#4ADE80]/60'
                              : isUploading
                              ? 'border-[#B8FF3B]/50 bg-[#B8FF3B]/10'
                              : isError
                              ? 'border-red-500/40 bg-red-500/10 hover:border-red-400/60'
                              : withinLimit
                              ? 'border-white/15 bg-[#090A0D] hover:border-[#B8FF3B]/50'
                              : 'border-white/10 bg-[#090A0D]/60 opacity-70 hover:opacity-100'
                          }`}
                        >
                          <span
                            className={`flex h-6 w-7 shrink-0 items-center justify-center rounded font-mono-tabular text-xs font-bold ${
                              isUploaded
                                ? 'bg-[#16A34A] text-white'
                                : isUploading
                                ? 'bg-[#B8FF3B] text-[#090A0D]'
                                : isError
                                ? 'bg-red-500/30 text-red-200'
                                : withinLimit
                                ? 'bg-white/10 text-[#B8FF3B]'
                                : 'bg-white/5 text-slate-400'
                            }`}
                          >
                            #{shortNum}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[11px] font-medium text-white">
                              {clipItem.clip.title}
                            </p>
                            <p className="text-[10px] text-slate-400">
                              {isUploaded
                                ? 'Uploaded to YT'
                                : isUploading
                                ? 'Uploading...'
                                : isError
                                ? 'Upload failed'
                                : clipItem.status === 'captioning'
                                ? 'Rendering...'
                                : withinLimit
                                ? 'Queued to upload'
                                : 'Saved (above limit)'}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          );
        })()}

        {liveClips.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-[#12141A] py-14 text-center text-xs text-slate-500">
            No live clips captured yet in this session. Start the live monitor above to begin auto-clipping.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {liveClips.map((item, idx) => {
              const shortNumber = liveClips.length - idx;
              const withinTarget = maxShortsToUpload === null || shortNumber <= maxShortsToUpload;
              return (
              <div
                key={item.id}
                id={`live-short-card-${shortNumber}`}
                className="flex flex-col rounded-xl border border-white/10 bg-[#12141A] overflow-hidden"
              >
                <div className="relative aspect-video w-full bg-black">
                  <video
                    src={item.captionedBlobUrl || item.rawVideoBlobUrl}
                    controls
                    preload="metadata"
                    playsInline
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget;
                      if (!Number.isFinite(v.duration) || v.duration <= 0) {
                        const onUpdate = () => {
                          v.removeEventListener('timeupdate', onUpdate);
                          v.currentTime = 0.05;
                        };
                        v.addEventListener('timeupdate', onUpdate);
                        v.currentTime = 1e10;
                      } else if (v.currentTime === 0) {
                        v.currentTime = 0.05;
                      }
                    }}
                    className="h-full w-full object-contain"
                  />
                  <div
                    className={`pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono-tabular text-xs font-bold shadow ${
                      item.status === 'uploaded'
                        ? 'bg-[#16A34A] text-white'
                        : withinTarget
                        ? 'bg-[#090A0D]/90 border border-[#B8FF3B]/50 text-[#B8FF3B]'
                        : 'bg-[#090A0D]/85 border border-white/15 text-slate-300'
                    }`}
                  >
                    #{shortNumber}
                  </div>
                  {item.status === 'captioning' && (
                    <div className="pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1.5 rounded-md bg-black/75 px-2.5 py-1 text-[11px] font-medium text-[#B8FF3B]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Burning captions...
                    </div>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between p-4 space-y-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-white line-clamp-2 mb-1">
                      <span className="mr-1.5 font-mono-tabular text-xs text-[#B8FF3B]">
                        #{shortNumber}
                      </span>
                      {item.clip.title}
                    </h3>
                    <div className="flex items-center gap-2 font-mono-tabular text-xs text-slate-400">
                      <span className="text-[#16A34A] font-semibold">
                        {item.clip.virality.overall}/100
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Window #{item.chunkIndex}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {item.status === 'captioning' && 'Rendering captions...'}
                        {item.status === 'uploading' && 'Uploading...'}
                        {item.status === 'uploaded' && 'Published'}
                        {item.status === 'ready' && (withinTarget ? 'Queued' : 'Saved locally')}
                        {item.status === 'skipped' && 'Below Threshold'}
                        {item.status === 'upload-error' && 'Upload Error'}
                      </span>
                    </div>
                    {(() => {
                      const previewTags = mergeVideoHashtags({
                        gameName:
                          gameName.trim() ||
                          streamMeta?.gameName ||
                          item.clip.detectedGame ||
                          '',
                        streamerName:
                          streamerName.trim() ||
                          streamMeta?.streamerName ||
                          item.clip.detectedStreamer ||
                          inferStreamerFromInput(streamInput),
                        aiHashtags: item.clip.social.hashtags,
                        sourceTitle: streamMeta?.title || streamInput || '',
                        clipTitle: item.clip.title,
                      }).hashtags;
                      return previewTags.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-[#B8FF3B]/85">
                          {previewTags.slice(0, 6).map((tag) => (
                            <span key={tag}>#{tag}</span>
                          ))}
                        </div>
                      ) : null;
                    })()}
                    {item.clip.viralEdit?.peakMoment?.label && (
                      <div className="mt-1.5 text-[11px] text-amber-300/90">
                        Peak Highlight: <span className="font-semibold">{item.clip.viralEdit.peakMoment.label}</span>
                      </div>
                    )}
                    {item.thumbnailDataUrl && (
                      <div className="mt-2.5 flex items-center gap-2.5 rounded-lg border border-white/10 bg-[#090A0D] p-1.5">
                        <img
                          src={item.thumbnailDataUrl}
                          alt={`AI thumbnail for ${item.clip.title}`}
                          className="h-11 w-20 rounded object-cover border border-white/10 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <span className="block text-[11px] font-medium text-slate-200 truncate">
                            {item.thumbnailUploaded
                              ? 'Thumbnail Uploaded to YT'
                              : 'AI Shorts Thumbnail Ready'}
                          </span>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
                            <button
                              type="button"
                              disabled={regeneratingThumbId === item.id}
                              onClick={() => void handleRegenerateLiveThumbnail(item)}
                              className="inline-flex items-center gap-1 text-[11px] text-[#B8FF3B] hover:underline disabled:opacity-50"
                            >
                              {regeneratingThumbId === item.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3 w-3" />
                              )}
                              New Variant
                            </button>
                            {item.uploadVideoId && !item.thumbnailUploaded && (
                              <button
                                type="button"
                                disabled={uploadingThumbId === item.id}
                                onClick={() => void handleUploadLiveThumbnailOnly(item)}
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:underline disabled:opacity-50"
                              >
                                {uploadingThumbId === item.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <UploadCloud className="h-3 w-3" />
                                )}
                                Upload to YT
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                    {item.thumbnailError && !item.thumbnailUploaded && (
                      <p className="mt-1 text-[11px] text-amber-300/90 leading-snug">
                        {item.thumbnailError}
                      </p>
                    )}
                    {!item.thumbnailDataUrl && item.status !== 'captioning' && (
                      <button
                        type="button"
                        disabled={regeneratingThumbId === item.id}
                        onClick={() => void handleRegenerateLiveThumbnail(item)}
                        className="mt-2 inline-flex items-center gap-1 text-[11px] text-[#B8FF3B] hover:underline disabled:opacity-50"
                      >
                        {regeneratingThumbId === item.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <ImageIcon className="h-3 w-3" />
                        )}
                        Generate AI Thumbnail
                      </button>
                    )}
                    {item.clip.social.pinnedComment && (
                      <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-white/10 bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-slate-300">
                        <span className="truncate">
                          <span className="text-slate-500">Pin:</span> {item.clip.social.pinnedComment}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await navigator.clipboard.writeText(item.clip.social.pinnedComment || '');
                            setCopiedCommentId(item.id);
                            setTimeout(() => setCopiedCommentId(null), 1500);
                          }}
                          className="shrink-0 text-[#B8FF3B] hover:underline inline-flex items-center gap-1"
                        >
                          {copiedCommentId === item.id ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    )}
                    {item.errorMessage && (
                      <p className="mt-1.5 text-xs text-red-300">{item.errorMessage}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
                    <button
                      type="button"
                      onClick={() => handleOpenInEditor(item)}
                      className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-[#090A0D] px-2.5 py-1.5 text-xs text-slate-200 hover:text-white"
                    >
                      <Scissors className="h-3 w-3" />
                      Edit
                    </button>

                    {(() => {
                      const isMp4 = (item.captionedMimeType || '').includes('mp4');
                      return (
                        <a
                          href={item.captionedBlobUrl || item.rawVideoBlobUrl}
                          download={`${item.clip.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${isMp4 ? 'mp4' : 'webm'}`}
                          className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-[#090A0D] px-2.5 py-1.5 text-xs text-slate-200 hover:text-white"
                        >
                          <Download className="h-3 w-3" />
                          {isMp4 ? '.MP4' : '.WebM'}
                        </a>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={() => {
                        const b = new Blob([item.srtContent], { type: 'text/plain;charset=utf-8' });
                        const u = URL.createObjectURL(b);
                        const a = document.createElement('a');
                        a.href = u;
                        a.download = `${item.clip.id}.srt`;
                        a.click();
                        URL.revokeObjectURL(u);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-[#090A0D] px-2.5 py-1.5 text-xs text-slate-200 hover:text-white"
                    >
                      <Subtitles className="h-3 w-3" />
                      .SRT
                    </button>

                    {item.uploadUrl ? (
                      <a
                        href={item.uploadUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="ml-auto inline-flex items-center gap-1 rounded-md bg-[#16A34A]/20 px-2.5 py-1.5 text-xs font-medium text-[#4ADE80] hover:bg-[#16A34A]/30"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        View Live
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled={item.status === 'uploading' || item.status === 'captioning'}
                        onClick={() => handleRequestManualYouTubeUpload(item)}
                        className="ml-auto inline-flex items-center gap-1 rounded-md bg-[#B8FF3B] px-2.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-50"
                      >
                        {item.status === 'uploading' ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <UploadCloud className="h-3 w-3" />
                        )}
                        Upload YT
                      </button>
                    )}
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Explicit Confirmation Dialog (Workspace API Safety Rule) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-xl border border-white/15 bg-[#12141A] p-6">
            <h3 className="font-display text-lg font-semibold text-white mb-2">
              {confirmAction.title}
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed mb-6">
              {confirmAction.description}
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="rounded-lg border border-white/15 bg-[#090A0D] px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmAction.onConfirm()}
                className="rounded-lg bg-[#B8FF3B] px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63]"
              >
                {confirmAction.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
