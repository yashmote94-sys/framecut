export type AspectRatio = '9:16' | '1:1' | '16:9';

export type ReframeMode = 'face-gameplay' | 'fit-blur' | 'fill' | 'split';

export type FacecamPosition =
  | 'auto'
  | 'top-left'
  | 'top-centre'
  | 'top-right'
  | 'mid-left'
  | 'mid-right'
  | 'bottom-left'
  | 'bottom-centre'
  | 'bottom-right'
  | 'none'
  | 'custom';

export interface CropBox {
  x: number; // 0..1 normalized left
  y: number; // 0..1 normalized top
  w: number; // 0..1 normalized width
  h: number; // 0..1 normalized height
}

export type CaptionStyleId =
  | 'gta-neon'
  | 'hormozi'
  | 'mrbeast'
  | 'impact'
  | 'clean'
  | 'bold-pop'
  | 'karaoke'
  | 'minimal-editorial'
  | 'broadcast-box';

export type CaptionLanguage = 'auto' | 'hinglish' | 'hindi' | 'english';

export type ClipAnalysisMode = 'fast' | 'deep';

export type CaptionPosition = 'top' | 'middle' | 'bottom';

export type ClipLengthPreference = 'auto' | 'short' | 'medium' | 'long';

export interface CaptionWord {
  text: string;
  startSec: number;
  endSec: number;
  emphasis?: boolean;
}

export interface CaptionSegment {
  id: string;
  speaker?: string;
  startSec: number;
  endSec: number;
  text: string;
  words: CaptionWord[];
}

export interface ViralityBreakdown {
  overall: number;
  hook: number;
  flow: number;
  engagement: number;
  trend: number;
  rationale: string;
}

export interface SocialCopy {
  youtubeTitle: string;
  tiktokCaption: string;
  linkedinPost: string;
  hashtags: string[];
  viralTitles?: string[];
  pinnedComment?: string;
}

export interface ViralPeakMoment {
  startSec: number;
  endSec: number;
  label: string;
}

export interface ViralEditPlan {
  enabled: boolean;
  hookBanner: string;
  retentionTeaser?: string;
  peakMoment?: ViralPeakMoment;
  ctaLine?: string;
}

export interface ClipCandidate {
  id: string;
  index: number;
  title: string;
  hookLine: string;
  startSec: number;
  endSec: number;
  partNumber?: number;
  totalParts?: number;
  virality: ViralityBreakdown;
  reframeFocusX: number; // 0 to 100 percentage horizontal crop center
  recommendedLayout: ReframeMode;
  facecamPosition?: FacecamPosition;
  facecamBox?: CropBox;
  gameplayBox?: CropBox;
  segments: CaptionSegment[];
  social: SocialCopy;
  viralEdit?: ViralEditPlan;
  detectedGame?: string;
  detectedStreamer?: string;
  starred?: boolean;
  audioBase64?: string; // Optional synthesized Gemini TTS WAV audio for script/sample clips
}

export interface StudioProject {
  id: string;
  title: string;
  sourceType: 'upload' | 'transcript' | 'url' | 'sample';
  sourceUrl?: string;
  videoUrl?: string; // Object URL for uploaded video
  coverImageUrl?: string;
  durationSec: number;
  speakerCount: number;
  createdAt: string;
  fullTranscript: string;
  clips: ClipCandidate[];
  defaultLayout?: ReframeMode;
  facecamPosition?: FacecamPosition;
  defaultFacecamPosition?: FacecamPosition;
  defaultFacecamBox?: CropBox;
  defaultGameplayBox?: CropBox;
}

export interface CaptionThemeConfig {
  styleId: CaptionStyleId;
  accentColor: string;
  position: CaptionPosition;
  fontScale: number; // 0.85 to 1.35
  uppercase: boolean;
  showSpeakerLabel: boolean;
  language?: CaptionLanguage;
}

export interface ExportedClipItem {
  id: string;
  projectTitle: string;
  clipTitle: string;
  aspectRatio: AspectRatio;
  durationSec: number;
  viralityScore: number;
  createdAt: string;
  blobUrl: string;
  fileSizeBytes: number;
  mimeType: string;
  srtContent: string;
  hashtags?: string[];
  caption?: string;
  pinnedComment?: string;
  ctaLine?: string;
  gameName?: string;
  streamerName?: string;
  reframeMode?: ReframeMode;
  facecamPosition?: FacecamPosition;
  facecamBox?: CropBox;
  gameplayBox?: CropBox;
  facecamImageUrl?: string;
  thumbnailDataUrl?: string;
  thumbnailUploaded?: boolean;
  uploadedTo?: {
    platform: 'youtube' | 'twitch';
    url: string;
    videoId: string;
    uploadedAt: string;
  }[];
}

export type StreamPlatform = 'youtube' | 'twitch' | 'any-video' | 'hls';

export interface LinkedYouTubeChannel {
  channelId: string;
  title: string;
  thumbnailUrl?: string;
  subscriberCount?: string;
  userEmail?: string;
}

export interface LinkedTwitchChannel {
  id: string;
  login: string;
  displayName: string;
  profileImageUrl?: string;
  isLive?: boolean;
  streamTitle?: string;
}

export interface LiveMonitorConfig {
  id: string;
  platform: StreamPlatform;
  streamUrlOrHandle: string;
  hlsStreamUrl?: string;
  captureSource: 'tab-capture' | 'hls-ffmpeg';
  chunkDurationSec: number;
  minViralityScore: number;
  aspectRatio: AspectRatio;
  reframeMode: ReframeMode;
  facecamPosition?: FacecamPosition;
  captionLanguage?: CaptionLanguage;
  analysisMode?: ClipAnalysisMode;
  autoCaption: boolean;
  autoUploadYouTube: boolean;
  autoUploadTwitch: boolean;
  youtubePrivacy: 'private' | 'unlisted' | 'public';
  topicKeywords: string;
}

export interface LiveFeedEvent {
  id: string;
  timestamp: string;
  stage: 'monitor' | 'record' | 'transcribe' | 'clip' | 'caption' | 'upload' | 'error';
  message: string;
  detail?: string;
  clipId?: string;
  uploadUrl?: string;
  retryChunkIndex?: number;
}

export interface LiveClipResult {
  id: string;
  chunkIndex: number;
  createdAt: string;
  clip: ClipCandidate;
  rawVideoBlobUrl: string;
  captionedBlobUrl?: string;
  captionedFileSize?: number;
  captionedMimeType?: string;
  thumbnailDataUrl?: string;
  thumbnailUploaded?: boolean;
  thumbnailError?: string;
  srtContent: string;
  status: 'detected' | 'captioning' | 'ready' | 'uploading' | 'uploaded' | 'upload-error' | 'skipped';
  uploadUrl?: string;
  uploadVideoId?: string;
  uploadPlatform?: 'youtube' | 'twitch';
  errorMessage?: string;
}
