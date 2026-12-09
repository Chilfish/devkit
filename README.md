# devkit

Shared local development infrastructure for my projects: CLI runtime, layered environment loading, local Postgres orchestration, a Neon-compatible `/sql` proxy and SILO object storage.

One source, many consumers. Project differences are injected through a single `defineDevkit` config; nothing project-specific lives in the package.

## Features

- **Single implementation** — CLI runtime, env layering, local services and storage are consumed as a dependency instead of being copied.
- **Environment files, not suffixed keys** — `.env` plus `.env.dev` / `.env.prod` selected by the local flag; the same key holds a different value per environment.
- **Configuration only** — names, file paths, database URLs, buckets and dev servers come from `defineDevkit`.
- **Machine contract** — `--json` emits a one-line envelope, exit codes are fixed, logs go to stderr, and `describe` prints the whole command tree.
- **Pick, don't remember** — `interactive` filters the command tree, asks only the missing parameters and prints the full command line before running it; `completion` emits bash/zsh/fish scripts from the same tree.
- **Host-agnostic runtime** — the CLI depends on a narrow `CliHost`, so a project without a database or env layer reuses the envelope, exit codes and `describe` through `defineCliHost`.
- **Local stack** — one command starts Postgres, creates the database, applies migrations, starts the `/sql` proxy and SILO, then reuses them on the next run. `dev status` reports the current state without changing anything.
- **Concurrent batch work** — a stage runner with bounded concurrency, worker threads for CPU-bound items, a strict state machine and resumable snapshots.
- **Runtime boundaries** — only `.` and `./shared` are platform-neutral; Node and Bun capabilities live in subpath entries.
- **No silent divergence** — the entry matrix and package contract are locked by tests.

## Requirements

| Tool | Version |
|---|---|
| Bun | 1.4.4+ (required by `./proxy` and `./bin/proxy`) |
| Node.js | 22.22+ |

## Install

```bash
bun add -d @chilfish/devkit
```

`pg` and `drizzle-orm` are optional peers; install them only if you use the local database stack.

## Configure

Copy the committed template and adjust it for your machine:

```bash
cp .env.example .env
```

```ts
// dev.config.ts
import { defineDevkit } from '@chilfish/devkit'

export const devkit = defineDevkit({
  identity: {
    name: 'ymmt',
    description: 'Data pipeline',
    helpHint: 'bun run ymmt',
    jsonEnvVar: 'YMMT_JSON',
  },
  env: { file: '.env' },
  database: {
    localUrl: 'postgres://postgres@localhost:5432/ymmt_dev',
    proxyEndpoint: 'http://127.0.0.1:4444/sql',
    migrations: 'drizzle',
  },
  storage: {
    bucket: 'yumemita-data',
    dataDir: 'temp/silo-data',
    publicBaseEnv: 'PUBLIC_R2_BASE',
  },
  paths: { logs: 'temp' },
  dev: {
    servers: [{ name: 'astro', runtime: 'node', command: 'astro', args: ['dev'] }],
  },
})
```

## Wire up the CLI

```ts
import { defineDevkit } from '@chilfish/devkit'
import { buildCli, runCli } from '@chilfish/devkit/cli'
import { createDevCommands } from '@chilfish/devkit/commands'

const groups = [createDevCommands(devkit)]

await runCli(buildCli({ config: devkit, version, groups }), process.argv.slice(2))
```

## Commands

| Command | Purpose |
|---|---|
| `dev server` | Bring up the local stack, then run every configured server |
| `dev db` | Start Postgres, create the database, run migrations, sync the env file |
| `dev proxy` | Run the Neon-compatible proxy in the foreground |
| `dev storage` | Start SILO and prepare the bucket |
| `dev status` | Report Postgres, proxy and SILO state without changing anything |
| `dev stop` | Stop the proxy and SILO devkit started; Postgres is never stopped |
| `describe` | Print the command tree as JSON (`--json` wraps it in the envelope) |
| `interactive` | Pick a command, fill in its parameters, review the command line, then run it (TTY only) |
| `completion <shell>` | Print a bash / zsh / fish completion script |

Every command accepts `--json`, `--quiet`, `--dry-run`, `--log-level`, `--log-file` and `--no-input`.

## Repository scripts

| Command | Purpose |
|---|---|
| `bun run dev` | tsdown watch build |
| `bun run build` | Build all entries (ESM + CJS + types) |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run lint` / `lint:check` | ESLint with fixes / check only |
| `bun run test` / `test:coverage` | Unit, contract and integration tests |
| `bun run check` | Full gate: types, lint, coverage, build, package verification |
| `bun run check:docs` | Documentation links and index check |
| `bun run verify:package` | Validate the published tarball |
| `bun run release` | Bump version, commit, tag and push |

## Documentation

- [docs/README.md](./docs/README.md) — documentation index
- [Getting started](./docs/guide/getting-started.md) — install, configure, wire up
- [Local development](./docs/guide/local-dev.md) — Postgres, proxy, SILO
- [CLI contract](./docs/guide/cli.md) — `CommandSpec`, `--json`, exit codes
- [Pipeline](./docs/guide/pipeline.md) — bounded concurrency, stages, resume
- [Architecture](./docs/engineering/architecture.md) — layers and entry matrix

## License

[MIT](./LICENSE.md)
