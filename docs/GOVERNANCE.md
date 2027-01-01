# Governance: branches, approvals, secrets and sign-in

## Set it up once

Do step 4 only after the code of roadmap step 3 is merged into `develop`. Before that, GitHub would wait for a check that does not exist yet.

1. **Choose the dashboard password.** It approves everything, so the harness cannot recover or show it.

   ```powershell
   pnpm install
   pnpm harness owner set-password
   ```

2. **Start the dashboard** and open the address it prints.

   ```powershell
   pnpm dashboard
   ```

3. **Store a GitHub token.** On GitHub, open Settings > Developer settings > Personal access tokens > Fine-grained tokens. Select only this repository and give it these repository permissions, and no others:

   | Permission | Access | Used for |
   |---|---|---|
   | Contents | Read and write | Pushing working branches |
   | Pull requests | Read and write | Opening pull requests |
   | Workflows | Read and write | Only if the harness may change files in `.github/workflows` |

   Do not give it Administration. Then store it. The value is typed in and is not shown:

   ```powershell
   pnpm harness secret set github.token
   ```

4. **Protect the branches on GitHub.** In the repository, open Settings > Rules > Rulesets > New ruleset > Import a ruleset, and choose `.github/rulesets/protected-branches.json`. Check that the bypass list is empty, then click Create.

5. **Confirm it.** All branches must show as protected, here or on the dashboard:

   ```powershell
   pnpm harness git.branch-protection-check
   ```

6. **Optional: install the local hooks.** They stop accidental commits and pushes to protected branches from this computer, including your own.

   ```powershell
   pnpm harness hooks install
   ```

## What is enforced

| Rule | In the harness | On GitHub |
|---|---|---|
| No commit, push or merge to `main`, `develop` or `staging` | Refused and logged, whoever asks. There is no merge, force-push or delete function | Pull request required, for administrators too |
| Work happens on `<type>/<TICKET-1>-<description>` branches | The harness writes only to branches it created, each in its own worktree | The `check` job tests the name and the target |
| Tests pass before a merge | | The `check` job is required |
| Publishing needs you | Each push and each pull request needs its own approval | You merge |

The harness refuses to push or open a pull request while GitHub does not enforce these rules, because local checks alone can be bypassed.

GitHub does not let you approve your own pull request. The ruleset therefore requires no approving review, and your merge is the approval.

## Approvals

Sensitive operations stop and wait in the Approval Center. An approval covers one exact operation, with its exact input, requester and destination. It works once, within one hour. A request that nobody decides expires after 24 hours.

To run a sensitive command yourself, run it, approve it, then run it again with the approval:

```powershell
pnpm harness git.push branch=feature/HAR-4-example commit=<full commit id>
pnpm harness git.push branch=feature/HAR-4-example commit=<full commit id> --approval=<id>
```

## Secrets

Secrets are encrypted in the harness database. The key is in your user profile, outside the project. On Windows it is also locked to your Windows account. No command or page shows a stored value.

Commits, pushes and pull requests that contain a known credential format, or a file such as `.env` or `*.pem`, are refused. This is a safety net, not a full scanner.

## Limits to know about

- Another program running under your own account can change the harness's files and database. The password stops programs from approving things through the harness, not from attacking your account.
- If you forget the password, delete the row in the `owner` table of `.harness/harness.db` while the harness is stopped, then set a new one.
- There is one account, the owner. Roles for more people are not built.
