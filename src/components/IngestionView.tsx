import React, { useRef, useState } from 'react';
import {
  Upload,
  Link as LinkIcon,
  FileText,
  ArrowRight,
  Film,
  Loader2,
  AlertCircle,
  Clock,
  Scissors,
  CheckCircle2,
  Radio,
} from 'lucide-react';
import type {
  AspectRatio,
  CaptionLanguage,
  CaptionStyleId,
  CaptionThemeConfig,
  ClipAnalysisMode,
  ClipLengthPreference,
  FacecamPosition,
  ReframeMode,
  StudioProject,
} from '../types/studio';
import { formatDurationCompact } from '../utils/timecode';
import { parseApiResponse } from '../utils/safeFetch';
import {
  CAPTION_LANGUAGE_OPTIONS,
  CAPTION_STYLE_PRESETS,
  FACECAM_PRESETS,
  LAYOUT_OPTIONS,
} from '../utils/facecamLayout';

export interface IngestionClipOptions {
  lengthPreference: ClipLengthPreference;
  topicFocus: string;
  aspectRatio: AspectRatio;
  reframeMode: ReframeMode;
  facecamPosition: FacecamPosition;
  analysisMode: ClipAnalysisMode;
  clipCount: number;
  minLenSec: number;
  maxLenSec: number;
  captionLanguage: CaptionLanguage;
  sourceUrl?: string;
  coverImageUrl?: string;
  durationSec?: number;
}

interface IngestionViewProps {
  projects: StudioProject[];
  captionTheme: CaptionThemeConfig;
  onUpdateCaptionTheme: (theme: CaptionThemeConfig) => void;
  onOpenProject: (project: StudioProject) => void;
  onSwitchToAutoCapture?: () => void;
  onProcessUpload: (file: File, options: IngestionClipOptions) => Promise<void>;
  onProcessTranscript: (
    transcript: string,
    title: string,
    options: IngestionClipOptions
  ) => Promise<void>;
  isProcessing: boolean;
  processingStep: string;
  errorMsg: string | null;
  onClearError: () => void;
}

type InputTab = 'upload' | 'url' | 'transcript';

