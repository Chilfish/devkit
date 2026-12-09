# Downstream adaptation: decoupling the CLI runtime

> Status: implemented (2026-12-06; status refreshed 2026-12-09). Steps 1, 2 and 4
> landed in `./cli` and `./env`; step 3 belongs to the consumer. Deferred
> decisions are tracked in §7. Source: an audit of `@chilfish/devkit@0.2.0`
> against a second, non-dev-stack consumer (`messages`, a set of standalone TS
> CLI tools). Facts about the runtime are verified against `src/`; the
> downstream's own wording is paraphrased, not copied.

## 1. Problem

A second consumer wants devkit's CLI **machine contract** (`CommandSpec`,
`--json` envelope, exit codes, `describe`) but has no Postgres, no `/sql` proxy
and no SILO. Today `./cli` cannot be used that way because four couplings are
baked into the runtime. The consumer's audit named them explicitly:

| # | Coupling | Evidence in current code |
|---|---|---|
| 1 | CLI runtime depends on `DevkitConfig` | `buildCli({ config, version, ... })` requires `config`; `attachRunner` calls `loadEnvFile({ config })` and `describeEnvironment(process.env, config)` before every command |
| 2 | `defineDevkit` requires the database section | `database.localUrl`, `database.proxyEndpoint`, `database.migrations` are all `requireString`/`requireLocalUrl`; there is no way to build a config without them |
| 3 | Logger is fixed to `[id] INFO msg`, NDJSON only with `--log-file` | `createLogger` has no plain-text/file-default mode; the consumer's house style is `time [LEVEL] [tag] msg` with a default log file |
| 4 | Harness cost | Adding a capability means design → build → contract tests → publish → downstream upgrade, for what is often a ~60-line need |

The consumer's decision was to build a local `scripts/_lib/` instead and reuse
only `./pipeline`. That is the correct short-term call, but it means the CLI
runtime stays locked to the dev-stack shape. The fix is narrow and additive:
make the runtime *configurable*, not config-*dependent*.

## 2. What must not change

- Existing hosts (`ymmt`, `tweets`) keep their exact `describe --json` output and
  exit codes. Any new field is additive.
- `defineDevkit` keeps rejecting a missing database section, so a dev-stack
  project cannot silently misconfigure itself.
- `./cli` stays a single entry; no new subpath for "the general CLI" versus "the
  devkit CLI". Splitting the entry would double the contract surface.
- No new runtime dependency.

## 3. Design

### 3.1 Configuration becomes optional and structural

Introduce a narrow interface that the runtime actually needs, and let
`DevkitConfig` satisfy it:

```ts
/** What the CLI runtime needs; `DevkitConfig` satisfies this. */
export interface CliHost {
  readonly identity: {
    readonly name: string
    readonly description: string
    readonly helpHint: string
    readonly jsonEnvVar?: string
  }
  /** Optional environment loading; omit to skip `loadEnvFile` entirely. */
  readonly env?: {
    readonly file: string
    readonly localFlag: string
  }
  /** Optional database info for the banner and `meta.mode`. */
  readonly database?: {
    readonly localUrl: string
    readonly proxyEndpoint: string
    readonly migrations: string
  }
  readonly storage?: {
    readonly bucket?: string
    readonly publicBaseEnv?: string
  }
}

export interface BuildCliOptions {
  config: CliHost
  version: string
  groups?: CommandGroup[]
  rootCommands?: CommandSpec[]
  labels?: CliLabels
  /** Defaults to true; set false for hosts with no env layer. */
  loadEnv?: boolean
  /** Defaults to true; set false to drop the banner. */
  banner?: boolean
}
```

Runtime behaviour:

- `loadEnv !== false` **and** `config.env` present → `loadEnvFile`, as today.
  Otherwise skip; `process.env` is used as-is.
- `banner !== false` **and** `config.env` present → print `describeEnvironment`.
  Otherwise skip; the banner would have nothing to say.
- `meta.mode` without `database`/`env` reports `'remote'` and the envelope keeps
  its shape; `describeEnvironment` itself must tolerate a missing `database`.

This keeps `DevkitConfig` assignable to `CliHost` as-is (it is a supertype), so
existing call sites compile unchanged.

### 3.2 A config factory for non-dev-stack hosts

`defineDevkit` stays strict. Add a separate, explicitly narrow factory:

