// API-level end-to-end: an owner makes a project and a version, the worker turns it into a review
// proxy, a share-link guest comments at frame N, and the exports carry the exact timecode.
// streamlab is a stub that follows its OpenAPI contract; Postgres is PGlite in memory.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { migrate, openDb, type Db } from '../src/db.js';
import type { FrameIndex, ProxyBuilder } from '../src/proxy.js';
import type { Streamlab, StreamlabUser, StreamlabVideo } from '../src/streamlab.js';
import { workerTick } from '../src/worker.js';

const OWNER: StreamlabUser = { id: '11111111-1111-4111-8111-111111111111', email: 'dir@example.test', role: 'creator' };
const OTHER: StreamlabUser = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'other@example.test',
  role: 'creator',
};

function stubStreamlab() {
  const videos = new Map<string, StreamlabVideo>();
  const sessions: Record<string, StreamlabUser> = { 'owner-session': OWNER, 'other-session': OTHER };
  let n = 0;
  const api: Streamlab = {
    me: async (s) => sessions[s] ?? null,
    async createVideo(s) {
      if (!sessions[s]) throw new Error('signed out');
      const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(++n).padStart(12, '0')}`;
      const video = { id, status: 'draft', duration_s: null, width: null, height: null };
      videos.set(id, video);
      return { video, upload: { url: `http://s3.test/streamlab-uploads/${id}/source`, method: 'PUT', headers: {} } };
    },
    async completeUpload(_s, id) {
      videos.get(id)!.status = 'transcoding';
    },
    async getVideo(id) {
      const v = videos.get(id);
      return v && v.status === 'ready' ? v : null; // signed out: unlisted is visible only when ready
    },
  };
  const finish = (id: string) => {
    const v = videos.get(id)!;
    v.status = 'ready';
    v.playback = { hls: `http://s3.test/streamlab-media/videos/${id}/master.m3u8`, poster: '', thumbnails_vtt: '' };
  };
  return { api, finish };
}

/** Stands in for ffmpeg: ten minutes and a bit of 29.97 footage. */
const fakeProxy: ProxyBuilder = async (_input, outDir) => {
  const index: FrameIndex = {
    version: 1,
    fps: { num: 30000, den: 1001 },
    gop: 30,
    frame_count: 20000,
    first_pts: 0,
    duration_s: 20000 / (30000 / 1001),
    width: 1280,
    height: 720,
    keyframes: [0, 30],
    segments: [],
  };
  await writeFile(join(outDir, 'frames.json'), JSON.stringify(index));
  await writeFile(join(outDir, 'index.m3u8'), '#EXTM3U\n');
  return index;
};

