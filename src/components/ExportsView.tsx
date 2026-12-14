import React, { useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  Film,
  Loader2,
  Play,
  Subtitles,
  UploadCloud,
  X,
  RefreshCw,
  Image as ImageIcon,
  ListOrdered,
} from 'lucide-react';
import type { ExportedClipItem } from '../types/studio';
import { formatDurationCompact, formatFileSize } from '../utils/timecode';
import { buildYouTubeDescription, mergeVideoHashtags } from '../utils/hashtags';
import {
  ensureFreshYouTubeToken,
  fetchYouTubeChannelDirect,
  getCachedYouTubeChannel,
  getYouTubeAccessToken,
  isYouTubeAuthExpiredError,
  refreshYouTubeToken,
  signInWithYouTube,
  trySilentRefreshYouTubeToken,
  uploadVideoToYouTubeDirect,
  uploadYouTubeThumbnailDirect,
} from '../utils/youtubeAuth';
import { dataUrlToBlob, generateClipThumbnail } from '../utils/thumbnailGenerator';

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
  const [regeneratingThumbId, setRegeneratingThumbId] = useState<string | null>(null);
  const [uploadingThumbId, setUploadingThumbId] = useState<string | null>(null);
  const [confirmUploadItem, setConfirmUploadItem] = useState<ExportedClipItem | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [batchUploadLimit, setBatchUploadLimit] = useState<number | null>(10);
  const [uploadPrivacy, setUploadPrivacy] = useState<'private' | 'unlisted' | 'public'>('private');
  const [batchUploading, setBatchUploading] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const stopBatchRef = useRef(false);

  const downloadSrt = (item: ExportedClipItem) => {
    const blob = new Blob([item.srtContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${item.clipTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRegenerateThumbnail = async (item: ExportedClipItem): Promise<string | undefined> => {
    setRegeneratingThumbId(item.id);
    try {
      const merged = mergeVideoHashtags({
        gameName: item.gameName,
        streamerName: item.streamerName,
        aiHashtags: item.hashtags,
        sourceTitle: item.projectTitle,
        clipTitle: item.clipTitle,
      });
      const generated = await generateClipThumbnail({
        videoUrl: item.blobUrl,
        facecamImageUrl: item.facecamImageUrl,
        facecamPosition: item.facecamPosition,
        facecamBox: item.facecamBox,
        gameplayBox: item.gameplayBox,
        reframeMode: item.reframeMode,
        aspectRatio: item.aspectRatio,
        title: item.clipTitle,
        hookLine: item.caption,
        gameName: merged.resolvedGame || item.gameName,
        streamerName: merged.resolvedStreamer || item.streamerName,
        clipDurationSec: item.durationSec,
        variationSeed: Date.now() + Math.floor(Math.random() * 9999),
      });
      onUpdateExportItem?.(item.id, (prev) => ({
        ...prev,
        thumbnailDataUrl: generated.dataUrl,
      }));
      if (confirmUploadItem?.id === item.id) {
        setConfirmUploadItem({ ...item, thumbnailDataUrl: generated.dataUrl });
      }
      return generated.dataUrl;
    } catch (err: any) {
      setUploadError(err?.message || 'Thumbnail generation failed.');
      return undefined;
    } finally {
      setRegeneratingThumbId(null);
    }
  };

  const handleUploadThumbnailOnly = async (item: ExportedClipItem, videoId: string) => {
    setUploadError(null);
    setUploadingThumbId(item.id);
    try {
      let token = getYouTubeAccessToken();
      if (!token) {
        const authRes = await signInWithYouTube();
        token = authRes.accessToken;
      }
      let thumbDataUrl = item.thumbnailDataUrl;
      if (!thumbDataUrl) {
        thumbDataUrl = await handleRegenerateThumbnail(item);
      }
      if (!thumbDataUrl) throw new Error('Could not generate thumbnail.');
      const thumbBlob = await dataUrlToBlob(thumbDataUrl);

      let res = await uploadYouTubeThumbnailDirect({
        accessToken: token,
        videoId,
        thumbnailBlob: thumbBlob,
      });
      if (!res.ok && res.needsReauth) {
        const reauth = await signInWithYouTube();
        res = await uploadYouTubeThumbnailDirect({
          accessToken: reauth.accessToken,
          videoId,
          thumbnailBlob: thumbBlob,
        });
      }
      if (!res.ok) {
        setUploadError(res.error || 'Could not upload thumbnail to YouTube.');
      }
      onUpdateExportItem?.(item.id, (prev) => ({
        ...prev,
        thumbnailDataUrl: thumbDataUrl,
        thumbnailUploaded: res.ok,
      }));
    } catch (err: any) {
      setUploadError(err?.message || 'Thumbnail upload failed.');
    } finally {
      setUploadingThumbId(null);
    }
  };

  const executeYouTubeUpload = async (
    item: ExportedClipItem,
    options?: { overrideToken?: string }
  ): Promise<boolean> => {
    setConfirmUploadItem(null);
    setUploadError(null);
    setUploadingId(item.id);

    try {
      let token = options?.overrideToken || null;
      if (!token) {
        const ensured = await ensureFreshYouTubeToken(5);
        token = ensured.token;
      }
      if (!token) {
        const authRes = await refreshYouTubeToken(true).catch(() => signInWithYouTube());
        token = authRes.accessToken;
        await fetchYouTubeChannelDirect(token, authRes.user.email || undefined).catch(() => {});
      } else if (!getCachedYouTubeChannel()) {
        await fetchYouTubeChannelDirect(token).catch(() => {});
      }

      const blob = await fetch(item.blobUrl).then((r) => r.blob());
      const merged = mergeVideoHashtags({
        gameName: item.gameName,
        streamerName: item.streamerName,
        aiHashtags: item.hashtags,
        sourceTitle: item.projectTitle,
        clipTitle: item.clipTitle,
      });
      const description = buildYouTubeDescription({
        caption: item.caption,
        hashtags: merged.hashtags,
        gameName: merged.resolvedGame,
        streamerName: merged.resolvedStreamer,
        fallbackText: `${item.clipTitle} — ${item.projectTitle}`,
        engagementQuestion: item.pinnedComment,
        ctaLine: item.ctaLine,
      });

      // Ensure a unique AI thumbnail exists for this Short before uploading
      let thumbnailBlob: Blob | undefined;
      let resolvedThumbDataUrl = item.thumbnailDataUrl;
      if (resolvedThumbDataUrl) {
        try {
          thumbnailBlob = await dataUrlToBlob(resolvedThumbDataUrl);
        } catch {
          thumbnailBlob = undefined;
        }
      }
      if (!thumbnailBlob) {
        try {
          const generated = await generateClipThumbnail({
            videoUrl: item.blobUrl,
            facecamImageUrl: item.facecamImageUrl,
            facecamPosition: item.facecamPosition,
            facecamBox: item.facecamBox,
            gameplayBox: item.gameplayBox,
            reframeMode: item.reframeMode,
            aspectRatio: item.aspectRatio,
            title: item.clipTitle,
            hookLine: item.caption,
            gameName: merged.resolvedGame || item.gameName,
            streamerName: merged.resolvedStreamer || item.streamerName,
            clipDurationSec: item.durationSec,
            variationSeed: Date.now() + Math.floor(Math.random() * 9999),
          });
          thumbnailBlob = generated.blob;
          resolvedThumbDataUrl = generated.dataUrl;
        } catch {
          // Non-fatal
        }
      }

      const runUpload = (activeToken: string) =>
        uploadVideoToYouTubeDirect({
          accessToken: activeToken,
          videoBlob: blob,
          title: item.clipTitle,
          description,
          tags: merged.youtubeTags,
          privacyStatus: uploadPrivacy,
          thumbnailBlob,
        });

      let data;
      try {
        data = await runUpload(token);
      } catch (firstErr: any) {
        if (isYouTubeAuthExpiredError(firstErr)) {
          const silent = await trySilentRefreshYouTubeToken({ timeoutMs: 8000 });
          if (silent.ok && silent.accessToken) {
            data = await runUpload(silent.accessToken);
          } else {
            const refreshed = await refreshYouTubeToken(true);
            data = await runUpload(refreshed.accessToken);
          }
        } else {
          throw firstErr;
        }
      }

      if (data.thumbnailError) {
        setUploadError(`Video uploaded! Note on thumbnail: ${data.thumbnailError}`);
      }

      onUpdateExportItem?.(item.id, (prev) => ({
        ...prev,
        thumbnailDataUrl: resolvedThumbDataUrl,
        thumbnailUploaded: data.thumbnailUploaded,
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
      return true;
    } catch (err: any) {
      setUploadError(err?.message || 'YouTube upload failed.');
      return false;
    } finally {
      setUploadingId(null);
    }
  };

  const pendingItemsWithNum = exportsList
    .map((item, idx) => ({ item, shortNum: idx + 1 }))
    .filter(({ item }) => !item.uploadedTo?.some((u) => u.platform === 'youtube'));

  const queuedIds = new Set(
    (batchUploadLimit === null
      ? pendingItemsWithNum
      : pendingItemsWithNum.slice(0, batchUploadLimit)
    ).map((entry) => entry.item.id)
  );

  const handleBatchUploadShorts = async () => {
    const batch =
      batchUploadLimit === null
        ? pendingItemsWithNum
        : pendingItemsWithNum.slice(0, batchUploadLimit);
    if (batch.length === 0) return;

    stopBatchRef.current = false;
    setBatchUploading(true);
    setUploadError(null);
    try {
      let token = (await ensureFreshYouTubeToken(5)).token;
      if (!token) {
        const authRes = await refreshYouTubeToken(true).catch(() => signInWithYouTube());
        token = authRes.accessToken;
        await fetchYouTubeChannelDirect(token, authRes.user.email || undefined).catch(() => {});
      } else if (!getCachedYouTubeChannel()) {
        await fetchYouTubeChannelDirect(token).catch(() => {});
      }
      for (let i = 0; i < batch.length; i++) {
        if (stopBatchRef.current) break;
        const { item, shortNum } = batch[i];
        setBatchProgress(`Uploading Short #${shortNum} (${i + 1}/${batch.length})...`);
        // Refresh silently between batch items if token nears expiry
        const ensured = await ensureFreshYouTubeToken(5);
        if (ensured.token) {
          token = ensured.token;
        }
        await executeYouTubeUpload(item, { overrideToken: token || undefined });
        token = getYouTubeAccessToken() || token;
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Could not authenticate with YouTube for batch upload.');
    } finally {
      setBatchUploading(false);
      setBatchProgress(null);
      stopBatchRef.current = false;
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
        <div className="space-y-4">
          {/* Numbered Shorts Upload List Control Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#12141A] px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <ListOrdered className="h-4 w-4 text-[#B8FF3B]" />
                <span className="text-xs font-semibold text-white">
                  Shorts Upload List
                </span>
              </div>
              <span className="font-mono-tabular text-xs text-slate-400">
                Uploaded {exportsList.length - pendingItemsWithNum.length} / {exportsList.length} · Pending {pendingItemsWithNum.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-slate-400 mr-1">Upload count:</span>
                {([1, 2, 3, 5, 10, 15, null] as Array<number | null>).map((preset) => (
                  <button
                    key={preset === null ? 'exp-all' : `exp-${preset}`}
                    type="button"
                    disabled={batchUploading}
                    onClick={() => setBatchUploadLimit(preset)}
                    className={`rounded-md px-2 py-1 font-mono-tabular text-[11px] font-medium transition-colors disabled:opacity-50 ${
                      batchUploadLimit === preset
                        ? 'bg-[#B8FF3B] text-[#090A0D] font-semibold'
                        : 'border border-white/10 bg-[#090A0D] text-slate-300 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {preset === null ? 'All' : preset}
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={99}
                  disabled={batchUploading}
                  aria-label="Custom number of Shorts to batch upload"
                  placeholder="#"
                  value={batchUploadLimit ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (!raw) {
                      setBatchUploadLimit(null);
                      return;
                    }
                    const parsed = parseInt(raw, 10);
                    if (Number.isFinite(parsed) && parsed >= 1) {
                      setBatchUploadLimit(Math.min(99, parsed));
                    }
                  }}
                  className="w-14 rounded-md border border-white/10 bg-[#090A0D] px-2 py-1 font-mono-tabular text-[11px] text-white placeholder-slate-500 focus:border-[#B8FF3B] focus:outline-none disabled:opacity-50"
                />
                <select
                  aria-label="YouTube upload privacy"
                  value={uploadPrivacy}
                  disabled={batchUploading}
                  onChange={(e) => setUploadPrivacy(e.target.value as 'private' | 'unlisted' | 'public')}
                  className="ml-1 rounded-md border border-white/10 bg-[#090A0D] px-2 py-1 text-[11px] font-medium text-slate-200 focus:border-[#B8FF3B] focus:outline-none disabled:opacity-50"
                >
                  <option value="private">Private</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="public">Public</option>
                </select>
              </div>

              {batchUploading ? (
                <div className="inline-flex items-center gap-2 rounded-lg border border-[#B8FF3B]/40 bg-[#B8FF3B]/10 px-3 py-1.5 text-xs text-[#B8FF3B]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{batchProgress || 'Uploading Shorts...'}</span>
                  <button
                    type="button"
                    onClick={() => {
                      stopBatchRef.current = true;
                    }}
                    className="ml-1 rounded bg-red-500/20 px-2 py-0.5 text-[11px] font-semibold text-red-200 hover:bg-red-500/35"
                  >
                    Stop
                  </button>
                </div>
              ) : (
                pendingItemsWithNum.length > 0 && (
                  <button
                    type="button"
                    disabled={uploadingId !== null}
                    onClick={() => void handleBatchUploadShorts()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#B8FF3B] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] disabled:opacity-50"
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload Next{' '}
                    {batchUploadLimit === null
                      ? pendingItemsWithNum.length
                      : Math.min(batchUploadLimit, pendingItemsWithNum.length)}{' '}
                    {(batchUploadLimit === null
                      ? pendingItemsWithNum.length
                      : Math.min(batchUploadLimit, pendingItemsWithNum.length)) === 1
                      ? 'Short'
                      : 'Shorts'}
                  </button>
                )
              )}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#12141A]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-xs text-slate-400">
                  <th className="py-3.5 pl-4 pr-2 font-medium w-14">#</th>
                  <th className="py-3.5 px-4 font-medium">Clip Title</th>
                  <th className="py-3.5 px-4 font-medium">Project</th>
                  <th className="py-3.5 px-4 font-medium">Frame</th>
                  <th className="py-3.5 px-4 font-medium text-right">Duration</th>
                  <th className="py-3.5 px-4 font-medium text-right">Score</th>
                  <th className="py-3.5 px-4 font-medium text-right">Size</th>
                  <th className="py-3.5 px-5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 text-sm">
                {exportsList.map((item, idx) => {
                  const shortNumber = idx + 1;
                  const ytUpload = item.uploadedTo?.find((u) => u.platform === 'youtube');
                  const isQueuedForNextBatch = !ytUpload && queuedIds.has(item.id);
                  return (
                    <tr key={item.id} className="hover:bg-white/[0.02]">
                      <td className="py-3.5 pl-4 pr-2 align-top">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={`inline-flex h-6 min-w-8 items-center justify-center rounded px-1.5 font-mono-tabular text-xs font-bold ${
                              ytUpload
                                ? 'bg-[#16A34A]/20 text-[#4ADE80]'
                                : isQueuedForNextBatch
                                ? 'bg-[#B8FF3B]/15 text-[#B8FF3B] border border-[#B8FF3B]/30'
                                : 'bg-white/5 text-slate-400'
                            }`}
                          >
                            #{shortNumber}
                          </span>
                          {isQueuedForNextBatch && (
                            <span className="text-[9px] font-medium uppercase tracking-wider text-[#B8FF3B]/80">
                              Queued
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-medium text-white">
                      <div className="flex items-start gap-3">
                        {item.thumbnailDataUrl ? (
                          <img
                            src={item.thumbnailDataUrl}
                            alt={`Thumbnail for ${item.clipTitle}`}
                            className="h-12 w-20 rounded border border-white/10 object-cover shrink-0"
                          />
                        ) : (
                          <button
                            type="button"
                            disabled={regeneratingThumbId === item.id}
                            onClick={() => void handleRegenerateThumbnail(item)}
                            className="flex h-12 w-20 shrink-0 flex-col items-center justify-center rounded border border-dashed border-white/15 bg-[#090A0D] text-[10px] text-slate-400 hover:border-[#B8FF3B]/50 hover:text-[#B8FF3B]"
                          >
                            {regeneratingThumbId === item.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#B8FF3B]" />
                            ) : (
                              <>
                                <ImageIcon className="h-3.5 w-3.5 mb-0.5" />
                                Gen Thumb
                              </>
                            )}
                          </button>
                        )}
                        <div className="min-w-0">
                          <div>{item.clipTitle}</div>
                          {(() => {
                            const tags = mergeVideoHashtags({
                              gameName: item.gameName,
                              streamerName: item.streamerName,
                              aiHashtags: item.hashtags,
                              sourceTitle: item.projectTitle,
                              clipTitle: item.clipTitle,
                            }).hashtags;
                            return tags.length > 0 ? (
                              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-normal text-slate-400">
                                {tags.slice(0, 6).map((t) => (
                                  <span key={t} className="text-[#B8FF3B]/80">
                                    #{t}
                                  </span>
                                ))}
                              </div>
                            ) : null;
                          })()}
                          {item.thumbnailUploaded ? (
                            <span className="mt-1 inline-block text-[10px] font-normal text-[#4ADE80]">
                              Custom AI Thumbnail Uploaded
                            </span>
                          ) : ytUpload?.videoId ? (
                            <button
                              type="button"
                              disabled={uploadingThumbId === item.id}
                              onClick={() => void handleUploadThumbnailOnly(item, ytUpload.videoId)}
                              className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-amber-300 hover:underline disabled:opacity-50"
                            >
                              {uploadingThumbId === item.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <UploadCloud className="h-3 w-3" />
                              )}
                              Upload Thumbnail to YT
                            </button>
                          ) : null}
                        </div>
                      </div>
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
            <p className="text-sm text-slate-300 leading-relaxed mb-3">
              This will upload your {confirmUploadItem.aspectRatio} Short and its unique AI-generated thumbnail directly to your logged-in YouTube channel.
            </p>
            <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2">
              <span className="text-xs text-slate-400">YouTube Visibility</span>
              <select
                aria-label="YouTube visibility"
                value={uploadPrivacy}
                onChange={(e) => setUploadPrivacy(e.target.value as 'private' | 'unlisted' | 'public')}
                className="rounded border border-white/15 bg-[#12141A] px-2.5 py-1 text-xs font-medium text-white focus:border-[#B8FF3B] focus:outline-none"
              >
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </div>
            <div className="mb-4 rounded-lg border border-white/10 bg-[#090A0D] p-2.5">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-medium text-slate-400">
                  Short Thumbnail (Auto-Uploaded to YouTube)
                </span>
                <button
                  type="button"
                  disabled={regeneratingThumbId === confirmUploadItem.id}
                  onClick={() => void handleRegenerateThumbnail(confirmUploadItem)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#B8FF3B] hover:underline disabled:opacity-50"
                >
                  {regeneratingThumbId === confirmUploadItem.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  {confirmUploadItem.thumbnailDataUrl ? 'Regenerate' : 'Preview Now'}
                </button>
              </div>
              {confirmUploadItem.thumbnailDataUrl ? (
                <img
                  src={confirmUploadItem.thumbnailDataUrl}
                  alt={`Thumbnail for ${confirmUploadItem.clipTitle}`}
                  className="w-full aspect-video rounded object-cover border border-white/10"
                />
              ) : (
                <p className="text-[11px] text-slate-500">
                  A fresh AI thumbnail will be generated automatically from this Short’s peak frame during upload.
                </p>
              )}
            </div>
            {(() => {
              const previewTags = mergeVideoHashtags({
                gameName: confirmUploadItem.gameName,
                streamerName: confirmUploadItem.streamerName,
                aiHashtags: confirmUploadItem.hashtags,
                sourceTitle: confirmUploadItem.projectTitle,
                clipTitle: confirmUploadItem.clipTitle,
              }).hashtags;
              return previewTags.length > 0 ? (
                <div className="mb-5 rounded-lg border border-white/10 bg-[#090A0D] px-3 py-2 text-xs text-slate-300">
                  <span className="block text-[11px] text-slate-500 mb-1">Hashtags included:</span>
                  <span className="text-[#B8FF3B] break-words">
                    {previewTags.map((h) => `#${h}`).join(' ')}
                  </span>
                </div>
              ) : null;
            })()}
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
