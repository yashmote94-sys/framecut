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
} from 'lucide-react';
import type {
  AspectRatio,
  CaptionThemeConfig,
  ClipCandidate,
  ExportedClipItem,
  LinkedTwitchChannel,
  LinkedYouTubeChannel,
  LiveClipResult,
  LiveFeedEvent,
  ReframeMode,
  StreamPlatform,
  StudioProject,
} from '../types/studio';
import { prepareMediaForTranscription } from '../utils/audioExtractor';
import { renderAndExportClip } from '../utils/videoExporter';
import { parseApiResponse } from '../utils/safeFetch';
import { formatDurationCompact, generateSrt } from '../utils/timecode';
import {
  fetchOwnActiveYouTubeBroadcast,
  fetchYouTubeChannelDirect,
  getYouTubeAccessToken,
  initYouTubeAuth,
  signInWithYouTube,
  signOutYouTube,
  uploadVideoToYouTubeDirect,
} from '../utils/youtubeAuth';

interface LiveMonitorViewProps {
  captionTheme: CaptionThemeConfig;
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
  onClipExported,
  onOpenClipInEditor,
  onMonitoringStateChange,
}) => {
  // Linked channels state
  const [ytChannel, setYtChannel] = useState<LinkedYouTubeChannel | null>(null);
  const [ytConnecting, setYtConnecting] = useState(false);
  const [ytError, setYtError] = useState<{ message: string; helpUrl?: string } | null>(null);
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
  const [reframeMode, setReframeMode] = useState<ReframeMode>('fill');
  const [topicKeywords, setTopicKeywords] = useState('');
  const [autoCaption, setAutoCaption] = useState(true);
  const [autoUploadYouTube, setAutoUploadYouTube] = useState(false);
  const [autoUploadTwitch, setAutoUploadTwitch] = useState(false);
  const [youtubePrivacy, setYoutubePrivacy] = useState<'private' | 'unlisted' | 'public'>('private');

  // Stream live status check
  const [checkingLive, setCheckingLive] = useState(false);
  const [streamMeta, setStreamMeta] = useState<{
    isLive: boolean;
    title: string;
    watchUrl: string;
    thumbnailUrl?: string;
    viewerCount?: number;
    broadcasterId?: string;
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
  const chunkCounterRef = useRef(0);
  const autoUploadYtRef = useRef(autoUploadYouTube);
  const autoUploadTwRef = useRef(autoUploadTwitch);
  const ytPrivacyRef = useRef(youtubePrivacy);
  const twitchChannelRef = useRef(twitchChannel);
  const platformRef = useRef(platform);
  const streamInputRef = useRef(streamInput);
  const streamMetaRef = useRef(streamMeta);

  useEffect(() => {
    autoUploadYtRef.current = autoUploadYouTube;
    autoUploadTwRef.current = autoUploadTwitch;
    ytPrivacyRef.current = youtubePrivacy;
    twitchChannelRef.current = twitchChannel;
    platformRef.current = platform;
    streamInputRef.current = streamInput;
    streamMetaRef.current = streamMeta;
  }, [autoUploadYouTube, autoUploadTwitch, youtubePrivacy, twitchChannel, platform, streamInput, streamMeta]);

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
        setAutoUploadYouTube(false);
      }
    );
    void fetchLinkedTwitchChannel();

    const handlePopupMessage = (event: MessageEvent) => {
      if (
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
      window.removeEventListener('message', handlePopupMessage);
    };
  }, []);

  // WebSocket live monitor channel
  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/live-monitor`);

    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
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

    return () => ws.close();
  }, []);

  // Stop active capture on unmount
  useEffect(() => {
    return () => {
      stopFlagRef.current = true;
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const handleConnectYouTube = async () => {
    setChannelError(null);
    setYtError(null);
    setYtConnecting(true);
    try {
      const { user, accessToken } = await signInWithYouTube();
      await fetchLinkedYouTubeChannel(accessToken, user.email || undefined);
      pushEvent('monitor', 'YouTube channel connected.');
    } catch (err: any) {
      const message = err?.message || 'Google sign-in failed.';
      setYtError({ message, helpUrl: err?.helpUrl });
      setChannelError(message);
      pushEvent('error', `YouTube link failed: ${message}`);
    } finally {
      setYtConnecting(false);
    }
  };

  const handleDisconnectYouTube = async () => {
    await signOutYouTube();
    setYtChannel(null);
    setYtError(null);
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
            setStreamMeta(ownLive);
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
        if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'YouTube live check failed.');
        setStreamMeta(parsed.data);
        pushEvent(
          'monitor',
          parsed.data.isLive
            ? `YouTube Live active: ${parsed.data.title}`
            : `Checked ${parsed.data.title} (currently offline)`
        );
      } else if (platform === 'twitch') {
        const res = await fetch('/api/channels/twitch/live-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: streamInput.trim() }),
        });
        const parsed = await parseApiResponse(res);
        if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Twitch live check failed.');
        setStreamMeta(parsed.data);
        pushEvent(
          'monitor',
          parsed.data.isLive
            ? `Twitch Live active: ${parsed.data.title}`
            : `Checked ${parsed.data.login} (currently offline)`
        );
      }
    } catch (err: any) {
      setChannelError(err?.message || 'Failed to check stream status.');
    } finally {
      setCheckingLive(false);
    }
  };

  // Upload a rendered clip Blob to YouTube via backend resumable upload
  const executeYouTubeUpload = async (item: LiveClipResult) => {
    const token = getYouTubeAccessToken();
    if (!token) {
      setLiveClips((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? { ...c, status: 'upload-error', errorMessage: 'YouTube channel not linked. Click "Sign in with Google" above first.' }
            : c
        )
      );
      return;
    }

    setLiveClips((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, status: 'uploading', errorMessage: undefined } : c))
    );
    pushEvent('upload', `Uploading "${item.clip.title}" to YouTube (${ytPrivacyRef.current})...`);

    try {
      const targetUrl = item.captionedBlobUrl || item.rawVideoBlobUrl;
      const blobRes = await fetch(targetUrl);
      if (!blobRes.ok) {
        throw new Error('Could not read rendered clip video from browser memory.');
      }
      const blob = await blobRes.blob();
      if (!blob || blob.size < 512) {
        throw new Error('Recorded clip video was empty. Record a longer segment and try again.');
      }

      const uploaded = await uploadVideoToYouTubeDirect({
        accessToken: token,
        videoBlob: blob,
        title: item.clip.social.youtubeTitle || item.clip.title,
        description: `${item.clip.social.tiktokCaption}\n\n${item.clip.social.hashtags
          .map((h) => `#${h}`)
          .join(' ')}`,
        tags: item.clip.social.hashtags,
        privacyStatus: ytPrivacyRef.current,
      });

      const uploadUrl = uploaded.shortsUrl || uploaded.url || '';
      setLiveClips((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? {
                ...c,
                status: 'uploaded',
                uploadPlatform: 'youtube',
                uploadUrl,
              }
            : c
        )
      );
      pushEvent('upload', `Published "${item.clip.title}" to YouTube`, {
        uploadUrl,
      });
    } catch (err: any) {
      setLiveClips((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? { ...c, status: 'upload-error', errorMessage: err?.message || 'Upload failed' }
            : c
        )
      );
      pushEvent('error', `YouTube upload failed: ${err?.message}`);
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

    pushEvent(
      'caption',
      autoCaption
        ? `Rendering ${aspectRatio} MP4 clip with burned captions for "${clip.title}"...`
        : `Trimming & encoding ${aspectRatio} MP4 clip for "${clip.title}"...`
    );
    try {
      const rendered = await renderAndExportClip({
        videoUrl: rawVideoUrl,
        startSec: clip.startSec,
        endSec: clip.endSec,
        aspectRatio,
        reframeMode,
        reframeFocusX: clip.reframeFocusX,
        segments: autoCaption ? clip.segments : [],
        captionTheme,
        title: clip.title,
        onProgress: () => {},
      });
      const captionedBlobUrl = URL.createObjectURL(rendered.blob);
      finalItem = {
        ...initialItem,
        captionedBlobUrl,
        captionedFileSize: rendered.blob.size,
        captionedMimeType: rendered.mimeType,
        status: 'ready',
      };
      setLiveClips((prev) => prev.map((c) => (c.id === resultId ? finalItem : c)));

      onClipExported({
        id: `exp-${resultId}`,
        projectTitle: streamMetaRef.current?.title || 'Live Stream Auto-Clip',
        clipTitle: clip.title,
        aspectRatio,
        durationSec: rendered.durationSec,
        viralityScore: clip.virality.overall,
        createdAt: new Date().toISOString(),
        blobUrl: captionedBlobUrl,
        fileSizeBytes: rendered.blob.size,
        mimeType: rendered.mimeType,
        srtContent,
      });
      pushEvent(
        'caption',
        `MP4 clip ready (${formatDurationCompact(rendered.durationSec)})`
      );
    } catch (err: any) {
      pushEvent('error', `MP4 render failed: ${err?.message}. Keeping raw clip.`);
      finalItem = { ...initialItem, status: 'ready' };
      setLiveClips((prev) => prev.map((c) => (c.id === resultId ? finalItem : c)));
    }

    let ytUploaded = false;
    if (autoUploadYtRef.current && getYouTubeAccessToken()) {
      await executeYouTubeUpload(finalItem);
      ytUploaded = true;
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
  const recordSingleChunk = (stream: MediaStream, durationMs: number): Promise<Blob | null> => {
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
      const targetBitrate = durationMs >= 85_000 ? 1_400_000 : 2_000_000;
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: targetBitrate });
      const parts: BlobPart[] = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) parts.push(e.data);
      };
      recorder.onstop = () => {
        if (parts.length === 0) resolve(null);
        else resolve(new Blob(parts, { type: mimeType }));
      };

      recorder.start(500);
      const timer = window.setTimeout(() => {
        if (recorder.state !== 'inactive') recorder.stop();
      }, durationMs);

      stream.getVideoTracks()[0]?.addEventListener(
        'ended',
        () => {
          clearTimeout(timer);
          stopFlagRef.current = true;
          if (recorder.state !== 'inactive') recorder.stop();
        },
        { once: true }
      );
    });
  };

  const processRecordedBrowserChunk = async (chunkBlob: Blob, chunkIndex: number) => {
    const rawBlobUrl = URL.createObjectURL(chunkBlob);
    pushEvent('record', `Captured rolling segment #${chunkIndex} (${chunkDurationSec}s)`);

    try {
      const file = new File([chunkBlob], `live-chunk-${chunkIndex}.webm`, {
        type: chunkBlob.type || 'video/webm',
      });
      const prepared = await prepareMediaForTranscription(file, chunkDurationSec);

      const buildChunkForm = () => {
        const f = new FormData();
        f.append('audio', prepared.blob, prepared.filename);
        f.append('chunkIndex', String(chunkIndex));
        f.append('durationSec', String(prepared.durationSec));
        f.append('minViralityScore', String(minViralityScore));
        f.append('streamTitle', streamMetaRef.current?.title || streamInputRef.current || 'Live Broadcast');
        if (topicKeywords.trim()) f.append('topicKeywords', topicKeywords.trim());
        return f;
      };

      let parsed: Awaited<ReturnType<typeof parseApiResponse<{
        skipped?: boolean;
        reason?: string;
        clip?: ClipCandidate;
        meetsThreshold?: boolean;
      }>>> | null = null;

      for (let attempt = 1; attempt <= 3; attempt++) {
        const res = await fetch('/api/live/process-chunk', {
          method: 'POST',
          body: buildChunkForm(),
        });
        parsed = await parseApiResponse(res);
        if (parsed.ok && parsed.data) break;

        const transientHtml = Boolean(parsed.isHtml) || parsed.status === 502 || parsed.status === 503;
        if (!transientHtml || attempt === 3) break;

        pushEvent(
          'transcribe',
          `Window #${chunkIndex}: Backend warming up, retrying (${attempt}/2)...`
        );
        await fetch('/api/health').catch(() => {});
        await new Promise((r) => setTimeout(r, 2500 * attempt));
      }

      if (!parsed || !parsed.ok || !parsed.data) {
        throw new Error(parsed?.error || 'Chunk analysis failed.');
      }

      const data = parsed.data;
      if (data.skipped || !data.clip) {
        pushEvent('transcribe', `Window #${chunkIndex}: ${data.reason || 'No highlight found'}`);
        return;
      }

      pushEvent(
        'clip',
        `Detected "${data.clip.title}" — ${data.clip.virality.overall}/100`
      );
      await finalizeAndCaptionChunk(
        chunkIndex,
        rawBlobUrl,
        data.clip,
        Boolean(data.meetsThreshold)
      );
    } catch (err: any) {
      pushEvent('error', `Window #${chunkIndex} failed: ${err?.message}`);
    }
  };

  const handleStartMonitoring = async () => {
    setChannelError(null);
    setCapturePolicyBlocked(false);
    stopFlagRef.current = false;
    chunkCounterRef.current = 0;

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
      pushEvent('monitor', `Live stream capture started (${chunkDurationSec}s rolling clip windows)`);

      // Continuous rolling capture loop while live
      void (async () => {
        while (!stopFlagRef.current && stream.active) {
          const idx = ++chunkCounterRef.current;
          const chunkBlob = await recordSingleChunk(stream, chunkDurationSec * 1000);
          if (chunkBlob && chunkBlob.size > 0) {
            void processRecordedBrowserChunk(chunkBlob, idx);
          }
        }
        setIsMonitoring(false);
        onMonitoringStateChange(false);
        pushEvent('monitor', 'Live stream capture stopped.');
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
    if (!ytChannel) {
      setChannelError('Sign in with Google above to connect your YouTube channel first.');
      return;
    }
    setConfirmAction({
      title: `Upload "${item.clip.title}" to YouTube?`,
      description: `This will upload the rendered ${aspectRatio} video clip to ${ytChannel.title} with privacy set to "${youtubePrivacy}".`,
      confirmLabel: 'Confirm & Upload',
      onConfirm: async () => {
        setConfirmAction(null);
        await executeYouTubeUpload(item);
      },
    });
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
      clips: [item.clip],
    };
    onOpenClipInEditor(project);
  };

  return (
    <main className="mx-auto max-w-[1520px] px-6 py-8">
      {/* Header */}
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Live Stream Monitor & Auto-Publisher
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl">
            Monitor a YouTube or Twitch broadcast while it is live, capture rolling segments automatically, generate AI-scored clips with animated captions, and publish directly to your linked channels.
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
                  {ytChannel
                    ? `Connected · ${ytChannel.subscriberCount} subscribers`
                    : 'Link Google account to monitor broadcasts & upload Shorts'}
                </p>
              </div>
            </div>

            {ytChannel ? (
              <button
                type="button"
                onClick={handleDisconnectYouTube}
                className="rounded-lg border border-white/15 bg-[#090A0D] px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap shrink-0"
              >
                Disconnect
              </button>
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
        {/* Left: Stream Config & Automation Rules */}
        <div className="rounded-xl border border-white/10 bg-[#12141A] p-5 space-y-5">
          <div>
            <span className="block text-xs font-medium text-slate-300 mb-2">
              Stream Platform
            </span>
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
              {(
                [
                  { id: 'youtube', label: 'YouTube Live' },
                  { id: 'twitch', label: 'Twitch' },
                  { id: 'hls', label: 'HLS (.m3u8)' },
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
                  ? 'YouTube Live URL or @Handle'
                  : 'Twitch Channel URL or Username'}
              </label>
              <div className="flex gap-2">
                <input
                  id="live-stream-target"
                  type="text"
                  value={streamInput}
                  onChange={(e) => setStreamInput(e.target.value)}
                  placeholder={
                    platform === 'youtube'
                      ? 'https://youtube.com/@channel/live'
                      : 'https://twitch.tv/channelname'
                  }
                  className="flex-1 min-w-0 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCheckLiveStatus}
                  disabled={checkingLive}
                  className="rounded-lg border border-white/15 bg-[#191D26] px-3 py-2 text-xs font-medium text-white hover:border-white/30 whitespace-nowrap shrink-0"
                >
                  {checkingLive ? 'Checking...' : 'Check Live'}
                </button>
              </div>
              {streamMeta && (
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs">
                  <span className="truncate text-slate-200">{streamMeta.title}</span>
                  <span
                    className={`font-mono-tabular shrink-0 ${
                      streamMeta.isLive ? 'text-[#16A34A]' : 'text-slate-400'
                    }`}
                  >
                    {streamMeta.isLive ? 'LIVE NOW' : 'Offline'}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div>
              <label
                htmlFor="hls-stream-url"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Direct HLS (.m3u8) or Media Stream URL
              </label>
              <input
                id="hls-stream-url"
                type="url"
                value={hlsUrl}
                onChange={(e) => setHlsUrl(e.target.value)}
                placeholder="https://example.com/live/stream.m3u8"
                className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
              />
            </div>
          )}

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
                Live Tab / Window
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
                Server HLS Stream
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {captureSource === 'tab-capture'
                ? isEmbeddedIframe
                  ? 'Running inside preview iframe: open FrameCut in a standalone browser tab for Live Tab capture.'
                  : 'Select the open YouTube or Twitch live tab with "Share tab audio" enabled to record rolling windows continuously.'
                : 'Runs ffmpeg directly on the server for public .m3u8 HLS feeds.'}
            </p>
            {isEmbeddedIframe && captureSource === 'tab-capture' && typeof window !== 'undefined' && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#B8FF3B] hover:underline"
              >
                Open standalone browser tab for Live Tab capture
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

            <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
              <span>Auto-Upload Clips to Linked YouTube</span>
              <input
                type="checkbox"
                checked={autoUploadYouTube}
                onChange={(e) => handleToggleAutoUploadYouTube(e.target.checked)}
                className="accent-[#B8FF3B] h-4 w-4"
              />
            </label>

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
              Start Live Recording & Auto-Clipping
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStopMonitoring}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-red-500 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-600 transition-colors"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Live Monitor
            </button>
          )}
        </div>

        {/* Right: Live Monitor Video Feed & Real-Time Pipeline Events */}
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
                    ? `Recording Active · ${chunkDurationSec}s Rolling Windows`
                    : 'Live Stream Monitor Feed'}
                </span>
              </div>
              <span className="font-mono-tabular text-xs text-slate-400">
                {aspectRatio} · {reframeMode}
              </span>
            </div>

            <div className="relative aspect-video w-full bg-[#090A0D] flex items-center justify-center">
              <video
                ref={previewVideoRef}
                muted
                playsInline
                className={`h-full w-full object-contain ${
                  isMonitoring && captureSource === 'tab-capture' ? 'block' : 'hidden'
                }`}
              />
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
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Row 3: Live-Generated & Auto-Uploaded Clips */}
      <section>
        <div className="mb-4 flex items-baseline justify-between">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Live-Clipped Highlights ({liveClips.length})
            </h2>
            <p className="text-xs text-slate-400">
              Automatically extracted while streaming, rendered with animated captions, and ready for YouTube or Twitch.
            </p>
          </div>
        </div>

        {liveClips.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-[#12141A] py-14 text-center text-xs text-slate-500">
            No live clips captured yet in this session. Start the live monitor above to begin auto-clipping.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {liveClips.map((item) => (
              <div
                key={item.id}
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
                        {item.status === 'ready' && 'Captioned'}
                        {item.status === 'skipped' && 'Below Threshold'}
                        {item.status === 'upload-error' && 'Upload Error'}
                      </span>
                    </div>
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
            ))}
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
