import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { api } from 'cdk-blocks';

type Listing = Awaited<ReturnType<typeof api.listSessions>>;
type SessionRow = Listing['sessions'][number];
type Picks = NonNullable<Awaited<ReturnType<typeof api.getPicks>>>;
type PickRow = Picks['picks'][number];
type Counts = Awaited<ReturnType<typeof api.ratingCounts>>;
type Rating = 'no' | 'yes' | 'love';

const RATINGS: { value: Rating; label: string }[] = [
  { value: 'no', label: 'Not my style' },
  { value: 'yes', label: 'My style' },
  { value: 'love', label: 'Definitely my style' },
];

const BATCH = 100;
const POLL_MS = 2000;

/** "2026-12-03T16:00" is venue time; show it as written, with the weekday. */
function when(startsAt: string, lengthMin: number) {
  if (!startsAt) return '';
  const date = new Date(`${startsAt}:00Z`);
  if (Number.isNaN(date.getTime())) return startsAt;
  const day = date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const time = startsAt.slice(11, 16);
  return lengthMin > 0 ? `${day}, ${time} (${lengthMin} min)` : `${day}, ${time}`;
}

function RatingButtons({ current, onRate }: { current: Rating | null; onRate: (r: Rating | null) => void }) {
  return (
    <div className="rate" role="group" aria-label="Rate this session">
      {RATINGS.map((r) => (
        <button
          key={r.value}
          type="button"
          className={`rate-btn rate-${r.value}`}
          aria-pressed={current === r.value}
          onClick={() => onRate(current === r.value ? null : r.value)}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

function SessionCard({ s, rating, onRate, reason }: {
  s: SessionRow | PickRow;
  rating: Rating | null;
  onRate: (r: Rating | null) => void;
  reason?: string;
}) {
  const time = when(s.startsAt, s.lengthMin);
  return (
    <li className="session" data-session-id={s.sessionId}>
      <div className="session-head mono muted">
        <span>{s.code || 'Session'}</span>
        {s.type && <span>{s.type}</span>}
        {s.level && <span>{s.level}</span>}
      </div>
      <h3 className="session-title">{s.title}</h3>
      {reason && <p className="session-reason">{reason}</p>}
      {(time || s.room) && (
        <p className="session-where muted">{[time, s.room].filter(Boolean).join(' · ')}</p>
      )}
      {s.speakers.length > 0 && <p className="session-where muted">{s.speakers.join(', ')}</p>}
      {s.about && <p className="session-about muted">{s.about}{s.about.length >= 400 ? '…' : ''}</p>}
      <RatingButtons current={rating} onRate={onRate} />
    </li>
  );
}

export function Sessions() {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [picks, setPicks] = useState<Picks | null>(null);
  const [query, setQuery] = useState('');
  const [onlyUnrated, setOnlyUnrated] = useState(true);
  const [importing, setImporting] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const [c, l, p] = await Promise.all([api.ratingCounts(), api.listSessions(query, onlyUnrated), api.getPicks()]);
      setCounts(c);
      setListing(l);
      setPicks(p);
    } catch {
      setError('Could not load sessions. Refresh to try again.');
    }
  }, [query, onlyUnrated]);

  useEffect(() => {
    const t = window.setTimeout(() => void refresh(), 200);
    return () => window.clearTimeout(t);
  }, [refresh]);

  const thinking = picks?.status === 'working';

  // While the agent works, check for the result every two seconds.
  useEffect(() => {
    if (!thinking) return;
    const t = window.setInterval(() => {
      api.getPicks().then(setPicks).catch(() => setError('Could not check for picks.'));
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [thinking]);

  const rate = async (sessionId: string, rating: Rating | null) => {
    setError('');
    try {
      await api.rateSession(sessionId, rating);
      await refresh();
    } catch {
      setError('Could not save that rating.');
    }
  };

  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    setError('');
    let sessions: Record<string, unknown>[];
    try {
      const parsed: unknown = JSON.parse(await picked.text());
      if (!Array.isArray(parsed)) throw new Error('not a list');
      sessions = parsed.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null);
    } catch {
      setError('That file is not a catalog. Run npm run catalog:fetch and choose data/catalog.json.');
      return;
    }
    try {
      let saved = 0;
      for (let i = 0; i < sessions.length; i += BATCH) {
        setImporting(`Importing ${Math.min(i + BATCH, sessions.length)} of ${sessions.length}`);
        saved += (await api.importCatalog(sessions.slice(i, i + BATCH))).saved;
      }
      setImporting(`Imported ${saved} sessions`);
      await refresh();
    } catch {
      setImporting('');
      setError('The import stopped partway. Choose the file again to finish; sessions already imported stay.');
    }
  };

  const recommend = async () => {
    setError('');
    try {
      await api.recommend();
      setPicks(await api.getPicks());
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not make picks. Try again.');
    }
  };

  const empty = counts !== null && counts.sessions === 0;
  const liked = (counts?.yes ?? 0) + (counts?.love ?? 0);

  return (
    <main className="sessions">
      <header className="sessions-head">
        <h1 className="start-title">Pick your sessions</h1>
        <p className="muted">
          Rate sessions, then ask for picks. The agent looks for sessions close to the ones you liked and skips the ones close to what you rejected.
        </p>
        {counts && !empty && (
          <p className="mono muted" data-testid="rating-counts">
            {counts.sessions} sessions · {counts.love} definitely · {counts.yes} my style · {counts.no} not my style
          </p>
        )}
      </header>

      <input ref={file} type="file" accept="application/json,.json" onChange={importFile} hidden data-testid="catalog-file" />
      {empty && (
        <section className="import" aria-labelledby="import-title">
          <h2 id="import-title">Import the catalog</h2>
          <ol>
            <li>Run <code>npm run catalog:fetch</code> on this computer and sign in with your Builder ID.</li>
            <li>Choose the file it writes, <code>data/catalog.json</code>.</li>
          </ol>
          <button className="btn" type="button" onClick={() => file.current?.click()}>Choose catalog.json</button>
        </section>
      )}
      {importing && <p className="mono muted" role="status">{importing}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {!empty && counts && (
        <>
          <section className="picks" aria-labelledby="picks-title">
            <div className="history-head">
              <h2 id="picks-title">Your picks</h2>
              <button className="btn" type="button" onClick={recommend} disabled={thinking || liked === 0}>
                {thinking ? 'Thinking…' : picks?.picks.length ? 'Refresh picks' : 'Find my picks'}
              </button>
            </div>
            {liked === 0 && <p className="muted">Rate at least one session "My style" or "Definitely my style" first.</p>}
            {thinking && <p className="mono muted" role="status">The agent is reading your ratings.</p>}
            {picks?.status === 'failed' && picks.error && <p className="error" role="alert">{picks.error}</p>}
            {picks && picks.picks.length > 0 && (
              <>
                {picks.source === 'fallback' && (
                  <p className="mono muted">The agent did not answer, so these come from plain word matching.</p>
                )}
                <ol className="session-list" data-testid="picks-list">
                  {picks.picks.map((p) => (
                    <SessionCard
                      key={p.sessionId}
                      s={p}
                      rating={null}
                      reason={p.reason}
                      onRate={(r) => void rate(p.sessionId, r)}
                    />
                  ))}
                </ol>
              </>
            )}
          </section>

          <section className="browse" aria-labelledby="browse-title">
            <div className="history-head">
              <h2 id="browse-title">Browse the catalog</h2>
              {listing && <span className="mono muted">{listing.matched} matching</span>}
            </div>
            <div className="browse-controls">
              <input
                className="input"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search title, code, topic or speaker"
                aria-label="Search sessions"
              />
              <label className="check mono muted">
                <input type="checkbox" checked={onlyUnrated} onChange={(e) => setOnlyUnrated(e.target.checked)} />
                Only unrated
              </label>
            </div>
            <ol className="session-list" data-testid="session-list">
              {listing?.sessions.map((s) => (
                <SessionCard key={s.sessionId} s={s} rating={s.rating} onRate={(r) => void rate(s.sessionId, r)} />
              ))}
            </ol>
            {listing && listing.matched > listing.sessions.length && (
              <p className="mono muted">Showing the first {listing.sessions.length}. Narrow the search to see more.</p>
            )}
          </section>
        </>
      )}
    </main>
  );
}
