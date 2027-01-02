import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { HarnessConfig } from '../config/index.ts';
import type { Actor } from '../contracts/index.ts';
import type { Database, Row } from '../database/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import type { GitService, Snapshot } from '../git-governance/git-service.ts';
import { redact } from '../security/redact.ts';
import { checksum } from '../shared/definition-files.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';
import { isAlive } from '../shared/process.ts';
import type { Docker } from './docker.ts';
import { installCommand, linkCommand, manifestsOf, scriptsOf } from './node-project.ts';
import { type Entry, pack } from './tar.ts';

const DOCKERFILE = readFileSync(join(import.meta.dirname, 'Dockerfile'), 'utf8').replaceAll('\r\n', '\n');
const GATE = readFileSync(join(import.meta.dirname, 'gate.cjs'), 'utf8');
const LABEL = 'engineering-harness';
export const BASE_IMAGE = `${LABEL}/base:${checksum([DOCKERFILE]).slice(0, 12)}`;
const INSTALL_SECONDS = 600;
/** For unpacking, and for linking packages to the project's files. This does not count as the script's time. */
const PREPARE_SECONDS = 180;
const SETUP_MS = 900_000;
const COMMIT_MS = 600_000;
const KEEP_IMAGES = 3;
/** The longest time that one run can take, with installing packages and saving them. */
export const longestRunMs = ({ sandbox }: HarnessConfig): number => sandbox.seconds * 1_000 + INSTALL_SECONDS * 1_000 + COMMIT_MS + 2 * PREPARE_SECONDS * 1_000 + 300_000;
const MAX_TEXT = 20_000;
const TIMED_OUT = 124;
const KILLED = 137;

export type SandboxStatus = 'running' | 'passed' | 'failed' | 'timed-out' | 'stopped' | 'interrupted';
export interface SandboxRun {
  id: string;
  branch?: string;
  script: string;
  status: SandboxStatus;
  exitCode?: number;
  reason?: string;
  output?: string;
  startedAt: string;
  endedAt?: string;
}
export interface SandboxContext {
  actor: Actor;
  projectId?: string | undefined;
  taskId?: string | undefined;
  correlationId?: string | undefined;
  signal: AbortSignal;
}
interface Services {
  docker: Docker;
  db: Database;
  events: EventLog;
  git: GitService;
  config: HarnessConfig;
}

interface Outcome {
  code: number;
  out: string;
  /** False if the command in the container could not even begin. */
  began: boolean;
  unlinked: boolean;
  timedOut: boolean;
  full: boolean;
}

/**
 * Runs a project's own scripts in a container that has no network, no secrets and no access to this computer's files.
 * There is no way to run them outside it. Everything created in Docker has a label with this harness's ID, and nothing
 * without that label is ever changed or removed.
 */
export class Sandbox {
  readonly #services: Services;
  /** Marks everything in Docker that belongs to this harness. */
  readonly label: string;
  readonly #installing = new Map<string, Promise<void>>();
  #processors = Infinity;

  constructor(services: Services) {
    this.#services = services;
    this.label = `${LABEL}=${checksum([services.config.dataDir.toLowerCase()]).slice(0, 12)}`;
  }

