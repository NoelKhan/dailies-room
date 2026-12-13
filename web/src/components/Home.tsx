'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type Project } from '@/lib/api';

interface Me {
  id: string;
  email: string;
  role: string;
}

/** Sign in with a streamlab account, then list and create review projects. */
export function Home() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const user = await api<Me>('/api/dr/me');
      setMe(user);
      setProjects((await api<{ items: Project[] }>('/api/dr/projects')).items);
    } catch (e) {
      setMe(null);
      if ((e as { status?: number }).status !== 401) setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (me === undefined) return <p className="muted">Loading…</p>;
  if (!me) return <SignIn onDone={load} error={error} />;
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Projects</h1>
        <span className="muted">
          {me.email}{' '}
          <button
            onClick={async () => {
              await api('/api/auth/logout', { method: 'POST' });
              setMe(null);
            }}
          >
            Sign out
          </button>
        </span>
      </div>
      {error && <p className="error">{error}</p>}
      <NewProject onCreated={(p) => setProjects((ps) => [p, ...ps])} />
      <ul className="plain panel">
        {projects.length === 0 && <li className="muted">No projects yet.</li>}
        {projects.map((p) => (
          <li key={p.id}>
            <a href={`/projects/${p.id}`}>{p.name}</a>{' '}
            <span className="muted mono">
              starts {p.start_timecode}
              {p.drop_frame ? ' DF' : ''}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function SignIn({ onDone, error: initial }: { onDone: () => void; error: string }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(initial);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const json = mode === 'login' ? { email, password } : { email, password, role: 'creator' };
      await api(`/api/auth/${mode}`, { method: 'POST', json });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <section className="panel" style={{ maxWidth: 420 }}>
      <h1>{mode === 'login' ? 'Sign in' : 'Create a creator account'}</h1>
      <p className="muted">dailies room uses your streamlab account.</p>
      <form onSubmit={submit} style={{ display: 'grid', gap: '0.5rem' }}>
        <label>
          Email
          <br />
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <br />
          <input
            type="password"
            required
            minLength={mode === 'signup' ? 10 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="row">
          <button className="primary" type="submit">
            {mode === 'login' ? 'Sign in' : 'Sign up'}
          </button>
          <button type="button" onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
            {mode === 'login' ? 'New here? Sign up' : 'Have an account? Sign in'}
          </button>
        </div>
      </form>
    </section>
  );
}

function NewProject({ onCreated }: { onCreated: (p: Project) => void }) {
  const [name, setName] = useState('');
  const [start, setStart] = useState('01:00:00:00');
  const [dropFrame, setDropFrame] = useState(true);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const p = await api<Project>('/api/dr/projects', {
        method: 'POST',
        json: { name, start_timecode: start, drop_frame: dropFrame },
      });
      setName('');
      onCreated(p);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <form className="row panel" onSubmit={submit} aria-label="New project">
      <input
        aria-label="Project name"
        placeholder="Project name"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label>
        Start TC <input className="mono" size={11} value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      <label>
        <input type="checkbox" checked={dropFrame} onChange={(e) => setDropFrame(e.target.checked)} /> Drop-frame
        (29.97/59.94)
      </label>
      <button className="primary" type="submit">
        Create project
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}
