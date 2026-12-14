import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  reauthenticateWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User,
  type UserCredential,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { LinkedYouTubeChannel } from '../types/studio';
import { cleanStreamerName, detectGameFromText } from './hashtags';
import { detectBlobMediaFormat } from './videoExporter';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube.readonly',
];

function createGoogleProvider(options?: { forceConsent?: boolean }) {
  const p = new GoogleAuthProvider();
  for (const scope of YOUTUBE_SCOPES) {
    p.addScope(scope);
  }
  // Always keep select_account so users with YouTube Brand Accounts can select their channel,
  // and always request consent when forceConsent is true so youtube.upload + youtube.force-ssl are granted.
  p.setCustomParameters({
    prompt: options?.forceConsent ? 'consent select_account' : 'select_account',
    include_granted_scopes: 'true',
  });
  return p;
}

const provider = createGoogleProvider({ forceConsent: true });

let isSigningIn = false;
// In-memory token caching only (never persisted to localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
// Google OAuth access tokens expire after 3600s; track expiry with a 90s safety buffer
let cachedTokenExpiresAt = 0;
let cachedUserEmail: string | null = null;
let resolvedCustomClientId: string | null =
  String((import.meta as any)?.env?.VITE_YOUTUBE_OAUTH_CLIENT_ID || '').trim() || null;
let customClientIdLoaded = Boolean(resolvedCustomClientId);
let gisScriptPromise: Promise<void> | null = null;
let cachedYouTubeChannel: LinkedYouTubeChannel | null = null;
const tokenExpiredListeners = new Set<() => void>();
const tokenRenewedListeners = new Set<(info: { expiresInSec: number; email: string | null }) => void>();
const channelChangedListeners = new Set<(channel: LinkedYouTubeChannel | null) => void>();
let inFlightSilentRefresh: Promise<SilentRefreshResult> | null = null;

export interface SilentRefreshResult {
  ok: boolean;
  accessToken?: string;
  expiresInSec?: number;
  email?: string | null;
  popupBlocked?: boolean;
  interactionRequired?: boolean;
  reason?: string;
}

function loadGisScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if ((window as any)?.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }
  if (gisScriptPromise) return gisScriptPromise;
  gisScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Identity Services.')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google Identity Services script.'));
    document.head.appendChild(script);
  });
  return gisScriptPromise;
}

async function resolveCustomYouTubeClientId(): Promise<string | null> {
  if (customClientIdLoaded) return resolvedCustomClientId;
  try {
    const res = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' });
    if (res.ok) {
      const data: any = await res.json().catch(() => null);
      const cid = String(data?.youtubeOAuthClientId || '').trim();
      if (cid) {
        resolvedCustomClientId = cid;
        void loadGisScript().catch(() => {});
      }
    }
  } catch {
    // Non-fatal: fall back to default Firebase project
  } finally {
    customClientIdLoaded = true;
  }
  return resolvedCustomClientId;
}

async function resolveGisClientIdForSilentRenew(): Promise<string | null> {
  const customCid = await resolveCustomYouTubeClientId();
  if (customCid) return customCid;
  const fallbackCid = String((firebaseConfig as any)?.oAuthClientId || '').trim();
  return fallbackCid || null;
}

export function getActiveYouTubeOAuthClientId(): string | null {
  return resolvedCustomClientId;
}

function notifyTokenExpired() {
  for (const cb of tokenExpiredListeners) {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  }
}

function notifyTokenRenewed(expiresInSec: number, email: string | null) {
  for (const cb of tokenRenewedListeners) {
    try {
      cb({ expiresInSec, email });
    } catch {
      // ignore listener errors
    }
  }
}

export function onYouTubeTokenExpired(cb: () => void): () => void {
  tokenExpiredListeners.add(cb);
  return () => {
    tokenExpiredListeners.delete(cb);
  };
}

export function onYouTubeTokenRenewed(
  cb: (info: { expiresInSec: number; email: string | null }) => void
): () => void {
  tokenRenewedListeners.add(cb);
  return () => {
    tokenRenewedListeners.delete(cb);
  };
}

export function getCachedYouTubeChannel(): LinkedYouTubeChannel | null {
  return cachedYouTubeChannel;
}

