// Same-origin fetch helper. Owners ride on streamlab's sl_session cookie (Next rewrites keep it
// first-party); share-link guests send their token in the x-share-token header.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  init: RequestInit & { token?: string | null; json?: unknown } = {}
): Promise<T> {
  const { token, json, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token) headers.set('x-share-token', token);
  if (json !== undefined) headers.set('content-type', 'application/json');
  const res = await fetch(path, {
    ...rest,
    headers,
    credentials: 'same-origin',
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'http_error', err?.message ?? `Request failed (${res.status})`);
  }
  return body as T;
}

/** Appends ?token= for links the browser follows itself (downloads). */
export function withToken(path: string, token: string | null | undefined): string {
  return token ? `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}` : path;
}

export interface Project {
  id: string;
  name: string;
  start_timecode: string;
  drop_frame: boolean;
  created_at: string;
}

export interface Version {
  id: string;
  project_id: string;
  number: number;
  label: string;
  status: 'uploading' | 'transcoding' | 'proxying' | 'ready' | 'failed';
  error: string | null;
  created_at: string;
  frame_count: number | null;
  duration_s: number | null;
  width: number | null;
  height: number | null;
  fps: { num: number; den: number } | null;
  timecode?: { drop_frame: boolean; start_frame: number };
  playback?: { hls: string; frame_index: string };
}

export type Access = 'owner' | 'viewer' | 'commenter';

export interface ProjectDetail extends Project {
  access: Access;
  versions: Version[];
}

export interface VersionDetail extends Version {
  project: Project;
  access: Access;
}

export interface Comment {
  id: string;
  parent_id: string | null;
  frame: number;
  author_name: string;
  author_kind?: 'owner' | 'guest';
  body: string;
  resolved: boolean;
  created_at: string;
}

export interface Thread extends Comment {
  replies: Comment[];
}

export interface ShareLink {
  id: string;
  role: 'viewer' | 'commenter';
  label: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface UploadTarget {
  url: string;
  method: string;
  headers: Record<string, string>;
}
