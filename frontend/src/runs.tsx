import { type FormEvent, useState } from 'react';
import { visible } from '../../core/shared/visible.ts';
import { call, type Run, type Runs } from './api.ts';
import type { PageProps } from './pages.tsx';
import { Badge, Button, Empty, errorText, Facts, Notice, Panel, type Tone, useData, when } from './ui.tsx';

const STATUS: Record<Run['status'], { tone: Tone; text: string }> = {
  running: { tone: 'warn', text: 'Working' },
  completed: { tone: 'good', text: 'Done' },
  'needs-input': { tone: 'warn', text: 'Has questions for you' },
  blocked: { tone: 'bad', text: 'Blocked' },
  failed: { tone: 'bad', text: 'Failed' },
  stopped: { tone: 'muted', text: 'Stopped' },
  interrupted: { tone: 'muted', text: 'Interrupted' },
};
const SECTIONS = {
  questions: 'Questions for you', deliverables: 'Results', knownIssues: 'Known issues', risks: 'Risks', recommendations: 'Recommendations', nextSteps: 'Next steps',
} as const;
const dollars = (usd: number) => `$${usd.toFixed(usd > 0 && usd < 1 ? 3 : 2)}`;

export function RunsPage({ version, go }: PageProps) {
  const { data, error, load } = useData<Runs>('/runs', version);
  if (!data) return error ? <Notice tone="bad">{error}</Notice> : <Empty>Loading…</Empty>;
  return (
    <div className="space-y-5">
      {error && <Notice tone="bad">{error}</Notice>}
      <Ask commands={data.commands} onStarted={load} review={() => go('agents')} />
      <p className="text-muted">
        Used so far: about <b className="text-ink">{dollars(data.spentUsd)}</b> of the {dollars(data.limitUsd)} limit for this project, with {data.model}.
        These are estimates from list prices. Your invoice from Anthropic is what counts.
      </p>
      <Panel title="Work">
        {data.runs.length === 0 ? <Empty>No agent has worked yet.</Empty> : (
          <ul className="divide-y divide-line">{data.runs.map((run) => <RunItem key={run.id} run={run} />)}</ul>
        )}
      </Panel>
    </div>
  );
}

function Ask({ commands, onStarted, review }: { commands: Runs['commands']; onStarted: () => Promise<void>; review: () => void }) {
  const ready = commands.filter((item) => item.enabled);
  const [chosen, setChosen] = useState('/orchestrator.analyze');
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const command = ready.find((item) => item.id === chosen) ?? ready[0];
  if (!command) {
    return (
      <Panel title="Ask an agent">
        <div className="space-y-3"><Empty>No agent is enabled yet. Review and approve one first, for example the Master Orchestrator.</Empty><Button look="primary" onClick={review}>Review agents</Button></div>
      </Panel>
    );
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await call('POST', '/runs', { command: command.id, request });
      setRequest('');
    } catch (problem) { setError(errorText(problem)); }
    setBusy(false);
    await onStarted();
  };
  return (
    <Panel title="Ask an agent">
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <label className="block space-y-1.5">
          <span className="font-medium">What should happen</span>
          <select value={command.id} onChange={(event) => setChosen(event.target.value)} className="w-full rounded-md border border-line bg-page px-3 py-2">
            {[...new Set(ready.map((item) => item.agent))].map((agent) => (
              <optgroup key={agent} label={agent}>
                {ready.filter((item) => item.agent === agent).map((item) => <option key={item.id} value={item.id}>{item.title} ({item.id})</option>)}
              </optgroup>
            ))}
          </select>
          <span className="block text-muted">{visible(command.description)}</span>
        </label>
        <label className="block space-y-1.5">
          <span className="font-medium">Your request</span>
          <textarea
            required rows={4} maxLength={50_000} value={request} onChange={(event) => setRequest(event.target.value)}
            className="w-full rounded-md border border-line bg-page px-3 py-2"
          />
        </label>
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" look="primary" disabled={busy || !request.trim()}>{busy ? 'Starting…' : 'Start'}</Button>
          <span className="text-muted">Agents only read and report. Your request and the project files they open are sent to Anthropic.</span>
        </div>
      </form>
    </Panel>
  );
}

function RunItem({ run }: { run: Run }) {
  const [error, setError] = useState('');
  const { tone, text } = STATUS[run.status];
  const stop = () => call('POST', `/runs/${run.id}/cancel`, {}).then(() => setError(''), (problem: unknown) => setError(errorText(problem)));
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <details>
        <summary className="cursor-pointer space-y-1">
          <span className="inline-flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-semibold">{run.agentId}</span>
            {run.command && <span className="font-mono">{run.command}</span>}
            <Badge tone={tone}>{text}</Badge>
            <span className="text-muted tabular-nums">{when(run.startedAt)} · {run.tokens.toLocaleString()} tokens · {dollars(run.costUsd)}</span>
          </span>
          <span className="block truncate text-muted">{visible(run.request)}</span>
        </summary>
        <div className="mt-4 space-y-4">
          <section><h3 className="mb-1 font-semibold">Request</h3><Facts value={run.request} /></section>
          {run.reason && <Notice tone={run.status === 'failed' ? 'bad' : 'warn'}>{visible(run.reason)}</Notice>}
          {run.response && (
            <>
              <section><h3 className="mb-1 font-semibold">Summary</h3><p className="whitespace-pre-wrap">{visible(run.response.summary)}</p></section>
              {(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((key) => {
                const items = run.response?.[key] ?? [];
                return items.length > 0 && (
                  <section key={key}>
                    <h3 className="mb-1 font-semibold">{SECTIONS[key]}</h3>
                    <ul className="list-disc space-y-2 pl-5">{items.map((item, index) => <li key={index} className="break-words whitespace-pre-wrap">{visible(item)}</li>)}</ul>
                  </section>
                );
              })}
            </>
          )}
          {run.status === 'running' && <Button look="danger" onClick={() => void stop()}>Stop</Button>}
          {error && <Notice tone="bad">{error}</Notice>}
        </div>
      </details>
    </li>
  );
}