export function setCachedYouTubeChannel(channel: LinkedYouTubeChannel | null): void {
  cachedYouTubeChannel = channel;
  for (const cb of channelChangedListeners) {
    try {
      cb(channel);
    } catch {
      // ignore listener errors
    }
  }
}

export function onYouTubeChannelChanged(
  cb: (channel: LinkedYouTubeChannel | null) => void
): () => void {
  channelChangedListeners.add(cb);
  return () => {
    channelChangedListeners.delete(cb);
  };
}

export function invalidateYouTubeToken(): void {
  cachedAccessToken = null;
  cachedTokenExpiresAt = 0;
  notifyTokenExpired();
}

export function isYouTubeTokenExpired(): boolean {
  if (!cachedAccessToken) return true;
  if (cachedTokenExpiresAt > 0 && Date.now() >= cachedTokenExpiresAt) return true;
  return false;
}

export function getYouTubeTokenMinutesRemaining(): number {
  if (!cachedAccessToken || cachedTokenExpiresAt <= 0) return 0;
  return Math.max(0, Math.ceil((cachedTokenExpiresAt - Date.now()) / 60_000));
}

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
  // Eagerly preload GIS so both sign-in and hands-free silent token renewal work without latency.
  void resolveGisClientIdForSilentRenew().then((cid) => {
    if (cid) {
      void loadGisScript().catch(() => {});
    }
  });

  return onAuthStateChanged(auth, (user: User | null) => {
    if (user?.email) {
      cachedUserEmail = user.email;
    }
    if (user && cachedAccessToken && !isYouTubeTokenExpired()) {
      onAuthSuccess?.(user, cachedAccessToken);
    } else if (!isSigningIn && !resolvedCustomClientId) {
      cachedAccessToken = null;
      cachedTokenExpiresAt = 0;
      onAuthCleared?.();
    }
  });
}

async function verifyTokenWithGoogle(token: string): Promise<{
  valid: boolean;
  expiresInSec: number;
  hasUploadScope: boolean;
  hasThumbnailScope: boolean;
}> {
  try {
    const res = await fetch(
      `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(token)}`
    );
    if (!res.ok) {
      return { valid: false, expiresInSec: 0, hasUploadScope: false, hasThumbnailScope: false };
    }
    const info: any = await res.json().catch(() => ({}));
    const expiresInSec = Number(info?.expires_in || 0);
    const scopeStr = String(info?.scope || '');
    const hasUploadScope =
      scopeStr.includes('youtube.upload') ||
      scopeStr.includes('youtube.force-ssl') ||
      /(?:^|\s)https:\/\/www\.googleapis\.com\/auth\/youtube(?:\s|$)/.test(scopeStr);
    const hasThumbnailScope =
      scopeStr.includes('youtube.force-ssl') ||
      /(?:^|\s)https:\/\/www\.googleapis\.com\/auth\/youtube(?:\s|$)/.test(scopeStr);
    return {
      valid: expiresInSec > 60,
      expiresInSec: expiresInSec > 0 ? expiresInSec : 3500,
      hasUploadScope,
      hasThumbnailScope,
    };
  } catch {
    // Network glitch checking tokeninfo: assume valid 58m token and let actual API call verify
    return { valid: true, expiresInSec: 3500, hasUploadScope: true, hasThumbnailScope: true };
  }
}

