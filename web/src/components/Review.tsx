'use client';

import Hls from 'hls.js';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, withToken, type Thread, type VersionDetail } from '@/lib/api';
import { frameAtMediaTime, frameFromTimecode, seekTimeForFrame, timecodeLabel, type FrameIndex } from '@/lib/frames';

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const GUEST_NAME_KEY = 'dailies-room:guest-name';

/** The review player: frame-accurate stepping, SMPTE timecode, and notes pinned to frames. */
export function Review({ versionId, token }: { versionId: string; token: string | null }) {
  const [version, setVersion] = useState<VersionDetail | null>(null);
  const [index, setIndex] = useState<FrameIndex | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const v = await api<VersionDetail>(`/api/dr/versions/${versionId}`, { token });
      setVersion(v);
      if (v.playback && !index) setIndex(await api<FrameIndex>(v.playback.frame_index, { token }));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [versionId, token, index]);

  useEffect(() => {
    void load();
  }, [load]);

  const notReady = version && version.status !== 'ready' && version.status !== 'failed';
  useEffect(() => {
    if (!notReady) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [notReady, load]);

  if (error) return <p className="error">{error}</p>;
  if (!version) return <p className="muted">Loading…</p>;
  if (version.status === 'failed') return <p className="error">This version failed: {version.error}</p>;
  if (!version.playback || !version.timecode || !index) {
    return <p className="muted">Preparing the review proxy ({version.status})…</p>;
  }
  return <Player version={version} index={index} token={token} />;
}

