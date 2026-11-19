import React, { useState } from 'react';
import {
  Download,
  ExternalLink,
  Film,
  Loader2,
  Play,
  Subtitles,
  UploadCloud,
  X,
} from 'lucide-react';
import type { ExportedClipItem } from '../types/studio';
import { formatDurationCompact, formatFileSize } from '../utils/timecode';
import {
  getYouTubeAccessToken,
  signInWithYouTube,
  uploadVideoToYouTubeDirect,
} from '../utils/youtubeAuth';

interface ExportsViewProps {
  exportsList: ExportedClipItem[];
  onBackToEditor: () => void;
  onUpdateExportItem?: (id: string, updater: (item: ExportedClipItem) => ExportedClipItem) => void;
}

export const ExportsView: React.FC<ExportsViewProps> = ({
  exportsList,
  onBackToEditor,
  onUpdateExportItem,
}) => {
  const [previewItem, setPreviewItem] = useState<ExportedClipItem | null>(null);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [confirmUploadItem, setConfirmUploadItem] = useState<ExportedClipItem | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const downloadSrt = (item: ExportedClipItem) => {
    const blob = new Blob([item.srtContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${item.clipTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const executeYouTubeUpload = async (item: ExportedClipItem) => {
    setConfirmUploadItem(null);
    setUploadError(null);
    setUploadingId(item.id);

    try {
      let token = getYouTubeAccessToken();
      if (!token) {
        const authRes = await signInWithYouTube();
        token = authRes.accessToken;
      }

      const blob = await fetch(item.blobUrl).then((r) => r.blob());
      const data = await uploadVideoToYouTubeDirect({
        accessToken: token,
        videoBlob: blob,
        title: item.clipTitle,
        description: `Exported from ${item.projectTitle} using FrameCut.`,
        tags: ['Shorts', 'FrameCut', 'Clips'],
        privacyStatus: 'private',
      });

      onUpdateExportItem?.(item.id, (prev) => ({
        ...prev,
        uploadedTo: [
          ...(prev.uploadedTo || []),
          {
            platform: 'youtube',
            url: data.shortsUrl || data.url || '',
            videoId: data.videoId || '',
            uploadedAt: new Date().toISOString(),
          },
        ],
      }));
    } catch (err: any) {
      setUploadError(err?.message || 'YouTube upload failed.');
    } finally {
      setUploadingId(null);
    }
  };

  return (
    <main className="mx-auto max-w-[1440px] px-6 py-10">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Exported Clips
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Rendered YouTube-ready `.mp4` and `.webm` clips with burned-in animated captions, `.srt` subtitle tracks, and direct YouTube publishing.
          </p>
        </div>

        <button
          type="button"
          onClick={onBackToEditor}
          className="rounded-lg border border-white/15 bg-[#12141A] px-4 py-2 text-xs font-medium text-white hover:border-white/30 whitespace-nowrap shrink-0"
        >
          Return to Clip Editor
        </button>
      </div>

      {uploadError && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200"
        >
          <span>{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="underline hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {exportsList.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-white/10 bg-[#12141A] py-20 px-6 text-center">
          <Film className="h-8 w-8 text-slate-500 mb-3" />
          <h2 className="font-display text-lg font-semibold text-white mb-1">
            No clips exported yet
          </h2>
          <p className="text-xs text-slate-400 max-w-md mb-5">
            Select any clip in the Clip Editor or start a Live Monitor session to render reframed videos with animated captions.
          </p>
          <button
            type="button"
            onClick={onBackToEditor}
            className="rounded-lg bg-[#B8FF3B] px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63]"
          >
            Go to Clip Editor
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#12141A]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/10 text-xs text-slate-400">
                <th className="py-3.5 px-5 font-medium">Clip Title</th>
                <th className="py-3.5 px-4 font-medium">Project</th>
                <th className="py-3.5 px-4 font-medium">Frame</th>
                <th className="py-3.5 px-4 font-medium text-right">Duration</th>
                <th className="py-3.5 px-4 font-medium text-right">Score</th>
                <th className="py-3.5 px-4 font-medium text-right">Size</th>
                <th className="py-3.5 px-5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10 text-sm">
              {exportsList.map((item) => {
                const ytUpload = item.uploadedTo?.find((u) => u.platform === 'youtube');
                return (
                  <tr key={item.id} className="hover:bg-white/[0.02]">
                    <td className="py-3.5 px-5 font-medium text-white">
                      {item.clipTitle}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-400">
                      {item.projectTitle}
                    </td>
                    <td className="py-3.5 px-4 font-mono-tabular text-xs text-slate-300">
                      {item.aspectRatio}
                    </td>
                    <td className="py-3.5 px-4 font-mono-tabular text-xs text-slate-300 text-right">
                      {formatDurationCompact(item.durationSec)}
                    </td>
                    <td className="py-3.5 px-4 font-mono-tabular text-xs text-[#16A34A] text-right">
                      {item.viralityScore}/100
                    </td>
                    <td className="py-3.5 px-4 font-mono-tabular text-xs text-slate-400 text-right">
                      {formatFileSize(item.fileSizeBytes)}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPreviewItem(item)}
                          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#090A0D] px-2.5 py-1.5 text-xs text-slate-200 hover:border-white/30"
                        >
                          <Play className="h-3 w-3" />
                          Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadSrt(item)}
                          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#090A0D] px-2.5 py-1.5 text-xs text-slate-200 hover:border-white/30"
                        >
                          <Subtitles className="h-3 w-3" />
                          .SRT
                        </button>
                        {(() => {
                          const isMp4 = (item.mimeType || '').includes('mp4');
                          return (
                            <a
                              href={item.blobUrl}
                              download={`${item.clipTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${isMp4 ? 'mp4' : 'webm'}`}
                              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#090A0D] px-2.5 py-1.5 text-xs text-slate-200 hover:border-white/30"
                            >
                              <Download className="h-3 w-3" />
                              {isMp4 ? '.MP4' : '.WebM'}
                            </a>
                          );
                        })()}
                        {ytUpload ? (
                          <a
                            href={ytUpload.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md bg-[#16A34A]/20 px-2.5 py-1.5 text-xs font-medium text-[#4ADE80]"
                          >
                            YouTube
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <button
                            type="button"
                            disabled={uploadingId === item.id}
                            onClick={() => setConfirmUploadItem(item)}
                            className="inline-flex items-center gap-1 rounded-md bg-[#B8FF3B] px-2.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-50"
                          >
                            {uploadingId === item.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <UploadCloud className="h-3 w-3" />
                            )}
                            Upload YT
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Playback Modal */}
      {previewItem && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
        >
          <div className="w-full max-w-lg rounded-xl border border-white/15 bg-[#12141A] p-5">
            <div className="mb-4 flex items-center justify-between gap-4">
              <h3 className="font-display text-base font-semibold text-white truncate">
                {previewItem.clipTitle}
              </h3>
              <button
                type="button"
                aria-label="Close preview"
                onClick={() => setPreviewItem(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex justify-center rounded-lg bg-black p-2">
              <video
                src={previewItem.blobUrl}
                controls
                autoPlay
                playsInline
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (!Number.isFinite(v.duration) || v.duration <= 0) {
                    const onUpdate = () => {
                      v.removeEventListener('timeupdate', onUpdate);
                      v.currentTime = 0;
                    };
                    v.addEventListener('timeupdate', onUpdate);
                    v.currentTime = 1e10;
                  }
                }}
                className="max-h-[65vh] rounded"
              />
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for YouTube Upload */}
      {confirmUploadItem && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-xl border border-white/15 bg-[#12141A] p-6">
            <h3 className="font-display text-lg font-semibold text-white mb-2">
              Upload "{confirmUploadItem.clipTitle}" to YouTube?
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed mb-6">
              This will transcode and upload your {confirmUploadItem.aspectRatio} clip to your linked YouTube channel as a Private draft.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmUploadItem(null)}
                className="rounded-lg border border-white/15 bg-[#090A0D] px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeYouTubeUpload(confirmUploadItem)}
                className="rounded-lg bg-[#B8FF3B] px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63]"
              >
                Confirm & Upload
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
