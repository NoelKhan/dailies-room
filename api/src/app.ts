// The dailies-room HTTP API. Owners sign in with their streamlab account (the `sl_session`
// cookie is checked against streamlab's /api/auth/me); guests use a share-link token sent as
// `x-share-token` or `?token=`. Errors use streamlab's shape: {"error": {"code", "message"}}.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from './db.js';
import { toCsv, toResolveEdl, type NoteThread } from './export.js';
import { StreamlabError, type Streamlab, type StreamlabUser } from './streamlab.js';
import { supportsDropFrame, timecodeToFrames, type Rate } from './timecode.js';

export interface AppDeps {
  db: Db;
  streamlab: Streamlab;
  mediaDir: string;
  /** Where the web app lives, for share-link URLs (e.g. http://localhost:3100). */
  webUrl: string;
  logger?: boolean;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const notFound = (): HttpError => new HttpError(404, 'not_found', 'Not found');
const unauthorized = (): HttpError => new HttpError(401, 'unauthorized', 'Sign in with your streamlab account');
const forbidden = (m = 'Not allowed'): HttpError => new HttpError(403, 'forbidden', m);
const invalid = (m: string): HttpError => new HttpError(400, 'validation_error', m);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_FILE = /^(index\.m3u8|init\.mp4|frames\.json|seg_\d{5}\.m4s)$/;
const CONTENT_TYPES: Record<string, string> = {
  m3u8: 'application/vnd.apple.mpegurl',
  mp4: 'video/mp4',
  m4s: 'video/iso.segment',
  json: 'application/json',
};

export const hashToken = (t: string): string => createHash('sha256').update(t).digest('hex');

interface ProjectRow {
  id: string;
  owner_id: string;
  name: string;
  start_timecode: string;
  drop_frame: boolean;
  created_at: string;
}
interface VersionRow {
  id: string;
  project_id: string;
  number: number;
  label: string;
  streamlab_video_id: string | null;
  status: string;
  fps_num: number | null;
  fps_den: number | null;
  frame_count: number | null;
  duration_s: number | null;
  width: number | null;
  height: number | null;
  error: string | null;
  created_at: string;
}
interface CommentRow {
  id: string;
  version_id: string;
  parent_id: string | null;
  frame: number;
  author_name: string;
  author_kind: 'owner' | 'guest';
  body: string;
  resolved: boolean;
  created_at: string;
}

type Access =
  | { kind: 'owner'; user: StreamlabUser; project: ProjectRow }
  | { kind: 'guest'; role: 'viewer' | 'commenter'; linkId: string; project: ProjectRow };

const projectBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    start_timecode: z
      .string()
      .regex(/^\d{2}:\d{2}:\d{2}[:;]\d{2}$/)
      .optional(),
    drop_frame: z.boolean().optional(),
  })
  .strict();
const versionBody = z
  .object({ label: z.string().max(200).default(''), size_bytes: z.number().int().min(1).max(2147483648) })
  .strict();
const linkBody = z
  .object({
    role: z.enum(['viewer', 'commenter']),
    label: z.string().max(200).default(''),
    expires_in_days: z.number().int().min(1).max(365).optional(),
  })
  .strict();
const commentBody = z
  .object({
    frame: z
      .number()
      .int()
      .min(0)
      .max(24 * 3600 * 60),
    body: z.string().trim().min(1).max(5000),
    parent_id: z.string().regex(UUID).optional(),
    author_name: z.string().trim().min(1).max(80).optional(),
  })
  .strict();
const resolveBody = z.object({ resolved: z.boolean() }).strict();

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw invalid(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  return r.data;
}

function rateOf(v: VersionRow): Rate | null {
  return v.fps_num && v.fps_den ? { num: v.fps_num, den: v.fps_den } : null;
}

/** Drop-frame only applies at 29.97 and 59.94; elsewhere the project setting is ignored. */
export function timecodeMode(project: ProjectRow, rate: Rate): { dropFrame: boolean; startFrame: number } {
  const dropFrame = project.drop_frame && supportsDropFrame(rate);
  return { dropFrame, startFrame: timecodeToFrames(project.start_timecode, rate, dropFrame) };
}

function versionJson(v: VersionRow, project: ProjectRow): Record<string, unknown> {
  const rate = rateOf(v);
  const out: Record<string, unknown> = {
    id: v.id,
    project_id: v.project_id,
    number: v.number,
    label: v.label,
    status: v.status,
    error: v.error,
    created_at: v.created_at,
    frame_count: v.frame_count,
    duration_s: v.duration_s,
    width: v.width,
    height: v.height,
    fps: rate,
  };
  if (rate && v.status === 'ready') {
    const { dropFrame, startFrame } = timecodeMode(project, rate);
    out.timecode = { drop_frame: dropFrame, start_frame: startFrame };
    out.playback = { hls: `/media/${v.id}/index.m3u8`, frame_index: `/media/${v.id}/frames.json` };
  }
  return out;
}

