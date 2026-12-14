import React, { useMemo, useRef, useState } from 'react';
import {
  Star,
  Download,
  Copy,
  Check,
  Volume2,
  Loader2,
  Sliders,
  FileText,
  BarChart2,
  Share2,
  Sparkles,
  Subtitles,
  AlertCircle,
  Image as ImageIcon,
  RefreshCw,
  Zap,
  Crop,
  RotateCcw,
  UploadCloud,
  ExternalLink,
  CheckCircle2,
} from 'lucide-react';
import type {
  AspectRatio,
  CaptionThemeConfig,
  ClipCandidate,
  CropBox,
  ExportedClipItem,
  FacecamPosition,
  ReframeMode,
  StudioProject,
} from '../types/studio';
import { VideoPreviewStage } from './VideoPreviewStage';
import { formatDurationCompact, formatTimecode, generateSrt } from '../utils/timecode';
import { renderAndExportClip } from '../utils/videoExporter';
import { parseApiResponse } from '../utils/safeFetch';
import { generateClipThumbnail } from '../utils/thumbnailGenerator';
import {
  CAPTION_LANGUAGE_OPTIONS,
  CAPTION_STYLE_PRESETS,
  FACECAM_EDGE_GRID,
  LAYOUT_OPTIONS,
  clampCropBox,
  getFacecamCropBox,
  getGameplayCropBox,
} from '../utils/facecamLayout';
import { detectFacecamFromVideoUrl } from '../utils/facecamDetector';
import { buildYouTubeDescription, mergeVideoHashtags } from '../utils/hashtags';
import {
  ensureFreshYouTubeToken,
  fetchYouTubeChannelDirect,
  getCachedYouTubeChannel,
  isYouTubeAuthExpiredError,
  refreshYouTubeToken,
  signInWithYouTube,
  trySilentRefreshYouTubeToken,
  uploadVideoToYouTubeDirect,
} from '../utils/youtubeAuth';
import { dataUrlToBlob } from '../utils/thumbnailGenerator';

interface ClipEditorViewProps {
  project: StudioProject;
  captionTheme: CaptionThemeConfig;
  onUpdateCaptionTheme: (theme: CaptionThemeConfig) => void;
  onUpdateClip: (clipId: string, updater: (clip: ClipCandidate) => ClipCandidate) => void;
  onClipExported: (item: ExportedClipItem) => void;
  onGoToExports: () => void;
}

type InspectorTab = 'transcript' | 'virality' | 'social' | 'design';
type QueueFilter = 'all' | '90plus' | 'starred';

const ACCENT_SWATCHES = [
  { label: 'Neon Pink', value: '#FF3E9D' },
  { label: 'Lime', value: '#B8FF3B' },
  { label: 'Amber', value: '#FACC15' },
  { label: 'Sky', value: '#38BDF8' },
  { label: 'Coral', value: '#FB7185' },
  { label: 'Pure White', value: '#FFFFFF' },
];

