import { type FormEvent, StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { type Approval, call, listen, session, whenSignedOut } from './api.ts';
import { ActivityPage, AgentsPage, ApprovalsPage, OverviewPage } from './pages.tsx';
import { RunsPage } from './runs.tsx';
import { Badge, Button, errorText, Notice, useData } from './ui.tsx';
import './style.css';

const PAGES = {
  overview: { title: 'Overview', Page: OverviewPage },
  approvals: { title: 'Approval Center', Page: ApprovalsPage },
  runs: { title: 'Agent work', Page: RunsPage },
  agents: { title: 'Agents', Page: AgentsPage },
  activity: { title: 'Activity', Page: ActivityPage },
};
type PageName = keyof typeof PAGES;
const pageFromAddress = (): PageName => {
  const name = location.hash.slice(1);
  return Object.hasOwn(PAGES, name) ? (name as PageName) : 'overview';
};

function App() {
  const [signedIn, setSignedIn] = useState(session.get() !== null);
  useEffect(() => whenSignedOut(() => setSignedIn(false)), []);
  return signedIn ? <Dashboard onSignOut={() => setSignedIn(false)} /> : <SignIn onDone={() => setSignedIn(true)} />;
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      session.set((await call<{ token: string }>('POST', '/session', { password })).token);
      onDone();
    } catch (problem) {
      setError(errorText(problem));
      setPassword('');
      setBusy(false);
    }
  };
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-sm space-y-4 rounded-lg border border-line bg-panel p-6">
        <div><h1 className="text-xl font-semibold">Engineering Harness</h1><p className="mt-1 text-muted">Sign in to review and approve work.</p></div>
        <label className="block space-y-1.5">
          <span className="font-medium">Password</span>
          <input
            type="password" autoComplete="current-password" autoFocus required value={password} onChange={(event) => setPassword(event.target.value)}
            className="w-full rounded-md border border-line bg-page px-3 py-2"
          />
        </label>
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" look="primary" disabled={busy || !password}>{busy ? 'Checking…' : 'Sign in'}</Button>
      </form>
    </main>
  );
}

function Dashboard({ onSignOut }: { onSignOut: () => void }) {
  const [page, setPage] = useState(pageFromAddress);
  const [version, setVersion] = useState(0);
  const [live, setLive] = useState(false);
  const { data } = useData<{ pending: Approval[] }>('/approvals', version);
  const waiting = data?.pending.length ?? 0;

  useEffect(() => listen(() => setVersion((value) => value + 1), setLive), []);
  useEffect(() => {
    const update = () => setPage(pageFromAddress());
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  useEffect(() => { document.title = `${waiting > 0 ? `(${waiting}) ` : ''}${PAGES[page].title} · Engineering Harness`; }, [page, waiting]);

  const go = useCallback((name: PageName) => { location.hash = name; }, []);
  const signOut = async () => {
    await call('DELETE', '/session').catch(() => {});
    session.clear();
    onSignOut();
  };
  const { title, Page } = PAGES[page];
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[13rem_1fr]">
      <nav aria-label="Main" className="flex flex-wrap items-center gap-1 border-b border-line bg-panel p-3 md:sticky md:top-0 md:h-dvh md:flex-col md:items-stretch md:border-r md:border-b-0">
        <p className="px-3 py-2 font-semibold max-md:w-full">Engineering Harness</p>
        {(Object.keys(PAGES) as PageName[]).map((name) => (
          <a
            key={name} href={`#${name}`} aria-current={page === name ? 'page' : undefined}
            className={`flex items-center justify-between gap-2 rounded-md px-3 py-1.5 ${page === name ? 'bg-page font-semibold text-accent' : 'hover:bg-page'}`}
          >
            {PAGES[name].title}
            {name === 'approvals' && waiting > 0 && <span className="rounded-full bg-accent px-1.5 text-xs font-semibold text-on-accent tabular-nums">{waiting}</span>}
          </a>
        ))}
        <div className="flex items-center justify-between gap-3 px-3 py-2 max-md:ml-auto md:mt-auto">
          <Badge tone={live ? 'good' : 'muted'}>{live ? 'Live' : 'Offline'}</Badge>
          <button type="button" className="text-muted hover:text-ink" onClick={() => void signOut()}>Sign out</button>
        </div>
      </nav>
      <main className="mx-auto w-full max-w-5xl space-y-5 p-5 md:p-8">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <Page version={version} go={go} />
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);
