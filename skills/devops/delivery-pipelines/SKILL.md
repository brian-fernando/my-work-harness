# Delivery pipelines

A pipeline should give the same answer for the same commit, give it quickly, and not become a way in.

## Trust the result
- Install from the lock file in frozen mode. Pin the runtime and package manager versions.
- Trace which job is the required check. A skipped job can count as passing, and a job that needs a failed one is skipped. A summary job should always run and test each result for success.
- Look for ways to pass wrongly: continue-on-error, "|| true", path filters on required checks, a pipe that hides an exit code.
- Check that triggers cover each route to a protected branch, including a changed target branch.
- Build once and promote the same artifact. A rebuild per environment ships something that was not tested.

## Keep it secure
- Give the job token the least permission, read by default, and raise it per job.
- Pin third-party actions to a full commit hash. Tags can move.
- Never put untrusted text, such as a branch name or title, directly into a shell script. Pass it through an environment variable and quote it.
- Do not check out and run pull request code in a job that has secrets or write access (pull_request_target, workflow_run).
- Prefer short-lived identity over stored cloud keys. Keep secrets out of logs, caches and artifacts.

## Keep it fast
- Run cheap checks first, and independent jobs in parallel. Set a timeout on each job.
- Cancel outdated runs on a branch, but never a running deployment.
- Key caches on the lock file. Keep release builds from using caches that untrusted jobs can write.

## Typical mistakes
- Reviewing the workflow file but not the scripts it calls.
- Adding stages that nobody acts on.
- Assuming that branch protection requires the job. That setting is outside the workflow file.

## Hand over
For each finding: file and line, what could happen, severity, smallest fix. Separately, list the settings to confirm outside the repository.
