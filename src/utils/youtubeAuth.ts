import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { LinkedYouTubeChannel } from '../types/studio';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope('https://www.googleapis.com/auth/youtube.upload');
provider.addScope('https://www.googleapis.com/auth/youtube.readonly');
// Ensure Google shows the account/Brand-Account picker and YouTube permission checkboxes
provider.setCustomParameters({
  prompt: 'consent select_account',
  include_granted_scopes: 'true',
});

let isSigningIn = false;
// In-memory token caching only (never persisted to localStorage/sessionStorage)
let cachedAccessToken: string | null = null;

function mapFirebaseAuthError(err: any): string {
  const code = String(err?.code || '');
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  if (code === 'auth/popup-blocked') {
    return 'Google sign-in popup was blocked by your browser. Allow popups for this site and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google sign-in popup was closed before completing authorization.';
  }
  if (code === 'auth/unauthorized-domain') {
    return `Domain "${host}" is not authorized in Firebase Auth. Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains (project ${firebaseConfig.projectId}).`;
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Google Sign-In provider is not enabled in Firebase Authentication for this project.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Google Authentication. Check your connection and retry.';
  }
  return err?.message || 'Google sign-in failed.';
}

export function initYouTubeAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthCleared?: () => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedAccessToken) {
      onAuthSuccess?.(user, cachedAccessToken);
    } else if (!isSigningIn) {
      cachedAccessToken = null;
      onAuthCleared?.();
    }
  });
}

