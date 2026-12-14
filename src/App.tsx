import { useEffect, useState } from 'react';
import { TopBar } from './components/TopBar';
import type { StudioView } from './components/TopBar';
import { IngestionView } from './components/IngestionView';
import type { IngestionClipOptions } from './components/IngestionView';
import { LiveMonitorView } from './components/LiveMonitorView';
import { ClipEditorView } from './components/ClipEditorView';
import { TemplatesView } from './components/TemplatesView';
import { ExportsView } from './components/ExportsView';
import { SAMPLE_PROJECTS } from './data/sampleProjects';
import type {
  CaptionThemeConfig,
  ClipCandidate,
  ExportedClipItem,
  LinkedYouTubeChannel,
  StudioProject,
} from './types/studio';
import { prepareMediaForTranscription } from './utils/audioExtractor';
import { parseApiResponse } from './utils/safeFetch';
import {
  fetchYouTubeChannelDirect,
  getCachedYouTubeChannel,
  onYouTubeChannelChanged,
  signInWithYouTube,
  signOutYouTube,
} from './utils/youtubeAuth';

export default function App() {
  const [activeView, setActiveView] = useState<StudioView>('studio');
  const [projects, setProjects] = useState<StudioProject[]>(SAMPLE_PROJECTS);
  const [activeProjectId, setActiveProjectId] = useState<string>(
    SAMPLE_PROJECTS[0].id
  );
  const [exportsList, setExportsList] = useState<ExportedClipItem[]>([]);
  const [isLiveMonitoring, setIsLiveMonitoring] = useState(false);

  const [captionTheme, setCaptionTheme] = useState<CaptionThemeConfig>({
    styleId: 'gta-neon',
    accentColor: '#FF3E9D',
    position: 'bottom',
    fontScale: 1.0,
    uppercase: true,
    showSpeakerLabel: false,
    language: 'auto',
  });

  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStep, setProcessingStep] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [ytChannel, setYtChannel] = useState<LinkedYouTubeChannel | null>(() =>
    getCachedYouTubeChannel()
  );
  const [ytConnecting, setYtConnecting] = useState(false);
  const [ytAuthError, setYtAuthError] = useState<{ message: string; helpUrl?: string } | null>(null);

  useEffect(() => {
    return onYouTubeChannelChanged((channel) => {
      setYtChannel(channel);
      if (channel) setYtAuthError(null);
    });
  }, []);

  const handleConnectYouTubeGlobal = async () => {
    setYtAuthError(null);
    setYtConnecting(true);
    try {
      const { user, accessToken } = await signInWithYouTube();
      const linked = await fetchYouTubeChannelDirect(accessToken, user.email || undefined);
      setYtChannel(linked);
    } catch (err: any) {
      setYtAuthError({
        message: err?.message || 'Google sign-in failed.',
        helpUrl: err?.helpUrl,
      });
    } finally {
      setYtConnecting(false);
    }
  };

  const handleDisconnectYouTubeGlobal = async () => {
    await signOutYouTube();
    setYtChannel(null);
    setYtAuthError(null);
  };

  const activeProject =
    projects.find((p) => p.id === activeProjectId) || projects[0];

  const handleOpenProject = (project: StudioProject) => {
    setProjects((prev) =>
      prev.some((p) => p.id === project.id) ? prev : [project, ...prev]
    );
    setActiveProjectId(project.id);
    setActiveView('editor');
  };

  const handleProcessUpload = async (
    file: File,
    options: IngestionClipOptions
  ) => {
    setErrorMsg(null);
    setIsProcessing(true);

    try {
      setProcessingStep('Extracting compact audio track in browser...');
      const prepared = await prepareMediaForTranscription(file);

      setProcessingStep(
        options.analysisMode === 'fast'
          ? 'Fast mode: transcribing & extracting viral clips...'
          : 'Deep mode: transcribing speech, emotion spikes & ranking viral clips...'
      );
      const formData = new FormData();
      formData.append('media', prepared.blob, prepared.filename);
      formData.append('durationSec', String(prepared.durationSec));
      formData.append('lengthPreference', options.lengthPreference);
      formData.append('sourceTitle', file.name.replace(/\.[^/.]+$/, ''));
      formData.append('captionLanguage', options.captionLanguage || captionTheme.language || 'auto');
      formData.append('mode', options.analysisMode);
      formData.append('clipCount', String(options.clipCount));
      formData.append('minLenSec', String(options.minLenSec));
      formData.append('maxLenSec', String(options.maxLenSec));
      if (options.topicFocus.trim()) {
        formData.append('topicFocus', options.topicFocus.trim());
      }

      const res = await fetch('/api/transcribe', {
        method: 'POST',
        body: formData,
      });
      const parsed = await parseApiResponse(res);
      if (!parsed.ok || !parsed.data) {
        throw new Error(parsed.error || 'Failed to transcribe uploaded media.');
      }
      const data = parsed.data;

      const videoObjectUrl = file.type.startsWith('video/')
        ? URL.createObjectURL(file)
        : undefined;

      const styledClips: ClipCandidate[] = (data.clips || []).map((c: ClipCandidate) => ({
        ...c,
        recommendedLayout: options.reframeMode,
        facecamPosition: options.facecamPosition,
      }));

      const newProject: StudioProject = {
        id: `proj-${Date.now()}`,
        title: data.projectTitle || file.name.replace(/\.[^/.]+$/, ''),
        sourceType: 'upload',
        videoUrl: videoObjectUrl,
        coverImageUrl: videoObjectUrl
          ? undefined
          : '/src/assets/images/sample_podcast_studio_1794931725612.jpg',
        durationSec: data.durationSec || prepared.durationSec,
        speakerCount: data.speakerCount || 1,
        createdAt: new Date().toISOString(),
        fullTranscript: data.transcript || '',
        defaultLayout: options.reframeMode,
        facecamPosition: options.facecamPosition,
        clips: styledClips,
      };

      setProjects((prev) => [newProject, ...prev]);
      setActiveProjectId(newProject.id);
      setActiveView('editor');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to process media file.');
    } finally {
      setIsProcessing(false);
      setProcessingStep('');
    }
  };

  const handleProcessTranscript = async (
    transcript: string,
    title: string,
    options: IngestionClipOptions
  ) => {
    setErrorMsg(null);
    setIsProcessing(true);
    setProcessingStep(
      options.analysisMode === 'fast'
        ? 'Fast mode: segmenting & ranking viral moments...'
        : 'Deep mode: segmenting script & ranking viral moments...'
    );

    try {
      const res = await fetch('/api/analyze-transcript', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript,
          sourceTitle: title,
          durationSec: options.durationSec,
          lengthPreference: options.lengthPreference,
          topicFocus: options.topicFocus.trim() || undefined,
          mode: options.analysisMode,
          clipCount: options.clipCount,
          minLenSec: options.minLenSec,
          maxLenSec: options.maxLenSec,
        }),
      });
      const parsed = await parseApiResponse(res);
      if (!parsed.ok || !parsed.data) {
        throw new Error(parsed.error || 'Failed to analyze transcript.');
      }
      const data = parsed.data;

      const styledClips: ClipCandidate[] = (data.clips || []).map((c: ClipCandidate) => ({
        ...c,
        recommendedLayout: options.reframeMode,
        facecamPosition: options.facecamPosition,
      }));

      const newProject: StudioProject = {
        id: `proj-${Date.now()}`,
        title: data.projectTitle || title,
        sourceType: options.sourceUrl ? 'url' : 'transcript',
        sourceUrl: options.sourceUrl,
        coverImageUrl:
          options.coverImageUrl ||
          '/src/assets/images/sample_creator_desk_1794931725735.jpg',
        durationSec: data.durationSec || options.durationSec || 60,
        speakerCount: data.speakerCount || 1,
        createdAt: new Date().toISOString(),
        fullTranscript: transcript,
        defaultLayout: options.reframeMode,
        facecamPosition: options.facecamPosition,
        clips: styledClips,
      };

      setProjects((prev) => [newProject, ...prev]);
      setActiveProjectId(newProject.id);
      setActiveView('editor');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to analyze transcript.');
    } finally {
      setIsProcessing(false);
      setProcessingStep('');
    }
  };

  const handleUpdateClip = (
    clipId: string,
    updater: (clip: ClipCandidate) => ClipCandidate
  ) => {
    setProjects((prev) =>
      prev.map((proj) => {
        if (proj.id !== activeProject.id) return proj;
        return {
          ...proj,
          clips: proj.clips.map((c) => (c.id === clipId ? updater(c) : c)),
        };
      })
    );
  };

  return (
    <div className="min-h-screen bg-[#090A0D] text-slate-100">
      <TopBar
        activeView={activeView}
        onNavigate={setActiveView}
        onNewProject={() => setActiveView('studio')}
        exportCount={exportsList.length}
        hasActiveProject={Boolean(activeProject)}
        isLiveMonitoring={isLiveMonitoring}
        ytChannel={ytChannel}
        ytConnecting={ytConnecting}
        onConnectYouTube={() => void handleConnectYouTubeGlobal()}
        onDisconnectYouTube={() => void handleDisconnectYouTubeGlobal()}
      />

      {ytAuthError && (
        <div
          role="alert"
          className="mx-auto max-w-[1520px] px-6 pt-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
            <span>
              {ytAuthError.message}{' '}
              {ytAuthError.helpUrl && (
                <a
                  href={ytAuthError.helpUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-semibold text-[#B8FF3B] hover:text-white"
                >
                  Open setup page
                </a>
              )}
            </span>
            <button
              type="button"
              onClick={() => setYtAuthError(null)}
              className="underline hover:text-white shrink-0"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {activeView === 'studio' && (
        <IngestionView
          projects={projects}
          captionTheme={captionTheme}
          onUpdateCaptionTheme={setCaptionTheme}
          onOpenProject={handleOpenProject}
          onSwitchToAutoCapture={() => setActiveView('live')}
          onProcessUpload={handleProcessUpload}
          onProcessTranscript={handleProcessTranscript}
          isProcessing={isProcessing}
          processingStep={processingStep}
          errorMsg={errorMsg}
          onClearError={() => setErrorMsg(null)}
        />
      )}

      {/* Keep LiveMonitorView mounted so active stream capture & WebSocket persist across tab switches */}
      <div className={activeView === 'live' ? 'block' : 'hidden'}>
        <LiveMonitorView
          captionTheme={captionTheme}
          onUpdateCaptionTheme={setCaptionTheme}
          onClipExported={(item) => setExportsList((prev) => [item, ...prev])}
          onOpenClipInEditor={handleOpenProject}
          onMonitoringStateChange={setIsLiveMonitoring}
        />
      </div>

      {activeView === 'editor' && activeProject && (
        <ClipEditorView
          key={activeProject.id}
          project={activeProject}
          captionTheme={captionTheme}
          onUpdateCaptionTheme={setCaptionTheme}
          onUpdateClip={handleUpdateClip}
          onClipExported={(item) => setExportsList((prev) => [item, ...prev])}
          onGoToExports={() => setActiveView('exports')}
        />
      )}

      {activeView === 'templates' && (
        <TemplatesView
          captionTheme={captionTheme}
          onUpdateCaptionTheme={setCaptionTheme}
          onApplyToEditor={() => setActiveView('editor')}
        />
      )}

      {activeView === 'exports' && (
        <ExportsView
          exportsList={exportsList}
          onBackToEditor={() => setActiveView('editor')}
          onUpdateExportItem={(id, updater) =>
            setExportsList((prev) => prev.map((it) => (it.id === id ? updater(it) : it)))
          }
        />
      )}
    </div>
  );
}
