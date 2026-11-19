export type AspectRatio = '9:16' | '1:1' | '16:9';

export type ReframeMode = 'fill' | 'fit-blur' | 'split';

export type CaptionStyleId = 'bold-pop' | 'karaoke' | 'minimal-editorial' | 'broadcast-box';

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
}

export interface ClipCandidate {
  id: string;
  index: number;
  title: string;
  hookLine: string;
  startSec: number;
  endSec: number;
  virality: ViralityBreakdown;
  reframeFocusX: number; // 0 to 100 percentage horizontal crop center
  recommendedLayout: ReframeMode;
  segments: CaptionSegment[];
  social: SocialCopy;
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
}

export interface CaptionThemeConfig {
  styleId: CaptionStyleId;
  accentColor: string;
  position: CaptionPosition;
  fontScale: number; // 0.85 to 1.35
  uppercase: boolean;
  showSpeakerLabel: boolean;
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
  uploadedTo?: {
    platform: 'youtube' | 'twitch';
    url: string;
    videoId: string;
    uploadedAt: string;
  }[];
}

export type StreamPlatform = 'youtube' | 'twitch' | 'hls';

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
  srtContent: string;
  status: 'detected' | 'captioning' | 'ready' | 'uploading' | 'uploaded' | 'upload-error' | 'skipped';
  uploadUrl?: string;
  uploadPlatform?: 'youtube' | 'twitch';
  errorMessage?: string;
}
