import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vitest';
import { createHarness, type Harness } from '../backend/app.ts';
import type { Actor } from '../core/contracts/index.ts';
import { createLogger } from '../core/observability/logger.ts';

export const USER: Actor = { kind: 'user', id: 'owner' };
export const quiet = createLogger('error', () => {});

export function tempDir(): string {
  const path = mkdtempSync(join(tmpdir(), 'harness-test-'));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

export function write(root: string, path: string, content: unknown): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
}

export function agentJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'backend-engineer',
    name: 'Backend Engineer',
    kind: 'specialist',
    role: 'Builds server code',
    description: 'Implements APIs',
    responsibilities: ['Implement endpoints'],
    skills: [],
    commands: ['/system.health'],
    tools: ['repo.read-file'],
    permissions: ['repo.read', 'events.read'],
    contracts: { input: 'task-request@1', output: 'task-response@1' },
    memory: { scopes: ['project'] },
    limits: { maxTokens: 1000, maxSeconds: 60, maxRetries: 1, maxCostUsd: 1 },
    onError: 'escalate',
    evaluation: ['Tests pass'],
    ...overrides,
  };
}

export function writeAgent(root: string, overrides: Record<string, unknown> = {}): void {
  const json = agentJson(overrides);
  const folder = `agents/${String(json['id'])}`;
  write(root, `${folder}/agent.json`, json);
  for (const name of ['AGENT.md', 'SKILLS.md', 'COMMANDS.md']) write(root, `${folder}/${name}`, `# ${name}\n`);
}

export function open(root: string): Harness {
  const harness = createHarness(root, { logger: quiet });
  onTestFinished(() => harness.close());
  return harness;
}
