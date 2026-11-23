import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from 'cdk-blocks';
import { go, href } from '../router';
import { duration, when } from '../lib/format';
import { useTalkUpdates } from '../lib/useTalkUpdates';

type TalkSummary = Awaited<ReturnType<typeof api.listTalks>>[number];

const STATUS_LABEL: Record<TalkSummary['status'], string> = {
  recording: 'Paused · open to resume',
  summarizing: 'Writing summary',
  ready: 'Summary ready',
  failed: 'Summary failed',
};

export function Home() {
  const [talks, setTalks] = useState<TalkSummary[] | null>(null);
  const [title, setTitle] = useState('');
  const [speaker, setSpeaker] = useState('');
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      setTalks(await api.listTalks());
    } catch {
      setError('Could not load your talks. Refresh to try again.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useTalkUpdates(load);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Give the talk a title first.');
      return;
    }
    setStarting(true);
    setError('');
    try {
      const { talkId } = await api.startTalk(title, speaker);
      go({ name: 'record', talkId });
    } catch {
      setError('Could not start the talk. Try again.');
      setStarting(false);
    }
  };

  return (
    <main className="home">
      <form className="start" onSubmit={start} noValidate>
        <h1 className="start-title">Which talk are you in?</h1>
        <label className="field">
          <span className="mono muted">Talk title</span>
          <input
            className="input-big"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Type the title from the schedule"
            maxLength={160}
            autoComplete="off"
            aria-invalid={Boolean(error) && !title.trim()}
          />
        </label>
        <label className="field">
          <span className="mono muted">Speaker (optional)</span>
          <input
            className="input"
            value={speaker}
            onChange={(e) => setSpeaker(e.target.value)}
            maxLength={160}
            autoComplete="off"
          />
        </label>
        <div className="start-row">
          <button className="btn" type="submit" disabled={starting}>
            {starting ? 'Opening…' : 'Open the recorder'}
          </button>
          <p className="mono muted">Recording starts when you press Record on the next screen.</p>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>

      <section className="history" aria-labelledby="history-title">
        <div className="history-head">
          <h2 id="history-title">Your talks</h2>
          {talks && talks.length > 0 && <span className="mono muted">{talks.length} {talks.length === 1 ? 'talk' : 'talks'}</span>}
        </div>
        {talks === null && <p className="muted">Loading…</p>}
        {talks?.length === 0 && (
          <p className="empty">
            Nothing here yet. Each talk shows up in this list once you open the recorder, and its
            summary appears after you press stop.
          </p>
        )}
        {talks && talks.length > 0 && (
          <ol className="stubs">
            {talks.map((t) => (
              <li key={t.talkId}>
                <a
                  className="stub"
                  href={href(t.status === 'recording' ? { name: 'record', talkId: t.talkId } : { name: 'talk', talkId: t.talkId })}
                >
                  <span className="stub-when mono">{when(t.startedAt)}</span>
                  <span className="stub-title">{t.title}</span>
                  <span className="stub-meta mono">
                    <span className={`status status-${t.status}`}>{STATUS_LABEL[t.status]}</span>
                    <span className="stub-reveal">
                      {t.durationSec > 0 ? duration(t.durationSec) : 'No audio yet'}
                      {t.noteCount > 0 ? ` · ${t.noteCount} ${t.noteCount === 1 ? 'note' : 'notes'}` : ''}
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}