function projectJson(p: ProjectRow): Record<string, unknown> {
  return {
    id: p.id,
    name: p.name,
    start_timecode: p.start_timecode,
    drop_frame: p.drop_frame,
    created_at: p.created_at,
  };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { db, streamlab } = deps;
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 64 * 1024 });
  await app.register(cookie);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError)
      return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    if (err instanceof StreamlabError) {
      const status = err.status >= 500 ? 502 : err.status;
      return reply.code(status).send({ error: { code: err.code, message: `streamlab: ${err.message}` } });
    }
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply
        .code(e.statusCode)
        .send({ error: { code: 'validation_error', message: e.message ?? 'Bad request' } });
    }
    req.log.error(err);
    return reply.code(500).send({ error: { code: 'internal', message: 'Internal error' } });
  });

  const session = (req: FastifyRequest): string | undefined => req.cookies.sl_session || undefined;

  async function owner(req: FastifyRequest): Promise<StreamlabUser> {
    const s = session(req);
    const user = s ? await streamlab.me(s) : null;
    if (!user) throw unauthorized();
    return user;
  }

  function shareToken(req: FastifyRequest): string | undefined {
    const h = req.headers['x-share-token'];
    if (typeof h === 'string' && h) return h;
    const q = (req.query as Record<string, unknown> | undefined)?.token;
    return typeof q === 'string' && q ? q : undefined;
  }

  /** Who may see this project. A missing project and a refused caller are both 404. */
  async function access(req: FastifyRequest, projectId: string): Promise<Access> {
    if (!UUID.test(projectId)) throw notFound();
    const [project] = await db.query<ProjectRow>('select * from projects where id = $1', [projectId]);
    if (!project) throw notFound();
    const token = shareToken(req);
    if (token) {
      const [link] = await db.query<{ id: string; role: 'viewer' | 'commenter' }>(
        `select id, role from share_links where token_hash = $1 and project_id = $2
           and revoked_at is null and (expires_at is null or expires_at > now())`,
        [hashToken(token), projectId],
      );
      if (link) return { kind: 'guest', role: link.role, linkId: link.id, project };
    }
    const s = session(req);
    const user = s ? await streamlab.me(s) : null;
    if (user && (user.id === project.owner_id || user.role === 'admin')) return { kind: 'owner', user, project };
    if (!user && !token) throw unauthorized();
    throw notFound();
  }

  async function ownerAccess(req: FastifyRequest, projectId: string): Promise<Access & { kind: 'owner' }> {
    const a = await access(req, projectId);
    if (a.kind !== 'owner') throw forbidden('Only the project owner can do this');
    return a;
  }

  async function versionAccess(req: FastifyRequest, versionId: string): Promise<{ a: Access; v: VersionRow }> {
    if (!UUID.test(versionId)) throw notFound();
    const [v] = await db.query<VersionRow>('select * from versions where id = $1', [versionId]);
    if (!v) throw notFound();
    return { a: await access(req, v.project_id), v };
  }

  async function threads(versionId: string): Promise<(CommentRow & { replies: CommentRow[] })[]> {
    const rows = await db.query<CommentRow>(
      `select id, version_id, parent_id, frame, author_name, body, resolved, created_at,
              case when author_user_id is null then 'guest' else 'owner' end as author_kind
         from comments where version_id = $1 order by frame, created_at, id`,
      [versionId],
    );
    const roots = rows.filter((r) => !r.parent_id).map((r) => ({ ...r, replies: [] as CommentRow[] }));
    const byId = new Map(roots.map((r) => [r.id, r]));
    for (const r of rows) if (r.parent_id) byId.get(r.parent_id)?.replies.push(r);
    return roots;
  }

  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/api/dr/me', async (req) => {
    const user = await owner(req);
    return { id: user.id, email: user.email, role: user.role };
  });

  app.get('/api/dr/projects', async (req) => {
    const user = await owner(req);
    const rows = await db.query<ProjectRow>('select * from projects where owner_id = $1 order by created_at desc', [
      user.id,
    ]);
    return { items: rows.map(projectJson) };
  });

  app.post('/api/dr/projects', async (req, reply) => {
    const user = await owner(req);
    if (user.role === 'viewer') throw forbidden('A streamlab creator account is needed to upload');
    const body = parse(projectBody, req.body);
    const [p] = await db.query<ProjectRow>(
      `insert into projects (owner_id, name, start_timecode, drop_frame) values ($1, $2, coalesce($3, '01:00:00:00'), coalesce($4, true))
       returning *`,
      [user.id, body.name, body.start_timecode ?? null, body.drop_frame ?? null],
    );
    return reply.code(201).send(projectJson(p!));
  });

  app.get<{ Params: { id: string } }>('/api/dr/projects/:id', async (req) => {
    const a = await access(req, req.params.id);
    const versions = await db.query<VersionRow>('select * from versions where project_id = $1 order by number desc', [
      a.project.id,
    ]);
    return {
      ...projectJson(a.project),
      access: a.kind === 'owner' ? 'owner' : a.role,
      versions: versions.map((v) => versionJson(v, a.project)),
    };
  });

  app.post<{ Params: { id: string } }>('/api/dr/projects/:id/versions', async (req, reply) => {
    const a = await ownerAccess(req, req.params.id);
    const body = parse(versionBody, req.body);
    const [{ next } = { next: 1 }] = await db.query<{ next: number }>(
      'select coalesce(max(number), 0) + 1 as next from versions where project_id = $1',
      [a.project.id],
    );
    const created = await streamlab.createVideo(
      session(req)!,
      `${a.project.name} v${next}`.slice(0, 200),
      body.size_bytes,
    );
    const [v] = await db.query<VersionRow>(
      `insert into versions (project_id, number, label, streamlab_video_id) values ($1, $2, $3, $4) returning *`,
      [a.project.id, next, body.label, created.video.id],
    );
    return reply.code(201).send({ version: versionJson(v!, a.project), upload: created.upload });
  });

  app.post<{ Params: { id: string } }>('/api/dr/versions/:id/upload-complete', async (req, reply) => {
    const { a, v } = await versionAccess(req, req.params.id);
    if (a.kind !== 'owner') throw forbidden('Only the project owner can do this');
    if (v.status !== 'uploading') throw new HttpError(409, 'conflict', `Version is ${v.status}, not uploading`);
    await streamlab.completeUpload(session(req)!, v.streamlab_video_id!);
    await db.query(`update versions set status = 'transcoding', transcoding_since = now() where id = $1`, [v.id]);
    return reply.code(202).send({ status: 'transcoding' });
  });

  app.get<{ Params: { id: string } }>('/api/dr/versions/:id', async (req) => {
    const { a, v } = await versionAccess(req, req.params.id);
    return {
      ...versionJson(v, a.project),
      project: projectJson(a.project),
      access: a.kind === 'owner' ? 'owner' : a.role,
    };
  });

  app.get<{ Params: { id: string } }>('/api/dr/projects/:id/share-links', async (req) => {
    const a = await ownerAccess(req, req.params.id);
    const rows = await db.query(
      `select id, role, label, expires_at, revoked_at, created_at from share_links where project_id = $1 order by created_at desc`,
      [a.project.id],
    );
    return { items: rows };
  });

  app.post<{ Params: { id: string } }>('/api/dr/projects/:id/share-links', async (req, reply) => {
    const a = await ownerAccess(req, req.params.id);
    const body = parse(linkBody, req.body);
    const token = randomBytes(24).toString('base64url');
    const [link] = await db.query<{ id: string }>(
      `insert into share_links (project_id, token_hash, role, label, expires_at)
       values ($1, $2, $3, $4, case when $5::int is null then null else now() + make_interval(days => $5::int) end)
       returning id, role, label, expires_at, created_at`,
      [a.project.id, hashToken(token), body.role, body.label, body.expires_in_days ?? null],
    );
    // The token is shown once; only its sha256 is stored.
    const url = `${deps.webUrl.replace(/\/$/, '')}/p/${a.project.id}?token=${token}`;
    return reply.code(201).send({ link, token, url });
  });

  app.delete<{ Params: { id: string } }>('/api/dr/share-links/:id', async (req, reply) => {
    if (!UUID.test(req.params.id)) throw notFound();
    const [link] = await db.query<{ project_id: string }>('select project_id from share_links where id = $1', [
      req.params.id,
    ]);
    if (!link) throw notFound();
    await ownerAccess(req, link.project_id);
    await db.query('update share_links set revoked_at = coalesce(revoked_at, now()) where id = $1', [req.params.id]);
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>('/api/dr/versions/:id/comments', async (req) => {
    const { v } = await versionAccess(req, req.params.id);
    return { items: await threads(v.id) };
  });

  app.post<{ Params: { id: string } }>('/api/dr/versions/:id/comments', async (req, reply) => {
    const { a, v } = await versionAccess(req, req.params.id);
    if (a.kind === 'guest' && a.role !== 'commenter') throw forbidden('This link can view but not comment');
    const body = parse(commentBody, req.body);
    if (v.frame_count !== null && body.frame >= v.frame_count) {
      throw invalid(`frame must be below ${v.frame_count} (the version's frame count)`);
    }
    let frame = body.frame;
    if (body.parent_id) {
      const [parent] = await db.query<{ frame: number; parent_id: string | null }>(
        'select frame, parent_id from comments where id = $1 and version_id = $2',
        [body.parent_id, v.id],
      );
      if (!parent) throw invalid('parent_id: no such comment on this version');
      if (parent.parent_id) throw invalid('parent_id: reply to the thread, not to a reply');
      frame = parent.frame; // replies live on their thread's frame
    }
    const author = a.kind === 'owner' ? a.user.email : body.author_name;
    if (!author) throw invalid('author_name: required for share-link guests');
    const [c] = await db.query<{ id: string }>(
      `insert into comments (version_id, parent_id, frame, author_name, author_user_id, share_link_id, body)
       values ($1, $2, $3, $4, $5, $6, $7) returning id, parent_id, frame, author_name, body, resolved, created_at`,
      [
        v.id,
        body.parent_id ?? null,
        frame,
        author,
        a.kind === 'owner' ? a.user.id : null,
        a.kind === 'guest' ? a.linkId : null,
        body.body,
      ],
    );
    return reply.code(201).send(c);
  });

  app.patch<{ Params: { id: string } }>('/api/dr/comments/:id', async (req) => {
    if (!UUID.test(req.params.id)) throw notFound();
    const [c] = await db.query<{ version_id: string; parent_id: string | null }>(
      'select version_id, parent_id from comments where id = $1',
      [req.params.id],
    );
    if (!c) throw notFound();
    const { a } = await versionAccess(req, c.version_id);
    if (a.kind !== 'owner') throw forbidden('Only the project owner can resolve notes');
    if (c.parent_id) throw invalid('resolve the thread, not a reply');
    const body = parse(resolveBody, req.body);
    const [row] = await db.query('update comments set resolved = $2 where id = $1 returning id, resolved', [
      req.params.id,
      body.resolved,
    ]);
    return row;
  });

  async function exportInput(req: FastifyRequest, versionId: string) {
    const { a, v } = await versionAccess(req, versionId);
    const rate = rateOf(v);
    if (!rate || v.status !== 'ready') throw new HttpError(409, 'conflict', 'The version is not ready yet');
    const { dropFrame, startFrame } = timecodeMode(a.project, rate);
    const list: NoteThread[] = (await threads(v.id)).map((t) => ({
      id: t.id,
      frame: t.frame,
      author: t.author_name,
      body: t.body,
      resolved: t.resolved,
      createdAt: new Date(t.created_at).toISOString(),
      replies: t.replies.map((r) => ({
        id: r.id,
        frame: r.frame,
        author: r.author_name,
        body: r.body,
        resolved: r.resolved,
        createdAt: new Date(r.created_at).toISOString(),
      })),
    }));
    const title = `${a.project.name} v${v.number}${v.label ? ` ${v.label}` : ''}`;
    const file = `${a.project.name}-v${v.number}`.replace(/[^A-Za-z0-9._-]+/g, '_');
    return { input: { title, rate, dropFrame, startFrame, threads: list }, file };
  }

  app.get<{ Params: { id: string } }>('/api/dr/versions/:id/export.edl', async (req, reply) => {
    const { input, file } = await exportInput(req, req.params.id);
    return reply
      .type('text/plain; charset=utf-8')
      .header('content-disposition', `attachment; filename="${file}-markers.edl"`)
      .send(toResolveEdl(input));
  });

  app.get<{ Params: { id: string } }>('/api/dr/versions/:id/export.csv', async (req, reply) => {
    const { input, file } = await exportInput(req, req.params.id);
    return reply
      .type('text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${file}-notes.csv"`)
      .send(toCsv(input));
  });

  app.get<{ Params: { id: string; file: string } }>('/media/:id/:file', async (req, reply: FastifyReply) => {
    const { v } = await versionAccess(req, req.params.id);
    if (v.status !== 'ready' || !MEDIA_FILE.test(req.params.file)) throw notFound();
    const path = join(deps.mediaDir, v.id, req.params.file);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw notFound();
    const ext = req.params.file.split('.').pop()!;
    return reply
      .type(CONTENT_TYPES[ext] ?? 'application/octet-stream')
      .header('content-length', info.size)
      .header('cache-control', 'private, max-age=3600')
      .send(createReadStream(path));
  });

  return app;
}
