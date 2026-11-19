export interface SafeApiResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  helpUrl?: string;
  isHtml?: boolean;
}

export async function parseApiResponse<T = any>(res: Response): Promise<SafeApiResult<T>> {
  const rawText = await res.text().catch(() => '');
  let parsed: any = null;

  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (res.ok && parsed !== null) {
    return { ok: true, status: res.status, data: parsed as T };
  }

  if (parsed && typeof parsed === 'object') {
    return {
      ok: res.ok,
      status: res.status,
      data: parsed as T,
      error: parsed.error || parsed.message || `Request failed (HTTP ${res.status})`,
      helpUrl: typeof parsed.helpUrl === 'string' ? parsed.helpUrl : undefined,
    };
  }

  if (res.status === 413) {
    return {
      ok: false,
      status: 413,
      data: null,
      error:
        'Video clip exceeds the 32 MB proxy upload limit. Switch Clip Window to 60s or lower.',
    };
  }

  const trimmed = rawText.trim().toLowerCase();
  if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
    const titleMatch = /<title>(.*?)<\/title>/i.exec(rawText);
    const titleHint = titleMatch?.[1]?.trim();
    return {
      ok: false,
      status: res.status,
      data: null,
      isHtml: true,
      error: titleHint
        ? `Proxy returned HTML page ("${titleHint}", HTTP ${res.status}). Reload the app or retry.`
        : `Server returned an unexpected HTML response (HTTP ${res.status}). Please retry or verify the server is running.`,
    };
  }

  return {
    ok: false,
    status: res.status,
    data: null,
    error: rawText.slice(0, 220) || `Request failed (HTTP ${res.status}).`,
  };
}
