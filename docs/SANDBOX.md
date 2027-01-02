# Sandbox: run code safely

Tests and other scripts of a project run only in a Docker container. There is no way to run them directly on your computer through the harness, because a test can do anything that its author, or an agent, wrote into it.

## Set it up once

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it. It must use Linux containers, which is the default.
2. Prepare the sandbox. This downloads about 120 MB and takes about 500 MB on disk:

   ```powershell
   pnpm harness sandbox.setup
   ```

3. Check it:

   ```powershell
   pnpm harness sandbox.status
   ```

## Run tests

```powershell
pnpm harness qa.run                                     # the script "test", on the project folder as it is now
pnpm harness qa.run script=build                        # another script of package.json
pnpm harness qa.run branch=feature/HAR-4-example        # a branch that the harness made
```

The result says `passed`, `failed`, `timed-out` or `stopped`, with the exit code and the end of the output. On the command line, `qa.run` succeeds only if the script passed. It is measured by the harness and recorded, so it is evidence and not a claim. If Docker is not running, analysis and reviews by agents still work.

The sandbox runs scripts of Node.js projects that use pnpm or npm with a lock file. Other languages are not supported yet, and neither are projects with a `.pnpmfile.cjs`. Files in submodules and in Git LFS are not copied; if a run fails, its reason names them. Text files have the line endings that Git stores, which is normally LF.

## What is enforced

| Rule | How |
|---|---|
| Your files cannot be reached | No folder of this computer is shared. The container gets a copy, and changes to it are thrown away |
| No secrets | `.git`, ignored files, `.env`, key files and `.npmrc` are not copied. The environment of this computer is not passed on |
| No network | Scripts run without any network, so also without access to this computer |
| Packages come only from the registry | They are installed in a separate step that gets only the package lists, and package archives that they name. It can reach `registry.npmjs.org` and nothing else. Install scripts do not run |
| Few rights | An ordinary user without special rights, and no access to Docker |
| Nothing runs forever | Limits for time, memory, processors, processes and disk space |
| Nothing stays behind | Containers are removed after each run. What a crash leaves is removed by the next run. Only things with the label of this harness are ever removed |

A container shares the Linux kernel of Docker with other containers. It is a strong barrier, but not as strong as a separate computer. Keep Docker Desktop up to date.

## Settings

In `harness.config.json`, for each container:

| Setting | Default |
|---|---|
| `sandbox.seconds` | 900 |
| `sandbox.memoryMb` | 4,096 |
| `sandbox.cpus` | 4 |
| `sandbox.diskMb` | 2,048 |
| `sandbox.maxParallel` | 2 |
| `sandbox.registry` | `registry.npmjs.org` |

If Docker has fewer processors than `sandbox.cpus`, all of them are used. The time limit counts only the script, not installing or linking packages.

Disk space is measured every two seconds, so a script can briefly use more than the limit. No single file can be larger than it. Files that were deleted but are still open are not measured.

`sandbox.registry` can name a mirror of the npm registry. It must be reachable without a password.

## Disk space

Installed packages are kept as a Docker image, so that the next run starts quickly. Runs with the same package lists share one image, and only the newest three are kept. `pnpm harness sandbox.status` lists them. To remove one, use `docker image rm` with its name. The harness makes it again when needed.