async function runGoogleSignIn(
  activeProvider: GoogleAuthProvider,
  preferReauth = false
): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    let result: UserCredential;
    if (preferReauth && auth.currentUser) {
      try {
        result = await reauthenticateWithPopup(auth.currentUser, activeProvider);
      } catch (reauthErr: any) {
        const code = String(reauthErr?.code || '');
        // If the user switched Google / Brand account, fall back cleanly to signInWithPopup
        if (code === 'auth/user-mismatch' || code === 'auth/credential-already-in-use') {
          result = await signInWithPopup(auth, activeProvider);
        } else {
          throw reauthErr;
        }
      }
    } else {
      result = await signInWithPopup(auth, activeProvider);
    }

    const credential = GoogleAuthProvider.credentialFromResult(result);
    const tokenResp = (
      result as unknown as {
        _tokenResponse?: { oauthAccessToken?: string; oauthExpireIn?: number; expiresIn?: string };
      }
    )?._tokenResponse;
    const token = credential?.accessToken || tokenResp?.oauthAccessToken;
    if (!token) {
      throw new Error(
        'Google sign-in completed, but no YouTube OAuth access token was granted. Please accept the YouTube permissions on the consent screen.'
      );
    }

    // Verify token directly with Google so we get exact remaining lifetime & confirm YouTube upload scope
    const verified = await verifyTokenWithGoogle(token);
    if (!verified.valid) {
      throw new Error(
        'Google returned an expired OAuth token. Please click "Disconnect" and then "Sign in with Google" again.'
      );
    }
    if (!verified.hasUploadScope) {
      throw new Error(
        'YouTube upload permission was not checked on the Google consent screen. Click "Sign in with Google" again and check all YouTube permission boxes.'
      );
    }

    const safeLifetimeSec = Math.max(120, verified.expiresInSec - 90);
    cachedAccessToken = token;
    cachedTokenExpiresAt = Date.now() + safeLifetimeSec * 1000;
    if (result.user?.email) {
      cachedUserEmail = result.user.email;
    }
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err: any) {
    throw new Error(mapFirebaseAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

async function runCustomGisSignIn(
  clientId: string,
  forceConsent = true
): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    await loadGisScript();
    const oauth2 = (window as any)?.google?.accounts?.oauth2;
    if (!oauth2?.initTokenClient) {
      throw new Error('Google Identity Services failed to initialize. Reload and try again.');
    }

    const tokenResp = await new Promise<{ access_token: string; expires_in?: number }>((resolve, reject) => {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: [
          ...YOUTUBE_SCOPES,
          'https://www.googleapis.com/auth/userinfo.email',
        ].join(' '),
        include_granted_scopes: true,
        callback: (resp: any) => {
          if (resp?.error) {
            const origin = typeof window !== 'undefined' ? window.location.origin : '';
            const errCode = String(resp.error || '');
            reject(
              new Error(
                errCode === 'access_denied'
                  ? 'YouTube permissions were declined on the Google consent screen.'
                  : errCode === 'origin_mismatch' || errCode === 'redirect_uri_mismatch'
                  ? `This site URL (${origin}) is not yet added to Authorized JavaScript origins in Google Cloud Console → Credentials → OAuth 2.0 Client ID.`
                  : resp.error_description || `Google OAuth error: ${errCode}`
              )
            );
            return;
          }
          if (!resp?.access_token) {
            reject(new Error('Google did not return an OAuth access token.'));
            return;
          }
          resolve({
            access_token: String(resp.access_token),
            expires_in: Number(resp.expires_in || 3600),
          });
        },
        error_callback: (err: any) => {
          const type = String(err?.type || '');
          if (type === 'popup_closed') {
            reject(new Error('Google sign-in popup was closed before completing authorization.'));
          } else if (type === 'popup_failed_to_open') {
            reject(
              new Error('Google sign-in popup was blocked by your browser. Allow popups for this site and try again.')
            );
          } else {
            reject(new Error(err?.message || 'Google sign-in failed.'));
          }
        },
      });
      client.requestAccessToken({
        prompt: forceConsent ? 'consent select_account' : 'select_account',
      });
    });

    const token = tokenResp.access_token;
    const verified = await verifyTokenWithGoogle(token);
    if (!verified.valid) {
      throw new Error(
        'Google returned an expired OAuth token. Please sign in again.'
      );
    }
    if (!verified.hasUploadScope) {
      throw new Error(
        'YouTube upload permission was not checked on the Google consent screen. Click "Sign in with Google" again and check all YouTube permission boxes.'
      );
    }

    const safeLifetimeSec = Math.max(120, verified.expiresInSec - 90);
    cachedAccessToken = token;
    cachedTokenExpiresAt = Date.now() + safeLifetimeSec * 1000;

    let email: string | null = cachedUserEmail;
    try {
      const uiRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (uiRes.ok) {
        const uiData: any = await uiRes.json().catch(() => ({}));
        if (uiData?.email) {
          email = String(uiData.email);
          cachedUserEmail = email;
        }
      }
    } catch {
      // non-fatal
    }

    return {
      user: { email } as User,
      accessToken: token,
    };
  } finally {
    isSigningIn = false;
  }
}

