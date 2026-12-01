import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { authApi } from 'cdk-blocks';
import { Authenticator, onAuthChange } from 'aws-cdk-blocks/ui';
import { href, routeKey, useRoute } from './router';
import { Home } from './pages/Home';
import { Recorder } from './pages/Recorder';
import { TalkView } from './pages/TalkView';
import { Sessions } from './pages/Sessions';

type User = { username: string; userId: string };

function SignIn() {
  const slot = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn');
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    const email = { label: 'Email', placeholder: 'you@example.com', type: 'email' as const, autocomplete: 'email' };
    const form = Authenticator(authApi, {
      hideActions: [mode === 'signIn' ? 'signUp' : 'signIn'],
      headings: { signedOut: mode === 'signIn' ? 'Sign in' : 'Create an account' },
      actions: {
        signIn: { submitLabel: 'Sign in', fields: { username: email, password: { autocomplete: 'current-password' } } },
        signUp: {
          submitLabel: 'Create account',
          fields: { username: email, password: { hint: 'At least 8 characters.', autocomplete: 'new-password' } },
        },
      },
    });
    el.appendChild(form);
    return () => form.remove();
  }, [mode]);
  return (
    <main className="signin">
      <section className="signin-copy">
        <h1 className="signin-title">Talk<br />journal</h1>
        <p className="signin-lede">
          Record a talk from your laptop and type notes as it runs. When you press stop,
          you get a summary with the takeaways.
        </p>
        <p className="mono muted">Audio, transcript and notes stay in your account.</p>
      </section>
      <section className="signin-form" aria-labelledby="account-title">
        <h2 id="account-title" className="sr-only">Your account</h2>
        <div ref={slot} />
        <p className="signin-switch">
          {mode === 'signIn' ? 'New here?' : 'Already have an account?'}{' '}
          <button type="button" className="link-button" onClick={() => setMode(mode === 'signIn' ? 'signUp' : 'signIn')}>
            {mode === 'signIn' ? 'Create an account' : 'Sign in instead'}
          </button>
        </p>
      </section>
    </main>
  );
}

/** Orange sheet that wipes across on every route change. */
function PageWipe({ id, children }: { id: string; children: ReactNode }) {
  const [shown, setShown] = useState(id);
  const [content, setContent] = useState(children);
  const [phase, setPhase] = useState<'idle' | 'in' | 'out'>('idle');
  const latest = useRef(children);
  latest.current = children;

  useLayoutEffect(() => {
    if (id === shown) {
      setContent(latest.current);
      return;
    }
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setShown(id);
      setContent(latest.current);
      window.scrollTo(0, 0);
      return;
    }
    setPhase('in');
    const swap = window.setTimeout(() => {
      setShown(id);
      setContent(latest.current);
      window.scrollTo(0, 0);
      setPhase('out');
    }, 380);
    const done = window.setTimeout(() => setPhase('idle'), 760);
    return () => {
      window.clearTimeout(swap);
      window.clearTimeout(done);
    };
  }, [id, shown, children]);

  return (
    <>
      {content}
      <div className={`wipe wipe-${phase}`} aria-hidden="true" />
    </>
  );
}

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const route = useRoute();

  useEffect(() => onAuthChange(authApi, (u) => setUser(u)), []);

  if (user === undefined) return <div className="boot" aria-busy="true" />;
  if (!user) return <SignIn />;

  const signOut = async () => {
    await authApi.setAuthState({ action: 'signOut' });
    window.location.hash = '#/';
  };

  let page: ReactNode;
  if (route.name === 'record') page = <Recorder key={route.talkId} talkId={route.talkId} />;
  else if (route.name === 'talk') page = <TalkView key={route.talkId} talkId={route.talkId} />;
  else if (route.name === 'sessions') page = <Sessions />;
  else page = <Home />;

  return (
    <>
      <a className="skip" href="#content">Skip to content</a>
      <header className="topbar mono">
        <a className="brand" href={href({ name: 'home' })}>Talk journal</a>
        <nav aria-label="Account">
          <a href={href({ name: 'home' })} aria-current={route.name === 'home' ? 'page' : undefined}>All talks</a>
          <a href={href({ name: 'sessions' })} aria-current={route.name === 'sessions' ? 'page' : undefined}>Pick sessions</a>
          <span className="muted who" title={user.username}>{user.username}</span>
          <button type="button" className="link-button" onClick={signOut}>Sign out</button>
        </nav>
      </header>
      <div id="content">
        <PageWipe id={routeKey(route)}>{page}</PageWipe>
      </div>
    </>
  );
}
