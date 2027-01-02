export interface Actor { kind: 'user' | 'agent' | 'system'; id: string }
export interface Problem { path: string; reason: string }
export interface Overview {
  healthy: boolean; database: string; agents: Record<'enabled' | 'disabled' | 'changed' | 'new', number>;
  skills: number; commands: number; problems: Problem[]; warnings: string[];
  secrets: { name: string; purpose: string; storedAt: string | null }[]; pendingApprovals: number;
}
export interface Protection {
  state: 'protected' | 'open' | 'unknown'; repository?: string; reason?: string;
  branches: { branch: string; protected: boolean; missing: string[] }[];
}
export interface Approval {
  id: string; operation: string; input: unknown; details: unknown; requestedBy: Actor; projectId?: string; taskId?: string;
  status: 'pending' | 'approved' | 'rejected' | 'used' | 'expired'; createdAt: string; expiresAt: string;
  decidedBy?: string; decidedAt?: string; note?: string;
}
export interface Agent {
  definition: {
    id: string; name: string; role: string; description: string; skills: string[]; commands: string[]; tools: string[];
    permissions: string[]; limits: Record<string, number>;
  };
  status: 'new' | 'changed' | 'disabled' | 'enabled'; fingerprint: string; changes: string[]; files: Record<string, string>;
}
export interface Run {
  id: string; agentId: string; command?: string; taskId: string; request: string; reason?: string;
  status: 'running' | 'completed' | 'needs-input' | 'blocked' | 'failed' | 'stopped' | 'interrupted';
  response?: Record<'questions' | 'deliverables' | 'knownIssues' | 'risks' | 'recommendations' | 'nextSteps', string[]> & { summary: string };
  startedAt: string; endedAt?: string; tokens: number; costUsd: number;
}
export interface Runs {
  runs: Run[]; spentUsd: number; limitUsd: number; model: string;
  commands: { id: string; title: string; description: string; agent: string; enabled: boolean }[];
}
export interface Agents { agents: Agent[]; problems: Problem[] }
export interface HarnessEvent { seq: number; at: string; type: string; actor: Actor; taskId?: string; payload: Record<string, unknown> }

const KEY = 'harness-session';
/** Kept per tab, and sent in a header. Other local programs never see it, unlike a cookie. */
export const session = {
  get: () => sessionStorage.getItem(KEY),
  set: (token: string) => sessionStorage.setItem(KEY, token),
  clear: () => sessionStorage.removeItem(KEY),
};
let onSignedOut = () => {};
export const whenSignedOut = (callback: () => void) => { onSignedOut = callback; };

function expired(): never {
  session.clear();
  onSignedOut();
  throw new Error('Your session has ended. Sign in again.');
}

export async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${session.get() ?? ''}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('The harness is not running. Start it with: pnpm dashboard');
  }
  if (response.status === 401 && path !== '/session') expired();
  if (response.status === 204) return undefined as T;
  const data = (await response.json()) as T & { message?: string };
  if (!response.ok) throw new Error(data.message ?? 'The request failed.');
  return data;
}

/** Calls back whenever something is recorded. Reconnects by itself. Returns a function that stops it. */
export function listen(onChange: () => void, onState: (live: boolean) => void): () => void {
  const controller = new AbortController();
  void (async () => {
    while (!controller.signal.aborted && session.get()) {
      try {
        const response = await fetch('/api/stream', {
          headers: { authorization: `Bearer ${session.get() ?? ''}` }, signal: controller.signal,
        });
        if (response.status === 401) expired();
        if (!response.ok || !response.body) throw new Error('no stream');
        onState(true);
        onChange();
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
          if (part.value.includes('data:')) onChange();
        }
      } catch { /* try again below */ }
      if (controller.signal.aborted) return;
      onState(false);
      await new Promise((resume) => setTimeout(resume, 3_000));
    }
  })();
  return () => controller.abort();
}
