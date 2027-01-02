# Architecture proposal (Milestone 1)

Status: **approved**. Steps 1 to 4 are merged. The first analysis with a real Claude API key is still open. Step 5 is built. See [GOVERNANCE.md](GOVERNANCE.md), [AGENTS.md](AGENTS.md) and [SANDBOX.md](SANDBOX.md).
Source: [HARNESS_MASTER_PROMPT_V2.1.md](../HARNESS_MASTER_PROMPT_V2.1.md)

## 1. What was found

The folder holds only the two prompt files. There is no code and no Git repository.

| Checked on this machine | Result | Consequence |
|---|---|---|
| Node.js | 24.12.0, with npm and pnpm | Ready to use |
| Python | 3.9.1 | Past end of life. A FastAPI backend would need a new Python install |
| Memory | 15.8 GB, 4.2 GB free when checked | Keep background services few |
| Disk | 305 GB free | Enough. The 2 GB harness limit still applies |
| Docker | Installed, engine not running | Must be running before agents can run any code |
| Git | 2.30.0 | Works, but old. Upgrade recommended for security fixes |
| PostgreSQL, Redis, GitHub CLI | Not installed | The proposal does not need them to start |
| Claude API key | `ANTHROPIC_API_KEY` not set | Real agents cannot run until it is supplied |

The V2.0 prompt refers to "previously supplied V1 agent definitions, skills and command libraries". They do not exist, so all agents are written from the V2.1 roles.

## 2. Proposed stack

One TypeScript application, running as one local process.

| Part | Choice | Why |
|---|---|---|
| Language | TypeScript on Node.js 24 | Already installed. One language for server, UI and shared contracts |
| Server | Fastify, with server-sent events | Small, and live updates only need to flow one way |
| Contracts | Zod schemas | One definition validates agent messages, API input and configuration |
| Database | SQLite through Node's built-in `node:sqlite`, behind our own `Database` class | A single file, with no service and nothing to compile. Includes full-text search for memory. Node still marks it experimental, so one module contains all use of it. `better-sqlite3` was the first choice, but has no ready-made build for this setup |
| Dashboard | React and Vite, served by Fastify | No second server process |
| Workflow diagrams | React Flow (`@xyflow/react`) | Interactive nodes, branches and inspection |
| Styling | Tailwind CSS | Matches the specification |
| Agent runtime | Our own `AgentRuntime` interface. First adapter: Claude, through the Claude API SDK (`@anthropic-ai/sdk`) | Providers stay replaceable, and our code runs every tool call |
| Email and text | SMTP and IMAP; Twilio as the first text adapter | Polling means no public webhook |
| Tests | Vitest and Playwright | Unit to end-to-end |

### Differences from the specification

Decided:

1. **SQLite instead of PostgreSQL as the default.** It saves disk and memory. PostgreSQL can be a second adapter later.
2. **Vite instead of Next.js.** A local dashboard gains nothing from server rendering.

Also approved:

3. **No Redis or vector database at first.** The job queue is stored in SQLite. Full-text search covers memory until it proves insufficient.
4. **Governance and the sandbox are built before agents can write code.** See section 4.
5. **Fastify instead of NestJS or FastAPI.** It is smaller, and FastAPI would need a new Python install.
6. **The Claude API SDK instead of an agent framework.** An earlier draft recommended the Claude Agent SDK. It has its own shell and file tools, can load settings from a repository, and by default saves conversations outside the harness folder. Each would need to be locked down. With the API SDK, agents have only the tools we give them. The cost is that we write the tool loop ourselves. LangGraph is not used because tasks, approvals and recovery must share one event log.
7. **Native installation is the recommended quick start, not Docker.** A harness inside a container would need control of the computer's Docker engine to start sandboxes. Docker Compose is still provided as an option.

## 3. Architecture

```text
 Dashboard      Command line      Email / text
     |               |                 |
     +-------+-------+        Sender and code checks
             |                         |
             v                         v
        API  <-------------------------+
             |
             v
     Master Orchestrator ---> Task manager ---> Execution engine
             |                                       |
             |                          AgentRuntime adapter (LLM)
             |                                       |
             |                                       v
             |                                 Tool gateway
             |                    permission, approval and budget checks
             |                       |            |            |
             |                       v            v            v
             |                  GitService    Workspace     Sandbox
             v                       |            |            |
        Event log  <-----------------+------------+------------+
         (SQLite)
          |     |
          v     v
         PM   Notification Agent ---> Email / text
```

Main rules:

- **The event log is the single source of truth.** The PM, dashboard, notifications and cost tracking all read from it. The PM therefore reports what happened, not what an agent claims.
- **The PM watchdog runs in its own worker thread** with its own database connection, and raises stall alerts itself. It still works if the orchestrator blocks the main thread. It is ordinary code and costs no tokens. A full process crash is detected at the next start, not while the harness is down.
- **Every agent action goes through the tool gateway.** Agents never receive a raw shell or a raw Git command.
- **Agents are folders, not code.** Each has `AGENT.md`, `SKILLS.md`, `COMMANDS.md` and a validated `agent.json`. A new folder is discovered automatically but stays disabled until you approve it. Permissions you grant are stored in the database, so an agent cannot widen its own by editing a file.
- **The dashboard requires sign-in** and rejects requests from other websites. Listening only on this computer is not enough, because any local program could otherwise approve a plan.
- **Plan approval does not cover sensitive operations.** Each one needs its own approval, tied to the exact operation and usable once.