export async function signInWithYouTube(): Promise<{
  user: User;
  accessToken: string;
}> {
  const customClientId = await resolveCustomYouTubeClientId();
  if (customClientId) {
    return runCustomGisSignIn(customClientId, true);
  }
  return runGoogleSignIn(provider, false);
}

/**
 * Attempts a zero-click, hands-free Google OAuth access token renewal using
 * Google Identity Services (`prompt: ''` + signed-in user email hint).
 * When the browser allows popups for this origin, Google silently mints a fresh
 * 60-minute YouTube upload token automatically so multi-hour streams keep uploading
 * indefinitely until the broadcast ends.
 */
export async function trySilentRefreshYouTubeToken(options?: {
  timeoutMs?: number;
}): Promise<SilentRefreshResult> {
  if (inFlightSilentRefresh) {
    return inFlightSilentRefresh;
  }

  const timeoutMs = Math.max(4000, options?.timeoutMs ?? 12_000);

  inFlightSilentRefresh = (async (): Promise<SilentRefreshResult> => {
    try {
      const clientId = await resolveGisClientIdForSilentRenew();
      if (!clientId) {
        return {
          ok: false,
          interactionRequired: true,
          reason: 'No Google OAuth client ID available for silent renewal.',
        };
      }

      await loadGisScript();
      const oauth2 = (window as any)?.google?.accounts?.oauth2;
      if (!oauth2?.initTokenClient) {
        return {
          ok: false,
          reason: 'Google Identity Services is not loaded yet.',
        };
      }

      const loginHint = cachedUserEmail || auth.currentUser?.email || undefined;

      const tokenResult = await new Promise<
        | { ok: true; access_token: string; expires_in: number }
        | { ok: false; popupBlocked?: boolean; interactionRequired?: boolean; reason: string }
      >((resolve) => {
        let settled = false;
        const finish = (
          res:
            | { ok: true; access_token: string; expires_in: number }
            | { ok: false; popupBlocked?: boolean; interactionRequired?: boolean; reason: string }
        ) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve(res);
        };

        const timer = window.setTimeout(() => {
          finish({
            ok: false,
            interactionRequired: true,
            reason: 'Silent token renewal timed out waiting for Google.',
          });
        }, timeoutMs);

        try {
          const client = oauth2.initTokenClient({
            client_id: clientId,
            scope: [
              ...YOUTUBE_SCOPES,
              'https://www.googleapis.com/auth/userinfo.email',
            ].join(' '),
            include_granted_scopes: true,
            hint: loginHint,
            callback: (resp: any) => {
              if (resp?.error) {
                const errCode = String(resp.error);
                finish({
                  ok: false,
                  interactionRequired:
                    errCode === 'interaction_required' ||
                    errCode === 'consent_required' ||
                    errCode === 'login_required' ||
                    errCode === 'access_denied',
                  reason: resp.error_description || `Google silent renewal returned ${errCode}.`,
                });
                return;
              }
              if (!resp?.access_token) {
                finish({
                  ok: false,
                  interactionRequired: true,
                  reason: 'Google did not return an access token during silent renewal.',
                });
                return;
              }
              finish({
                ok: true,
                access_token: String(resp.access_token),
                expires_in: Number(resp.expires_in || 3600),
              });
            },
            error_callback: (err: any) => {
              const type = String(err?.type || '');
              if (type === 'popup_failed_to_open') {
                finish({
                  ok: false,
                  popupBlocked: true,
                  reason:
                    'Browser blocked background auto-renewal popup. Allow popups for this site once for hands-free infinite sessions.',
                });
              } else if (type === 'popup_closed') {
                finish({
                  ok: false,
                  interactionRequired: true,
                  reason: 'Google renewal window closed before completing.',
                });
              } else {
                finish({
                  ok: false,
                  reason: err?.message || 'Silent Google renewal failed.',
                });
              }
            },
          });

          client.requestAccessToken({
            prompt: '',
            ...(loginHint ? { hint: loginHint } : {}),
          });
        } catch (syncErr: any) {
          finish({
            ok: false,
            reason: syncErr?.message || 'Could not start silent Google renewal.',
          });
        }
      });

      if (!tokenResult.ok) {
        return tokenResult;
      }

      const verified = await verifyTokenWithGoogle(tokenResult.access_token);
      if (!verified.valid || !verified.hasUploadScope) {
        return {
          ok: false,
          interactionRequired: true,
          reason: 'Renewed token was missing YouTube upload permission — click Refresh once to re-grant.',
        };
      }

      const safeLifetimeSec = Math.max(120, verified.expiresInSec - 90);
      cachedAccessToken = tokenResult.access_token;
      cachedTokenExpiresAt = Date.now() + safeLifetimeSec * 1000;
      notifyTokenRenewed(safeLifetimeSec, loginHint || null);

      return {
        ok: true,
        accessToken: tokenResult.access_token,
        expiresInSec: safeLifetimeSec,
        email: loginHint || null,
      };
    } catch (err: any) {
      return {
        ok: false,
        reason: err?.message || 'Silent token renewal failed.',
      };
    } finally {
      inFlightSilentRefresh = null;
    }
  })();

  return inFlightSilentRefresh;
}