  /** Downloads and builds the base image. The only step that uses the network freely. It sees no project files. */
  async setup(signal: AbortSignal): Promise<{ image: string; size: string }> {
    await this.#connect(signal);
    const { code, out } = await this.#services.docker(['build', '--tag', BASE_IMAGE, '-'], { stdin: DOCKERFILE, timeoutMs: SETUP_MS, signal });
    // Docker reports an error if another process finished the same image first. Its name depends on its content, so it is the same.
    if (code !== 0 && !(await this.#exists(BASE_IMAGE))) throw new HarnessError('UNAVAILABLE', `the sandbox image could not be built:\n${clean(out).slice(-2_000)}`);
    this.#services.events.append({ type: 'sandbox.prepared', actor: { kind: 'system', id: 'harness' }, payload: { image: BASE_IMAGE } });
    return { image: BASE_IMAGE, size: await this.#size(BASE_IMAGE) };
  }

  async status(): Promise<{ ready: boolean; reason?: string; image?: string; dependencyImages: string[]; runs: SandboxRun[] }> {
    this.#closeAbandoned();
    const runs = this.recent(10);
    try {
      await this.#requireImage();
      return { ready: true, image: `${BASE_IMAGE} (${await this.#size(BASE_IMAGE)})`, dependencyImages: await this.#dependencyImages(), runs };
    } catch (error) {
      return { ready: false, reason: messageOf(error), dependencyImages: [], runs };
    }
  }

  /** Runs one script of package.json on a copy of a branch, or of the project folder if no branch is given. */
  async run({ branch, script }: { branch?: string | undefined; script: string }, context: SandboxContext): Promise<SandboxRun> {
    const { git, config } = this.#services;
    if (branch === undefined && context.actor.kind === 'agent') throw new HarnessError('PERMISSION_DENIED', 'agents must name the branch of their task');
    if (branch !== undefined) await git.validate(branch, context);
    await this.#requireImage(context.signal);

    const id = this.#begin(branch, script, context);
    try {
      const [snapshot] = await Promise.all([git.snapshot(branch), this.#removeLeftovers(), this.#countProcessors()]);
      const { entries } = snapshot;
      const project = scriptsOf(entries);
      if (!project.scripts.includes(script)) {
        throw new HarnessError('NOT_FOUND', `package.json has no script "${script}". It has: ${project.scripts.join(', ') || 'none'}`);
      }
      const image = await this.#withDependencies(id, entries, context);
      const { seconds } = config.sandbox;
      const { code, out, ...outcome } = await this.#container(`harness-${id}`, {
        image, seconds, prepare: linkCommand(entries), files: entries, signal: context.signal, options: ['--rm', '--network', 'none'], command: [project.manager, 'run', script],
      });
      if (outcome.unlinked) throw new HarnessError('UNAVAILABLE', `the packages could not be linked to the project's files:\n${clean(out).slice(-2_000)}`);
      if (!outcome.began) throw new HarnessError('UNAVAILABLE', `the container could not start: ${clean(out).slice(-500)}`);
      const result = { exitCode: code, output: out };
      if (outcome.full) return this.#finish(id, context, 'stopped', { ...result, reason: `it wrote more than ${config.sandbox.diskMb} MB` });
      if (outcome.timedOut) return this.#finish(id, context, 'timed-out', { ...result, reason: `it did not finish within ${seconds} seconds` });
      if (code === 0) return this.#finish(id, context, 'passed', result);
      return this.#finish(id, context, 'failed', { ...result, reason: code === KILLED ? 'it was killed, probably because it used too much memory' : differences(snapshot) });
    } catch (error) {
      this.#finish(id, context, 'stopped', { reason: messageOf(error) });
      throw error;
    }
  }

  recent(limit: number): SandboxRun[] {
    return this.#services.db.all('SELECT * FROM sandbox_runs ORDER BY started_at DESC, rowid DESC LIMIT :limit', { limit }).map(toRun);
  }

  // Docker

  async #connect(signal?: AbortSignal): Promise<void> {
    const { code, out } = await this.#services.docker(['version', '--format', '{{.Server.Os}}'], { timeoutMs: 20_000, signal });
    if (code !== 0) throw new HarnessError('UNAVAILABLE', 'Docker is not running. Start Docker Desktop and try again');
    if (out.trim() !== 'linux') throw new HarnessError('UNAVAILABLE', 'Docker is set to Windows containers. Switch it to Linux containers');
  }

  async #requireImage(signal?: AbortSignal): Promise<void> {
    if (await this.#exists(BASE_IMAGE)) return;
    await this.#connect(signal);
    throw new HarnessError('UNAVAILABLE', 'the sandbox is not prepared yet. Run: pnpm harness sandbox.setup');
  }

  async #exists(image: string): Promise<boolean> {
    return (await this.#services.docker(['image', 'inspect', '--format', 'found', image])).code === 0;
  }

  async #size(image: string): Promise<string> {
    return this.#must(['image', 'ls', '--format', '{{.Size}}', image]);
  }

  async #must(args: readonly string[], signal?: AbortSignal, timeoutMs = 60_000): Promise<string> {
    const { code, out } = await this.#services.docker(args, { signal, timeoutMs });
    if (code !== 0) throw new HarnessError('UNAVAILABLE', `docker ${args[0]} failed: ${clean(out).slice(-500)}`);
    return out.trim();
  }

  /** Docker refuses a container that asks for more processors than it has. */
  async #countProcessors(): Promise<void> {
    if (this.#processors === Infinity) this.#processors = Number(await this.#must(['info', '--format', '{{.NCPU}}'])) || Infinity;
  }

  /** What holds for every container, whatever runs in it. There is no option here to share a folder of this computer. */
  #limits(memoryMb: number): string[] {
    const { cpus, diskMb } = this.#services.config.sandbox;
    return [
      '--label', this.label, '--pull', 'never', '--init', '--log-driver', 'none',
      '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--pids-limit', '1024', '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`, '--cpus', String(Math.min(cpus, this.#processors)),
      // For a single file, and so also for one that was deleted but is still open, which measuring does not see.
      '--ulimit', 'core=0', '--ulimit', `fsize=${diskMb * 1_000_000}`,
    ];
  }

