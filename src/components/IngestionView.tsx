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
} from 'lucide-react';
import type {
  AspectRatio,
  ClipLengthPreference,
  StudioProject,
} from '../types/studio';
import { formatDurationCompact } from '../utils/timecode';
import { parseApiResponse } from '../utils/safeFetch';

interface IngestionViewProps {
  projects: StudioProject[];
  onOpenProject: (project: StudioProject) => void;
  onProcessUpload: (
    file: File,
    options: { lengthPreference: ClipLengthPreference; topicFocus: string; aspectRatio: AspectRatio }
  ) => Promise<void>;
  onProcessTranscript: (
    transcript: string,
    title: string,
    options: {
      lengthPreference: ClipLengthPreference;
      topicFocus: string;
      aspectRatio: AspectRatio;
      sourceUrl?: string;
      coverImageUrl?: string;
    }
  ) => Promise<void>;
  isProcessing: boolean;
  processingStep: string;
  errorMsg: string | null;
  onClearError: () => void;
}

type InputTab = 'upload' | 'url' | 'transcript';

export const IngestionView: React.FC<IngestionViewProps> = ({
  projects,
  onOpenProject,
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
  const [topicFocus, setTopicFocus] = useState('');

  // URL tab state
  const [videoUrl, setVideoUrl] = useState('');
  const [urlInfo, setUrlInfo] = useState<{
    title: string;
    author: string;
    thumbnailUrl: string;
    provider: string;
  } | null>(null);
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [urlTranscript, setUrlTranscript] = useState('');

  // Transcript tab state
  const [scriptTitle, setScriptTitle] = useState('');
  const [scriptText, setScriptText] = useState('');

  // Track broken cover images for zero-broken-image fallback
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    onClearError();
    await onProcessUpload(file, { lengthPreference, topicFocus, aspectRatio });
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
      }>(res);
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Could not fetch video metadata.');
      setUrlInfo(parsed.data);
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
      {
        lengthPreference,
        topicFocus,
        aspectRatio,
        sourceUrl: videoUrl.trim(),
        coverImageUrl: urlInfo?.thumbnailUrl || undefined,
      }
    );
  };

  const handleSubmitTranscript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scriptText.trim()) return;
    await onProcessTranscript(
      scriptText,
      scriptTitle.trim() || 'Script Clip Project',
      { lengthPreference, topicFocus, aspectRatio }
    );
  };

  return (
    <main className="mx-auto max-w-[1440px] px-6 py-10">
      {/* Studio Hero + Ingestion Container */}
      <section className="mb-14">
        <div className="mb-8 flex flex-col gap-3 max-w-2xl">
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white [text-wrap:balance]">
            Turn one long recording into ranked, captioned short-form clips.
          </h1>
          <p className="text-[15px] leading-relaxed text-slate-400">
            Upload a video or podcast audio file, paste a video link with transcript, or drop in a script. FrameCut transcribes speech, scores hook retention, reframes for 9:16, and renders ready-to-post clips in your browser.
          </p>
        </div>

        {/* Main Ingestion Panel */}
        <div className="rounded-xl border border-white/10 bg-[#12141A] p-6">
          {/* Source Switcher + Preferences Row */}
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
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
                Upload Media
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
                Video Link + Transcript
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

            {/* Clip Config Controls */}
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 whitespace-nowrap">Length</span>
                <div className="flex items-center rounded-lg bg-[#090A0D] p-1 border border-white/10">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'short', label: '<30s' },
                      { id: 'medium', label: '30-55s' },
                      { id: 'long', label: '60-90s' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLengthPreference(opt.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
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
              placeholder="e.g. pricing strategy, retention hooks, engineering culture"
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
                Extracting speech timing, ranking retention hooks, and generating word-synced captions.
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
                    Audio is compressed cleanly in your browser before transcription. You keep full local video playback for 9:16 reframing and `.webm` export.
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
                      placeholder="https://www.youtube.com/watch?v=..."
                      className="flex-1 rounded-lg border border-white/10 bg-[#090A0D] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleFetchUrl}
                      disabled={fetchingUrl || !videoUrl.trim()}
                      className="rounded-lg border border-white/15 bg-[#1A1D26] px-4 py-2.5 text-xs font-medium text-white hover:bg-[#232734] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {fetchingUrl ? 'Checking Link...' : 'Load Video Info'}
                    </button>
                  </div>

                  {urlInfo && (
                    <div className="flex items-center gap-4 rounded-lg border border-white/10 bg-[#090A0D] p-3">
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
                        </p>
                      </div>
                    </div>
                  )}

                  <div>
                    <label htmlFor="url-transcript" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Paste Transcript or Episode Notes (required for clip extraction)
                    </label>
                    <textarea
                      id="url-transcript"
                      rows={5}
                      value={urlTranscript}
                      onChange={(e) => setUrlTranscript(e.target.value)}
                      placeholder="Paste the YouTube transcript or spoken script here so FrameCut can segment hooks, score virality, and generate studio voiceover previews..."
                      className="w-full rounded-lg border border-white/10 bg-[#090A0D] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#B8FF3B] focus:outline-none"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={urlTranscript.trim().length < 40}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#B8FF3B] px-5 py-2.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      Generate Viral Clips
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
                      placeholder="e.g. Q4 Product Strategy Interview"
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
                      Extract & Score Clips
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
              Open a project to inspect virality breakdowns, edit word-synced captions, synthesize AI studio voice, or export vertical video.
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
