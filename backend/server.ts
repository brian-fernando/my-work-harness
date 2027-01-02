import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { repositoryOf } from '../core/git-governance/github.ts';
import { OWNER } from '../core/security/owner.ts';
import { type ErrorCode, HarnessError, messageOf } from '../core/shared/errors.ts';
import { PROJECT } from './agent-work.ts';
import type { Harness } from './app.ts';

const DIST = join(import.meta.dirname, '..', 'frontend', 'dist');
const STREAM_MS = 1_000;
/** Long enough to report work that is refused at once, such as work for an agent that is not enabled. */
const START_MS = 1_500;
const MAX_STREAMS = 20;

const STATUS: Partial<Record<ErrorCode, number>> = {
  NOT_FOUND: 404, INVALID_INPUT: 400, UNAUTHENTICATED: 401, PERMISSION_DENIED: 403, APPROVAL_REQUIRED: 403,
  CONFLICT: 409, RATE_LIMITED: 429, UNAVAILABLE: 503,
  NOT_ENABLED: 409, LIMIT_REACHED: 409, CANCELLED: 409,
};
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};
/** Everything else needs a session, including routes that are added later. */
const PUBLIC_ROUTES = new Set(['POST /api/session', 'GET /*', 'HEAD /*']);
const EVENT_GROUPS = { all: '*', refused: '*.denied', approvals: 'approval.*', git: 'git.*', runs: 'run.*', sessions: 'session.*', agents: 'agent.*' };

/**
 * The dashboard's server. It listens on this computer only. Every request except signing in needs a session token,
 * which the page sends in a header. Cookies are not used, because other local programs on other ports would receive them.
 */