describe('dailies-room API end to end', () => {
  let db: Db;
  let app: FastifyInstance;
  let mediaDir: string;
  const sl = stubStreamlab();
  const asOwner = { cookie: 'sl_session=owner-session' };
  let projectId = '';
  let versionId = '';
  let commentToken = '';
  let viewToken = '';

  beforeAll(async () => {
    db = await openDb('pglite:memory');
    await migrate(db);
    mediaDir = await mkdtemp(join(process.env.DAILIES_TMP ?? tmpdir(), 'media-'));
    app = await buildApp({ db, streamlab: sl.api, mediaDir, webUrl: 'http://web.test' });
  });

  afterAll(async () => {
    await app?.close();
    await db?.close();
    if (mediaDir) await rm(mediaDir, { recursive: true, force: true });
  });

  it('needs a streamlab session for owner routes', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/dr/projects' })).statusCode).toBe(401);
  });

  it('creates a project and a version through streamlab', async () => {
    const p = await app.inject({
      method: 'POST',
      url: '/api/dr/projects',
      headers: asOwner,
      payload: { name: 'Short film', drop_frame: true },
    });
    expect(p.statusCode).toBe(201);
    projectId = p.json().id;
    expect(p.json().start_timecode).toBe('01:00:00:00');

    const v = await app.inject({
      method: 'POST',
      url: `/api/dr/projects/${projectId}/versions`,
      headers: asOwner,
      payload: { label: 'picture lock', size_bytes: 1000 },
    });
    expect(v.statusCode).toBe(201);
    versionId = v.json().version.id;
    expect(v.json().version.number).toBe(1);
    expect(v.json().upload.method).toBe('PUT');

    const done = await app.inject({
      method: 'POST',
      url: `/api/dr/versions/${versionId}/upload-complete`,
      headers: asOwner,
    });
    expect(done.statusCode).toBe(202);
    const again = await app.inject({
      method: 'POST',
      url: `/api/dr/versions/${versionId}/upload-complete`,
      headers: asOwner,
    });
    expect(again.statusCode).toBe(409);
  });

  it('hides the project from other accounts', async () => {
    const r = await app.inject({
      method: 'GET',
      url: `/api/dr/projects/${projectId}`,
      headers: { cookie: 'sl_session=other-session' },
    });
    expect(r.statusCode).toBe(404);
  });

  it('waits for streamlab, then builds the review proxy', async () => {
    const deps = { db, streamlab: sl.api, buildProxy: fakeProxy, mediaDir };
    expect(await workerTick(deps)).toBe(0); // streamlab still transcoding
    const [row] = await db.query<{ streamlab_video_id: string }>(
      'select streamlab_video_id from versions where id = $1',
      [versionId],
    );
    sl.finish(row!.streamlab_video_id);
    expect(await workerTick(deps)).toBe(1);

    const v = await app.inject({ method: 'GET', url: `/api/dr/versions/${versionId}`, headers: asOwner });
    expect(v.json()).toMatchObject({
      status: 'ready',
      frame_count: 20000,
      fps: { num: 30000, den: 1001 },
      timecode: { drop_frame: true, start_frame: 107892 },
      playback: { frame_index: `/media/${versionId}/frames.json` },
    });
    const idx = await app.inject({ method: 'GET', url: `/media/${versionId}/frames.json`, headers: asOwner });
    expect(idx.statusCode).toBe(200);
    expect(idx.json().gop).toBe(30);
    expect((await app.inject({ method: 'GET', url: `/media/${versionId}/..%2Fx`, headers: asOwner })).statusCode).toBe(
      404,
    );
  });

  it('makes share links with roles and shows the token once', async () => {
    const c = await app.inject({
      method: 'POST',
      url: `/api/dr/projects/${projectId}/share-links`,
      headers: asOwner,
      payload: { role: 'commenter', label: 'DP' },
    });
    expect(c.statusCode).toBe(201);
    commentToken = c.json().token;
    expect(c.json().url).toBe(`http://web.test/p/${projectId}?token=${commentToken}`);
    const v = await app.inject({
      method: 'POST',
      url: `/api/dr/projects/${projectId}/share-links`,
      headers: asOwner,
      payload: { role: 'viewer' },
    });
    viewToken = v.json().token;
    const list = await app.inject({
      method: 'GET',
      url: `/api/dr/projects/${projectId}/share-links`,
      headers: asOwner,
    });
    expect(JSON.stringify(list.json())).not.toContain(commentToken);

    const guest = await app.inject({ method: 'GET', url: `/api/dr/projects/${projectId}?token=${viewToken}` });
    expect(guest.json().access).toBe('viewer');
    const bad = await app.inject({ method: 'GET', url: `/api/dr/projects/${projectId}?token=nope` });
    expect(bad.statusCode).toBe(404);
    const guestLinks = await app.inject({
      method: 'GET',
      url: `/api/dr/projects/${projectId}/share-links`,
      headers: { 'x-share-token': commentToken },
    });
    expect(guestLinks.statusCode).toBe(403);
  });

  it('lets a commenter pin a note to frame N, but not a viewer', async () => {
    const N = 17982; // exactly ten minutes of 29.97 drop-frame
    const viewer = await app.inject({
      method: 'POST',
      url: `/api/dr/versions/${versionId}/comments`,
      headers: { 'x-share-token': viewToken },
      payload: { frame: N, body: 'hi', author_name: 'V' },
    });
    expect(viewer.statusCode).toBe(403);

    const c = await app.inject({
      method: 'POST',
      url: `/api/dr/versions/${versionId}/comments`,
      headers: { 'x-share-token': commentToken },
      payload: { frame: N, body: 'Boom dips into frame, top left', author_name: 'Sam (DP)' },
    });
    expect(c.statusCode).toBe(201);
    expect(c.json().frame).toBe(N);

    const reply = await app.inject({
      method: 'POST',
      url: `/api/dr/versions/${versionId}/comments`,
      headers: asOwner,
      payload: { frame: 0, body: 'Will fix, thanks', parent_id: c.json().id },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json().frame).toBe(N); // replies stay on the thread's frame

    const early = await app.inject({
      method: 'POST',
      url: `/api/dr/versions/${versionId}/comments`,
      headers: { 'x-share-token': commentToken },
      payload: { frame: 12, body: 'Slate visible', author_name: 'Sam (DP)' },
    });
    expect(early.statusCode).toBe(201);
    const past = await app.inject({
      method: 'POST',
      url: `/api/dr/versions/${versionId}/comments`,
      headers: { 'x-share-token': commentToken },
      payload: { frame: 20000, body: 'x', author_name: 'S' },
    });
    expect(past.statusCode).toBe(400);

    const resolve = await app.inject({
      method: 'PATCH',
      url: `/api/dr/comments/${early.json().id}`,
      headers: asOwner,
      payload: { resolved: true },
    });
    expect(resolve.statusCode).toBe(200);
    const guestResolve = await app.inject({
      method: 'PATCH',
      url: `/api/dr/comments/${early.json().id}`,
      headers: { 'x-share-token': commentToken },
      payload: { resolved: false },
    });
    expect(guestResolve.statusCode).toBe(403);

    const list = await app.inject({
      method: 'GET',
      url: `/api/dr/versions/${versionId}/comments`,
      headers: { 'x-share-token': viewToken },
    });
    expect(list.json().items.map((t: { frame: number; replies: unknown[] }) => [t.frame, t.replies.length])).toEqual([
      [12, 0],
      [N, 1],
    ]);
  });

  it('exports a Resolve marker EDL and CSV with the exact timecode', async () => {
    const edl = await app.inject({
      method: 'GET',
      url: `/api/dr/versions/${versionId}/export.edl`,
      headers: { 'x-share-token': viewToken },
    });
    expect(edl.statusCode).toBe(200);
    expect(edl.headers['content-disposition']).toContain('Short_film-v1-markers.edl');
    expect(edl.body.split('\r\n')).toEqual([
      'TITLE: Short film v1 picture lock',
      'FCM: DROP FRAME',
      '',
      '001  001      V     C        01:00:00;12 01:00:00;13 01:00:00;12 01:00:00;13  ',
      ' |C:ResolveColorGreen |M:Sam (DP): Slate visible |D:1',
      '',
      '002  001      V     C        01:10:00;00 01:10:00;01 01:10:00;00 01:10:00;01  ',
      ' |C:ResolveColorBlue |M:Sam (DP): Boom dips into frame, top left // dir@example.test: Will fix, thanks |D:1',
      '',
    ]);

    const csv = await app.inject({ method: 'GET', url: `/api/dr/versions/${versionId}/export.csv`, headers: asOwner });
    const rows = csv.body.trim().split('\r\n');
    expect(rows).toHaveLength(4);
    expect(rows[2]).toMatch(/^2,[0-9a-f-]{36},,17982,01:10:00;00,Sam \(DP\),"Boom dips into frame, top left",false,/);
  });

  it('revoking a link locks the guest out', async () => {
    const [link] = await db.query<{ id: string }>(`select id from share_links where role = 'commenter'`);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/dr/share-links/${link!.id}`, headers: asOwner })).statusCode,
    ).toBe(204);
    const r = await app.inject({
      method: 'GET',
      url: `/api/dr/versions/${versionId}/comments`,
      headers: { 'x-share-token': commentToken },
    });
    expect(r.statusCode).toBe(404);
  });
});
