// The parts of streamlab's OpenAPI contract (streamlab/contract/openapi.yaml) that dailies-room
// uses. dailies-room never touches streamlab's database or buckets directly.

export interface StreamlabUser {
  id: string;
  email: string;
  role: 'viewer' | 'creator' | 'admin';
}

export interface UploadTarget {
  url: string;
  method: string;
  headers: Record<string, string>;
}

export interface StreamlabVideo {
  id: string;
  status: string;
  duration_s: number | null;
  width: number | null;
  height: number | null;
  playback?: { hls: string; poster: string; thumbnails_vtt: string };
}

export interface Streamlab {
  /** The signed-in user for an `sl_session` cookie value, or null. */
  me(session: string): Promise<StreamlabUser | null>;
  createVideo(
    session: string,
    title: string,
    sizeBytes: number,
  ): Promise<{ video: StreamlabVideo; upload: UploadTarget }>;
  completeUpload(session: string, videoId: string): Promise<void>;
  /** Signed out: an unlisted video is visible only once it is ready, so null means "not yet". */
  getVideo(videoId: string): Promise<StreamlabVideo | null>;
}

export class StreamlabError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function httpStreamlab(baseUrl: string, fetchImpl: typeof fetch = fetch): Streamlab {
  const base = baseUrl.replace(/\/$/, '');
  async function call<T>(
    path: string,
    init: RequestInit & { session?: string },
  ): Promise<{ status: number; body: T | null }> {
    const headers = new Headers(init.headers);
    if (init.session) headers.set('cookie', `sl_session=${init.session}`);
    if (init.body) headers.set('content-type', 'application/json');
    const res = await fetchImpl(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as T) : null;
    return { status: res.status, body };
  }
  function fail(status: number, body: unknown): never {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new StreamlabError(status, err?.code ?? 'streamlab_error', err?.message ?? `streamlab answered ${status}`);
  }
  return {
    async me(session) {
      const r = await call<StreamlabUser>('/api/auth/me', { method: 'GET', session });
      if (r.status === 401) return null;
      if (r.status !== 200 || !r.body) fail(r.status, r.body);
      return r.body;
    },
    async createVideo(session, title, sizeBytes) {
      const r = await call<{ video: StreamlabVideo; upload: UploadTarget }>('/api/videos', {
        method: 'POST',
        session,
        body: JSON.stringify({ title, size_bytes: sizeBytes, visibility: 'unlisted', tags: ['dailies-room'] }),
      });
      if (r.status !== 201 || !r.body) fail(r.status, r.body);
      return r.body;
    },
    async completeUpload(session, videoId) {
      const r = await call(`/api/videos/${videoId}/upload-complete`, { method: 'POST', session });
      if (r.status !== 202) fail(r.status, r.body);
    },
    async getVideo(videoId) {
      const r = await call<StreamlabVideo>(`/api/videos/${videoId}`, { method: 'GET' });
      if (r.status === 404) return null;
      if (r.status !== 200 || !r.body) fail(r.status, r.body);
      return r.body;
    },
  };
}
