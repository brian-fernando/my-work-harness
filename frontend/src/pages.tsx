import { useState } from 'react';
import { visible } from '../../core/shared/visible.ts';
import { type Agent, type Agents, type Approval, call, type HarnessEvent, type Overview, type Protection } from './api.ts';
import { Badge, Button, Empty, errorText, Facts, Notice, Panel, type Tone, useData, when } from './ui.tsx';

export interface PageProps { version: number; go: (page: 'overview' | 'approvals' | 'runs' | 'agents' | 'activity') => void }

export function OverviewPage({ version, go }: PageProps) {
  const { data, error } = useData<Overview>('/overview', version);
  const [check, setCheck] = useState(0);
  const protection = useData<Protection>('/protection', check);
  if (!data) return error ? <Notice tone="bad">{error}</Notice> : <Empty>Loading…</Empty>;
  const inactive = data.agents.new + data.agents.changed;
  return (
    <div className="space-y-5">
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
        <Figure label="Waiting for your decision" value={data.pendingApprovals} onClick={() => go('approvals')} strong={data.pendingApprovals > 0} />
        <Figure label="Agents enabled" value={data.agents.enabled} onClick={() => go('agents')} />
        <Figure label="Agents to review" value={inactive} onClick={() => go('agents')} strong={inactive > 0} />
        <Figure label="Commands" value={data.commands} />
      </div>
      <Panel
        title="Protected branches on GitHub"
        aside={<Button onClick={() => { protection.setData(undefined); setCheck((count) => count + 1); }}>Check again</Button>}
      >
        {protection.error ? <Notice tone="bad">{protection.error}</Notice>
          : !protection.data ? <Empty>Asking GitHub…</Empty>
          : protection.data.state === 'unknown' ? <Badge tone="warn">Not confirmed. {protection.data.reason}</Badge>
          : (
            <>
              <ul className="divide-y divide-line">
                {protection.data.branches.map((item) => (
                  <li key={item.branch} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-2 first:pt-0">
                    <span className="font-mono">{item.branch}</span>
                    {item.protected ? <Badge tone="good">Protected</Badge> : <span className="text-bad">Missing: {item.missing.map(ruleName).join(', ')}</span>}
                  </li>
                ))}
              </ul>
              {protection.data.state === 'open' && (
                <p className="mt-3 text-muted">The harness will not push until all of them are protected. The steps are in docs/GOVERNANCE.md.</p>
              )}
            </>
          )}
      </Panel>
      <Panel title="System">
        <dl className="grid gap-3 sm:grid-cols-[10rem_1fr]">
          <dt className="text-muted">Health</dt>
          <dd>{data.healthy ? <Badge tone="good">Healthy</Badge> : <Badge tone="bad">Needs attention</Badge>}</dd>
          {data.secrets.map(({ name, storedAt }) => (
            <div key={name} className="contents">
              <dt className="text-muted">{SECRETS[name] ?? name}</dt>
              <dd>{storedAt ? <>Stored {when(storedAt)}</> : <>Not stored. Add it with <code className="font-mono">pnpm harness secret set {name}</code></>}</dd>
            </div>
          ))}
        </dl>
        {data.problems.length > 0 && <div className="mt-4"><Facts value={data.problems} /></div>}
        {data.warnings.length > 0 && <div className="mt-4 text-warn"><Facts value={data.warnings} /></div>}
      </Panel>
    </div>
  );
}

const SECRETS: Record<string, string> = { 'github.token': 'GitHub token', 'claude.api-key': 'Claude API key' };
const RULES: Record<string, string> = { deletion: 'block deletion', non_fast_forward: 'block force pushes', pull_request: 'require a pull request' };
const ruleName = (rule: string) => RULES[rule] ?? rule;

function Figure({ label, value, onClick, strong = false }: { label: string; value: number; onClick?: () => void; strong?: boolean }) {
  const content = <><span className={`block text-3xl font-semibold tabular-nums ${strong ? 'text-warn' : ''}`}>{value}</span><span className="text-muted">{label}</span></>;
  return onClick
    ? <button type="button" onClick={onClick} className="bg-panel p-4 text-left hover:bg-page focus-visible:-outline-offset-2">{content}</button>
    : <div className="bg-panel p-4">{content}</div>;
}

