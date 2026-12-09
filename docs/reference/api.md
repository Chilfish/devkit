# Public API

Nine typed entries plus one executable entry. `package.json#exports` and `tests/exports.test.ts` lock this matrix.

## Entries

| Entry | Exports | Platform |
|---|---|---|
| `@chilfish/devkit` | `defineDevkit`, `DevkitConfig`, `DevkitConfigError`, pure helpers | neutral |
| `@chilfish/devkit/shared` | `isLocalUrl`, `isLocalMode`, `parseEnvContent`, `upsertEnvValues`, `localPublicBase`, `localEndpoint`, `localBucket`, `parseDatabaseInfo` | neutral |
| `@chilfish/devkit/cli` | `CommandSpec`, `CommandGroup`, `CommandContext`, `buildCli`, `runCli`, `describeCli`, `createLogger`, `requireEnv`, `requireEnvVar`, `defineCliHost`, `CliHost`, `CliHostInput`, `CliHostError`, `completionScript`, `suggestCommands`, `runInteractive`, palette/compose helpers, prompt primitives, envelope and exit helpers (full list in `src/cli/index.ts`) | node |
| `@chilfish/devkit/env` | `loadEnvFile`, `describeEnvironment`, `readEnvFile`, `EnvHost` | node |
| `@chilfish/devkit/local` | `ensureDevServices` (with `databaseUrl` / `endpoint` overrides), `findProxyEntry`, `readProxyHealth`, Postgres / database / migration / env-file / proxy helpers, pid-file and `stopBackgroundService` helpers | node |
| `@chilfish/devkit/proxy` | `createProxyHandler`, `startProxy`, `parseBatchOptions`, `batchBeginStatement` (plus `ProxyPool` for tests) | Bun |
| `@chilfish/devkit/storage` | `ensureSiloRunning`, `ensureLocalBucket`, `resolveSiloBinary`, `readLocalCredentials`, `isSiloHealthy` | node |
| `@chilfish/devkit/commands` | `createDevCommands`, `resolveCommand`, `resolvePackageBin`, `resolveServerSpawn`, `findProjectRoot` | node |
| `@chilfish/devkit/pipeline` | `runPipeline`, `createFilePipelineStore`, `createMemoryPipelineStore`, `WorkerPool`, state helpers, error classes | node |
| `@chilfish/devkit/bin/proxy` | Executable background proxy entry | Bun |

## Root

```ts
import { defineDevkit } from '@chilfish/devkit'

const config = defineDevkit({ /* see config reference */ })
```

The root entry does not read files, touch `process.env` or print. It is safe for Workers and browsers.

## Shared

`shared` is pure: no `node:*` or `bun:*` imports, no side effects.

```ts
import { isLocalMode, isLocalUrl } from '@chilfish/devkit/shared'
```

## CLI

```ts
import { buildCli, runCli, requireEnv } from '@chilfish/devkit/cli'
```

`buildCli({ config, version, groups, rootCommands, labels, loadEnv, banner })` returns a commander `Command`; `runCli(program, argv)` runs it and normalizes help/version/argument errors. Pass `labels.exitCodes` / `labels.globalOptions` to keep an existing `describe` contract in the host's language.

`config` is a `CliHost`: only `identity` is required, and `DevkitConfig` satisfies it structurally. `defineCliHost({ identity, env?, database?, storage? })` builds one for a host without the dev stack; it validates `identity` and the optional sections, and freezes the result (throwing `CliHostError` with a `field`).

`loadEnv` (default `true`) and `banner` (default: same as `loadEnv`) only apply when the host declares `env`. Without it, no env file is read and `meta.mode` is `remote`.

Always registered commands: `describe`, `interactive`, `completion <shell>`. `runCli` rewrites an empty argv to `interactive` only when `identity.interactive` is true, both streams are TTYs and `--no-input` is absent; otherwise a bare invocation prints help to stderr and exits 0 as before.