  /** Sends the files in through the command's input, unpacks them as the unprivileged user, and runs one command. */
  async #container(
    name: string,
    { image, seconds, files, signal, options, command, prepare = ':' }:
      { image: string; seconds: number; files: readonly Entry[]; signal: AbortSignal; options: string[]; command: string[]; prepare?: string | undefined },
  ): Promise<Outcome> {
    const { docker, config } = this.#services;
    // Written by this wrapper, never by the command, so that the command's own exit codes are not mistaken for its failures.
    const [done, unlinked] = [randomUUID(), randomUUID()];
    const wrapper = `tar -xf - -C /work || exit 1
if ! timeout -k 5 ${PREPARE_SECONDS} sh -c '${prepare}' </dev/null >/tmp/prepare.log 2>&1; then cat /tmp/prepare.log; echo ${unlinked}; exit 1; fi
began=$(date +%s)
timeout -k 5 ${seconds} "$@" </dev/null; code=$?; echo; echo ${done} $(($(date +%s) - began)); exit $code`;
    let [ended, full] = [false, false];
    const work = docker(
      ['run', '--interactive', '--name', name, ...options, ...this.#limits(config.sandbox.memoryMb), image, 'sh', '-c', wrapper, 'sh', ...command],
      { stdin: pack(files), timeoutMs: (seconds + PREPARE_SECONDS + 60) * 1_000, signal },
    );
    // Docker has no size limit for a container's files here, so they are measured while it runs.
    void (async () => {
      for (let pause = 2_000; ;) {
        await new Promise((resolve) => setTimeout(resolve, pause).unref());
        if (ended) return;
        const { code, out } = await docker(['container', 'inspect', '--size', '--format', '{{.SizeRw}}', name]).catch(() => ({ code: 1, out: '' }));
        // Measuring fails now and then while files come and go.
        pause = code === 0 ? 2_000 : 300;
        if (ended || code !== 0 || Number(out) <= config.sandbox.diskMb * 1e6) continue;
        full = true;
        await docker(['rm', '--force', name]).catch(() => {});
        return;
      }
    })();
    try {
      const { code, out } = await work;
      const end = out.lastIndexOf(done);
      return {
        code, full,
        out: end < 0 ? out.replace(unlinked, '') : out.slice(0, end),
        began: end >= 0 || code === KILLED || full,
        unlinked: end < 0 && out.includes(unlinked),
        // A command that ignores the request to stop is killed, which looks like running out of memory.
        // The shell can print more after the seconds, such as "Killed".
        timedOut: (code === TIMED_OUT || code === KILLED) && end >= 0 && Number.parseInt(out.slice(end + done.length), 10) >= seconds,
      };
    } catch (error) {
      await docker(['rm', '--force', name]).catch(() => {});
      throw error;
    } finally {
      ended = true;
    }
  }

  /**
   * An image with the project's packages installed. Only the package lists go in, with the archives they name. Install scripts do not run, and the
   * only address that can be reached is the package registry. Projects with the same lists share one image.
   */
  async #withDependencies(id: string, entries: readonly Entry[], context: SandboxContext): Promise<string> {
    const files = manifestsOf(entries);
    const command = installCommand(files);
    if (!command) return BASE_IMAGE;
    const image = `${LABEL}/deps:${checksum([this.label, BASE_IMAGE, this.#services.config.sandbox.registry, command.join(' '), ...files.flatMap((file) => [file.path, file.content.toString('base64')])]).slice(0, 24)}`;
    if (await this.#exists(image)) return image;
    // Runs that need the same packages wait for the first one. If that one fails or is stopped, the next one tries.
    // Nothing may be awaited between the last check and the entry in the map, or two would start.
    while (this.#installing.has(image)) await this.#installing.get(image)?.catch(() => {});
    const work = (async () => {
      if (!(await this.#exists(image))) await this.#install(id, image, files, command, context);
    })().finally(() => this.#installing.delete(image));
    this.#installing.set(image, work);
    await work;
    return image;
  }

  async #install(id: string, image: string, files: readonly Entry[], command: string[], context: SandboxContext): Promise<void> {
    const { docker, config, events } = this.#services;
    const { signal, actor, projectId, taskId } = context;
    const [network, gate, name] = [`harness-${id}`, `harness-${id}-gate`, `harness-${id}-install`];
    try {
      await this.#must(['network', 'create', '--internal', '--label', this.label, network], signal);
      // The gate has the only way out, and lets connections through to the registry alone.
      await this.#must([
        'run', '--detach', '--rm', '--name', gate, '--network', 'bridge', '--read-only', ...this.#limits(256), BASE_IMAGE,
        'timeout', String(INSTALL_SECONDS + PREPARE_SECONDS + 60), 'node', '-e', GATE, config.sandbox.registry,
      ], signal);
      await this.#must(['network', 'connect', '--alias', 'gate', network, gate], signal);
      const wait = `require('net').connect(3128,'gate').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`;
      const registry = `npm_config_registry=https://${config.sandbox.registry}/ COREPACK_NPM_REGISTRY=https://${config.sandbox.registry}`;
      const script = `until node -e "${wait}"; do sleep 0.2; done; ${registry} HTTPS_PROXY=http://gate:3128 HTTP_PROXY=http://gate:3128 NODE_USE_ENV_PROXY=1 exec "$@"`;
      const { code, out, timedOut, full } = await this.#container(name, {
        image: BASE_IMAGE, seconds: INSTALL_SECONDS, files, signal, options: ['--network', network], command: ['sh', '-c', script, 'sh', ...command],
      });
      if (code !== 0) {
        const why = timedOut ? `did not finish within ${INSTALL_SECONDS} seconds` : full ? `needs more than ${config.sandbox.diskMb} MB, the limit in sandbox.diskMb` : 'failed';
        throw new HarnessError('UNAVAILABLE', `installing the packages ${why}:\n${clean(out).slice(-2_000)}`);
      }
      // Another harness process may have been faster.
      if (await this.#exists(image)) return;
      await this.#must(['commit', name, image], signal, COMMIT_MS);
      events.append({ type: 'sandbox.packages-installed', actor, projectId, taskId, payload: { image } });
    } finally {
      await docker(['rm', '--force', name, gate]).catch(() => {});
      await docker(['network', 'rm', network]).catch(() => {});
    }
    await this.#removeOldImages();
  }

  async #dependencyImages(): Promise<string[]> {
    const out = await this.#must(['image', 'ls', '--filter', `label=${this.label}`, '--format', '{{.Repository}}:{{.Tag}} ({{.Size}})']);
    return out.split('\n').filter((line) => line.startsWith(`${LABEL}/deps:`));
  }

  /** Keeps the newest few. Docker refuses to remove an image that a container still uses. */
  async #removeOldImages(): Promise<void> {
    const old = (await this.#dependencyImages()).slice(KEEP_IMAGES).map((line) => line.split(' ')[0] as string);
    // Images that lost their name, because two harness processes saved the same packages.
    const nameless = (await this.#must(['image', 'ls', '--filter', `label=${this.label}`, '--filter', 'dangling=true', '--quiet'])).split('\n').filter(Boolean);
    for (const image of [...old, ...nameless]) await this.#services.docker(['image', 'rm', image]);
  }

  /** Containers and networks of runs that ended without cleaning up, for example because the computer was switched off. */
  async #removeLeftovers(): Promise<void> {
    const ours = async (args: string[]) => (await this.#must([...args, '--filter', `label=${this.label}`])).split('\n');
    const found = await Promise.all([ours(['ps', '--all', '--format', '{{.Names}}']), ours(['network', 'ls', '--format', '{{.Name}}'])]);
    // Read after the names. A run is recorded before it creates anything, so none that just began can be missing here.
    this.#closeAbandoned();
    const running = new Set(this.#services.db.all("SELECT id FROM sandbox_runs WHERE status = 'running'").map((row) => String(row['id'])));
    const [containers = [], networks = []] = found.map((names) => names.filter((name) => {
      const id = /^harness-([0-9a-f-]{36})(-gate|-install)?$/.exec(name)?.[1];
      return id !== undefined && !running.has(id);
    }));
    if (containers.length > 0) await this.#services.docker(['rm', '--force', ...containers]);
    if (networks.length > 0) await this.#services.docker(['network', 'rm', ...networks]);
  }

  // Records

  #begin(branch: string | undefined, script: string, { actor, projectId, taskId, correlationId }: SandboxContext): string {
    const { db, events, config } = this.#services;
    const id = randomUUID();
    db.transaction(() => {
      this.#closeAbandoned();
      const running = Number(db.get("SELECT COUNT(*) AS n FROM sandbox_runs WHERE status = 'running'")?.['n']);
      if (running >= config.sandbox.maxParallel) throw new HarnessError('RATE_LIMITED', `${running} sandboxes are already running, which is the limit. Try again when one has finished`);
      db.run(
        `INSERT INTO sandbox_runs (id, project_id, task_id, branch, script, status, pid, started_at, expires_at)
         VALUES (:id, :projectId, :taskId, :branch, :script, 'running', :pid, :at, :expires)`,
        {
          id, projectId: projectId ?? null, taskId: taskId ?? null, branch: branch ?? null, script, pid: process.pid,
          at: new Date().toISOString(), expires: new Date(Date.now() + longestRunMs(config)).toISOString(),
        },
      );
      events.append({ type: 'sandbox.started', actor, projectId, taskId, correlationId, payload: { runId: id, script, branch: branch ?? '' } });
    });
    return id;
  }

  #finish(
    id: string,
    { actor, projectId, taskId, correlationId }: Omit<SandboxContext, 'signal'>,
    status: Exclude<SandboxStatus, 'running'>,
    { exitCode, output, reason }: { exitCode?: number; output?: string; reason?: string | undefined },
  ): SandboxRun {
    const { db, events } = this.#services;
    const why = reason && clean(reason).slice(0, 2_000);
    return db.transaction(() => {
      const { changes } = db.run(
        `UPDATE sandbox_runs SET status = :status, exit_code = :exitCode, reason = :reason, output = :output, ended_at = :at WHERE id = :id AND status = 'running'`,
        { id, status, exitCode: exitCode ?? null, reason: why ?? null, output: output === undefined ? null : clean(output).slice(-MAX_TEXT), at: new Date().toISOString() },
      );
      if (changes > 0) {
        events.append({
          type: `sandbox.${status}`, actor, projectId, taskId, correlationId,
          payload: { runId: id, ...(exitCode !== undefined && { exitCode }), ...(why && { reason: why }) },
        });
      }
      return toRun(db.get('SELECT * FROM sandbox_runs WHERE id = :id', { id }) as Row);
    });
  }

  #closeAbandoned(): void {
    for (const row of this.#services.db.all("SELECT id, pid, expires_at, project_id, task_id FROM sandbox_runs WHERE status = 'running'")) {
      // Another program can have the same process ID by now.
      if (String(row['expires_at']) > new Date().toISOString() && isAlive(Number(row['pid']))) continue;
      const text = (name: string) => (row[name] === null ? undefined : String(row[name]));
      this.#finish(String(row['id']), { actor: { kind: 'system', id: 'harness' }, projectId: text('project_id'), taskId: text('task_id') }, 'interrupted', { reason: 'the harness stopped while the sandbox was running' });
    }
  }
}

/** How the copy differs from the project folder, which can be the cause of a failure. */
function differences({ withheld, submodules, pointers }: Snapshot): string | undefined {
  const name = (what: string, paths: string[]) => (paths.length > 0 ? [`${what}: ${paths.slice(0, 10).join(', ')}`] : []);
  const all = [
    ...name('not copied, because they may hold secrets', withheld), ...name('submodules are not copied', submodules),
    ...name('files in Git LFS are copied as pointers only', pointers),
  ];
  return all.join('. ') || undefined;
}

const clean = (text: string): string => String(redact(stripVTControlCharacters(text).replaceAll('\0', ''))).trim();

function toRun(row: Row): SandboxRun {
  const optional = (name: string, column: string) => (row[column] === null ? {} : { [name]: row[column] });
  return {
    id: String(row['id']),
    ...optional('branch', 'branch'),
    script: String(row['script']),
    status: String(row['status']) as SandboxStatus,
    ...optional('exitCode', 'exit_code'),
    ...optional('reason', 'reason'),
    ...optional('output', 'output'),
    startedAt: String(row['started_at']),
    ...optional('endedAt', 'ended_at'),
  };
}
