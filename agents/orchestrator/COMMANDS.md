# Commands

## Available

| Command | What it does |
|---|---|
| `/orchestrator.analyze` | Examines a request and returns questions, recommendations, feasibility, risks, suggested agents and an approach. |
| `/orchestrator.ask` | Returns only the questions that matter for a request, each with options and a recommended answer. |
| `/orchestrator.suggest` | Proposes options and improvements for a request, each marked required, recommended or optional. |
| `/orchestrator.plan` | Breaks a request into ordered tasks with agents, dependencies, acceptance criteria, files, a branch and a test approach. |
| `/orchestrator.review` | Checks results given in the request against what was asked, and finds gaps and contradictions. |
| `/orchestrator.report` | Reports what agents did recently, using only the recorded runs and events. |

## Planned

Listed, but not available yet.

| Command | What it does |
|---|---|
| `/orchestrator.delegate` | Hands a planned task to an agent. |
| `/orchestrator.assign` | Chooses or changes the agent for a task. |
| `/orchestrator.parallel` | Runs independent tasks at the same time. |
| `/orchestrator.sequential` | Runs dependent tasks one after another. |
| `/orchestrator.preview` | Shows the plan, files, risks and branch before any work starts. |
| `/orchestrator.approve` | Records the decision of the user about a plan. |
| `/orchestrator.execute` | Carries out an approved plan. |
| `/orchestrator.status` | Shows the state of a task and its subtasks. |
| `/orchestrator.resolve-conflict` | Settles results from agents that contradict each other. |
| `/orchestrator.resume` | Continues a paused or interrupted task. |
| `/orchestrator.cancel` | Stops a task and keeps its work until the user decides. |