function Player({ version, index, token }: { version: VersionDetail; index: FrameIndex; token: string | null }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [error, setError] = useState('');
  const mode = version.timecode!;
  const tc = useCallback((f: number) => timecodeLabel(f, index, mode), [index, mode]);
  const canComment = version.access !== 'viewer';
  const owner = version.access === 'owner';

  // hls.js for every browser with MSE; the share token rides on each playlist/segment request.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !version.playback) return;
    if (!Hls.isSupported()) {
      setError('This browser lacks Media Source Extensions, which the review player needs.');
      return;
    }
    const hls = new Hls({
      xhrSetup: (xhr) => {
        if (token) xhr.setRequestHeader('x-share-token', token);
      },
    });
    hls.loadSource(version.playback.hls);
    hls.attachMedia(video);
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) setError(`Playback error: ${data.details}`);
    });
    return () => hls.destroy();
  }, [version.playback, token]);

  // Track the shown frame. requestVideoFrameCallback reports the presented frame's media time;
  // otherwise fall back to currentTime on every animation frame.
  useEffect(() => {
    const video = videoRef.current as VideoWithRvfc | null;
    if (!video) return;
    let handle = 0;
    let stopped = false;
    if (video.requestVideoFrameCallback) {
      const tick = (_now: number, meta: { mediaTime: number }) => {
        if (stopped) return;
        setFrame(frameAtMediaTime(meta.mediaTime, index));
        handle = video.requestVideoFrameCallback!(tick);
      };
      handle = video.requestVideoFrameCallback(tick);
      const onSeeked = () => setFrame(frameAtMediaTime(video.currentTime, index));
      video.addEventListener('seeked', onSeeked);
      return () => {
        stopped = true;
        video.cancelVideoFrameCallback?.(handle);
        video.removeEventListener('seeked', onSeeked);
      };
    }
    const loop = () => {
      if (stopped) return;
      setFrame(frameAtMediaTime(video.currentTime, index));
      handle = requestAnimationFrame(loop);
    };
    handle = requestAnimationFrame(loop);
    return () => {
      stopped = true;
      cancelAnimationFrame(handle);
    };
  }, [index]);

  const seek = useCallback(
    (f: number) => {
      const video = videoRef.current;
      if (!video) return;
      video.pause();
      video.currentTime = seekTimeForFrame(f, index);
      setFrame(Math.min(Math.max(0, f), index.frame_count - 1));
    },
    [index]
  );

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play();
    else video.pause();
  }, []);

  const loadThreads = useCallback(async () => {
    try {
      setThreads((await api<{ items: Thread[] }>(`/api/dr/versions/${version.id}/comments`, { token })).items);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [version.id, token]);
  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select')) return;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft') seek(frame - step);
    else if (e.key === 'ArrowRight') seek(frame + step);
    else if (e.key === ' ' || e.key === 'k') toggle();
    else if (e.key === 'Home') seek(0);
    else if (e.key === 'End') seek(index.frame_count - 1);
    else return;
    e.preventDefault();
  }

  const current = useMemo(() => threads.find((t) => t.frame === frame)?.id, [threads, frame]);
  const title = `${version.project.name} · v${version.number}${version.label ? ` · ${version.label}` : ''}`;

  return (
    <div className="review" onKeyDown={onKey}>
      <section>
        <h1 style={{ marginTop: 0 }}>{title}</h1>
        <video
          ref={videoRef}
          playsInline
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onClick={toggle}
          aria-label="Review video"
        />
        <Timeline index={index} frame={frame} threads={threads} onSeek={seek} />
        <div className="row" role="toolbar" aria-label="Transport">
          <button onClick={() => seek(frame - 10)} aria-label="Back 10 frames">
            «10
          </button>
          <button onClick={() => seek(frame - 1)} aria-label="Previous frame">
            ‹1
          </button>
          <button className="primary" onClick={toggle}>
            {playing ? 'Pause' : 'Play'}
          </button>
          <button onClick={() => seek(frame + 1)} aria-label="Next frame">
            1›
          </button>
          <button onClick={() => seek(frame + 10)} aria-label="Forward 10 frames">
            10»
          </button>
          <span className="tc big" aria-live="off" data-testid="timecode">
            {tc(frame)}
          </span>
          <span className="muted mono">
            frame {frame} / {index.frame_count - 1}
          </span>
          <JumpTo
            onJump={(text) => {
              const f = frameFromTimecode(text, index, mode);
              if (f === null) return false;
              seek(f);
              return true;
            }}
          />
        </div>
        <p className="muted">
          Keys: ←/→ one frame, shift+←/→ ten, space or K play/pause, Home/End.{' '}
          {(index.fps.num / index.fps.den).toFixed(3)} fps
          {mode.drop_frame ? ' drop-frame' : ''}. Notes:{' '}
          <a href={withToken(`/api/dr/versions/${version.id}/export.edl`, token)}>Resolve EDL</a> ·{' '}
          <a href={withToken(`/api/dr/versions/${version.id}/export.csv`, token)}>CSV</a>
        </p>
        {error && <p className="error">{error}</p>}
      </section>
      <aside className="panel notes" aria-label="Notes">
        <h2 style={{ marginTop: 0 }}>Notes ({threads.length})</h2>
        {canComment && (
          <NoteForm
            guest={!owner}
            label={`at ${tc(frame)}`}
            onSubmit={async (body, author) => {
              await api(`/api/dr/versions/${version.id}/comments`, {
                method: 'POST',
                token,
                json: { frame, body, ...(owner ? {} : { author_name: author }) },
              });
              await loadThreads();
            }}
            onFocus={() => videoRef.current?.pause()}
          />
        )}
        <ul className="plain">
          {threads.map((t) => (
            <li key={t.id} className={`note${t.resolved ? ' resolved' : ''}${t.id === current ? ' current' : ''}`}>
              <button className="seek tc" onClick={() => seek(t.frame)}>
                {tc(t.frame)}
              </button>{' '}
              <strong>{t.author_name}</strong>
              <div className="body">{t.body}</div>
              {owner && (
                <button
                  onClick={async () => {
                    await api(`/api/dr/comments/${t.id}`, { method: 'PATCH', json: { resolved: !t.resolved } });
                    await loadThreads();
                  }}
                >
                  {t.resolved ? 'Reopen' : 'Resolve'}
                </button>
              )}
              {(t.replies.length > 0 || canComment) && (
                <div className="replies">
                  {t.replies.map((r) => (
                    <div key={r.id}>
                      <strong>{r.author_name}</strong>: {r.body}
                    </div>
                  ))}
                  {canComment && (
                    <NoteForm
                      compact
                      guest={!owner}
                      label="Reply"
                      onSubmit={async (body, author) => {
                        await api(`/api/dr/versions/${version.id}/comments`, {
                          method: 'POST',
                          token,
                          json: { frame: t.frame, parent_id: t.id, body, ...(owner ? {} : { author_name: author }) },
                        });
                        await loadThreads();
                      }}
                    />
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

function Timeline({
  index,
  frame,
  threads,
  onSeek,
}: {
  index: FrameIndex;
  frame: number;
  threads: Thread[];
  onSeek: (f: number) => void;
}) {
  const last = Math.max(1, index.frame_count - 1);
  const pct = (f: number) => `${(f / last) * 100}%`;
  return (
    <div
      className="timeline"
      role="slider"
      tabIndex={-1}
      aria-label="Timeline"
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={frame}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        onSeek(Math.round(((e.clientX - box.left) / box.width) * last));
      }}
    >
      <div className="head" style={{ left: pct(frame) }} />
      {threads.map((t) => (
        <button
          key={t.id}
          className={`marker${t.resolved ? ' resolved' : ''}`}
          style={{ left: pct(t.frame) }}
          title={`${t.author_name}: ${t.body}`}
          aria-label={`Note by ${t.author_name}`}
          onClick={(e) => {
            e.stopPropagation();
            onSeek(t.frame);
          }}
        />
      ))}
    </div>
  );
}

function JumpTo({ onJump }: { onJump: (text: string) => boolean }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        setBad(!onJump(text));
      }}
    >
      <input
        className="mono"
        size={11}
        aria-label="Go to timecode"
        placeholder="hh:mm:ss:ff"
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-invalid={bad}
      />
      <button type="submit">Go</button>
    </form>
  );
}

function NoteForm({
  label,
  guest,
  compact,
  onSubmit,
  onFocus,
}: {
  label: string;
  guest: boolean;
  compact?: boolean;
  onSubmit: (body: string, author: string) => Promise<void>;
  onFocus?: () => void;
}) {
  const [body, setBody] = useState('');
  const [author, setAuthor] = useState(() =>
    typeof window === 'undefined' ? '' : (window.localStorage.getItem(GUEST_NAME_KEY) ?? '')
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (guest) window.localStorage.setItem(GUEST_NAME_KEY, author);
      await onSubmit(body, author);
      setBody('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: '0.3rem', margin: '0.4rem 0' }}>
      {guest && !compact && (
        <input
          aria-label="Your name"
          placeholder="Your name"
          required
          value={author}
          onChange={(e) => setAuthor(e.target.value)}
        />
      )}
      <textarea
        aria-label={compact ? 'Reply' : 'Note'}
        placeholder={compact ? 'Reply…' : 'Note at this frame…'}
        rows={compact ? 1 : 3}
        required
        value={body}
        onFocus={onFocus}
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="row">
        <button type="submit" className={compact ? '' : 'primary'} disabled={busy || (guest && !author)}>
          {compact ? 'Reply' : `Add note ${label}`}
        </button>
        {error && <span className="error">{error}</span>}
      </div>
    </form>
  );
}
