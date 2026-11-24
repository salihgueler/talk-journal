import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api } from 'cdk-blocks';
import { go, href } from '../router';
import { clock } from '../lib/format';
import { startMic, type MicSession } from '../lib/mic';
import { speechSupported, startSpeech } from '../lib/speech';

type Line = { at: number; text: string };
type Phase = 'loading' | 'ready' | 'starting' | 'recording' | 'stopping' | 'missing';

const BARS = 48;
const AUTOSAVE_MS = 15_000;

function Meter({ mic, live }: { mic: MicSession | null; live: boolean }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    if (!mic || !live) {
      bars.current.forEach((b) => b && (b.style.transform = 'scaleY(0.08)'));
      return;
    }
    const levels = new Float32Array(BARS);
    let frame = 0;
    const tick = () => {
      mic.readLevels(levels);
      for (let i = 0; i < BARS; i++) {
        const b = bars.current[i];
        if (b) b.style.transform = `scaleY(${Math.max(0.08, levels[i]).toFixed(3)})`;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [mic, live]);
  return (
    <div className="meter" aria-hidden="true">
      {Array.from({ length: BARS }, (_, i) => (
        <span key={i} ref={(el) => { bars.current[i] = el; }} />
      ))}
    </div>
  );
}

export function Recorder({ talkId }: { talkId: string }) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [title, setTitle] = useState('');
  const [speaker, setSpeaker] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [transcript, setTranscript] = useState<Line[]>([]);
  const [notes, setNotes] = useState<Line[]>([]);
  const [interim, setInterim] = useState('');
  const [draft, setDraft] = useState('');
  const [mic, setMic] = useState<MicSession | null>(null);
  const [micNote, setMicNote] = useState('');
  const [speechNote, setSpeechNote] = useState(speechSupported() ? '' : 'Live transcript is not available in this browser. Audio still records, and your notes still count.');
  const [stopStep, setStopStep] = useState('');
  const [saveState, setSaveState] = useState('');

  const offset = useRef(0); // seconds already recorded before this page load
  const startedAt = useRef(0);
  const speech = useRef<{ stop(): void } | null>(null);
  const feedEnd = useRef<HTMLDivElement>(null);
  const usedRef = useRef(false); // true once Record was pressed on this page
  const state = useRef({ transcript, notes, elapsed });
  state.current = { transcript, notes, elapsed };

  const now = useCallback(() => offset.current + (Date.now() - startedAt.current) / 1000, []);

  // Load the talk (and resume from an autosave if the tab was reloaded).
  useEffect(() => {
    let cancelled = false;
    api.getTalk(talkId).then((talk) => {
      if (cancelled) return;
      if (talk.status !== 'recording') {
        go({ name: 'talk', talkId });
        return;
      }
      setTitle(talk.title);
      setSpeaker(talk.speaker);
      setTranscript(talk.transcript);
      setNotes(talk.notes);
      offset.current = talk.durationSec;
      setElapsed(talk.durationSec);
      setPhase('ready');
    }).catch(() => !cancelled && setPhase('missing'));
    return () => { cancelled = true; };
  }, [talkId]);

  // Clock.
  useEffect(() => {
    if (phase !== 'recording') return;
    const id = window.setInterval(() => setElapsed(now()), 250);
    return () => window.clearInterval(id);
  }, [phase, now]);

  // Autosave.
  useEffect(() => {
    if (phase !== 'recording') return;
    const id = window.setInterval(async () => {
      const s = state.current;
      try {
        await api.saveProgress(talkId, Math.floor(s.elapsed), s.transcript, s.notes);
        setSaveState(`Saved ${clock(s.elapsed)}`);
      } catch {
        setSaveState('Autosave failed, retrying');
      }
    }, AUTOSAVE_MS);
    return () => window.clearInterval(id);
  }, [phase, talkId]);

  // Warn before closing the tab mid-talk.
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'stopping') return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [phase]);

  // Keep the newest line in view.
  useEffect(() => {
    feedEnd.current?.scrollIntoView({ block: 'end' });
  }, [transcript.length, notes.length, interim]);

  // Release the mic when this page goes away.
  useEffect(() => () => {
    speech.current?.stop();
  }, []);

  // Navigating away from a talk that was opened but never used drops it, so
  // the list doesn't fill with empty rows. Tied to the hash change rather than
  // unmount, because StrictMode unmounts once on purpose in development.
  useEffect(() => {
    const onLeave = () => {
      const s = state.current;
      if (window.location.hash.includes(encodeURIComponent(talkId))) return;
      if (!usedRef.current && s.elapsed === 0 && s.notes.length === 0) {
        usedRef.current = true;
        void api.deleteTalk(talkId).catch(() => {});
      }
    };
    window.addEventListener('hashchange', onLeave);
    return () => window.removeEventListener('hashchange', onLeave);
  }, [talkId]);

  const discard = async () => {
    usedRef.current = true; // the unmount cleanup must not delete twice
    await api.deleteTalk(talkId).catch(() => {});
    go({ name: 'home' });
  };

  const record = async () => {
    usedRef.current = true;
    // The clock starts only once the mic is live, so timestamps line up with the audio.
    setPhase('starting');
    let session: MicSession | null = null;
    try {
      session = await startMic();
      setMicNote(`Recording · ${session.label}`);
    } catch {
      setMicNote('No microphone access. The timer, transcript and notes still work, but no audio is saved.');
    }
    setMic(session);
    startedAt.current = Date.now();
    setPhase('recording');
    if (speechSupported()) {
      speech.current = startSpeech({
        onFinal: (text) => setTranscript((t) => [...t, { at: Math.floor(now()), text }]),
        onInterim: setInterim,
        onFatal: (message) => setSpeechNote(message),
      }, navigator.language || 'en-US');
    }
  };

  const pinNote = () => {
    const text = draft.trim();
    if (!text) return;
    const at = phase === 'recording' ? Math.floor(now()) : Math.floor(elapsed);
    setNotes((n) => [...n, { at, text }]);
    setDraft('');
  };

  const onNoteKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      pinNote();
    }
  };

  const stop = async () => {
    setPhase('stopping');
    speech.current?.stop();
    speech.current = null;
    const finalElapsed = Math.floor(now());
    setElapsed(finalElapsed);
    const pending = draft.trim() ? [{ at: finalElapsed, text: draft.trim() }] : [];
    const finalNotes = [...state.current.notes, ...pending];
    const finalTranscript = interim
      ? [...state.current.transcript, { at: finalElapsed, text: interim }]
      : state.current.transcript;

    let audioType: string | null = null;
    if (mic) {
      setStopStep('Saving the recording');
      const file = await mic.stop();
      if (file) {
        try {
          const { url, contentType } = await api.getUploadUrl(talkId, file.container);
          const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': contentType }, body: file.blob });
          if (res.ok) audioType = contentType;
        } catch {
          // Keep going: the transcript and notes are still worth summarizing.
        }
      }
    }
    setStopStep('Saving transcript and notes');
    try {
      await api.finishTalk(talkId, finalElapsed, finalTranscript, finalNotes, audioType);
      go({ name: 'talk', talkId });
    } catch {
      setStopStep('');
      setSaveState('Could not save. Check your connection and press stop again.');
      setPhase('recording');
    }
  };

  if (phase === 'missing') {
    return (
      <main className="page-narrow">
        <h1 className="h-page">This talk doesn't exist</h1>
        <p><a href={href({ name: 'home' })}>Back to your talks</a></p>
      </main>
    );
  }

  const feed = [
    ...transcript.map((l, i) => ({ ...l, kind: 'speech' as const, key: `s${i}` })),
    ...notes.map((l, i) => ({ ...l, kind: 'note' as const, key: `n${i}` })),
  ].sort((a, b) => a.at - b.at || (a.kind === 'note' ? 1 : -1));

  const live = phase === 'recording';
  const [mm, ss] = clock(elapsed).split(/:(?=\d\d$)/);

  return (
    <main className={`room ${live ? 'is-live' : ''}`}>
      <section className="room-left" aria-label="Recording controls">
        <p className="room-title">{title || ' '}</p>
        {speaker && <p className="mono muted">{speaker}</p>}
        <p className="timer" role="timer" aria-live="off" aria-label={`Elapsed ${clock(elapsed)}`}>
          {mm}<span className="timer-colon">:</span>{ss}
        </p>
        <Meter mic={mic} live={live} />
        <div className="controls">
          {(phase === 'ready' || phase === 'starting') && (
            <button className="btn btn-record" type="button" onClick={record} disabled={phase === 'starting'}>
              {phase === 'starting' ? 'Starting the microphone…' : elapsed > 0 ? 'Resume recording' : 'Record'}
            </button>
          )}
          {(phase === 'recording' || phase === 'stopping') && (
            <button className="btn" type="button" onClick={stop} disabled={phase === 'stopping'}>
              {phase === 'stopping' ? `${stopStep}…` : 'Stop and summarize'}
            </button>
          )}
          <p className="mono muted status-line" aria-live="polite">
            {phase === 'loading' && 'Loading…'}
            {(phase === 'ready' || phase === 'starting') && (elapsed > 0
              ? 'Paused. Press Resume recording to keep going.'
              : 'Not recording yet. Press Record when the talk starts.')}
            {phase !== 'ready' && phase !== 'starting' && phase !== 'loading' && (
              <>{live && <span className="rec-dot" aria-hidden="true" />}{micNote}</>
            )}
          </p>
        </div>
        {saveState && <p className="mono muted save-state" aria-live="polite">{saveState}</p>}
        {phase === 'ready' && (
          <p className="discard">
            <button type="button" className="link-button" onClick={discard}>
              {elapsed > 0 ? 'Delete this recording' : 'Cancel and go back'}
            </button>
          </p>
        )}
      </section>

      <section className="room-right" aria-label="Transcript and notes">
        <h2 className="room-h2">Live transcript</h2>
        {speechNote && <p className="notice">{speechNote}</p>}
        <div className="feed" aria-live="polite" aria-relevant="additions">
          {feed.length === 0 && !interim && (
            <p className="feed-empty">
              {live ? 'Listening. Speech shows up here as it is recognized.' : 'Speech will show up here once you press Record.'}
            </p>
          )}
          {feed.map((l) => (
            <p key={l.key} className={l.kind === 'note' ? 'feed-note' : 'feed-line'}>
              <span className="mono feed-at">{clock(l.at)}</span>
              {l.text}
            </p>
          ))}
          {interim && <p className="feed-line feed-interim"><span className="mono feed-at">{clock(elapsed)}</span>{interim}</p>}
          <div ref={feedEnd} />
        </div>
        <label className="mono muted" htmlFor="note">Note at {clock(elapsed)}</label>
        <textarea
          id="note"
          className="note-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onNoteKey}
          placeholder="Type a note. Enter pins it to this moment, Shift+Enter adds a line."
          disabled={phase === 'loading' || phase === 'stopping'}
          maxLength={2000}
        />
      </section>
    </main>
  );
}