export const IngestionView: React.FC<IngestionViewProps> = ({
  projects,
  captionTheme,
  onUpdateCaptionTheme,
  onOpenProject,
  onSwitchToAutoCapture,
  onProcessUpload,
  onProcessTranscript,
  isProcessing,
  processingStep,
  errorMsg,
  onClearError,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [activeTab, setActiveTab] = useState<InputTab>('upload');
  const [dragActive, setDragActive] = useState(false);

  const [lengthPreference, setLengthPreference] = useState<ClipLengthPreference>('auto');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [reframeMode, setReframeMode] = useState<ReframeMode>('face-gameplay');
  const [facecamPosition, setFacecamPosition] = useState<FacecamPosition>('bottom-left');
  const [analysisMode, setAnalysisMode] = useState<ClipAnalysisMode>('deep');
  const [clipCount, setClipCount] = useState<number>(4);
  const [minLenSec, setMinLenSec] = useState<number>(20);
  const [maxLenSec, setMaxLenSec] = useState<number>(54);
  const [topicFocus, setTopicFocus] = useState('');

  // URL tab state
  const [videoUrl, setVideoUrl] = useState('');
  const [urlInfo, setUrlInfo] = useState<{
    title: string;
    author: string;
    thumbnailUrl: string;
    provider: string;
    durationSec?: number;
    autoTranscript?: string;
    captionTrackLang?: string;
  } | null>(null);
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [urlTranscript, setUrlTranscript] = useState('');

  // Transcript tab state
  const [scriptTitle, setScriptTitle] = useState('');
  const [scriptText, setScriptText] = useState('');

  // Track broken cover images for zero-broken-image fallback
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const buildOptions = (extra?: Partial<IngestionClipOptions>): IngestionClipOptions => ({
    lengthPreference,
    topicFocus,
    aspectRatio,
    reframeMode,
    facecamPosition,
    analysisMode,
    clipCount,
    minLenSec,
    maxLenSec,
    captionLanguage: captionTheme.language || 'auto',
    ...extra,
  });

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    onClearError();
    await onProcessUpload(file, buildOptions());
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFileSelected(file);
  };

  const handleFetchUrl = async () => {
    if (!videoUrl.trim()) return;
    onClearError();
    setFetchingUrl(true);
    try {
      const res = await fetch('/api/fetch-url-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: videoUrl.trim() }),
      });
      const parsed = await parseApiResponse<{
        title: string;
        author: string;
        thumbnailUrl: string;
        provider: string;
        durationSec?: number;
        autoTranscript?: string;
        captionTrackLang?: string;
      }>(res);
      if (!parsed.ok || !parsed.data) {
        throw new Error(parsed.error || 'Could not fetch video metadata.');
      }
      setUrlInfo(parsed.data);
      if (parsed.data.autoTranscript && !urlTranscript.trim()) {
        setUrlTranscript(parsed.data.autoTranscript);
      }
    } catch (err: any) {
      setUrlInfo({
        title: 'External Video Link',
        author: 'Video Source',
        thumbnailUrl: '',
        provider: 'Web',
      });
      console.warn(err?.message);
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleSubmitUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlTranscript.trim()) return;
    await onProcessTranscript(
      urlTranscript,
      urlInfo?.title || 'Imported Video Link',
      buildOptions({
        sourceUrl: videoUrl.trim(),
        coverImageUrl: urlInfo?.thumbnailUrl || undefined,
        durationSec: urlInfo?.durationSec,
      })
    );
  };

  const handleSubmitTranscript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scriptText.trim()) return;
    await onProcessTranscript(
      scriptText,
      scriptTitle.trim() || 'Script Clip Project',
      buildOptions()
    );
  };

  const applyLengthPreset = (pref: ClipLengthPreference) => {
    setLengthPreference(pref);
    if (pref === 'short') {
      setMinLenSec(15);
      setMaxLenSec(30);
    } else if (pref === 'medium') {
      setMinLenSec(28);
      setMaxLenSec(54);
    } else if (pref === 'long') {
      setMinLenSec(45);
      setMaxLenSec(60);
    } else {
      setMinLenSec(20);
      setMaxLenSec(54);
    }
  };

  return (
    <main className="mx-auto max-w-[1440px] px-6 py-10">
      {/* Studio Hero + Ingestion Container */}
      <section className="mb-14">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-3 max-w-2xl">
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white [text-wrap:balance]">
              Turn one long video or stream into viral Facecam + Gameplay Shorts.
            </h1>
            <p className="text-[15px] leading-relaxed text-slate-400">
              Upload any MP4/MOV/audio recording, paste a YouTube link for auto-captions, or open Auto-Capture to record live streams & pre-recorded videos and auto-publish directly to YouTube Shorts.
            </p>
          </div>
          {onSwitchToAutoCapture && (
            <button
              type="button"
              onClick={onSwitchToAutoCapture}
              className="inline-flex items-center gap-2 rounded-lg border border-[#B8FF3B]/40 bg-[#B8FF3B]/10 px-4 py-2.5 text-xs font-semibold text-[#B8FF3B] hover:bg-[#B8FF3B]/20 transition-colors whitespace-nowrap shrink-0"
            >
              <Radio className="h-3.5 w-3.5" />
              Auto-Capture & YT Shorts Auto-Upload
            </button>
          )}
        </div>

        {/* Main Ingestion Panel */}
        <div className="rounded-xl border border-white/10 bg-[#12141A] p-6">
          {/* Source Switcher + Mode Row */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
            <div className="flex items-center gap-1 rounded-lg bg-[#090A0D] p-1 border border-white/10">
              <button
                type="button"
                onClick={() => setActiveTab('upload')}
                className={`flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'upload'
                    ? 'bg-[#1D212B] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                Upload File
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('url')}
                className={`flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'url'
                    ? 'bg-[#1D212B] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <LinkIcon className="h-3.5 w-3.5" />
                YouTube / Video Link
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('transcript')}
                className={`flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'transcript'
                    ? 'bg-[#1D212B] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                Paste Script
              </button>
            </div>

            {/* Mode, Aspect & Length Quick Controls */}
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 whitespace-nowrap">Mode</span>
                <div className="flex items-center rounded-lg bg-[#090A0D] p-1 border border-white/10">
                  {(
                    [
                      { id: 'fast', label: 'Fast (~2 min)' },
                      { id: 'deep', label: 'Deep (Smarter)' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setAnalysisMode(m.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                        analysisMode === m.id
                          ? 'bg-[#1D212B] text-[#B8FF3B]'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 whitespace-nowrap">Frame</span>
                <div className="flex items-center rounded-lg bg-[#090A0D] p-1 border border-white/10">
                  {(['9:16', '1:1', '16:9'] as AspectRatio[]).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      className={`px-2.5 py-1 text-xs font-mono-tabular rounded-md whitespace-nowrap shrink-0 transition-colors ${
                        aspectRatio === ratio
                          ? 'bg-[#1D212B] text-[#B8FF3B]'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* NeonClipping Format Bar: Layout, Facecam Corner, Clips, Min/Max, Captions */}
          <div className="mb-5 rounded-xl border border-white/10 bg-[#090A0D] p-4 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-3">
              {/* Layout */}
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                  Layout (9:16 Vertical)
                </label>
                <select
                  value={reframeMode}
                  onChange={(e) => setReframeMode(e.target.value as ReframeMode)}
                  className="w-full rounded-lg border border-white/10 bg-[#12141A] px-3 py-2 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
                >
                  {LAYOUT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Caption Style */}
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                  Caption Style
                </label>
                <select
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
                  className="w-full rounded-lg border border-white/10 bg-[#12141A] px-3 py-2 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
                >
                  {CAPTION_STYLE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Caption Language */}
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                  Caption Language
                </label>
                <select
                  value={captionTheme.language || 'auto'}
                  onChange={(e) =>
                    onUpdateCaptionTheme({
                      ...captionTheme,
                      language: e.target.value as CaptionLanguage,
                    })
                  }
                  className="w-full rounded-lg border border-white/10 bg-[#12141A] px-3 py-2 text-xs text-white focus:border-[#B8FF3B] focus:outline-none"
                >
                  {CAPTION_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Clip Count */}
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                  Clips to Make (1–12)
                </label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={clipCount}
                  onChange={(e) =>
                    setClipCount(Math.min(12, Math.max(1, Number(e.target.value) || 4)))
                  }
                  className="w-full rounded-lg border border-white/10 bg-[#12141A] px-3 py-2 text-xs font-mono-tabular text-white focus:border-[#B8FF3B] focus:outline-none"
                />
              </div>

              {/* Min / Max Length */}
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                  Min / Max Length (sec)
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="number"
                    min={10}
                    max={55}
                    value={minLenSec}
                    onChange={(e) =>
                      setMinLenSec(Math.min(maxLenSec - 5, Math.max(10, Number(e.target.value) || 15)))
                    }
                    aria-label="Minimum clip length in seconds"
                    className="w-full rounded-lg border border-white/10 bg-[#12141A] px-2.5 py-2 text-xs font-mono-tabular text-white focus:border-[#B8FF3B] focus:outline-none"
                  />
                  <input
                    type="number"
                    min={15}
                    max={75}
                    value={maxLenSec}
                    onChange={(e) =>
                      setMaxLenSec(Math.min(75, Math.max(minLenSec + 5, Number(e.target.value) || 54)))
                    }
                    aria-label="Maximum clip length in seconds"
                    className="w-full rounded-lg border border-white/10 bg-[#12141A] px-2.5 py-2 text-xs font-mono-tabular text-white focus:border-[#B8FF3B] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Facecam Position Presets + Quick Length Presets */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
              {reframeMode === 'face-gameplay' && aspectRatio === '9:16' ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-400 mr-1">Facecam Position:</span>
                  {FACECAM_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setFacecamPosition(preset.id)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        facecamPosition === preset.id
                          ? 'border-[#FF3E9D]/80 bg-[#FF3E9D]/15 text-[#FF3E9D]'
                          : 'border-white/10 bg-[#12141A] text-slate-300 hover:border-white/25'
                      }`}
                    >
                      {preset.shortLabel}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="text-[11px] text-slate-500">
                  Tip: Choose <strong className="text-slate-300">Face + Gameplay</strong> in 9:16 to stack webcam on top + gameplay below (or draw custom boxes in the Editor).
                </span>
              )}

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'auto', label: 'Auto (20–54s)' },
                    { id: 'short', label: '15–30s' },
                    { id: 'medium', label: '28–54s' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => applyLengthPreset(opt.id)}
                    className={`px-2 py-1 text-[10px] font-medium rounded-md transition-colors ${
                      lengthPreference === opt.id
                        ? 'bg-[#1D212B] text-[#B8FF3B]'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Topic / Keyword Focus */}
          <div className="mb-5">
            <label htmlFor="topic-focus" className="block text-xs font-medium text-slate-300 mb-1.5">
              Optional Topic Filter (comma-separated keywords to prioritize)
            </label>
            <input
              id="topic-focus"
              type="text"
              value={topicFocus}
              onChange={(e) => setTopicFocus(e.target.value)}
              placeholder="e.g. 1v4 clutch, rage moment, heist twist, funny fail"
              className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
            >
              <AlertCircle className="h-4 w-4 text-red-400 mt-0.5 shrink-0" />
              <div className="flex-1">{errorMsg}</div>
              <button
                type="button"
                onClick={onClearError}
                className="text-xs text-red-300 underline hover:text-white shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {isProcessing ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-white/10 bg-[#090A0D] py-14 px-6 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-[#B8FF3B] mb-4" />
              <p className="font-display text-lg font-semibold text-white mb-1">
                {processingStep || 'Analyzing media and scoring viral hooks...'}
              </p>
              <p className="text-xs text-slate-400">
                Extracting speech timing, Hinglish/English captions, acoustic hype spikes, and ranked viral clips.
              </p>
            </div>
          ) : (
            <>
              {activeTab === 'upload' && (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={handleDrop}
                  className={`flex flex-col items-center justify-center rounded-lg border border-dashed py-12 px-6 text-center transition-colors ${
                    dragActive
                      ? 'border-[#B8FF3B] bg-[#B8FF3B]/5'
                      : 'border-white/15 bg-[#090A0D] hover:border-white/30'
                  }`}
                >
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-lg border border-white/10 bg-[#12141A] text-[#B8FF3B]">
                    <Film className="h-5 w-5" />
                  </div>
                  <p className="font-display text-base font-semibold text-white mb-1">
                    Drop an MP4, WebM, MOV, or podcast audio file
                  </p>
                  <p className="text-xs text-slate-400 max-w-md mb-5">
                    Supports Facecam + Gameplay vertical splitting, custom crop boxes, inline Hinglish/Hindi/English word editing, and 100% synced `.mp4` Shorts export.
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*,audio/*"
                    onChange={(e) => void handleFileSelected(e.target.files?.[0])}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#B8FF3B] px-5 py-2.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Choose Video or Audio File
                  </button>
                </div>
              )}

              {activeTab === 'url' && (
                <form onSubmit={handleSubmitUrl} className="space-y-4">
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="url"
                      value={videoUrl}
                      onChange={(e) => setVideoUrl(e.target.value)}
                      placeholder="https://www.youtube.com/watch?v=... or any video link"
                      className="flex-1 rounded-lg border border-white/10 bg-[#090A0D] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleFetchUrl}
                      disabled={fetchingUrl || !videoUrl.trim()}
                      className="rounded-lg border border-white/15 bg-[#1A1D26] px-4 py-2.5 text-xs font-medium text-white hover:bg-[#232734] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {fetchingUrl ? 'Extracting Info & Captions...' : 'Load Video & Captions'}
                    </button>
                  </div>

                  {urlInfo && (
                    <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-white/10 bg-[#090A0D] p-3">
                      <div className="flex items-center gap-4 min-w-0">
                        {urlInfo.thumbnailUrl && !brokenImages[urlInfo.thumbnailUrl] ? (
                          <img
                            src={urlInfo.thumbnailUrl}
                            alt={urlInfo.title}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImages((prev) => ({
                                ...prev,
                                [urlInfo.thumbnailUrl]: true,
                              }))
                            }
                            className="h-14 w-24 rounded object-cover shrink-0"
                          />
                        ) : (
                          <div className="flex h-14 w-24 items-center justify-center rounded bg-[#1A1D26] text-slate-500 shrink-0">
                            <Film className="h-5 w-5" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-white">{urlInfo.title}</p>
                          <p className="text-xs text-slate-400">
                            {urlInfo.author} · {urlInfo.provider}
                            {urlInfo.durationSec ? ` · ${formatDurationCompact(urlInfo.durationSec)}` : ''}
                          </p>
                          {urlInfo.autoTranscript ? (
                            <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#B8FF3B]">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Auto-extracted timed captions ({urlInfo.captionTrackLang || 'auto'}) — ready for 1-click Make Clips!
                            </p>
                          ) : (
                            <p className="mt-1 text-[11px] text-amber-300">
                              No public caption track found — paste transcript below or record full video in Auto-Capture.
                            </p>
                          )}
                        </div>
                      </div>
                      {onSwitchToAutoCapture && (
                        <button
                          type="button"
                          onClick={onSwitchToAutoCapture}
                          className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-[#12141A] px-3 py-1.5 text-[11px] font-medium text-slate-200 hover:border-[#B8FF3B]/60 hover:text-[#B8FF3B] shrink-0"
                        >
                          <Radio className="h-3 w-3" />
                          Record Video & Auto-Upload YT
                        </button>
                      )}
                    </div>
                  )}

                  <div>
                    <label htmlFor="url-transcript" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Timestamped Transcript (auto-filled for YouTube videos with captions, or paste manually)
                    </label>
                    <textarea
                      id="url-transcript"
                      rows={5}
                      value={urlTranscript}
                      onChange={(e) => setUrlTranscript(e.target.value)}
                      placeholder="Click 'Load Video & Captions' above to auto-fill YouTube captions, or paste any transcript here..."
                      className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={urlTranscript.trim().length < 40}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#B8FF3B] px-5 py-2.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      Make Clips
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </form>
              )}

              {activeTab === 'transcript' && (
                <form onSubmit={handleSubmitTranscript} className="space-y-4">
                  <div>
                    <label htmlFor="script-title" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Project Title
                    </label>
                    <input
                      id="script-title"
                      type="text"
                      value={scriptTitle}
                      onChange={(e) => setScriptTitle(e.target.value)}
                      placeholder="e.g. GTA RP Heist Highlight or Podcast Ep. 12"
                      className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="script-body" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Podcast Transcript or Keynote Script
                    </label>
                    <textarea
                      id="script-body"
                      rows={6}
                      value={scriptText}
                      onChange={(e) => setScriptText(e.target.value)}
                      placeholder="Paste a transcript (supports Speaker: Dialogue turns) to identify top clips, score retention hooks, and generate studio voice previews..."
                      className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={scriptText.trim().length < 40}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#B8FF3B] px-5 py-2.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      Make Clips
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </section>

      {/* Studio Library / Sample Projects */}
      <section>
        <div className="mb-5 flex items-baseline justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-semibold text-white">
              Studio Projects
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Open a project to inspect virality breakdowns, draw custom Facecam/Gameplay boxes, edit words inline, or export 9:16 `.mp4` Shorts.
            </p>
          </div>
          <span className="font-mono-tabular text-xs text-slate-400">
            {projects.length} {projects.length === 1 ? 'Project' : 'Projects'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {projects.map((project) => {
            const topScore = Math.max(...project.clips.map((c) => c.virality.overall), 0);
            const hasImage = project.coverImageUrl && !brokenImages[project.coverImageUrl];

            return (
              <button
                key={project.id}
                type="button"
                onClick={() => onOpenProject(project)}
                className="group flex flex-col text-left rounded-xl border border-white/10 bg-[#12141A] overflow-hidden hover:border-white/25 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF3B]"
              >
                <div className="relative aspect-video w-full bg-[#090A0D] overflow-hidden">
                  {hasImage ? (
                    <img
                      src={project.coverImageUrl}
                      alt={project.title}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setBrokenImages((prev) => ({
                          ...prev,
                          [project.coverImageUrl!]: true,
                        }))
                      }
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#151923] to-[#0B0D12] p-4">
                      <Film className="h-7 w-7 text-slate-500 mb-2" />
                      <span className="text-xs text-slate-400 truncate max-w-full">
                        {project.title}
                      </span>
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
                  <div className="absolute bottom-3 left-3.5 right-3.5 flex items-center justify-between text-xs font-mono-tabular text-slate-200">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-slate-300" />
                      {formatDurationCompact(project.durationSec)}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-[#B8FF3B]">
                      <Scissors className="h-3.5 w-3.5" />
                      {project.clips.length} clips
                    </span>
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between p-5">
                  <div>
                    <h3 className="font-display text-base font-semibold text-white group-hover:text-[#B8FF3B] transition-colors line-clamp-2 mb-2">
                      {project.title}
                    </h3>
                    <div className="flex items-center gap-2 text-xs text-slate-400 font-mono-tabular">
                      <span>Top Score {topScore}/100</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {project.speakerCount} {project.speakerCount === 1 ? 'Speaker' : 'Speakers'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{project.sourceType}</span>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </main>
  );
};