/**
 * Returns a valid YouTube access token, automatically attempting a silent renewal
 * if the token is expired or within `minMinutesRemaining` minutes of expiring.
 */
export async function ensureFreshYouTubeToken(minMinutesRemaining = 6): Promise<{
  token: string | null;
  renewed: boolean;
  popupBlocked?: boolean;
  reason?: string;
}> {
  const existing = getYouTubeAccessToken();
  const minsLeft = getYouTubeTokenMinutesRemaining();
  if (existing && minsLeft > minMinutesRemaining) {
    return { token: existing, renewed: false };
  }

  const silent = await trySilentRefreshYouTubeToken();
  if (silent.ok && silent.accessToken) {
    return { token: silent.accessToken, renewed: true };
  }

  // If the current token still has a few minutes left, let the upload proceed while warning
  if (existing) {
    return {
      token: existing,
      renewed: false,
      popupBlocked: silent.popupBlocked,
      reason: silent.reason,
    };
  }

  return {
    token: null,
    renewed: false,
    popupBlocked: silent.popupBlocked,
    reason: silent.reason,
  };
}

/**
 * Refreshes the YouTube OAuth access token via Google popup.
 * Uses `forceConsent` when scopes must be re-approved; otherwise lets Google auto-approve quickly.
 */
export async function refreshYouTubeToken(forceConsent = true): Promise<{
  user: User;
  accessToken: string;
}> {
  const customClientId = await resolveCustomYouTubeClientId();
  if (customClientId) {
    return runCustomGisSignIn(customClientId, forceConsent);
  }
  const refreshProvider = createGoogleProvider({
    forceConsent,
  });
  return runGoogleSignIn(refreshProvider, Boolean(auth.currentUser));
}

export function getYouTubeAccessToken(): string | null {
  if (!cachedAccessToken) return null;
  if (cachedTokenExpiresAt > 0 && Date.now() >= cachedTokenExpiresAt) {
    return null;
  }
  return cachedAccessToken;
}

export async function signOutYouTube(): Promise<void> {
  const prevToken = cachedAccessToken;
  cachedAccessToken = null;
  cachedTokenExpiresAt = 0;
  cachedUserEmail = null;
  setCachedYouTubeChannel(null);
  try {
    if (prevToken && resolvedCustomClientId && (window as any)?.google?.accounts?.oauth2?.revoke) {
      (window as any).google.accounts.oauth2.revoke(prevToken, () => {});
    }
  } catch {
    // ignore revoke errors
  }
  try {
    await auth.signOut();
  } catch {
    // ignore if signed in via GIS only
  }
}

export class YouTubeApiError extends Error {
  helpUrl?: string;
  isAuthExpired?: boolean;
  constructor(message: string, helpUrl?: string, isAuthExpired = false) {
    super(message);
    this.name = 'YouTubeApiError';
    this.helpUrl = helpUrl;
    this.isAuthExpired = isAuthExpired;
  }
}