export function buildServer(harness: Harness, options: { port: number; dist?: string }): FastifyInstance {
  const { owner, approvals, agents, events, logger, config } = harness;
  const hosts = new Set([`127.0.0.1:${options.port}`, `localhost:${options.port}`]);
  const files = loadFiles(options.dist ?? DIST);
  const server = Fastify({ bodyLimit: 64 * 1024, logger: false, forceCloseConnections: true });

  server.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'no-store',
    });
    // A website can point its own name at this computer. Its requests then carry that name as the host.
    const { host, origin } = request.headers;
    if (!host || !hosts.has(host) || (origin !== undefined && origin !== `http://${host}`)) {
      throw new HarnessError('PERMISSION_DENIED', 'this request did not come from the dashboard');
    }
    // Decided by the matched route, never by the address as it was sent: "GET http://x/api/..." also matches a route.
    const route = `${request.method} ${request.routeOptions.url ?? ''}`;
    if (!request.raw.url?.startsWith('/')) throw new HarnessError('INVALID_INPUT', 'the address must start with /');
    if (!PUBLIC_ROUTES.has(route) && !owner.isSignedIn(tokenOf(request))) {
      throw new HarnessError('UNAUTHENTICATED', 'sign in first');
    }
  });

  server.setErrorHandler((error, request, reply) => {
    if (error instanceof HarnessError) return reply.code(STATUS[error.code] ?? 500).send({ code: error.code, message: error.message });
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ code: 'INVALID_INPUT', message: messageOf(error) });
    logger.error('request failed', { method: request.method, path: request.url.split('?')[0], error: messageOf(error) });
    return reply.code(500).send({ code: 'ERROR', message: 'the request failed. See the harness log' });
  });

  server.post('/api/session', async (request) => owner.signIn(parse(z.strictObject({ password: z.string().max(1_000) }), request.body).password));
  server.delete('/api/session', async (request, reply) => {
    owner.signOut(tokenOf(request));
    return reply.code(204).send();
  });

  server.get('/api/overview', async () => {
    const { healthy, database, agents: byStatus, skills, commands, problems, warnings } = harness.health();
    const secrets = harness.secrets.list().map(({ name, purpose, storedAt }) => ({ name, purpose, storedAt }));
    return { healthy, database, agents: byStatus, skills, commands, problems, warnings, secrets, pendingApprovals: approvals.pending().length };
  });

  // Separate, because it asks GitHub and must not hold up or break the rest of the page.
  server.get('/api/protection', async () => {
    try {
      const repository = repositoryOf(await harness.git.remoteUrl());
      if (!repository) return { state: 'unknown', reason: 'The remote is not a GitHub repository.', branches: [] };
      const branches = await harness.github.protection(repository, config.git.protectedBranches, config.git.requiredChecks);
      return { state: branches.every((item) => item.protected) ? 'protected' : 'open', repository, branches };
    } catch (error) {
      return { state: 'unknown', reason: messageOf(error), branches: [] };
    }
  });

  server.get('/api/approvals', async () => ({ pending: approvals.pending(), history: approvals.history() }));
  server.post('/api/approvals/:id/decision', async (request) => {
    const { id } = parse(z.strictObject({ id: z.uuid() }), request.params);
    const body = parse(z.strictObject({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(1_000).optional() }), request.body);
    return approvals.decide(id, body.decision, OWNER, body.note || undefined);
  });

  server.get('/api/runs', async () => {
    harness.ledger.closeAbandoned();
    const enabled = new Set(agents.list().filter((item) => item.status === 'enabled').map((item) => item.definition.id));
    return {
      runs: harness.ledger.recent(50),
      spentUsd: harness.ledger.totals().reduce((sum, item) => sum + (item.projectId === PROJECT ? item.costUsd : 0), 0),
      limitUsd: config.limits.maxCostUsdPerProject,
      model: config.claude.model,
      commands: harness.commands.list().flatMap(({ id, title, description, agent, available }) =>
        agent && available ? [{ id, title, description, agent, enabled: enabled.has(agent) }] : []),
    };
  });
  // Answers once the work has begun, because it can take many minutes. The page then follows the live updates.
  // The text may have 50,000 characters, and JSON needs up to 6 bytes for each.
  server.post('/api/runs', { bodyLimit: 400 * 1024 }, async (request, reply) => {
    const body = parse(z.strictObject({ command: z.string().max(100), request: z.string().trim().min(1).max(50_000) }), request.body);
    if (!harness.commands.list().some((item) => item.id === body.command && item.agent)) {
      throw new HarnessError('INVALID_INPUT', 'this command is not done by an agent');
    }
    const work = harness.commands.execute(body.command, { request: body.request }, { actor: OWNER });
    work.catch((error: unknown) => logger.warn('agent work ended early', { command: body.command, error: messageOf(error) }));
    await Promise.race([work, new Promise((resolve) => setTimeout(resolve, START_MS))]);
    return reply.code(202).send({ started: true });
  });
  server.post('/api/runs/:id/cancel', async (request) => {
    const { id } = parse(z.strictObject({ id: z.uuid() }), request.params);
    if (!harness.runtime.cancel(id, OWNER)) {
      throw new HarnessError('CONFLICT', 'this run has ended, or was started from a command line. Stop it there');
    }
    return { cancelled: true };
  });

  const agentView = () =>
    agents.list().map(({ definition, status, fingerprint, changes, files }) => ({ definition, status, fingerprint, changes, files }));
  const AgentId = z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,100}$/) });
  server.get('/api/agents', async () => {
    harness.refresh();
    return { agents: agentView(), problems: agents.problems() };
  });
  server.post('/api/agents/:id/approve', async (request) => {
    const { id } = parse(AgentId, request.params);
    agents.approve(id, parse(z.strictObject({ fingerprint: z.string().max(100) }), request.body).fingerprint, OWNER);
    return { agents: agentView(), problems: agents.problems() };
  });
  server.post('/api/agents/:id/disable', async (request) => {
    agents.disable(parse(AgentId, request.params).id, OWNER);
    return { agents: agentView(), problems: agents.problems() };
  });

  server.get('/api/events', async (request) => {
    const query = parse(
      z.strictObject({
        group: z.enum(Object.keys(EVENT_GROUPS) as [keyof typeof EVENT_GROUPS]).default('all'),
        before: z.coerce.number().int().positive().optional(),
      }),
      request.query,
    );
    return { events: events.latest(50, { pattern: EVENT_GROUPS[query.group], beforeSeq: query.before }).reverse() };
  });

  let streams = 0;
  // Reads the database instead of listening in memory, so that it also shows what the command line does.
  server.get('/api/stream', (request, reply) => {
    if (streams >= MAX_STREAMS) throw new HarnessError('RATE_LIMITED', 'too many open dashboards');
    streams += 1;
    const token = tokenOf(request);
    reply.hijack();
    reply.raw.writeHead(200, { ...(reply.getHeaders() as Record<string, string>), 'content-type': 'text/event-stream' });
    reply.raw.write(': connected\n\n');
    let last = events.latest(1)[0]?.seq ?? 0;
    let quiet = 0;
    const timer = setInterval(() => {
      try {
        if (!owner.isSignedIn(token)) return reply.raw.end();
        const fresh = events.read({ afterSeq: last });
        last = fresh.at(-1)?.seq ?? last;
        quiet = fresh.length > 0 ? 0 : quiet + 1;
        if (fresh.length > 0) reply.raw.write(`data: ${JSON.stringify(fresh.map(({ seq, type }) => ({ seq, type })))}\n\n`);
        else if (quiet % 15 === 0) reply.raw.write(': still here\n\n');
      } catch (error) {
        logger.error('live updates stopped', { error: messageOf(error) });
        reply.raw.end();
      }
    }, STREAM_MS);
    reply.raw.on('close', () => {
      clearInterval(timer);
      streams -= 1;
    });
  });

  server.get('/*', async (request, reply) => {
    const path = request.url.split('?')[0] ?? '/';
    const file = files.get(path === '/' ? '/index.html' : path);
    if (file) return reply.type(file.type).send(file.content);
    if (files.size === 0) return reply.code(503).type('text/plain').send('The dashboard is not built yet. Run: pnpm dashboard');
    throw new HarnessError('NOT_FOUND', 'there is nothing at this address');
  });

  return server;
}

const tokenOf = (request: FastifyRequest): string => /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HarnessError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

/** Only files that exist at the start can be served, so no request can reach any other path. */
function loadFiles(root: string): Map<string, { type: string; content: Buffer }> {
  const files = new Map<string, { type: string; content: Buffer }>();
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return files;
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    const type = TYPES[extname(entry.name)];
    if (!entry.isFile() || !type) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(`/${relative(root, path).split(sep).join('/')}`, { type, content: readFileSync(path) });
  }
  return files;
}

