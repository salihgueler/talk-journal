import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from 'cdk-blocks';
import { go, href } from '../router';
import { clock, duration, parseSummary, when } from '../lib/format';
import { useTalkUpdates } from '../lib/useTalkUpdates';

type Talk = Awaited<ReturnType<typeof api.getTalk>>;

export function TalkView({ talkId }: { talkId: string }) {
  const [talk, setTalk] = useState<Talk | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const audio = useRef<HTMLAudioElement>(null);

  const load = useCallback(async () => {
    try {
      const t = await api.getTalk(talkId);
      if (t.status === 'recording') {
        go({ name: 'record', talkId });
        return;
      }
      setTalk(t);
    } catch {
      setMissing(true);
    }
  }, [talkId]);

  useEffect(() => { void load(); }, [load]);
  useTalkUpdates((id) => {
    if (!id || id === talkId) void load();
  }, talk?.status === 'summarizing');

  const seek = (at: number) => {
    const el = audio.current;
    if (!el) return;
    el.currentTime = at;
    void el.play();
  };

  const retry = async () => {
    setBusy('retry');
    await api.retrySummary(talkId);
    await load();
    setBusy('');
  };

  const rename = async () => {
    const next = titleDraft.trim();
    if (!next || !talk) return setEditing(false);
    const { title } = await api.renameTalk(talkId, next);
    setTalk({ ...talk, title });
    setEditing(false);
  };

  const remove = async () => {
    if (!window.confirm('Delete this talk, its recording, transcript and notes? This cannot be undone.')) return;
    setBusy('delete');
    await api.deleteTalk(talkId);
    go({ name: 'home' });
  };

  if (missing) {
    return (
      <main className="page-narrow">
        <h1 className="h-page">This talk doesn't exist</h1>
        <p><a href={href({ name: 'home' })}>Back to your talks</a></p>
      </main>
    );
  }
  if (!talk) return <main className="page-narrow"><p className="muted">Loading…</p></main>;

  const parsed = talk.summary ? parseSummary(talk.summary) : null;
  const stamp = (at: number) =>
    talk.audioUrl ? (
      <button type="button" className="stamp mono" onClick={() => seek(at)} aria-label={`Play from ${clock(at)}`}>
        {clock(at)}
      </button>
    ) : (
      <span className="stamp mono">{clock(at)}</span>
    );

  return (
    <main className="talk">
      <header className="talk-head">
        <p className="mono muted">
          {when(talk.startedAt)} · {duration(talk.durationSec)}{talk.speaker ? ` · ${talk.speaker}` : ''}
        </p>
        {editing ? (
          <form className="rename" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
            <label className="sr-only" htmlFor="rename">Talk title</label>
            <input id="rename" className="input-big" value={titleDraft} onChange={(e) => setTitleDraft(e.target.value)} autoFocus maxLength={160} />
            <button className="btn" type="submit">Save</button>
            <button className="link-button" type="button" onClick={() => setEditing(false)}>Cancel</button>
          </form>
        ) : (
          <h1 className="talk-title">{talk.title}</h1>
        )}
        <div className="talk-actions mono">
          {!editing && <button type="button" className="link-button" onClick={() => { setTitleDraft(talk.title); setEditing(true); }}>Rename</button>}
          <button type="button" className="link-button danger" onClick={remove} disabled={busy === 'delete'}>Delete</button>
        </div>
      </header>

      <section className="summary" aria-labelledby="summary-title" aria-live="polite">
        <h2 id="summary-title" className="sr-only">Summary</h2>
        {talk.status === 'summarizing' && (
          <div className="writing">
            <p className="writing-text">Writing your summary</p>
            <div className="writing-bar" aria-hidden="true"><span /></div>
            <p className="mono muted">This page updates when it's done. You can leave and come back.</p>
          </div>
        )}
        {talk.status === 'failed' && (
          <div className="failed">
            <p className="writing-text">The summary didn't work</p>
            <p className="muted">{talk.error}</p>
            <button className="btn" type="button" onClick={retry} disabled={busy === 'retry'}>
              {busy === 'retry' ? 'Trying again…' : 'Try again'}
            </button>
          </div>
        )}
        {talk.status === 'ready' && parsed && (
          <>
            <p className="overview">{parsed.overview || talk.summary}</p>
            <div className="lists">
              {parsed.takeaways.length > 0 && (
                <div>
                  <h3 className="mono list-h">Takeaways</h3>
                  <ol className="takeaways">{parsed.takeaways.map((t, i) => <li key={i}>{t}</li>)}</ol>
                </div>
              )}
              {parsed.questions.length > 0 && (
                <div>
                  <h3 className="mono list-h">Open questions</h3>
                  <ul className="questions">{parsed.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {talk.audioUrl && (
        <section className="player" aria-label="Recording">
          <audio ref={audio} controls preload="metadata" src={talk.audioUrl} />
          <p className="mono muted">Press any timestamp to play from that moment.</p>
        </section>
      )}

      <div className="record-cols">
        <section aria-labelledby="notes-title">
          <h2 id="notes-title" className="room-h2">Your notes</h2>
          {talk.notes.length === 0 ? <p className="muted">No notes for this talk.</p> : (
            <ul className="plain">
              {talk.notes.map((n, i) => <li key={i} className="row-note">{stamp(n.at)}<span>{n.text}</span></li>)}
            </ul>
          )}
        </section>
        <section aria-labelledby="transcript-title">
          <h2 id="transcript-title" className="room-h2">Transcript</h2>
          {talk.transcript.length === 0 ? <p className="muted">No transcript was captured.</p> : (
            <ul className="plain transcript">
              {talk.transcript.map((s, i) => <li key={i} className="row-line">{stamp(s.at)}<span>{s.text}</span></li>)}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
