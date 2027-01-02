import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { CLAUDE_MODELS } from '../agent-runtime/prices.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';

export const ALWAYS_PROTECTED = ['main', 'develop', 'staging'] as const;
export const CONFIG_FILE = 'harness.config.json';

// Strict objects: a misspelled setting is an error, never silently ignored.
const HarnessConfig = z.strictObject({
  dataDir: z.string().min(1).default('.harness'),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  git: z
    .strictObject({
      integrationBranch: z.string().min(1).default('develop'),
      /** Extra protected branches. main, develop and staging are always added. */
      protectedBranches: z.array(z.string().min(1)).default([]),
      /** Base for hotfixes. */
      productionBranch: z.string().min(1).default('main'),
      /** Base for vulnerability fixes. Without it, the harness asks which one to use. */
      securityBranch: z.string().min(1).optional(),
      /** CI checks that GitHub must require before a merge. */
      requiredChecks: z.array(z.string().min(1)).min(1).default(['check']),
    })
    .prefault({}),
  dashboard: z.strictObject({ port: z.int().min(1_024).max(65_535).default(4_870) }).prefault({}),
  claude: z
    .strictObject({
      /** Only models whose prices the harness knows, because it cannot enforce a cost limit without them. */
      model: z.enum(CLAUDE_MODELS).default('claude-opus-5-6'),
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
      maxOutputTokens: z.int().min(4_000).max(128_000).default(32_000),
    })
    .prefault({}),
  limits: z
    .strictObject({
      maxTokensPerTask: z.int().positive().default(500_000),
      maxSecondsPerTask: z.int().positive().default(3_600),
      maxRetries: z.int().min(0).max(10).default(2),
      maxParallelAgents: z.int().positive().max(16).default(3),
      maxWorkflowDepth: z.int().positive().max(20).default(5),
      maxCostUsdPerExecution: z.number().positive().default(5),
      maxCostUsdPerProject: z.number().positive().default(50),
    })
    .prefault({}),
  /** For each container that runs the project's code. */
  sandbox: z
    .strictObject({
      seconds: z.int().min(10).max(7_200).default(900),
      memoryMb: z.int().min(512).max(65_536).default(4_096),
      cpus: z.number().min(0.5).max(64).default(4),
      diskMb: z.int().min(100).max(100_000).default(2_048),
      maxParallel: z.int().min(1).max(8).default(2),
      /** The only host that can be reached, and only while packages are installed. */
      registry: z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'use a host name').default('registry.npmjs.org'),
    })
    .prefault({}),
  storage: z
    .strictObject({
      maxMegabytes: z.int().positive().default(2_048),
      traceRetentionDays: z.int().positive().max(36_500).default(14),
    })
    .prefault({}),
});
export type HarnessConfig = z.infer<typeof HarnessConfig>;

/** Reads harness.config.json from the given folder. Credentials never belong in this file. */
export function loadConfig(root: string): HarnessConfig {
  const path = join(root, CONFIG_FILE);
  let raw: unknown = {};
  if (existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new HarnessError('CONFIG_INVALID', `${path} is not valid JSON: ${messageOf(error)}`);
    }
  }
  const parsed = HarnessConfig.safeParse(raw);
  if (!parsed.success) throw new HarnessError('CONFIG_INVALID', `${path}:\n${z.prettifyError(parsed.error)}`);
  const config = parsed.data;
  config.dataDir = resolve(root, config.dataDir);
  config.git.protectedBranches = [...new Set([...ALWAYS_PROTECTED, ...config.git.protectedBranches])];
  return config;
}