export async function signInWithYouTube(): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token =
      credential?.accessToken ||
      (result as unknown as { _tokenResponse?: { oauthAccessToken?: string } })?._tokenResponse
        ?.oauthAccessToken;
    if (!token) {
      throw new Error(
        'Google sign-in completed, but no YouTube OAuth access token was granted. Please accept the YouTube permissions on the consent screen.'
      );
    }
    cachedAccessToken = token;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err: any) {
    throw new Error(mapFirebaseAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

export function getYouTubeAccessToken(): string | null {
  return cachedAccessToken;
}

export async function signOutYouTube(): Promise<void> {
  await auth.signOut();
  cachedAccessToken = null;
}

export class YouTubeApiError extends Error {
  helpUrl?: string;
  constructor(message: string, helpUrl?: string) {
    super(message);
    this.name = 'YouTubeApiError';
    this.helpUrl = helpUrl;
  }
}

/**
 * Queries Google YouTube Data API v3 directly from the browser via CORS
 * so OAuth Bearer tokens never trigger Cloud Run edge auth proxies.
 */
export async function fetchYouTubeChannelDirect(
  accessToken: string,
  fallbackEmail?: string
): Promise<LinkedYouTubeChannel> {
  const ytRes = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const ytData: any = await ytRes.json().catch(() => ({}));

  if (!ytRes.ok) {
    const apiMessage = String(ytData?.error?.message || '');
    const reason = String(ytData?.error?.errors?.[0]?.reason || '');
    const projectMatch = /project(?:s\/|\s+)(\d+)/i.exec(apiMessage);
    const projectNum = projectMatch?.[1] || firebaseConfig.messagingSenderId || '800749015118';

    if (
      reason === 'accessNotConfigured' ||
      apiMessage.includes('has not been used in project') ||
      apiMessage.includes('it is disabled')
    ) {
      throw new YouTubeApiError(
        'YouTube Data API v3 is not enabled on this Google Cloud project yet. Click "Open setup page" below, enable YouTube Data API v3, wait 30 seconds, and sign in again.',
        `https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=${projectNum}`
      );
    }

    if (
      ytRes.status === 403 &&
      (reason === 'insufficientPermissions' ||
        apiMessage.toLowerCase().includes('insufficient') ||
        apiMessage.toLowerCase().includes('scope'))
    ) {
      throw new YouTubeApiError(
        'YouTube permissions were not granted. Click "Sign in with Google" again and check the YouTube permissions on the Google consent screen.'
      );
    }

    throw new YouTubeApiError(apiMessage || `YouTube API error (HTTP ${ytRes.status}).`);
  }

  const channel = ytData?.items?.[0];
  if (!channel) {
    let googleEmail = fallbackEmail || '';
    if (!googleEmail) {
      try {
        const uiRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (uiRes.ok) {
          const uiData: any = await uiRes.json().catch(() => ({}));
          if (uiData?.email) googleEmail = String(uiData.email);
        }
      } catch {
        // non-fatal
      }
    }

    throw new YouTubeApiError(
      googleEmail
        ? `Signed in as ${googleEmail}, but no YouTube channel exists on this Google account yet. Create a channel at youtube.com/create_channel or sign in choosing a Brand Account that owns a channel.`
        : 'No YouTube channel found on this Google account. Create a channel or pick a Brand Account that owns one.',
      'https://www.youtube.com/create_channel'
    );
  }

  return {
    channelId: channel.id,
    title: channel.snippet?.title || 'YouTube Channel',
    thumbnailUrl: channel.snippet?.thumbnails?.default?.url || '',
    subscriberCount: channel.statistics?.subscriberCount || '0',
    userEmail: fallbackEmail,
  };
}

export async function fetchOwnActiveYouTubeBroadcast(accessToken: string): Promise<{
  isLive: boolean;
  title: string;
  watchUrl: string;
  thumbnailUrl?: string;
} | null> {
  try {
    const lbRes = await fetch(
      'https://www.googleapis.com/youtube/v3/liveBroadcasts?broadcastStatus=active&part=snippet,status',
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!lbRes.ok) return null;
    const lbData: any = await lbRes.json().catch(() => ({}));
    const active = lbData?.items?.[0];
    if (!active) return null;
    return {
      isLive: true,
      title: active.snippet?.title || 'Active YouTube Live Stream',
      watchUrl: `https://www.youtube.com/watch?v=${active.id}`,
      thumbnailUrl: active.snippet?.thumbnails?.high?.url || '',
    };
  } catch {
    return null;
  }
}

/**
 * Optionally transcodes WebM -> MP4 via tokenless /api/transcode-mp4, then uploads directly
 * from the browser to YouTube Data API v3 so OAuth tokens never hit Cloud Run's proxy.
 */
export async function uploadVideoToYouTubeDirect(params: {
  accessToken: string;
  videoBlob: Blob;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: 'private' | 'unlisted' | 'public';
}): Promise<{ videoId: string; url: string; shortsUrl: string }> {
  let uploadBlob = params.videoBlob;
  let uploadMime = (params.videoBlob.type || 'video/webm').split(';')[0].trim().toLowerCase();

  // Enforce clean CFR H.264/AAC MP4 before sending bytes to YouTube so YouTube never fails with "Can't process file"
  if (!uploadMime.includes('mp4')) {
    const form = new FormData();
    form.append('video', params.videoBlob, 'clip.webm');
    const tcRes = await fetch('/api/transcode-mp4', { method: 'POST', body: form });
    if (!tcRes.ok) {
      const errData: any = await tcRes.json().catch(() => null);
      throw new Error(
        errData?.error ||
          `Could not convert recorded WebM clip to YouTube-compatible MP4 (HTTP ${tcRes.status}).`
      );
    }
    const mp4Blob = await tcRes.blob();
    if (!mp4Blob || mp4Blob.size < 2048) {
      throw new Error('Converted MP4 video file was empty or corrupted. Please record a slightly longer clip.');
    }
    uploadBlob = mp4Blob;
    uploadMime = 'video/mp4';
  }

  if (uploadBlob.size < 2048) {
    throw new Error('Clip video file is too small or empty to process on YouTube.');
  }

  const cleanTitle = params.title.replace(/\s*#shorts\b/gi, '').trim() || 'FrameCut Live Highlight';
  const finalTitle = `${cleanTitle} #Shorts`.slice(0, 100);

  const metadata = {
    snippet: {
      title: finalTitle,
      description: params.description.slice(0, 4900),
      tags: params.tags.map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 15),
      categoryId: '22',
    },
    status: {
      privacyStatus: params.privacyStatus,
      selfDeclaredMadeForKids: false,
    },
  };

  // Try standard YouTube Resumable Upload first
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(uploadBlob.size),
        'X-Upload-Content-Type': uploadMime,
      },
      body: JSON.stringify(metadata),
    }
  );

  if (!initRes.ok) {
    const errJson: any = await initRes.json().catch(() => ({}));
    throw new Error(
      errJson?.error?.message ||
        `YouTube rejected upload initialization (HTTP ${initRes.status}).`
    );
  }

  const sessionUrl = initRes.headers.get('location');
  let uploaded: any = null;

  if (sessionUrl) {
    const putRes = await fetch(sessionUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': uploadMime,
      },
      body: uploadBlob,
    });
    uploaded = await putRes.json().catch(() => ({}));
    if (!putRes.ok) {
      throw new Error(
        uploaded?.error?.message || `YouTube video transfer failed (HTTP ${putRes.status}).`
      );
    }
  } else {
    // CORS fallback: single-request multipart/related upload
    const boundary = `framecut_${Date.now()}`;
    const metaPart =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${uploadMime}\r\n\r\n`;
    const endPart = `\r\n--${boundary}--`;
    const bodyBlob = new Blob([metaPart, uploadBlob, endPart], {
      type: `multipart/related; boundary=${boundary}`,
    });

    const mpRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: bodyBlob,
      }
    );
    uploaded = await mpRes.json().catch(() => ({}));
    if (!mpRes.ok) {
      throw new Error(
        uploaded?.error?.message || `YouTube multipart upload failed (HTTP ${mpRes.status}).`
      );
    }
  }

  const videoId = String(uploaded?.id || '');
  if (!videoId) {
    throw new Error('YouTube upload finished without returning a video ID.');
  }
  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    shortsUrl: `https://www.youtube.com/shorts/${videoId}`,
  };
}
