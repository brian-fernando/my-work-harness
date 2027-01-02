import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { PROJECT_WRITE_PERMISSIONS } from '../../core/contracts/index.ts';
import { open, tempDir, TOKEN, USER, write, writeAgent } from '../helpers.ts';

const REPOSITORY = join(import.meta.dirname, '..', '..');

describe('the 14 agents', () => {
  const load = () => {
    const root = tempDir();
    for (const folder of ['agents', 'skills', 'commands']) cpSync(join(REPOSITORY, folder), join(root, folder), { recursive: true });
    return open(root);
  };
  test('all load without problems or unknown commands and tools, and none is enabled by itself', () => {
    const harness = load();
    expect(harness.health()).toMatchObject({ healthy: true, problems: [], warnings: [], agents: { new: 14, enabled: 0 } });
    const kinds = harness.agents.list().map((agent) => agent.definition.kind);
    expect(kinds.filter((kind) => kind === 'specialist')).toHaveLength(11);
    expect(kinds.filter((kind) => kind === 'operations')).toHaveLength(2);
  });
  test('each command belongs to the agent that does it, and each skill is used', () => {
    const { agents, commands, skills } = load();
    for (const { id, agent } of commands.list()) {
      if (agent) expect(agents.get(agent).definition.commands, id).toContain(id);
    }
    for (const { definition, files } of agents.list()) {
      const described = [...(files['COMMANDS.md'] ?? '').matchAll(/`(\/[a-z.-]+)`/g)].map((match) => match[1]);
      expect(described.toSorted(), definition.id).toEqual(definition.commands.toSorted());
    }
    const used = new Set(agents.list().flatMap((agent) => agent.definition.skills));
    expect(skills.list().filter((skill) => !used.has(skill.id))).toEqual([]);
  });
  test('none of them can change a project yet', () => {
    for (const { definition } of load().agents.list()) {
      expect(definition.permissions.filter((item) => PROJECT_WRITE_PERMISSIONS.includes(item)), definition.id).toEqual([]);
    }
  });
});

describe('what agents can read', () => {
  function project() {
    const root = tempDir();
    writeAgent(root, { tools: ['repo.list-files', 'repo.read-file', 'repo.search'], permissions: ['repo.read'] });
    write(root, 'src/a.ts', 'one\nLogin here\nthree\n');
    write(root, 'src/leak.ts', `login with ${TOKEN}\n`);
    write(root, '.env', 'LOGIN=1\n');
    write(root, 'linked/b.ts', 'inside\n');
    write(root, 'notes.txt', 'login notes, not tracked\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('add', '--force', 'src', '.env', 'linked', 'agents');
    const harness = open(root);
    harness.agents.approve('backend-engineer', harness.agents.get('backend-engineer').fingerprint, USER);
    const call = (id: string, input: object) => harness.tools.call(id, input, { actor: { kind: 'agent', id: 'backend-engineer' } });
    return { root, call };
  }
  test('only tracked files without secrets', async () => {
    const { call } = project();
    const { files } = (await call('repo.list-files', {})) as { files: string[] };
    expect(files).toContain('src/a.ts');
    expect(files).not.toContain('.env');
    expect(files).not.toContain('notes.txt');
    await expect(call('repo.read-file', { path: 'src/a.ts', fromLine: 2, lines: 1 })).resolves.toMatchObject({ text: 'Login here\n', totalLines: 4, more: true });
    for (const path of ['.env', 'notes.txt', '../secret', 'src/../notes.txt', '.git/config', 'src\\a.ts']) {
      await expect(call('repo.read-file', { path }), path).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    await expect(call('repo.read-file', { path: 'src/leak.ts' })).rejects.toThrow(/looks like a secret/);
    await expect(call('repo.search', { text: 'LOGIN' })).resolves.toEqual({ matches: [{ path: 'src/a.ts', line: 2, text: 'Login here' }], more: false });
  });
  test('a secret that a long line would cut in half stays hidden', async () => {
    const { root, call } = project();
    write(root, 'src/a.ts', `${'x'.repeat(360)} postgres://admin:LONGSECRETPASSWORD12345${'6'.repeat(40)}@db/x`);
    const { matches } = (await call('repo.search', { text: 'postgres' })) as { matches: { text: string }[] };
    expect(matches[0]?.text).toContain('postgres://admin:[redacted]');
  });
  test('not through a folder that was replaced with a link', async () => {
    const { root, call } = project();
    const outside = tempDir();
    write(outside, 'b.ts', 'outside\n');
    rmSync(join(root, 'linked'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    symlinkSync(outside, join(root, 'linked'), 'junction');
    await expect(call('repo.read-file', { path: 'linked/b.ts' })).rejects.toThrow(/leads outside/);
    await expect(call('repo.search', { text: 'outside' })).resolves.toMatchObject({ matches: [] });
  });
});