export class YouTubeAuthExpiredError extends YouTubeApiError {
  constructor(
    message = 'Your 1-hour Google/YouTube login session expired. Click "Refresh Session" (or "Upload YT") to sign back in and continue uploading.'
  ) {
    super(message, undefined, true);
    this.name = 'YouTubeAuthExpiredError';
  }
}

export function isYouTubeAuthExpiredError(err: unknown): boolean {
  if (err instanceof YouTubeAuthExpiredError) return true;
  if ((err as any)?.isAuthExpired === true) return true;
  const msg = String((err as any)?.message || err || '').toLowerCase();
  return (
    msg.includes('invalid authentication credentials') ||
    msg.includes('expected oauth 2 access token') ||
    msg.includes('invalid credentials') ||
    msg.includes('session expired')
  );
}

function isAuthExpiredHttpStatus(status: number, apiMessage: string, reason: string): boolean {
  const lower = `${apiMessage} ${reason}`.toLowerCase();
  return (
    status === 401 ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('expected oauth 2 access token') ||
    lower.includes('autherror') ||
    lower.includes('invalid credentials')
  );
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

    if (isAuthExpiredHttpStatus(ytRes.status, apiMessage, reason)) {
      invalidateYouTubeToken();
      throw new YouTubeAuthExpiredError();
    }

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

  const linked: LinkedYouTubeChannel = {
    channelId: channel.id,
    title: channel.snippet?.title || 'YouTube Channel',
    thumbnailUrl: channel.snippet?.thumbnails?.default?.url || '',
    subscriberCount: channel.statistics?.subscriberCount || '0',
    userEmail: fallbackEmail,
  };
  setCachedYouTubeChannel(linked);
  return linked;
}

export async function fetchOwnActiveYouTubeBroadcast(accessToken: string): Promise<{
  isLive: boolean;
  title: string;
  watchUrl: string;
  thumbnailUrl?: string;
  streamerName?: string;
  gameName?: string;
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
    const title = active.snippet?.title || 'Active YouTube Live Stream';
    return {
      isLive: true,
      title,
      watchUrl: `https://www.youtube.com/watch?v=${active.id}`,
      thumbnailUrl: active.snippet?.thumbnails?.high?.url || '',
      streamerName: cleanStreamerName(active.snippet?.channelTitle || '') || undefined,
      gameName: detectGameFromText(title) || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Optionally transcodes WebM -> MP4 via tokenless /api/transcode-mp4, then uploads directly
 * from the browser to YouTube Data API v3 so OAuth tokens never hit Cloud Run's proxy.
 */
export async function uploadYouTubeThumbnailDirect(params: {
  accessToken: string;
  videoId: string;
  thumbnailBlob: Blob;
  initialDelayMs?: number;
}): Promise<{ ok: boolean; error?: string; needsReauth?: boolean }> {
  const mime = (params.thumbnailBlob.type || 'image/jpeg').split(';')[0].trim() || 'image/jpeg';
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  if (params.initialDelayMs && params.initialDelayMs > 0) {
    await wait(params.initialDelayMs);
  }

  const maxAttempts = 3;
  let lastError = 'YouTube thumbnail upload failed.';
  let needsReauth = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(
        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(
          params.videoId
        )}&uploadType=media`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${params.accessToken}`,
            'Content-Type': mime,
          },
          body: params.thumbnailBlob,
        }
      );
      if (res.ok) return { ok: true };

      const errJson: any = await res.json().catch(() => ({}));
      const apiMsg = String(errJson?.error?.message || '');
      const reason = String(errJson?.error?.errors?.[0]?.reason || '');
      const lower = `${apiMsg} ${reason}`.toLowerCase();

      if (
        isAuthExpiredHttpStatus(res.status, apiMsg, reason) ||
        lower.includes('insufficient') ||
        lower.includes('scope')
      ) {
        if (isAuthExpiredHttpStatus(res.status, apiMsg, reason)) {
          invalidateYouTubeToken();
        }
        needsReauth = true;
        return {
          ok: false,
          needsReauth: true,
          error: isAuthExpiredHttpStatus(res.status, apiMsg, reason)
            ? 'Your 1-hour YouTube session expired. Click "Upload to YT" or "Refresh Session" to reconnect and attach the thumbnail.'
            : 'YouTube thumbnail permission missing on this session. Click Disconnect → Sign in with Google once to grant thumbnail permission, then click Upload Thumbnail.',
        };
      }

      if (res.status === 403) {
        return {
          ok: false,
          error:
            apiMsg.toLowerCase().includes('permission') || apiMsg.toLowerCase().includes('verify')
              ? 'YouTube channel requires phone verification (youtube.com/verify) for custom API thumbnails. Your custom AI cover is still embedded at frame 0 of the Short.'
              : apiMsg ||
                'YouTube denied custom API thumbnail (HTTP 403 — check youtube.com/verify or reconnect Google). Custom AI cover is embedded at frame 0.',
        };
      }

      lastError = apiMsg || `YouTube thumbnail upload failed (HTTP ${res.status}).`;

      // Transient post-upload processing race (400/404/409/429/5xx): wait & retry
      const retryable =
        res.status === 400 ||
        res.status === 404 ||
        res.status === 409 ||
        res.status === 429 ||
        res.status >= 500;
      if (!retryable || attempt === maxAttempts) {
        return { ok: false, error: lastError, needsReauth };
      }
      await wait(attempt * 2000);
    } catch (err: any) {
      lastError = err?.message || 'Thumbnail upload network error.';
      if (attempt === maxAttempts) {
        return { ok: false, error: lastError };
      }
      await wait(attempt * 1800);
    }
  }

  return { ok: false, error: lastError, needsReauth };
}

