import React, { useMemo, useState } from 'react';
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
} from 'lucide-react';
import type {
  AspectRatio,
  CaptionStyleId,
  CaptionThemeConfig,
  ClipCandidate,
  ExportedClipItem,
  ReframeMode,
  StudioProject,
} from '../types/studio';
import { VideoPreviewStage } from './VideoPreviewStage';
import { formatDurationCompact, formatTimecode, generateSrt } from '../utils/timecode';
import { renderAndExportClip } from '../utils/videoExporter';
import { parseApiResponse } from '../utils/safeFetch';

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
  { label: 'Lime', value: '#B8FF3B' },
  { label: 'Amber', value: '#FACC15' },
  { label: 'Sky', value: '#38BDF8' },
  { label: 'Coral', value: '#FB7185' },
  { label: 'Pure White', value: '#FFFFFF' },
];

const CAPTION_PRESETS: { id: CaptionStyleId; label: string; desc: string }[] = [
  { id: 'bold-pop', label: 'Bold Pop', desc: 'High-contrast outline with punchline scale' },
  { id: 'karaoke', label: 'Karaoke Fill', desc: 'Solid highlight block follows every spoken word' },
  { id: 'minimal-editorial', label: 'Minimal Editorial', desc: 'Clean sans-serif with subtle depth shadow' },
  { id: 'broadcast-box', label: 'Broadcast Box', desc: 'Translucent studio plate behind crisp captions' },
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
    activeClip?.recommendedLayout || 'fill'
  );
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
  const [editorError, setEditorError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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
    setEditorError(null);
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

  const handleExportVideo = async () => {
    setEditorError(null);
    setIsPlaying(false);
    setIsExporting(true);
    setExportProgress(0);

    try {
      const result = await renderAndExportClip({
        videoUrl: project.videoUrl,
        coverImageUrl: project.coverImageUrl,
        audioBase64: activeClip.audioBase64,
        startSec: activeClip.startSec,
        endSec: activeClip.endSec,
        aspectRatio,
        reframeMode,
        reframeFocusX: activeClip.reframeFocusX,
        segments: activeClip.segments,
        captionTheme,
        title: activeClip.title,
        onProgress: setExportProgress,
      });

      const blobUrl = URL.createObjectURL(result.blob);
      const srtContent = generateSrt(activeClip.segments, activeClip.startSec);

      onClipExported({
        id: `exp-${Date.now()}`,
        projectTitle: project.title,
        clipTitle: activeClip.title,
        aspectRatio,
        durationSec: result.durationSec,
        viralityScore: activeClip.virality.overall,
        createdAt: new Date().toISOString(),
        blobUrl,
        fileSizeBytes: result.blob.size,
        mimeType: result.mimeType,
        srtContent,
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
            disabled={isExporting}
            className="inline-flex items-center gap-2 rounded-lg bg-[#B8FF3B] px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {isExporting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Rendering {exportProgress}%
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                Export Clip (.mp4)
              </>
            )}
          </button>
        </div>
      </div>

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

            <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#12141A] p-1">
              {(
                [
                  { id: 'fill', label: 'Auto Fill' },
                  { id: 'fit-blur', label: 'Fit + Blur' },
                  { id: 'split', label: 'Split Cam' },
                ] as const
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setReframeMode(mode.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    reframeMode === mode.id
                      ? 'bg-[#1D212B] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          <VideoPreviewStage
            videoUrl={project.videoUrl}
            coverImageUrl={project.coverImageUrl}
            clip={activeClip}
            aspectRatio={aspectRatio}
            reframeMode={reframeMode}
            reframeFocusX={activeClip.reframeFocusX}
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

          {/* Tab 3: Social Copy Generator */}
          {inspectorTab === 'social' && (
            <div className="space-y-4 max-h-[620px] overflow-y-auto pr-1">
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
                  Caption Preset
                </span>
                <div className="grid grid-cols-1 gap-2">
                  {CAPTION_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        onUpdateCaptionTheme({
                          ...captionTheme,
                          styleId: preset.id,
                        })
                      }
                      className={`text-left rounded-lg border px-3.5 py-2.5 transition-colors ${
                        captionTheme.styleId === preset.id
                          ? 'border-[#B8FF3B]/60 bg-[#191D26]'
                          : 'border-white/10 bg-[#090A0D] hover:border-white/25'
                      }`}
                    >
                      <div className="text-xs font-semibold text-white">
                        {preset.label}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {preset.desc}
                      </div>
                    </button>
                  ))}
                </div>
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