### Sandbox

Code written by an agent runs only in a Docker container. There is no fallback to running it directly on Windows, because even an approved `npm test` executes whatever the agent just wrote.

- The container gets a copy of the task's files without `.git`, credentials or the Docker socket.
- It has no network during tests and builds. Dependencies are installed in a separate step that can reach only the package registry, with install scripts disabled by default.
- Dependencies are installed inside Linux, because Windows packages with native code do not work there. They are kept as an image that tasks with the same package lists share. A shared volume would let the code of one task change the packages of another.
- If Docker is not running, analysis and previews still work, and execution waits. The PM reports the reason.

### Git strategy

- `GitService` is the only code that can write to Git. It passes arguments directly, without a shell, and ignores hooks and settings supplied by a task's files.
- It offers a short list of operations. Before every write it checks the current branch and the full destination of the write. It refuses `main`, `develop`, `staging` and any other branch you configure as protected, and logs the attempt. The three defaults cannot be removed.
- Each task gets its own worktree and branch, for example `feature/HAR-003-agent-registry`. The base is `develop` by default, the production release for hotfixes, and the designated security or integration branch for vulnerability fixes. If it is unclear, the harness asks.
- It can open pull requests. It has no merge function.
- Server-side protection on GitHub is mandatory. It applies to administrators too, and requires a pull request and passing checks. GitHub does not let the author of a pull request approve it. Because the harness opens pull requests with your account, required approvals stay at zero and your merge is the approval. A separate bot account would allow a required approval later.

**First commit.** A task branch needs an existing `develop`, and this folder has no commits. The harness rules, which I also follow, forbid committing there. You create the first commit and the three branches once.

### Task Preview

```text
Request -> Analyze -> Questions -> Plan and mockups -> PREVIEW
                                                          |
              +-------------------+-----------------------+
              v                   v                       v
           Approve              Edit                   Reject
              |                   |                       |
              v                   v                       v
      Branch and build       New preview              Clean up
              |
              v
  Review -> QA -> Security -> Pull request -> All merged by you -> Clean up
                                   |
                                   v
                          Closed without merging -> Keep files, ask you
```

An approval is tied to a hash of the plan. If the plan changes, the approval no longer counts.

## 4. Roadmap

All ten milestones stay. Git governance, core security and the sandbox move ahead of agents that write code. The dashboard starts in step 3 and grows.

| Step | Delivers | Spec milestone | Proof it works |
|---|---|---|---|
| 1 | Proposal, mockup, approval | 1 | Your approval |
| 2 | Contracts, configuration, event log, structured logs and traces, database, and the agent, skill, command and tool registries | 2 | An agent folder dropped in is discovered but disabled; an invalid one is rejected |
| 3 | `GitService`, GitHub branch protection and checks, permissions, approvals, secrets, audit log, first dashboard with sign-in and Approval Center | 5, 7, 8 | Writes to each protected branch fail locally, and GitHub's rules are confirmed active |
| 4 | All 14 agents with skills and commands, the Claude adapter, cost tracking, and token, time and cost limits | 3 | All register; one real analysis completes; a run stops at its limit |
| 5 | **Sandbox** | 7 | A container cannot reach the network, credentials or files outside its task |
| 6 | Task engine, graphical Task Preview, parallel and sequential runs, recovery, **PM**, **workspace cleanup**, agent evaluation | 4, 8 | Kill the process mid-task and it resumes; block the orchestrator and the PM reports it; cleanup tests protect user files |
| 7 | Outbound **notifications**, then verified inbound messages | 4 | Forged, expired and reused codes are rejected |
| 8 | Memory | 6 | A search in one project never returns another's data |
| 9 | Remaining dashboard screens and security scans | 7, 8 | Browser tests against real data |
| 10 | Installation wizard, and documentation for Windows, Linux and macOS | 9 | A clean Windows install passes validation; Linux and macOS are tested in CI |
| 11 | End-to-end tests and release | 10 | Every item in section 19 has evidence |

The first useful version is step 6: you can submit a task, see its preview, approve it, call the PM and receive a branch ready for review.

## 5. Risks

| Risk | Level | Response |
|---|---|---|
| Model usage costs more than expected | High | Limits per task and project. Monitoring, cleanup and most notifications use no model |
| A repository file contains hidden instructions to an agent | High | Treat content as data. The tool gateway enforces permissions whatever the model decides |
| Cleanup deletes something valuable | High | All checks in specification 18.1, including ignored files, unpushed commits and files you edited. The list of owned files is kept in the database, not only in the task folder |
| Someone forges a text or email | Medium | Verified contacts and single-use codes. Sensitive approvals only in the dashboard |
| The scope is very large | High | Each step is usable and tested alone |
| The Claude SDK changes | Medium | Pin versions and keep it behind our interface |

## 6. Assumptions

Used unless you correct them:

- One user, on this Windows machine. Roles exist in the design, but only an owner account is set up.
- The dashboard listens on this computer only and requires sign-in.
- The harness's first project is its own repository.
- Messages to you are in English.

## 7. Decisions

| Question | Answer |
|---|---|
| LLM provider | Claude |
| Repository host | GitHub |
| Database and dashboard | SQLite and Vite |
| V1 agent definitions | None exist. Write from V2.1 |
| Repository visibility | Public, so GitHub can protect its branches at no cost. The rules are imported from `.github/rulesets`, which keeps administration rights away from the harness |
| Email and text message providers | Later, before step 7. Recommended: email first |