const APPROVAL_TONES: Record<Approval['status'], Tone> = { pending: 'warn', approved: 'good', used: 'good', rejected: 'bad', expired: 'muted' };

export function ApprovalsPage({ version }: PageProps) {
  const { data, error, load } = useData<{ pending: Approval[]; history: Approval[] }>('/approvals', version);
  if (!data) return error ? <Notice tone="bad">{error}</Notice> : <Empty>Loading…</Empty>;
  return (
    <div className="space-y-5">
      {error && <Notice tone="bad">{error}</Notice>}
      {data.pending.length === 0 && <Panel title="Nothing is waiting"><Empty>Pushes, pull requests and other sensitive operations appear here before they run.</Empty></Panel>}
      {data.pending.map((approval) => <Decision key={approval.id} approval={approval} onDone={load} />)}
      {data.history.length > 0 && (
        <Panel title="Earlier decisions">
          <ul className="divide-y divide-line">
            {data.history.map((item) => (
              <li key={item.id} className="py-2 first:pt-0 last:pb-0">
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-4 gap-y-1">
                    <span className="font-mono">{item.operation}</span>
                    <Badge tone={APPROVAL_TONES[item.status]}>{item.status}</Badge>
                    <span className="ml-auto text-muted">{when(item.decidedAt ?? item.expiresAt)}</span>
                  </summary>
                  <div className="mt-3 space-y-3">{item.note && <p>Note: {item.note}</p>}<Facts value={item.input} /></div>
                </details>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function Decision({ approval, onDone }: { approval: Approval; onDone: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decide = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    try {
      await call('POST', `/approvals/${approval.id}/decision`, { decision, note });
      await onDone();
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  };
  return (
    <Panel title={approval.operation} aside={<span className="text-muted">Requested {when(approval.createdAt)}</span>}>
      <div className="space-y-5">
        <p className="text-muted">
          Requested by {approval.requestedBy.kind} <b className="text-ink">{approval.requestedBy.id}</b>
          {approval.taskId && <> for task <b className="text-ink">{approval.taskId}</b></>}. Expires {when(approval.expiresAt)}.
        </p>
        <div><h3 className="mb-2 font-semibold">What will run</h3><Facts value={approval.input} /></div>
        <div><h3 className="mb-2 font-semibold">Context</h3><Facts value={approval.details} /></div>
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <input
            aria-label="Note" placeholder="Note (optional)" maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)}
            className="min-w-48 flex-1 rounded-md border border-line bg-page px-3 py-1.5"
          />
          <Button look="danger" disabled={busy} onClick={() => void decide('reject')}>Reject</Button>
          <Button look="primary" disabled={busy} onClick={() => void decide('approve')}>Approve once</Button>
        </div>
      </div>
    </Panel>
  );
}

const AGENT_STATUS: Record<Agent['status'], { tone: Tone; text: string }> = {
  enabled: { tone: 'good', text: 'Enabled' },
  disabled: { tone: 'muted', text: 'Disabled' },
  new: { tone: 'warn', text: 'New, needs your review' },
  changed: { tone: 'warn', text: 'Changed since you approved it' },
};

export function AgentsPage({ version }: PageProps) {
  const { data, setData, error } = useData<Agents>('/agents', version);
  const [failure, setFailure] = useState('');
  const act = async (path: string, body: object) => {
    try {
      setData(await call<Agents>('POST', path, body));
      setFailure('');
    } catch (problem) { setFailure(errorText(problem)); }
  };
  if (!data) return error ? <Notice tone="bad">{error}</Notice> : <Empty>Loading…</Empty>;
  return (
    <div className="space-y-5">
      {(failure || error) && <Notice tone="bad">{failure || error}</Notice>}
      {data.problems.length > 0 && <Panel title="Agents that could not be loaded"><Facts value={data.problems} /></Panel>}
      {data.agents.length === 0 && <Panel title="No agents yet"><Empty>Add one as a folder under agents. It stays off until you approve it here.</Empty></Panel>}
      {data.agents.map((agent) => <AgentPanel key={agent.definition.id} agent={agent} act={act} />)}
    </div>
  );
}

function AgentPanel({ agent, act }: { agent: Agent; act: (path: string, body: object) => Promise<void> }) {
  const { id, name, role, description, permissions, commands, tools, skills, limits } = agent.definition;
  const { tone, text } = AGENT_STATUS[agent.status];
  return (
    <Panel title={name} aside={<Badge tone={tone}>{text}</Badge>}>
      <div className="space-y-4">
        <p>{visible(`${role}. ${description}`)}</p>
        <Facts value={{ Permissions: permissions, Commands: commands, Tools: tools, Skills: skills, Limits: limits }} />
        {agent.changes.length > 0 && <Notice tone="warn">Changed since your last approval: {agent.changes.join(', ')}</Notice>}
        <div>
          <h3 className="mb-2 font-semibold">What you approve</h3>
          <ul className="divide-y divide-line rounded-md border border-line">
            {Object.entries(agent.files).map(([file, content]) => (
              <li key={file}>
                <details open={agent.changes.includes(file)}>
                  <summary className="cursor-pointer px-3 py-2 font-mono">{file}{agent.changes.includes(file) && <span className="ml-3 font-sans text-warn">changed</span>}</summary>
                  <div className="max-h-96 overflow-auto border-t border-line bg-page p-3"><Facts value={content} /></div>
                </details>
              </li>
            ))}
          </ul>
        </div>
        {agent.status === 'enabled'
          ? <Button look="danger" onClick={() => void act(`/agents/${id}/disable`, {})}>Disable</Button>
          : <Button look="primary" onClick={() => void act(`/agents/${id}/approve`, { fingerprint: agent.fingerprint })}>Approve and enable</Button>}
      </div>
    </Panel>
  );
}

const GROUPS = { all: 'Everything', refused: 'Refused', approvals: 'Approvals', git: 'Git', runs: 'Agent work', agents: 'Agents', sessions: 'Sign-ins' };

export function ActivityPage({ version }: PageProps) {
  const [group, setGroup] = useState<keyof typeof GROUPS>('all');
  const [before, setBefore] = useState<number>();
  const { data, error } = useData<{ events: HarnessEvent[] }>(`/events?group=${group}${before ? `&before=${before}` : ''}`, version);
  const oldest = data?.events.at(-1)?.seq;
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Filter" className="flex flex-wrap gap-2">
        {(Object.entries(GROUPS) as [keyof typeof GROUPS, string][]).map(([key, label]) => (
          <button
            key={key} type="button" aria-pressed={group === key} onClick={() => { setGroup(key); setBefore(undefined); }}
            className={`rounded-md border px-3 py-1 ${group === key ? 'border-accent font-semibold text-accent' : 'border-line bg-panel hover:border-muted'}`}
          >{label}</button>
        ))}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <Panel title="Audit log" aside={<span className="text-muted">Newest first. Entries cannot be edited.</span>}>
        {!data ? <Empty>Loading…</Empty> : data.events.length === 0 ? <Empty>Nothing here.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[42rem] text-left">
              <thead className="text-muted"><tr>{['Time', 'Event', 'By', 'Details'].map((name) => <th key={name} scope="col" className="pr-4 pb-2 font-medium">{name}</th>)}</tr></thead>
              <tbody className="align-top">
                {data.events.map((event) => (
                  <tr key={event.seq} className="border-t border-line">
                    <td className="py-2 pr-4 whitespace-nowrap text-muted tabular-nums">{when(event.at)}</td>
                    <td className={`py-2 pr-4 font-mono whitespace-nowrap ${event.type.endsWith('.denied') ? 'text-bad' : ''}`}>{event.type}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{event.actor.id}</td>
                    <td className="py-2 break-words text-muted">{Object.entries(event.payload).map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`).map(visible).join(' · ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 flex gap-2">
          {before !== undefined && <Button onClick={() => setBefore(undefined)}>Back to newest</Button>}
          {data?.events.length === 50 && oldest !== undefined && <Button onClick={() => setBefore(oldest)}>Older</Button>}
        </div>
      </Panel>
    </div>
  );
}
