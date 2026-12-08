# CLI contract

## Command specs

```ts
import { Option } from 'commander'
import type { CommandGroup, CommandSpec } from '@chilfish/devkit/cli'

const spec: CommandSpec = {
  id: 'data.refresh',
  description: 'refresh the dataset',
  details: 'Longer text shown in --help.',
  examples: ['bun run ymmt data refresh --full'],
  options: [new Option('--full', 'ignore the cache')],
  arguments: [{ name: 'dataset', description: 'dataset id' }],
  async run(ctx) {
    const dataset = ctx.args[0]
    return { data: { dataset }, summary: 'done' }
  },
}
```

`CommandContext` provides:

| Member | Purpose |
|---|---|
| `options` | Parsed command options (globals removed) |
| `args` | Positional arguments |
| `log` | Logger prefixed with the command id; all human output goes to stderr |
| `dryRun` / `json` | Global flags |
| `noInput` | `--no-input`: the command must not prompt |
| `requireString` / `integer` / `flag` | Typed option access with validation |
| `toArgv` | Rebuild CLI arguments, e.g. while migrating old `main(argv)` bodies |

## Global options

`--json`, `--quiet`, `--dry-run`, `--log-level <level>`, `--log-file <path>`, `--no-input`, `-h, --help`, `-V, --version`.

`identity.jsonEnvVar` adds an implicit JSON switch (for example `YMMT_JSON=1`).

`--no-input` is the escape hatch for scripts and CI: the picker refuses to start and a command that would prompt must check `ctx.noInput` instead. It works at any level (`dev --no-input db`, `--no-input dev db`).

## Interactive mode

`buildCli` always registers an `interactive` command; `identity.interactive` also makes a bare invocation open it. The picker is a UI over the described tree, not a second runtime:

1. **Palette** — every leaf command as `group / command`, filtered by a case-insensitive subsequence over the id and the description.
2. **Form** — only required arguments and required options without a default are asked; options with `choices` become a list.
3. **Review** — the composed command line is printed before it runs, so the next invocation can be typed directly.

Execution re-enters `buildCli` + `runCli`, so `--json`, exit codes, the envelope and the banner stay on the normal path. The picker never spawns a child process.

It only runs when `stdin` and `stdout` are TTYs. Otherwise `interactive` fails with exit code 2 and a hint; it also rejects `--json` and `--no-input`. Esc cancels without running anything, and the terminal is restored on cancel, error and Ctrl-C.

The same tree powers shell completion and unknown-command suggestions:

```bash
bun run ymmt completion bash > ~/.local/share/bash-completion/completions/ymmt
bun run ymmt completion zsh  > "${fpath[1]}/_ymmt"
bun run ymmt completion fish > ~/.config/fish/completions/ymmt.fish
```

## Keeping an existing describe contract

`buildCli` and `describeCli` accept `labels`:

```ts
buildCli({
  config,
  version,
  groups,
  labels: {
    exitCodes: [{ code: 0, meaning: '成功 / 已收敛' }],
    globalOptions: [{ flags: '--json', description: '输出单行 JSON 信封到 stdout' }],
  },
})
```

Command-level text is overridden through `createDevCommands(config, { strings })`; see [commands](../reference/commands.md).

## Runtime failures vs. config errors

- `requireEnvVar(name)` throws `ConfigError` (exit 3) with a copy-pasteable hint.
- `requireEnv(name, message?)` throws a plain `Error` (exit 1) for hosts that treat a missing variable as a runtime failure.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success / already converged |
| 1 | Runtime failure, including partial batch failure |
| 2 | Usage error: unknown flag, missing required value, invalid value |
| 3 | Missing configuration: env var, credentials or config file |

Throw `UsageError` / `ConfigError` / `CliError` and the runtime maps them to the right code. Commands never call `process.exit` directly.

## JSON envelope

Every `--json` run writes exactly one line to stdout:

```json
{"ok":true,"command":"dev.db","data":{},"error":null,"meta":{"mode":"local","durationMs":12,"dryRun":false,"version":"0.1.0"}}
```

- `error` is `{ code, message, hint?, context? }`.
- `meta.mode` is `local` or `remote`.
- While a command runs in JSON mode, `console.log` is redirected to stderr so `| jq` always parses.

## Logs

- stdout: command data and the JSON envelope only.
- stderr: banners, progress, warnings, errors and help text.
- `--log-file` appends NDJSON lines with time, level, name and message.
- `--log-level debug` adds stack traces.

`createLogger` has two formats:

| Format | Console line | File |
|---|---|---|
| `compact` (default) | `[dev.db] INFO message` | NDJSON, only with an explicit `file` |
| `plain` | `2026-12-06 12:34:56 [INFO] [dev.db] message` | `logs/<name>/<date>.log` by default (opt out with `fileDir: false`), same line format |

`plain` also takes `timeZone: 'local' | 'utc'` and `color`. Level-to-colour mapping lives in one table, so the console and the file never drift. A child logger (`db` → `db/ingest`) writes to one directory segment (`logs/db-ingest/`).

## describe

```bash
bun run ymmt describe
```

Prints the configured name, version, exit codes, global options and the full command tree as pretty JSON. `describe` is a normal command: `describe --json` returns the same tree in `data` inside the one-line envelope, with `meta` and exit codes like every other command.

The tree includes the runtime's own commands (`describe`, `completion`, `interactive`) and the `--no-input` global option, because they come from the same spec list that registers them — an agent bootstrapping from `describe` sees exactly what exists.

Each described option carries four fields beyond `flags` / `description`, so a consumer can build a form without parsing flag strings:

| Field | Meaning |
|---|---|
| `required` | The option takes a value |
| `variadic` | `<v...>`: repeated values |
| `negate` | `--no-x`: a switch that clears a default-true value |
| `attributeName` | Commander's key (`--log-level` → `logLevel`) |

These are additive: consumers reading a subset are unaffected, but a full snapshot must be refreshed once.

## Host without the dev stack

The runtime only needs `identity`. Pass `defineCliHost` instead of `defineDevkit` when a project wants the machine contract but has no Postgres, `/sql` proxy or SILO:

```ts
import { buildCli, defineCliHost, runCli } from '@chilfish/devkit/cli'

const host = defineCliHost({ identity: { name: 'tools', description: 'Standalone CLI tools' } })
await runCli(buildCli({ config: host, version: '1.0.0', groups, rootCommands }), process.argv.slice(2))
```

`DevkitConfig` satisfies the same `CliHost` interface, so dev-stack hosts need no change. `CliHost` has an optional `env` section: without it `buildCli` skips `loadEnvFile` and the banner, and `meta.mode` reports `remote`. `buildCli({ loadEnv: false })` or `{ banner: false }` disables either one independently.

## Error shape

Errors carry a stable `code`, a `message`, an optional copy-pasteable `hint` and machine-readable `context`. The environment banner is printed before the command runs, so failures already show the target database and storage.