export async function uploadVideoToYouTubeDirect(params: {
  accessToken: string;
  videoBlob: Blob;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: 'private' | 'unlisted' | 'public';
  thumbnailBlob?: Blob;
}): Promise<{
  videoId: string;
  url: string;
  shortsUrl: string;
  thumbnailUploaded: boolean;
  thumbnailError?: string;
}> {
  let uploadBlob = params.videoBlob;
  let uploadMime = (params.videoBlob.type || 'video/webm').split(';')[0].trim().toLowerCase();
  const detectedFmt = await detectBlobMediaFormat(params.videoBlob);

  if (detectedFmt === 'invalid' || params.videoBlob.size < 4096) {
    throw new Error(
      'Clip video file was truncated or corrupted (missing WebM/MP4 header). Click "Upload YT" again to auto-re-render from source.'
    );
  }

  // If real magic bytes confirm valid MP4 (even when browser blob.type was empty), upload directly
  if (detectedFmt === 'mp4') {
    uploadMime = 'video/mp4';
  }

  // Enforce clean CFR H.264/AAC MP4 before sending bytes to YouTube so YouTube never fails with "Can't process file"
  if (detectedFmt !== 'mp4' && !uploadMime.includes('mp4')) {
    const form = new FormData();
    form.append('video', params.videoBlob, 'clip.webm');
    const tcRes = await fetch('/api/transcode-mp4', {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
    });
    if (!tcRes.ok) {
      const errData: any = await tcRes.json().catch(() => null);
      throw new Error(
        errData?.error ||
          `Could not convert recorded WebM clip to YouTube-compatible MP4 (HTTP ${tcRes.status}).`
      );
    }
    const tcType = (tcRes.headers.get('content-type') || '').toLowerCase();
    if (!tcType.includes('video/mp4')) {
      throw new Error(
        'Backend returned a non-MP4 response while converting the clip. Click "Reconnect Backend" if your preview session expired.'
      );
    }
    const mp4Blob = await tcRes.blob();
    const outFmt = await detectBlobMediaFormat(mp4Blob);
    if (!mp4Blob || mp4Blob.size < 4096 || outFmt !== 'mp4') {
      throw new Error('Converted MP4 video file was empty or corrupted. Please re-render or record a longer clip.');
    }
    uploadBlob = mp4Blob;
    uploadMime = 'video/mp4';
  }

  if (uploadBlob.size < 4096) {
    throw new Error('Clip video file is too small or empty to process on YouTube.');
  }

  const cleanTitle = params.title.replace(/\s*#shorts\b/gi, '').trim() || 'FrameCut Live Highlight';
  const finalTitle = `${cleanTitle} #Shorts`.slice(0, 100);

  // Deduplicate & enforce YouTube Data API v3 tag constraints (no #, <= 15 tags, <= 480 chars)
  const sanitizedTags: string[] = [];
  const seenTag = new Set<string>();
  let totalTagChars = 0;
  for (const raw of params.tags || []) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/^#+/, '')
      .replace(/[<>]/g, '');
    if (!cleaned || cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (seenTag.has(key)) continue;
    const cost = cleaned.includes(' ') ? cleaned.length + 3 : cleaned.length + 1;
    if (sanitizedTags.length >= 15 || totalTagChars + cost > 480) break;
    seenTag.add(key);
    sanitizedTags.push(cleaned);
    totalTagChars += cost;
  }

  let finalDescription = (params.description || '').trim();
  if (!/#shorts\b/i.test(finalDescription)) {
    finalDescription = finalDescription ? `${finalDescription}\n\n#Shorts` : '#Shorts';
  }

  const isGamingClip =
    Boolean(detectGameFromText(`${cleanTitle} ${finalDescription} ${sanitizedTags.join(' ')}`)) ||
    sanitizedTags.some((t) => t.toLowerCase() === 'gaming');

  const metadata = {
    snippet: {
      title: finalTitle,
      description: finalDescription.slice(0, 4900),
      tags: sanitizedTags,
      categoryId: isGamingClip ? '20' : '22',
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
    const apiMsg = String(errJson?.error?.message || '');
    const reason = String(errJson?.error?.errors?.[0]?.reason || '');
    if (isAuthExpiredHttpStatus(initRes.status, apiMsg, reason)) {
      invalidateYouTubeToken();
      throw new YouTubeAuthExpiredError();
    }
    if (
      reason === 'quotaExceeded' ||
      reason === 'uploadLimitExceeded' ||
      apiMsg.toLowerCase().includes('quota exceeded') ||
      apiMsg.toLowerCase().includes('video uploads per day')
    ) {
      throw new Error(
        'Daily YouTube API upload quota reached (~6 auto-uploads/day on default projects). Quotas reset at 12:00 AM PT (1:30 PM IST). You can still click ".MP4" to download and upload in YouTube Studio, or configure YOUTUBE_OAUTH_CLIENT_ID for a higher-quota Google Cloud project.'
      );
    }
    throw new Error(
      apiMsg || `YouTube rejected upload initialization (HTTP ${initRes.status}).`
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
      const apiMsg = String(uploaded?.error?.message || '');
      const reason = String(uploaded?.error?.errors?.[0]?.reason || '');
      if (isAuthExpiredHttpStatus(putRes.status, apiMsg, reason)) {
        invalidateYouTubeToken();
        throw new YouTubeAuthExpiredError();
      }
      throw new Error(apiMsg || `YouTube video transfer failed (HTTP ${putRes.status}).`);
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
      const apiMsg = String(uploaded?.error?.message || '');
      const reason = String(uploaded?.error?.errors?.[0]?.reason || '');
      if (isAuthExpiredHttpStatus(mpRes.status, apiMsg, reason)) {
        invalidateYouTubeToken();
        throw new YouTubeAuthExpiredError();
      }
      throw new Error(apiMsg || `YouTube multipart upload failed (HTTP ${mpRes.status}).`);
    }
  }

  const videoId = String(uploaded?.id || '');
  if (!videoId) {
    throw new Error('YouTube upload finished without returning a video ID.');
  }

  let thumbnailUploaded = false;
  let thumbnailError: string | undefined;
  if (params.thumbnailBlob && params.thumbnailBlob.size > 512) {
    // Brief delay lets YouTube register the newly created videoId before thumbnails.set
    const thumbRes = await uploadYouTubeThumbnailDirect({
      accessToken: params.accessToken,
      videoId,
      thumbnailBlob: params.thumbnailBlob,
      initialDelayMs: 1600,
    });
    thumbnailUploaded = thumbRes.ok;
    thumbnailError = thumbRes.error;
  }

  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    shortsUrl: `https://www.youtube.com/shorts/${videoId}`,
    thumbnailUploaded,
    thumbnailError,
  };
}