`requireEnv(name, message?)` throws a plain `Error` (runtime exit code 1). Use `requireEnvVar` when a missing variable is a configuration error (exit code 3).

Interactive and completion helpers are exported for hosts that want to embed them: `runInteractive(deps, io?)` (io is optional; without it a real raw-mode reader is created), `paletteEntries`, `paletteLabel`, `optionToken`, `requiredInputs`, `composeArgv`, `formatCommandLine`, `completionScript(shell, description)`, `suggestCommands(input, description)`. The prompt primitives `select` / `text` / `confirm` / `withPrompt` / `canPrompt` / `PromptCancel` and the `Key` / `KeyReader` / `Terminal` types are exported too, so a host can build its own flow.

`createLogger` takes `format: 'compact' | 'plain'` (default `compact`, unchanged), plus `timeZone`, `color` and `fileDir` for the `plain` daily file. `plain` defaults `fileDir` to `logs`; pass `fileDir: false` to disable the file.

## Env

```ts
import { loadEnvFile, describeEnvironment } from '@chilfish/devkit/env'
```

`loadEnvFile({ config, cwd?, log? })` fills `process.env` from `env.file` and then from the mode file (`<file>.dev` when the local flag is on, `<file>.prod` when it is off). A missing mode file is skipped, later files override earlier ones, and variables already in the process environment always win.

`config` may be a full `DevkitConfig` or an `EnvHost`: `env` is required, `database` and `storage` are optional. Without `database`, no local database/proxy defaults are applied; without `storage`, no public base is derived. `describeEnvironment` reports the mode alone in that case.

## Local

```ts
import { ensureDevServices } from '@chilfish/devkit/local'
const { databaseUrl, endpoint } = await ensureDevServices({
  config,
  databaseUrl: 'postgres://postgres@localhost:5433/bench',
  endpoint: 'http://127.0.0.1:4446/sql',
})
```

`ensureDevProxy` and `ensureSiloRunning` write pid files under `paths.logs` after spawning (`dev-proxy.pid`, `silo.pid`). `readServicePid` / `writeServicePid` / `clearServicePid` / `isProcessAlive` manage those records, and `stopBackgroundService` implements the ownership-checked stop used by `dev stop`; hosts that embed the stack can reuse it directly.

## Proxy

```ts
import { createProxyHandler, startProxy } from '@chilfish/devkit/proxy'
```

`createProxyHandler({ databaseUrl, pool? })` returns a request handler plus `close()`. `pool` is a test seam; by default a `pg.Pool` is created lazily. `startProxy({ databaseUrl, port })` wraps it with `Bun.serve` and returns `{ url, port, close }`. Batches run in one transaction; PostgreSQL error fields are forwarded on HTTP 400.

## Storage

```ts
import { ensureSiloRunning, ensureLocalBucket } from '@chilfish/devkit/storage'
```

## Commands

```ts
import { createDevCommands } from '@chilfish/devkit/commands'
const devGroup = createDevCommands(config)
```

## Pipeline

```ts
import { runPipeline, createFilePipelineStore } from '@chilfish/devkit/pipeline'

const result = await runPipeline({
  runId: 'ingest-2026-11-23',
  store: createFilePipelineStore({ dir: 'temp/pipeline' }),
  resume: true,
  stages: [
    { name: 'fetch', concurrency: 8, items: ids, run: id => fetchOne(id) },
    { name: 'parse', worker: { entry: parseWorkerPath }, items: rows },
  ],
})
```

Bounded concurrency, a strict stage/item state machine, atomic JSON snapshots and
resume. Worker stages run on `node:worker_threads`; the entry must be an absolute
path or `file:` URL. Full options, state matrix and error codes:
[guide/pipeline.md](../guide/pipeline.md).

## Contract rules

- Named exports only; no default export.
- Adding or removing an entry is a public contract change: update `tests/exports.test.ts`, this document and the CHANGELOG.
- `pg` and `drizzle-orm` are only loaded when local database work runs.
