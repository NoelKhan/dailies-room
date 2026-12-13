'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, withToken, type ProjectDetail, type ShareLink, type UploadTarget, type Version } from '@/lib/api';

const BUSY = new Set(['uploading', 'transcoding', 'proxying']);

/** A project's versions. Owners also upload versions and manage share links; guests only browse. */
export function ProjectView({ projectId, token }: { projectId: string; token: string | null }) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setProject(await api<ProjectDetail>(`/api/dr/projects/${projectId}`, { token }));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [projectId, token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while a version is still being transcoded by streamlab or proxied by the worker.
  const busy = project?.versions.some((v) => v.status !== 'uploading' && BUSY.has(v.status));
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [busy, load]);

  if (error) return <p className="error">{error}</p>;
  if (!project) return <p className="muted">Loading…</p>;
  const owner = project.access === 'owner';
  return (
    <>
      <h1>{project.name}</h1>
      <p className="muted">
        Start timecode <span className="mono">{project.start_timecode}</span>
        {project.drop_frame ? ' (drop-frame where the rate allows)' : ''} · you are{' '}
        {owner ? 'the owner' : `a ${project.access}`}
      </p>
      {owner && <UploadVersion projectId={project.id} onChange={load} />}
      <section className="panel">
        <h2>Versions</h2>
        <ul className="plain">
          {project.versions.length === 0 && <li className="muted">No versions yet.</li>}
          {project.versions.map((v) => (
            <VersionRow key={v.id} v={v} token={token} />
          ))}
        </ul>
      </section>
      {owner && <ShareLinks projectId={project.id} />}
    </>
  );
}

function VersionRow({ v, token }: { v: Version; token: string | null }) {
  const fps = v.fps ? (v.fps.num / v.fps.den).toFixed(3).replace(/\.?0+$/, '') : null;
  return (
    <li>
      <strong>v{v.number}</strong> {v.label}{' '}
      {v.status === 'ready' ? (
        <a href={withToken(`/review/${v.id}`, token)}>Review</a>
      ) : (
        <span className={v.status === 'failed' ? 'error' : 'muted'}>
          {v.status}
          {v.error ? `: ${v.error}` : ''}
        </span>
      )}{' '}
      {fps && (
        <span className="muted mono">
          {fps} fps · {v.frame_count} frames · {v.width}×{v.height}
        </span>
      )}
    </li>
  );
}

function putFile(target: UploadTarget, file: File, onProgress: (f: number) => void): Promise<void> {
  // fetch has no upload progress, so XHR.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(target.method, target.url);
    for (const [k, val] of Object.entries(target.headers)) xhr.setRequestHeader(k, val);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error('Upload failed: network error'));
    xhr.send(file);
  });
}

function UploadVersion({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError('');
    setProgress(0);
    try {
      const { version, upload } = await api<{ version: Version; upload: UploadTarget }>(
        `/api/dr/projects/${projectId}/versions`,
        { method: 'POST', json: { label, size_bytes: file.size } }
      );
      onChange();
      await putFile(upload, file, setProgress);
      await api(`/api/dr/versions/${version.id}/upload-complete`, { method: 'POST' });
      setFile(null);
      setLabel('');
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProgress(null);
    }
  }
  return (
    <form className="row panel" onSubmit={submit} aria-label="Upload a version">
      <input
        type="file"
        accept="video/*"
        aria-label="Video file"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      <input
        aria-label="Version label"
        placeholder="Label (e.g. picture lock)"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      <button className="primary" type="submit" disabled={!file || progress !== null}>
        Upload version
      </button>
      {progress !== null && <progress max={1} value={progress} />}
      {error && <span className="error">{error}</span>}
    </form>
  );
}

function ShareLinks({ projectId }: { projectId: string }) {
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [role, setRole] = useState<'viewer' | 'commenter'>('commenter');
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLinks((await api<{ items: ShareLink[] }>(`/api/dr/projects/${projectId}/share-links`)).items);
  }, [projectId]);
  useEffect(() => {
    void load().catch((e: Error) => setError(e.message));
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const json: Record<string, unknown> = { role, label };
      if (days) json.expires_in_days = Number(days);
      const r = await api<{ url: string }>(`/api/dr/projects/${projectId}/share-links`, { method: 'POST', json });
      setFresh(r.url);
      setLabel('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="panel">
      <h2>Share links</h2>
      <form className="row" onSubmit={create} aria-label="New share link">
        <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as 'viewer' | 'commenter')}>
          <option value="commenter">Can comment</option>
          <option value="viewer">View only</option>
        </select>
        <input
          aria-label="Link label"
          placeholder="Label (e.g. client)"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <input
          aria-label="Expires in days"
          placeholder="Expires in days"
          type="number"
          min={1}
          max={365}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
        <button className="primary" type="submit">
          Create link
        </button>
      </form>
      {error && <p className="error">{error}</p>}
      {fresh && (
        <p>
          Copy this link now; it is shown only once:{' '}
          <input readOnly className="mono" size={60} value={fresh} onFocus={(e) => e.target.select()} />
        </p>
      )}
      <ul className="plain">
        {links.map((l) => (
          <li key={l.id}>
            {l.role} {l.label && `· ${l.label}`}{' '}
            <span className="muted">
              {l.revoked_at
                ? 'revoked'
                : l.expires_at
                  ? `expires ${new Date(l.expires_at).toLocaleDateString()}`
                  : 'no expiry'}
            </span>{' '}
            {!l.revoked_at && (
              <button
                onClick={async () => {
                  await api(`/api/dr/share-links/${l.id}`, { method: 'DELETE' });
                  await load();
                }}
              >
                Revoke
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