export const ClipEditorView: React.FC<ClipEditorViewProps> = ({
  project,
  captionTheme,
  onUpdateCaptionTheme,
  onUpdateClip,
  onClipExported,
  onGoToExports,
}) => {
  const [selectedClipId, setSelectedClipId] = useState<string>(
    project.clips[0]?.id || ''
  );
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [sortBy, setSortBy] = useState<'score' | 'timeline'>('score');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('transcript');

  const activeClip = useMemo(
    () =>
      project.clips.find((c) => c.id === selectedClipId) || project.clips[0],
    [project.clips, selectedClipId]
  );

  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [reframeMode, setReframeMode] = useState<ReframeMode>(
    activeClip?.recommendedLayout || project.defaultLayout || 'face-gameplay'
  );
  const [facecamPosition, setFacecamPosition] = useState<FacecamPosition>(
    activeClip?.facecamPosition || project.facecamPosition || 'bottom-left'
  );
  const [showCustomBoxDrawer, setShowCustomBoxDrawer] = useState(false);
  const [drawTarget, setDrawTarget] = useState<'facecam' | 'gameplay'>('facecam');
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number } | null>(null);
  const [detectingFacecam, setDetectingFacecam] = useState(false);
  const [facecamDetectMsg, setFacecamDetectMsg] = useState<string | null>(null);
  const boxCanvasRef = useRef<HTMLDivElement | null>(null);
  const [showSafeZone, setShowSafeZone] = useState(false);

  const [currentTime, setCurrentTime] = useState<number>(
    activeClip?.startSec || 0
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const [isSynthesizingAudio, setIsSynthesizingAudio] = useState(false);
  const [isRewritingHook, setIsRewritingHook] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [isUploadingYt, setIsUploadingYt] = useState(false);
  const [ytUploadStage, setYtUploadStage] = useState<string>('');
  const [ytPrivacy, setYtPrivacy] = useState<'private' | 'unlisted' | 'public'>('private');
  const [ytUploadedResult, setYtUploadedResult] = useState<{
    title: string;
    url: string;
    thumbnailError?: string;
  } | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [clipThumbnails, setClipThumbnails] = useState<Record<string, string>>({});
  const [generatingThumbId, setGeneratingThumbId] = useState<string | null>(null);

  const filteredClips = useMemo(() => {
    const base = project.clips.filter((c) => {
      if (queueFilter === '90plus') return c.virality.overall >= 90;
      if (queueFilter === 'starred') return Boolean(c.starred);
      return true;
    });
    return [...base].sort((a, b) =>
      sortBy === 'score'
        ? b.virality.overall - a.virality.overall
        : a.startSec - b.startSec
    );
  }, [project.clips, queueFilter, sortBy]);

  if (!activeClip) {
    return (
      <main className="mx-auto max-w-[1440px] px-6 py-16 text-center">
        <p className="text-slate-400">No clips found in this project.</p>
      </main>
    );
  }

  const selectClip = (clip: ClipCandidate) => {
    setSelectedClipId(clip.id);
    setCurrentTime(clip.startSec);
    setIsPlaying(false);
    setReframeMode(clip.recommendedLayout);
    if (clip.facecamPosition) setFacecamPosition(clip.facecamPosition);
    setEditorError(null);
  };

  const handleSelectFacecamPreset = (pos: FacecamPosition) => {
    setFacecamPosition(pos);
    setFacecamDetectMsg(null);
    onUpdateClip(activeClip.id, (c) => ({
      ...c,
      facecamPosition: pos,
    }));
  };

  const handleAutoDetectEditorFacecam = async () => {
    if (!project.videoUrl) {
      setFacecamDetectMsg('Upload or capture a video to run AI facecam edge detection.');
      return;
    }
    setDetectingFacecam(true);
    setFacecamDetectMsg('Scanning screen edges for facecam...');
    try {
      const sampleSec =
        activeClip.startSec + Math.min(2.5, Math.max(0.5, (activeClip.endSec - activeClip.startSec) * 0.3));
      const res = await detectFacecamFromVideoUrl(project.videoUrl, sampleSec);
      if (res.found && res.box) {
        setFacecamPosition('custom');
        onUpdateClip(activeClip.id, (c) => ({
          ...c,
          facecamPosition: 'custom',
          facecamBox: res.box,
        }));
        setFacecamDetectMsg(
          `AI locked on ${res.edgeLabel || 'screen edge'} (X:${Math.round(res.box.x * 100)}% Y:${Math.round(res.box.y * 100)}%)`
        );
      } else {
        setFacecamDetectMsg(
          res.reason || 'No facecam found — choose any edge button or draw a custom box.'
        );
      }
    } catch (err: any) {
      setFacecamDetectMsg(err?.message || 'Facecam auto-detect failed.');
    } finally {
      setDetectingFacecam(false);
    }
  };

  const getPointerNormalized = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = boxCanvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const applyCustomBox = (p1: { x: number; y: number }, p2: { x: number; y: number }) => {
    const box: CropBox = clampCropBox({
      x: Math.min(p1.x, p2.x),
      y: Math.min(p1.y, p2.y),
      w: Math.max(0.12, Math.abs(p2.x - p1.x)),
      h: Math.max(0.12, Math.abs(p2.y - p1.y)),
    });
    setFacecamPosition('custom');
    onUpdateClip(activeClip.id, (c) => ({
      ...c,
      facecamPosition: 'custom',
      ...(drawTarget === 'facecam' ? { facecamBox: box } : { gameplayBox: box }),
    }));
  };

  const handleCopy = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleSynthesizeAudio = async () => {
    setEditorError(null);
    setIsSynthesizingAudio(true);
    try {
      const res = await fetch('/api/generate-voiceover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segments: activeClip.segments,
          text: activeClip.segments.map((s) => s.text).join(' '),
        }),
      });
      const parsed = await parseApiResponse<{ audioBase64?: string }>(res);
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Could not synthesize audio.');
      onUpdateClip(activeClip.id, (c) => ({ ...c, audioBase64: parsed.data?.audioBase64 }));
      setCurrentTime(activeClip.startSec);
      setIsPlaying(true);
    } catch (err: any) {
      setEditorError(err?.message || 'Voiceover generation failed.');
    } finally {
      setIsSynthesizingAudio(false);
    }
  };

  const handleRewriteHook = async (goal: string) => {
    setEditorError(null);
    setIsRewritingHook(true);
    try {
      const res = await fetch('/api/rewrite-hook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: activeClip.title,
          hookLine: activeClip.hookLine,
          transcript: activeClip.segments.map((s) => s.text).join(' '),
          goal,
        }),
      });
      const parsed = await parseApiResponse(res);
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Could not rewrite hook.');
      const data = parsed.data;
      onUpdateClip(activeClip.id, (c) => ({
        ...c,
        title: data.title || c.title,
        hookLine: data.hookLine || c.hookLine,
        social: {
          youtubeTitle: data.youtubeTitle || c.social.youtubeTitle,
          tiktokCaption: data.tiktokCaption || c.social.tiktokCaption,
          linkedinPost: data.linkedinPost || c.social.linkedinPost,
          hashtags: Array.isArray(data.hashtags) ? data.hashtags : c.social.hashtags,
        },
      }));
    } catch (err: any) {
      setEditorError(err?.message || 'Hook rewrite failed.');
    } finally {
      setIsRewritingHook(false);
    }
  };

  const handleGenerateThumbnail = async (
    targetClip: ClipCandidate = activeClip,
    videoOverrideUrl?: string,
    seedOffset = 0
  ): Promise<{ dataUrl: string; coverBlob: Blob } | undefined> => {
    setGeneratingThumbId(targetClip.id);
    try {
      const peakRel =
        targetClip.viralEdit?.peakMoment
          ? Math.max(0.5, targetClip.viralEdit.peakMoment.startSec - targetClip.startSec)
          : Math.max(0.5, (targetClip.endSec - targetClip.startSec) * 0.55);
      const thumb = await generateClipThumbnail({
        videoUrl: videoOverrideUrl || project.videoUrl,
        coverImageUrl: project.coverImageUrl,
        facecamPosition,
        facecamBox: targetClip.facecamBox,
        gameplayBox: targetClip.gameplayBox,
        reframeMode,
        title: targetClip.social.youtubeTitle || targetClip.title,
        hookLine: targetClip.hookLine,
        hookBanner: targetClip.viralEdit?.hookBanner,
        peakLabel: targetClip.viralEdit?.peakMoment?.label,
        gameName: targetClip.detectedGame,
        streamerName: targetClip.detectedStreamer,
        aspectRatio,
        partNumber: targetClip.partNumber,
        totalParts: targetClip.totalParts,
        peakRelativeSec: videoOverrideUrl ? peakRel : targetClip.startSec + peakRel,
        clipDurationSec: Math.max(1, targetClip.endSec - targetClip.startSec),
        variationSeed: Date.now() + seedOffset,
      });
      setClipThumbnails((prev) => ({ ...prev, [targetClip.id]: thumb.dataUrl }));
      return { dataUrl: thumb.dataUrl, coverBlob: thumb.coverBlob };
    } catch (err: any) {
      setEditorError(err?.message || 'Thumbnail generation failed.');
      return undefined;
    } finally {
      setGeneratingThumbId(null);
    }
  };

  const handleExportVideo = async () => {
    setEditorError(null);
    setIsPlaying(false);
    setIsExporting(true);
    setExportProgress(0);

    try {
      // Generate the AI thumbnail + aspect-matched cover BEFORE MP4 render so frame 0 embeds the crisp Shorts cover!
      const thumbResult = await handleGenerateThumbnail(activeClip, undefined, 17);
      const thumbnailDataUrl = thumbResult?.dataUrl || clipThumbnails[activeClip.id];

      const result = await renderAndExportClip({
        videoUrl: project.videoUrl,
        coverImageUrl: project.coverImageUrl,
        audioBase64: activeClip.audioBase64,
        startSec: activeClip.startSec,
        endSec: activeClip.endSec,
        aspectRatio,
        reframeMode,
        reframeFocusX: activeClip.reframeFocusX,
        facecamPosition,
        facecamBox: activeClip.facecamBox,
        gameplayBox: activeClip.gameplayBox,
        segments: activeClip.segments,
        captionTheme,
        title: activeClip.title,
        viralEdit: activeClip.viralEdit,
        thumbnailCoverBlob: thumbResult?.coverBlob,
        onProgress: setExportProgress,
      });

      const blobUrl = URL.createObjectURL(result.blob);
      const srtContent = generateSrt(activeClip.segments, activeClip.startSec);

      onClipExported({
        id: `exp-${Date.now()}`,
        projectTitle: project.title,
        clipTitle: activeClip.social.youtubeTitle || activeClip.title,
        aspectRatio,
        durationSec: result.durationSec,
        viralityScore: activeClip.virality.overall,
        createdAt: new Date().toISOString(),
        blobUrl,
        fileSizeBytes: result.blob.size,
        mimeType: result.mimeType,
        srtContent,
        hashtags: activeClip.social.hashtags,
        caption: activeClip.social.tiktokCaption,
        gameName: activeClip.detectedGame,
        streamerName: activeClip.detectedStreamer,
        reframeMode,
        facecamPosition,
        facecamBox: activeClip.facecamBox,
        gameplayBox: activeClip.gameplayBox,
        pinnedComment: activeClip.social.pinnedComment,
        ctaLine: activeClip.viralEdit?.ctaLine,
        thumbnailDataUrl,
      });

      // Trigger immediate browser file download
      const ext = (result.mimeType || '').includes('mp4') ? 'mp4' : 'webm';
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${activeClip.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${aspectRatio.replace(':', 'x')}.${ext}`;
      a.click();
    } catch (err: any) {
      setEditorError(err?.message || 'Video export failed.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleDirectUploadShort = async () => {
    setEditorError(null);
    setYtUploadedResult(null);
    setIsPlaying(false);
    setIsUploadingYt(true);
    setExportProgress(0);

    try {
      // 1. Ensure the visitor is logged into their Google/YouTube account
      setYtUploadStage('Connecting Google account...');
      let token = (await ensureFreshYouTubeToken(5)).token;
      if (!token) {
        const authRes = await signInWithYouTube();
        token = authRes.accessToken;
        await fetchYouTubeChannelDirect(token, authRes.user.email || undefined).catch(() => {});
      } else if (!getCachedYouTubeChannel()) {
        await fetchYouTubeChannelDirect(token).catch(() => {});
      }

      // 2. Generate AI cover thumbnail + render YouTube-ready CFR MP4 Short
      setYtUploadStage('Generating AI thumbnail...');
      const thumbResult = await handleGenerateThumbnail(activeClip, undefined, 23);
      const thumbnailDataUrl = thumbResult?.dataUrl || clipThumbnails[activeClip.id];

      setYtUploadStage('Rendering Short...');
      const result = await renderAndExportClip({
        videoUrl: project.videoUrl,
        coverImageUrl: project.coverImageUrl,
        audioBase64: activeClip.audioBase64,
        startSec: activeClip.startSec,
        endSec: activeClip.endSec,
        aspectRatio,
        reframeMode,
        reframeFocusX: activeClip.reframeFocusX,
        facecamPosition,
        facecamBox: activeClip.facecamBox,
        gameplayBox: activeClip.gameplayBox,
        segments: activeClip.segments,
        captionTheme,
        title: activeClip.title,
        viralEdit: activeClip.viralEdit,
        thumbnailCoverBlob: thumbResult?.coverBlob,
        onProgress: (pct) => {
          setExportProgress(pct);
          setYtUploadStage(`Rendering Short ${pct}%`);
        },
      });

      const blobUrl = URL.createObjectURL(result.blob);
      const srtContent = generateSrt(activeClip.segments, activeClip.startSec);
      const clipTitle = activeClip.social.youtubeTitle || activeClip.title;

      const merged = mergeVideoHashtags({
        gameName: activeClip.detectedGame,
        streamerName: activeClip.detectedStreamer,
        aiHashtags: activeClip.social.hashtags,
        sourceTitle: project.title,
        clipTitle,
      });
      const description = buildYouTubeDescription({
        caption: activeClip.social.tiktokCaption,
        hashtags: merged.hashtags,
        gameName: merged.resolvedGame,
        streamerName: merged.resolvedStreamer,
        fallbackText: activeClip.hookLine || clipTitle,
        engagementQuestion: activeClip.social.pinnedComment,
        ctaLine: activeClip.viralEdit?.ctaLine,
      });

      let thumbnailBlob: Blob | undefined;
      if (thumbnailDataUrl) {
        try {
          thumbnailBlob = await dataUrlToBlob(thumbnailDataUrl);
        } catch {
          thumbnailBlob = undefined;
        }
      }

      // 3. Upload directly from browser to the user's YouTube channel
      setYtUploadStage(`Uploading to YouTube (${ytPrivacy})...`);
      const runUpload = (activeToken: string) =>
        uploadVideoToYouTubeDirect({
          accessToken: activeToken,
          videoBlob: result.blob,
          title: clipTitle,
          description,
          tags: merged.youtubeTags,
          privacyStatus: ytPrivacy,
          thumbnailBlob,
        });

      let uploaded;
      try {
        uploaded = await runUpload(token);
      } catch (firstErr: any) {
        if (isYouTubeAuthExpiredError(firstErr)) {
          const silent = await trySilentRefreshYouTubeToken({ timeoutMs: 8000 });
          if (silent.ok && silent.accessToken) {
            uploaded = await runUpload(silent.accessToken);
          } else {
            const refreshed = await refreshYouTubeToken(true);
            await fetchYouTubeChannelDirect(refreshed.accessToken, refreshed.user.email || undefined).catch(() => {});
            uploaded = await runUpload(refreshed.accessToken);
          }
        } else {
          throw firstErr;
        }
      }

      const shortsUrl = uploaded.shortsUrl || uploaded.url || '';
      onClipExported({
        id: `exp-${Date.now()}`,
        projectTitle: project.title,
        clipTitle,
        aspectRatio,
        durationSec: result.durationSec,
        viralityScore: activeClip.virality.overall,
        createdAt: new Date().toISOString(),
        blobUrl,
        fileSizeBytes: result.blob.size,
        mimeType: result.mimeType,
        srtContent,
        hashtags: activeClip.social.hashtags,
        caption: activeClip.social.tiktokCaption,
        gameName: activeClip.detectedGame,
        streamerName: activeClip.detectedStreamer,
        reframeMode,
        facecamPosition,
        facecamBox: activeClip.facecamBox,
        gameplayBox: activeClip.gameplayBox,
        pinnedComment: activeClip.social.pinnedComment,
        ctaLine: activeClip.viralEdit?.ctaLine,
        thumbnailDataUrl,
        thumbnailUploaded: uploaded.thumbnailUploaded,
        uploadedTo: [
          {
            platform: 'youtube',
            url: shortsUrl,
            videoId: uploaded.videoId,
            uploadedAt: new Date().toISOString(),
          },
        ],
      });

      setYtUploadedResult({
        title: clipTitle,
        url: shortsUrl,
        thumbnailError: uploaded.thumbnailError,
      });
    } catch (err: any) {
      setEditorError(err?.message || 'YouTube Short upload failed.');
    } finally {
      setIsUploadingYt(false);
      setYtUploadStage('');
    }
  };

  const handleDownloadSrt = () => {
    const srt = generateSrt(activeClip.segments, activeClip.startSec);
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeClip.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSegmentTextEdit = (segId: string, newText: string) => {
    onUpdateClip(activeClip.id, (clip) => ({
      ...clip,
      segments: clip.segments.map((seg) => {
        if (seg.id !== segId) return seg;
        const tokens = newText.split(/\s+/).filter(Boolean);
        const span = Math.max(0.4, seg.endSec - seg.startSec);
        const totalChars = tokens.reduce((acc, w) => acc + w.length, 0) || 1;
        let cursor = seg.startSec;
        const words = tokens.map((word) => {
          const wDur = span * (Math.max(1, word.length) / totalChars);
          const wStart = cursor;
          const wEnd = cursor + wDur;
          cursor = wEnd;
          return {
            text: word,
            startSec: Number(wStart.toFixed(3)),
            endSec: Number(wEnd.toFixed(3)),
          };
        });
        return { ...seg, text: newText, words };
      }),
    }));
  };

  const scoreTone = (score: number) => {
    if (score >= 90) return 'text-[#16A34A]';
    if (score >= 78) return 'text-[#D97706]';
    return 'text-slate-300';
  };

  return (
    <main className="mx-auto max-w-[1520px] px-6 py-6">
      {/* Studio Sub-header: Breadcrumb & Quick Actions */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div className="min-w-0">
          <p className="text-xs text-slate-400">
            Studio <span className="mx-1.5">/</span>
            <span className="text-slate-200">{project.title}</span>
          </p>
          <h1 className="font-display text-lg font-semibold text-white truncate mt-0.5">
            {activeClip.title}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!project.videoUrl && (
            <button
              type="button"
              onClick={handleSynthesizeAudio}
              disabled={isSynthesizingAudio}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#12141A] px-3.5 py-2 text-xs font-medium text-white hover:border-white/30 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {isSynthesizingAudio ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#B8FF3B]" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-[#B8FF3B]" />
              )}
              {activeClip.audioBase64
                ? 'Regenerate Studio Voice'
                : 'Synthesize Studio Voice'}
            </button>
          )}

          <button
            type="button"
            onClick={handleDownloadSrt}
            className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#12141A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:text-white hover:border-white/30 whitespace-nowrap shrink-0"
          >
            <Subtitles className="h-3.5 w-3.5" />
            Export .SRT
          </button>

          <button
            type="button"
            onClick={handleExportVideo}
            disabled={isExporting || isUploadingYt}
            className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#12141A] px-3.5 py-2 text-xs font-medium text-white hover:border-white/30 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {isExporting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#B8FF3B]" />
                Rendering {exportProgress}%
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                Export .mp4
              </>
            )}
          </button>

          <div className="inline-flex items-center rounded-lg border border-white/15 bg-[#12141A] overflow-hidden shrink-0">
            <select
              aria-label="YouTube Short privacy"
              value={ytPrivacy}
              disabled={isUploadingYt || isExporting}
              onChange={(e) => setYtPrivacy(e.target.value as 'private' | 'unlisted' | 'public')}
              className="bg-[#12141A] px-2.5 py-2 text-xs font-medium text-slate-200 focus:outline-none border-r border-white/10"
            >
              <option value="private">Private</option>
              <option value="unlisted">Unlisted</option>
              <option value="public">Public</option>
            </select>
            <button
              type="button"
              onClick={() => void handleDirectUploadShort()}
              disabled={isUploadingYt || isExporting}
              className="inline-flex items-center gap-2 bg-[#B8FF3B] px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {isUploadingYt ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {ytUploadStage || 'Uploading...'}
                </>
              ) : (
                <>
                  <UploadCloud className="h-3.5 w-3.5" />
                  Upload Short to YouTube
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {ytUploadedResult && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-100"
        >
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>
              Published <strong>"{ytUploadedResult.title}"</strong> to YouTube!
              {ytUploadedResult.thumbnailError ? ` (${ytUploadedResult.thumbnailError})` : ''}
            </span>
          </span>
          <div className="flex items-center gap-3 shrink-0">
            <a
              href={ytUploadedResult.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded bg-[#B8FF3B] px-2.5 py-1 text-[11px] font-semibold text-[#090A0D] hover:bg-[#c8ff63]"
            >
              <ExternalLink className="h-3 w-3" />
              Watch Short on YouTube
            </a>
            <button
              type="button"
              onClick={onGoToExports}
              className="underline text-emerald-200 hover:text-white"
            >
              View in Exports
            </button>
            <button
              type="button"
              onClick={() => setYtUploadedResult(null)}
              className="underline text-slate-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {editorError && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />
            {editorError}
          </span>
          <button
            type="button"
            onClick={() => setEditorError(null)}
            className="underline hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 3-Column Studio Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-[310px_minmax(0,1fr)_370px] gap-6 items-start">
        {/* Column 1: Clip Queue */}
        <aside className="rounded-xl border border-white/10 bg-[#12141A] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-white">
              Ranked Clips ({filteredClips.length})
            </h2>
            <button
              type="button"
              onClick={() =>
                setSortBy((s) => (s === 'score' ? 'timeline' : 'score'))
              }
              className="text-xs text-slate-400 hover:text-white transition-colors whitespace-nowrap"
            >
              Sort: {sortBy === 'score' ? 'Score' : 'Timeline'}
            </button>
          </div>

          {/* Filter Tabs */}
          <div className="mb-4 grid grid-cols-3 gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
            {(
              [
                { id: 'all', label: 'All' },
                { id: '90plus', label: '90+ Score' },
                { id: 'starred', label: 'Starred' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setQueueFilter(tab.id)}
                className={`rounded-md py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  queueFilter === tab.id
                    ? 'bg-[#1D212B] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="space-y-2.5 max-h-[680px] overflow-y-auto pr-1">
            {filteredClips.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No clips match this filter.
              </div>
            ) : (
              filteredClips.map((clip) => {
                const isSelected = clip.id === activeClip.id;
                const dur = clip.endSec - clip.startSec;
                return (
                  <div
                    key={clip.id}
                    onClick={() => selectClip(clip)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectClip(clip);
                      }
                    }}
                    className={`cursor-pointer rounded-lg border p-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF3B] ${
                      isSelected
                        ? 'border-[#B8FF3B]/60 bg-[#191D26]'
                        : 'border-white/10 bg-[#090A0D] hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-1.5">
                      <span className="font-display text-sm font-semibold text-white leading-snug">
                        {String(clip.index).padStart(2, '0')}. {clip.title}
                      </span>
                      <button
                        type="button"
                        aria-label={clip.starred ? 'Unstar clip' : 'Star clip'}
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateClip(clip.id, (c) => ({
                            ...c,
                            starred: !c.starred,
                          }));
                        }}
                        className="text-slate-500 hover:text-[#FACC15] shrink-0 p-0.5"
                      >
                        <Star
                          className="h-3.5 w-3.5"
                          fill={clip.starred ? '#FACC15' : 'none'}
                          color={clip.starred ? '#FACC15' : 'currentColor'}
                        />
                      </button>
                    </div>

                    <div className="flex items-center gap-2 text-xs font-mono-tabular mb-2.5">
                      <span className={`font-semibold ${scoreTone(clip.virality.overall)}`}>
                        {clip.virality.overall}/100
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-slate-400">
                        {formatDurationCompact(dur)}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-slate-500">
                        {formatTimecode(clip.startSec)}–{formatTimecode(clip.endSec)}
                      </span>
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 text-[11px] font-mono-tabular text-slate-400">
                      <div>
                        <span className="block text-slate-500">Hook</span>
                        <span className="text-slate-200">{clip.virality.hook}</span>
                      </div>
                      <div>
                        <span className="block text-slate-500">Flow</span>
                        <span className="text-slate-200">{clip.virality.flow}</span>
                      </div>
                      <div>
                        <span className="block text-slate-500">Eng</span>
                        <span className="text-slate-200">{clip.virality.engagement}</span>
                      </div>
                      <div>
                        <span className="block text-slate-500">Trend</span>
                        <span className="text-slate-200">{clip.virality.trend}</span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Column 2: Center Video Preview & Framing Bar */}
        <section className="flex flex-col items-center">
          {/* Frame & Layout Controls */}
          <div className="mb-4 flex flex-wrap items-center justify-center gap-3">
            <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#12141A] p-1">
              {(['9:16', '1:1', '16:9'] as AspectRatio[]).map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => setAspectRatio(ratio)}
                  className={`rounded-md px-3 py-1.5 text-xs font-mono-tabular whitespace-nowrap transition-colors ${
                    aspectRatio === ratio
                      ? 'bg-[#1D212B] text-[#B8FF3B]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {ratio}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/10 bg-[#12141A] p-1">
              {LAYOUT_OPTIONS.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    setReframeMode(mode.id);
                    onUpdateClip(activeClip.id, (c) => ({
                      ...c,
                      recommendedLayout: mode.id,
                    }));
                  }}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    reframeMode === mode.id
                      ? 'bg-[#1D212B] text-[#B8FF3B]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          {/* NeonClipping Facecam Position Presets + Custom Box Drawer */}
          {reframeMode === 'face-gameplay' && aspectRatio === '9:16' && (
            <div className="mb-4 w-full max-w-[540px] rounded-xl border border-white/10 bg-[#12141A] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <span className="text-[11px] font-semibold text-slate-300">
                  Facecam Position (All 8 Screen Edges · Auto AI · Draw Box)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={detectingFacecam}
                    onClick={() => void handleAutoDetectEditorFacecam()}
                    className="inline-flex items-center gap-1 rounded-md border border-[#B8FF3B]/50 bg-[#B8FF3B]/10 px-2 py-1 text-[11px] font-medium text-[#B8FF3B] hover:bg-[#B8FF3B]/20 disabled:opacity-50"
                  >
                    {detectingFacecam ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    {detectingFacecam ? 'Scanning...' : 'AI Detect'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCustomBoxDrawer((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                      showCustomBoxDrawer || facecamPosition === 'custom'
                        ? 'border-[#FF3E9D]/70 bg-[#FF3E9D]/15 text-[#FF3E9D]'
                        : 'border-white/15 bg-[#090A0D] text-slate-300 hover:text-white'
                    }`}
                  >
                    <Crop className="h-3 w-3" />
                    {showCustomBoxDrawer ? 'Hide Custom Boxes' : 'Draw Custom Boxes'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectFacecamPreset('none')}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                      facecamPosition === 'none'
                        ? 'border-white/40 bg-white/15 text-white'
                        : 'border-white/10 bg-[#090A0D] text-slate-400 hover:text-white'
                    }`}
                  >
                    No Cam
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-white/10 bg-[#090A0D] p-1.5">
                {FACECAM_EDGE_GRID.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.label}
                    onClick={() => {
                      if (preset.id === 'auto') {
                        void handleAutoDetectEditorFacecam();
                      } else {
                        handleSelectFacecamPreset(preset.id);
                      }
                    }}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors text-center ${
                      facecamPosition === preset.id
                        ? 'border-[#B8FF3B]/70 bg-[#B8FF3B]/15 text-[#B8FF3B]'
                        : 'border-white/10 bg-[#12141A] text-slate-300 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {preset.shortLabel}
                  </button>
                ))}
              </div>
              {facecamDetectMsg && (
                <p className="mt-1.5 text-[11px] text-[#B8FF3B]/90">
                  {facecamDetectMsg}
                </p>
              )}

              {showCustomBoxDrawer && (
                <div className="mt-3 pt-3 border-t border-white/10">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDrawTarget('facecam')}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          drawTarget === 'facecam'
                            ? 'bg-[#FF3E9D] text-white'
                            : 'border border-white/15 bg-[#090A0D] text-slate-300'
                        }`}
                      >
                        1. Draw Facecam Box
                      </button>
                      <button
                        type="button"
                        onClick={() => setDrawTarget('gameplay')}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          drawTarget === 'gameplay'
                            ? 'bg-[#B8FF3B] text-[#090A0D]'
                            : 'border border-white/15 bg-[#090A0D] text-slate-300'
                        }`}
                      >
                        2. Draw Gameplay Box
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setFacecamPosition('bottom-left');
                        onUpdateClip(activeClip.id, (c) => ({
                          ...c,
                          facecamPosition: 'bottom-left',
                          facecamBox: undefined,
                          gameplayBox: undefined,
                        }));
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-400 mb-2">
                    Click & drag on the source 16:9 frame below to draw your exact{' '}
                    <span className={drawTarget === 'facecam' ? 'text-[#FF3E9D] font-semibold' : 'text-[#B8FF3B] font-semibold'}>
                      {drawTarget === 'facecam' ? 'Facecam Area' : 'Gameplay Area'}
                    </span>
                    .
                  </p>

                  {(() => {
                    const fBox = getFacecamCropBox(facecamPosition, activeClip.facecamBox);
                    const gBox = getGameplayCropBox(facecamPosition, activeClip.gameplayBox);
                    return (
                      <div
                        ref={boxCanvasRef}
                        onPointerDown={(e) => {
                          e.currentTarget.setPointerCapture(e.pointerId);
                          const pt = getPointerNormalized(e);
                          setDragOrigin(pt);
                        }}
                        onPointerMove={(e) => {
                          if (!dragOrigin) return;
                          applyCustomBox(dragOrigin, getPointerNormalized(e));
                        }}
                        onPointerUp={(e) => {
                          if (dragOrigin) {
                            applyCustomBox(dragOrigin, getPointerNormalized(e));
                            setDragOrigin(null);
                          }
                        }}
                        className="relative aspect-video w-full overflow-hidden rounded-lg border border-white/15 bg-black select-none cursor-crosshair"
                      >
                        {project.videoUrl ? (
                          <video
                            src={project.videoUrl}
                            muted
                            playsInline
                            className="h-full w-full object-cover pointer-events-none opacity-80"
                          />
                        ) : project.coverImageUrl ? (
                          <img
                            src={project.coverImageUrl}
                            alt="Source frame"
                            className="h-full w-full object-cover pointer-events-none opacity-80"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-xs text-slate-500">
                            16:9 Source Frame
                          </div>
                        )}

                        {/* Gameplay Box Overlay */}
                        <div
                          className="pointer-events-none absolute border-2 border-[#B8FF3B] bg-[#B8FF3B]/10"
                          style={{
                            left: `${gBox.x * 100}%`,
                            top: `${gBox.y * 100}%`,
                            width: `${gBox.w * 100}%`,
                            height: `${gBox.h * 100}%`,
                          }}
                        >
                          <span className="absolute left-1 top-1 rounded bg-[#B8FF3B] px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#090A0D]">
                            Gameplay
                          </span>
                        </div>

                        {/* Facecam Box Overlay */}
                        {fBox && (
                          <div
                            className="pointer-events-none absolute border-2 border-[#FF3E9D] bg-[#FF3E9D]/15"
                            style={{
                              left: `${fBox.x * 100}%`,
                              top: `${fBox.y * 100}%`,
                              width: `${fBox.w * 100}%`,
                              height: `${fBox.h * 100}%`,
                            }}
                          >
                            <span className="absolute left-1 top-1 rounded bg-[#FF3E9D] px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">
                              Facecam
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          )}

          <VideoPreviewStage
            videoUrl={project.videoUrl}
            coverImageUrl={project.coverImageUrl}
            clip={activeClip}
            aspectRatio={aspectRatio}
            reframeMode={reframeMode}
            reframeFocusX={activeClip.reframeFocusX}
            facecamPosition={facecamPosition}
            facecamBox={activeClip.facecamBox}
            gameplayBox={activeClip.gameplayBox}
            captionTheme={captionTheme}
            showSafeZone={showSafeZone}
            currentTime={currentTime}
            isPlaying={isPlaying}
            isMuted={isMuted}
            onTimeUpdate={setCurrentTime}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onRestart={() => {
              setCurrentTime(activeClip.startSec);
              setIsPlaying(true);
            }}
            onToggleMute={() => setIsMuted((m) => !m)}
            onSeek={(t) => setCurrentTime(t)}
            onChangeBounds={(newStart, newEnd) => {
              onUpdateClip(activeClip.id, (c) => ({
                ...c,
                startSec: newStart,
                endSec: newEnd,
              }));
              setCurrentTime(newStart);
            }}
          />

          <button
            type="button"
            onClick={onGoToExports}
            className="mt-3 text-xs text-slate-400 hover:text-[#B8FF3B] transition-colors"
          >
            View rendered downloads in Exports Queue
          </button>
        </section>

        {/* Column 3: Inspector (Transcript, Virality, Social, Design) */}
        <aside className="rounded-xl border border-white/10 bg-[#12141A] p-4">
          <div className="mb-4 grid grid-cols-4 gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
            {(
              [
                { id: 'transcript', label: 'Script', icon: FileText },
                { id: 'virality', label: 'Score', icon: BarChart2 },
                { id: 'social', label: 'Social', icon: Share2 },
                { id: 'design', label: 'Style', icon: Sliders },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInspectorTab(tab.id)}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    inspectorTab === tab.id
                      ? 'bg-[#1D212B] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Tab 1: Editable Transcript & Seek */}
          {inspectorTab === 'transcript' && (
            <div className="space-y-2.5 max-h-[620px] overflow-y-auto pr-1">
              <p className="text-xs text-slate-400 mb-2">
                Click a timestamp to seek, or edit any caption phrase directly.
              </p>
              {activeClip.segments.map((seg) => {
                const isActiveSeg =
                  currentTime >= seg.startSec && currentTime <= seg.endSec;
                return (
                  <div
                    key={seg.id}
                    className={`rounded-lg border p-3 transition-colors ${
                      isActiveSeg
                        ? 'border-[#B8FF3B]/50 bg-[#191D26]'
                        : 'border-white/10 bg-[#090A0D]'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-mono-tabular">
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentTime(seg.startSec);
                          setIsPlaying(true);
                        }}
                        className="text-[#B8FF3B] hover:underline"
                      >
                        {formatTimecode(seg.startSec)} – {formatTimecode(seg.endSec)}
                      </button>
                      {seg.speaker && (
                        <span className="text-slate-400">{seg.speaker}</span>
                      )}
                    </div>
                    <textarea
                      rows={2}
                      value={seg.text}
                      onChange={(e) =>
                        handleSegmentTextEdit(seg.id, e.target.value)
                      }
                      aria-label={`Caption text at ${formatTimecode(seg.startSec)}`}
                      className="w-full resize-none bg-transparent text-sm text-slate-100 leading-relaxed focus:outline-none"
                    />
                  </div>
                );
              })}
            </div>
          )}

          {/* Tab 2: Virality Score Breakdown + Hook Rewriter */}
          {inspectorTab === 'virality' && (
            <div className="space-y-5">
              <div className="rounded-lg border border-white/10 bg-[#090A0D] p-4">
                <div className="flex items-baseline justify-between mb-3">
                  <span className="text-xs font-medium text-slate-400">
                    Overall Virality Index
                  </span>
                  <span
                    className={`font-mono-tabular text-2xl font-bold ${scoreTone(
                      activeClip.virality.overall
                    )}`}
                  >
                    {activeClip.virality.overall}/100
                  </span>
                </div>

                <div className="space-y-2.5 text-xs">
                  {(
                    [
                      { label: 'Opening Hook', val: activeClip.virality.hook },
                      { label: 'Narrative Flow', val: activeClip.virality.flow },
                      { label: 'Engagement Trigger', val: activeClip.virality.engagement },
                      { label: 'Topic Trend Fit', val: activeClip.virality.trend },
                    ] as const
                  ).map((metric) => (
                    <div key={metric.label}>
                      <div className="flex justify-between mb-1">
                        <span className="text-slate-300">{metric.label}</span>
                        <span className="font-mono-tabular text-white">
                          {metric.val}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#B8FF3B]"
                          style={{ width: `${metric.val}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-lg border border-white/10 bg-[#090A0D] p-4">
                <p className="text-xs font-medium text-slate-300 mb-1.5">
                  Editorial Rationale
                </p>
                <p className="text-xs leading-relaxed text-slate-400">
                  {activeClip.virality.rationale}
                </p>
              </div>

              <div className="rounded-lg border border-white/10 bg-[#090A0D] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Zap className="h-3.5 w-3.5 text-[#B8FF3B]" />
                    <span className="text-xs font-semibold text-white">
                      Viral Moment Highlighting
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Enable viral highlight editing"
                    checked={Boolean(activeClip.viralEdit ? activeClip.viralEdit.enabled : true)}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      onUpdateClip(activeClip.id, (c) => ({
                        ...c,
                        viralEdit: {
                          enabled,
                          hookBanner: c.viralEdit?.hookBanner || c.title.slice(0, 32).toUpperCase(),
                          peakMoment: c.viralEdit?.peakMoment || {
                            startSec: Number((c.startSec + (c.endSec - c.startSec) * 0.5).toFixed(2)),
                            endSec: Number((c.startSec + (c.endSec - c.startSec) * 0.72).toFixed(2)),
                            label: 'INSANE MOMENT!',
                          },
                          ctaLine: c.viralEdit?.ctaLine || 'SUBSCRIBE FOR DAILY CLIPS',
                        },
                      }));
                    }}
                    className="accent-[#B8FF3B] h-4 w-4 cursor-pointer"
                  />
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Auto-adds opening hook banner, 1.14x punch-in zoom on the peak climax, retention progress bar, vivid OLED color pop, and broadcast audio boost.
                </p>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Opening Hook Banner (0–3s)
                  </label>
                  <input
                    type="text"
                    value={activeClip.viralEdit?.hookBanner || ''}
                    onChange={(e) =>
                      onUpdateClip(activeClip.id, (c) => ({
                        ...c,
                        viralEdit: {
                          enabled: c.viralEdit?.enabled ?? true,
                          hookBanner: e.target.value,
                          retentionTeaser: c.viralEdit?.retentionTeaser,
                          peakMoment: c.viralEdit?.peakMoment,
                          ctaLine: c.viralEdit?.ctaLine,
                        },
                      }))
                    }
                    placeholder="WAIT FOR THE ENDING..."
                    className="w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Mid-Clip Curiosity Teaser (keeps viewers watching)
                  </label>
                  <input
                    type="text"
                    value={activeClip.viralEdit?.retentionTeaser || ''}
                    onChange={(e) =>
                      onUpdateClip(activeClip.id, (c) => ({
                        ...c,
                        viralEdit: {
                          enabled: c.viralEdit?.enabled ?? true,
                          hookBanner: c.viralEdit?.hookBanner || '',
                          retentionTeaser: e.target.value,
                          peakMoment: c.viralEdit?.peakMoment,
                          ctaLine: c.viralEdit?.ctaLine,
                        },
                      }))
                    }
                    placeholder="IT GETS 10X CRAZIER..."
                    className="w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
                  />
                </div>

                {activeClip.viralEdit?.peakMoment && (
                  <div className="space-y-1.5 pt-1 border-t border-white/10">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">
                        Peak Climax ({formatTimecode(activeClip.viralEdit.peakMoment.startSec)} – {formatTimecode(activeClip.viralEdit.peakMoment.endSec)})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentTime(activeClip.viralEdit!.peakMoment!.startSec);
                          setIsPlaying(true);
                        }}
                        className="font-medium text-[#B8FF3B] hover:underline"
                      >
                        Jump to Peak
                      </button>
                    </div>
                    <input
                      type="text"
                      value={activeClip.viralEdit.peakMoment.label}
                      onChange={(e) =>
                        onUpdateClip(activeClip.id, (c) => ({
                          ...c,
                          viralEdit: {
                            enabled: c.viralEdit?.enabled ?? true,
                            hookBanner: c.viralEdit?.hookBanner || '',
                            ctaLine: c.viralEdit?.ctaLine,
                            peakMoment: c.viralEdit?.peakMoment
                              ? { ...c.viralEdit.peakMoment, label: e.target.value }
                              : undefined,
                          },
                        }))
                      }
                      placeholder="NO WAY!!"
                      className="w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-white/10 bg-[#090A0D] p-4">
                <p className="text-xs font-medium text-slate-300 mb-1.5">
                  Opening Hook Line
                </p>
                <p className="text-sm font-medium text-white leading-snug mb-3">
                  “{activeClip.hookLine}”
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={isRewritingHook}
                    onClick={() => handleRewriteHook('stronger curiosity gap')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#191D26] px-3 py-1.5 text-xs font-medium text-white hover:border-[#B8FF3B]/50 disabled:opacity-50"
                  >
                    {isRewritingHook ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3 text-[#B8FF3B]" />
                    )}
                    Punch Up Hook
                  </button>
                  <button
                    type="button"
                    disabled={isRewritingHook}
                    onClick={() => handleRewriteHook('more contrarian and direct')}
                    className="rounded-lg border border-white/15 bg-[#191D26] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white disabled:opacity-50"
                  >
                    Make Contrarian
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tab 3: Social Copy Generator & AI Thumbnail */}
          {inspectorTab === 'social' && (
            <div className="space-y-4 max-h-[620px] overflow-y-auto pr-1">
              {/* Per-Short AI Thumbnail Generator */}
              <div className="rounded-lg border border-white/10 bg-[#090A0D] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-200">
                    <ImageIcon className="h-3.5 w-3.5 text-[#B8FF3B]" />
                    AI YouTube Thumbnail
                  </span>
                  <button
                    type="button"
                    disabled={generatingThumbId === activeClip.id}
                    onClick={() => void handleGenerateThumbnail(activeClip, undefined, Math.floor(Math.random() * 1000))}
                    className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-[#191D26] px-2.5 py-1 text-[11px] font-medium text-white hover:border-[#B8FF3B]/60 disabled:opacity-50"
                  >
                    {generatingThumbId === activeClip.id ? (
                      <Loader2 className="h-3 w-3 animate-spin text-[#B8FF3B]" />
                    ) : (
                      <RefreshCw className="h-3 w-3 text-[#B8FF3B]" />
                    )}
                    {clipThumbnails[activeClip.id] ? 'New Variant' : 'Generate'}
                  </button>
                </div>
                {clipThumbnails[activeClip.id] ? (
                  <img
                    src={clipThumbnails[activeClip.id]}
                    alt={`Thumbnail for ${activeClip.title}`}
                    className="w-full aspect-video rounded-md border border-white/10 object-cover"
                  />
                ) : (
                  <div className="flex aspect-video w-full flex-col items-center justify-center rounded-md border border-dashed border-white/15 bg-[#12141A] p-3 text-center">
                    <p className="text-[11px] text-slate-400">
                      Auto-generated from this Short’s peak moment on export & YouTube upload, or click Generate to preview now.
                    </p>
                  </div>
                )}
              </div>

              {/* High-CTR Title Options */}
              {activeClip.social.viralTitles && activeClip.social.viralTitles.length > 0 && (
                <div className="rounded-lg border border-white/10 bg-[#090A0D] p-3.5 space-y-2">
                  <span className="block text-xs font-medium text-slate-400">
                    High-CTR Title Options (Click to Apply)
                  </span>
                  <div className="space-y-1.5">
                    {activeClip.social.viralTitles.map((titleOpt, idx) => {
                      const isCurrent = activeClip.social.youtubeTitle === titleOpt;
                      return (
                        <button
                          key={`${idx}-${titleOpt}`}
                          type="button"
                          onClick={() =>
                            onUpdateClip(activeClip.id, (c) => ({
                              ...c,
                              title: titleOpt,
                              social: { ...c.social, youtubeTitle: titleOpt },
                            }))
                          }
                          className={`w-full text-left rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
                            isCurrent
                              ? 'border-[#B8FF3B]/60 bg-[#191D26] text-[#B8FF3B]'
                              : 'border-white/10 bg-[#12141A] text-slate-200 hover:border-white/25'
                          }`}
                        >
                          {titleOpt}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Pinned Comment Engagement Trigger */}
              {activeClip.social.pinnedComment && (
                <div className="rounded-lg border border-[#B8FF3B]/25 bg-[#090A0D] p-3.5">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-medium text-[#B8FF3B]">
                      Pinned Comment (Boosts Algorithm)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy('pinned', activeClip.social.pinnedComment || '')
                      }
                      className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-[#B8FF3B]"
                    >
                      {copiedKey === 'pinned' ? (
                        <>
                          <Check className="h-3 w-3 text-[#B8FF3B]" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-200">
                    {activeClip.social.pinnedComment}
                  </p>
                </div>
              )}

              {(
                [
                  {
                    key: 'yt',
                    label: 'YouTube Shorts Title',
                    value: activeClip.social.youtubeTitle,
                  },
                  {
                    key: 'tt',
                    label: 'TikTok & Reels Caption',
                    value: activeClip.social.tiktokCaption,
                  },
                  {
                    key: 'li',
                    label: 'LinkedIn Post Copy',
                    value: activeClip.social.linkedinPost,
                  },
                ] as const
              ).map((item) => (
                <div
                  key={item.key}
                  className="rounded-lg border border-white/10 bg-[#090A0D] p-3.5"
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-medium text-slate-400">
                      {item.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(item.key, item.value)}
                      className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-[#B8FF3B]"
                    >
                      {copiedKey === item.key ? (
                        <>
                          <Check className="h-3 w-3 text-[#B8FF3B]" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-200">
                    {item.value}
                  </p>
                </div>
              ))}

              <div className="rounded-lg border border-white/10 bg-[#090A0D] p-3.5">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-medium text-slate-400">
                    Hashtags
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'tags',
                        activeClip.social.hashtags.map((h) => `#${h}`).join(' ')
                      )
                    }
                    className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-[#B8FF3B]"
                  >
                    {copiedKey === 'tags' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="font-mono-tabular text-xs text-slate-300">
                  {activeClip.social.hashtags.map((h) => `#${h}`).join(' · ')}
                </p>
              </div>
            </div>
          )}

          {/* Tab 4: Caption Design & Speaker Framing */}
          {inspectorTab === 'design' && (
            <div className="space-y-5">
              <div>
                <span className="block text-xs font-medium text-slate-300 mb-2">
                  Caption Style (NeonClipping Presets)
                </span>
                <div className="grid grid-cols-1 gap-2 max-h-[250px] overflow-y-auto pr-1">
                  {CAPTION_STYLE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        onUpdateCaptionTheme({
                          ...captionTheme,
                          styleId: preset.id,
                          accentColor: preset.defaultAccent,
                        })
                      }
                      className={`text-left rounded-lg border px-3 py-2 transition-colors ${
                        captionTheme.styleId === preset.id
                          ? 'border-[#B8FF3B]/60 bg-[#191D26]'
                          : 'border-white/10 bg-[#090A0D] hover:border-white/25'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-white">
                          {preset.label}
                        </span>
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: preset.defaultAccent }}
                        />
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {preset.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-300 mb-1.5">
                  Caption Language
                </span>
                <select
                  value={captionTheme.language || 'auto'}
                  onChange={(e) =>
                    onUpdateCaptionTheme({
                      ...captionTheme,
                      language: e.target.value as CaptionThemeConfig['language'],
                    })
                  }
                  className="w-full rounded-lg border border-white/15 bg-[#090A0D] px-3 py-2 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
                >
                  {CAPTION_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-300 mb-2">
                  Active Word Highlight
                </span>
                <div className="flex items-center gap-2.5">
                  {ACCENT_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.value}
                      type="button"
                      aria-label={swatch.label}
                      onClick={() =>
                        onUpdateCaptionTheme({
                          ...captionTheme,
                          accentColor: swatch.value,
                        })
                      }
                      className={`h-7 w-7 rounded-full border-2 transition-transform ${
                        captionTheme.accentColor === swatch.value
                          ? 'border-white scale-110'
                          : 'border-transparent opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: swatch.value }}
                    />
                  ))}
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-300 mb-2">
                  Vertical Position
                </span>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
                  {(['top', 'middle', 'bottom'] as const).map((pos) => (
                    <button
                      key={pos}
                      type="button"
                      onClick={() =>
                        onUpdateCaptionTheme({ ...captionTheme, position: pos })
                      }
                      className={`rounded-md py-1.5 text-xs font-medium capitalize transition-colors ${
                        captionTheme.position === pos
                          ? 'bg-[#1D212B] text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {pos}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-slate-300">Font Scale</span>
                  <span className="font-mono-tabular text-slate-400">
                    {Math.round(captionTheme.fontScale * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.85}
                  max={1.3}
                  step={0.05}
                  value={captionTheme.fontScale}
                  onChange={(e) =>
                    onUpdateCaptionTheme({
                      ...captionTheme,
                      fontScale: Number(e.target.value),
                    })
                  }
                  className="w-full accent-[#B8FF3B]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-slate-300">Speaker Crop Pan (X)</span>
                  <span className="font-mono-tabular text-slate-400">
                    {activeClip.reframeFocusX}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={activeClip.reframeFocusX}
                  onChange={(e) =>
                    onUpdateClip(activeClip.id, (c) => ({
                      ...c,
                      reframeFocusX: Number(e.target.value),
                    }))
                  }
                  className="w-full accent-[#B8FF3B]"
                />
              </div>

              <div className="space-y-2.5 pt-2 border-t border-white/10">
                <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                  <span>All-Caps Kinetic Style</span>
                  <input
                    type="checkbox"
                    checked={captionTheme.uppercase}
                    onChange={(e) =>
                      onUpdateCaptionTheme({
                        ...captionTheme,
                        uppercase: e.target.checked,
                      })
                    }
                    className="accent-[#B8FF3B] h-4 w-4"
                  />
                </label>

                <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                  <span>Show Speaker Label</span>
                  <input
                    type="checkbox"
                    checked={captionTheme.showSpeakerLabel}
                    onChange={(e) =>
                      onUpdateCaptionTheme({
                        ...captionTheme,
                        showSpeakerLabel: e.target.checked,
                      })
                    }
                    className="accent-[#B8FF3B] h-4 w-4"
                  />
                </label>

                <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                  <span>Social Safe-Zone Guides (9:16)</span>
                  <input
                    type="checkbox"
                    checked={showSafeZone}
                    onChange={(e) => setShowSafeZone(e.target.checked)}
                    className="accent-[#B8FF3B] h-4 w-4"
                  />
                </label>
              </div>
            </div>
          )}
        </aside>
      </div>
    </main>
  );
};