```ts
import { defineCliHost } from '@chilfish/devkit/cli'

const host = defineCliHost({
  identity: { name: 'tools', description: 'Standalone CLI tools', helpHint: 'bun scripts' },
})
```

`defineCliHost` validates only `identity` and freezes the result. It is the "I
want the machine contract, not the dev stack" entry. This is additive and does
not weaken `defineDevkit`.

### 3.3 Logger gains a plain-text mode

```ts
export interface LoggerOptions {
  // ... existing
  /** `compact` (default, today's `[id] INFO msg`) or `plain` (`time [LEVEL] [tag] msg`). */
  format?: 'compact' | 'plain'
  /** Time zone for `plain` timestamps; defaults to the host's local zone. */
  timeZone?: 'local' | 'utc'
  /** Write to a log file by default; `plain` defaults to a derived path. */
  fileDefault?: boolean
}
```

- `compact` is byte-identical to today, so existing hosts do not move.
- `plain` implements the consumer's house style: `2026-12-06 12:34:56 [INFO] [tag] message`,
  stderr by default, optional file append with the same line format.
- Level→colour mapping is a single exported table so both formats and the file
  stay consistent (the consumer's audit called out duplicated colour maps).

The consumer can then map its `Success`/`Step` levels onto `info`/`debug`, or we
add an optional `levels` override. That decision is deferred until they adopt it.

### 3.4 `CommandContext` stays as-is

The consumer's ~60-line reimplementation sketch uses `parseArgs` and does not
need `toArgv`. `toArgv` already exists for the interactive picker (§
`interactive-cli.md`); no change needed here.

## 4. Adoption path for the consumer

Ordered so each step is independently useful and reversible:

| Step | Change | Status | Consumer action |
|---|---|---|---|
| 1 | Publish `defineCliHost`, optional `env`/`database`, `loadEnv`/`banner` switches | done | Try `buildCli({ config: defineCliHost(...) })` for one tool; keep their logger |
| 2 | Publish `Logger` `format: 'plain'` + file default | done | Replace `scripts/_lib/log.ts` with `createLogger({ format: 'plain', ... })`; verify `logs/<tag>/` layout matches |
| 3 | Consumer deletes its local `cli.ts`/`log.ts` | consumer | `git grep "function info(" scripts/*/logger.ts` returns nothing |
| 4 | `describe` option fields (`required`/`variadic`/`negate`/`attributeName`) land | done | Consumer refreshes one snapshot test; enables the picker |

Steps 1 and 2 are the two PRs worth landing in devkit. Step 3 is the consumer's
own cleanup. Step 4 is shared with the interactive work.

## 5. What stays out

- **No `_lib`-style framework in devkit.** The consumer's context modules
  (`util.ts`, `proc.ts`, `http.ts`) carry domain semantics (videoId, JST, retry
  signatures) that must not become a public contract.
- **No `DevkitConfig` loosening.** A strict factory plus a narrow one is clearer
  than one factory with optional sections; downstream tests keep asserting the
  strict path.
- **No commander removal.** `parseArgs` would be a rewrite of the runtime; the
  coupling is in config shape and logger, not in the parser.

## 6. Risks

| Risk | Mitigation |
|---|---|
| Two config types confuse hosts | `CliHost` is documented as "what the runtime needs"; `defineDevkit` returns a supertype, so existing code needs no change |
| Banner suppression hides real mode info | `banner` defaults to true; only a host without `env` gets it suppressed automatically |
| Plain logger drifts from compact | One shared level table and one shared line builder; tests assert both formats from the same inputs |
| Additive fields still break snapshots | Documented in the CHANGELOG as "additive `describe` fields"; downstream refreshes once |

## 7. Deferred decisions

| # | Question | Status |
|---|---|---|
| 1 | Does `describeEnvironment` move into `./cli` so the banner has no `./env` dependency | Resolved: stays in `./env`; `./cli` imports it from there |
| 2 | Should `plain` timestamps be a pluggable formatter instead of a `timeZone` enum | Deferred; enum (`local` / `utc`) until a consumer needs a custom format |
| 3 | Is a level alias map (`Success` → `info`) needed, or is `levels` override enough | Deferred until the consumer adopts the plain logger |
| 4 | Should the consumer's `_lib` be published later as a shared package | Deferred; the machine contract is the reusable part |
