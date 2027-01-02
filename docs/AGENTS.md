# Agents: set up, ask, limits and costs

The harness has 14 agents: the Master Orchestrator, 11 specialists, the Project Manager and the Notification Agent. In this version they **read, analyze, review and plan**. They cannot change files, run code, use Git or contact anyone. That arrives with the task engine. You can already run tests yourself, see [SANDBOX.md](SANDBOX.md).

## Set it up once

1. **Create a Claude API key** at [platform.claude.com](https://platform.claude.com). Use is billed to that account, separately from a Claude subscription. Set a monthly spending limit there as well: it is the only limit that also covers use outside the harness.

2. **Store the key.** It is typed in, not shown, and encrypted:

   ```powershell
   pnpm harness secret set claude.api-key
   ```

   Do not keep the key in a file in the project folder.

3. **Review and approve agents.** Start the dashboard with `pnpm dashboard` and open Agents. Each agent is off until you approve it. Start with the Master Orchestrator.

   An approval covers the agent's files, its skills, and the descriptions and instructions of its commands. If any of them changes, the agent stops until you approve it again. The page shows what changed.

## Ask an agent

In the dashboard, open **Agent work**, choose what should happen and describe your request. Or use the command line:

```powershell
pnpm harness orchestrator.analyze request="Add a login page"
pnpm harness arch.review request="Is the approval engine easy to extend?" task=ARCH-1
```

List all commands with `pnpm harness system.commands`. Commands marked as not available belong to later steps. Work with the same `task` name shares the token limit of that task.

An agent answers with a summary, questions, results, known issues, risks, recommendations and next steps. Changed files and test results are filled in by the harness, never by the agent.

## What is sent to Anthropic

Your request, the agent's instructions, and the project files and records that the agent opens. Agents can open only files that Git tracks. Files such as `.env` and files that contain a known credential format are never shown to them, also not as part of a branch's changes. This is a safety net, not a full scanner.

The default model, Claude Opus 5.6, requires Anthropic to keep the data for 30 days. To use another model, set `claude.model` to `claude-opus-5-5` or `claude-sonnet-5-6`.

## Limits

Before every call, the harness sets aside the highest cost that the call can have. If that does not fit in what is left, the call is not made and the run stops. An answer that was lost on the way counts in full, because it may have been billed. When little is left, the agent is told to hand in what it has.

| Setting in `harness.config.json` | Default | Covers |
|---|---|---|
| `limits.maxCostUsdPerProject` | 50 | Everything the project has used so far |
| `limits.maxCostUsdPerExecution` | 5 | One run |
| `limits.maxTokensPerTask` | 500,000 | All runs with the same task name |
| `limits.maxSecondsPerTask` | 3,600 | One run |
| `limits.maxParallelAgents` | 3 | Runs at the same time |
| `limits.maxRetries` | 2 | Repeats after a temporary failure |
| `claude.effort` | `medium` | How much the model thinks. Higher costs more |

Each agent also has its own limits in its `agent.json`: for most agents 400,000 tokens, 15 minutes and $2 per run. The stricter limit wins. All tokens count, including those that the model reads again at a lower price.

For example, to lower the project limit and use a cheaper model:

```json
{
  "claude": { "model": "claude-sonnet-5-6" },
  "limits": { "maxCostUsdPerProject": 10 }
}
```

See what was used with `pnpm harness system.usage`, or on the Agent work page. Costs are estimates from list prices. The invoice from Anthropic is what counts.

## Add or change an agent

An agent is a folder in `agents/` with four files: `agent.json` (permissions, tools, limits), `AGENT.md` (its instructions), `SKILLS.md` (when to use which skill) and `COMMANDS.md` (an overview for people). Skills are in `skills/<category>/<id>/`. A command that an agent carries out is a file in `commands/<group>/` with the fields `agent` and `instructions`. Check your changes with `pnpm harness system.health`.
