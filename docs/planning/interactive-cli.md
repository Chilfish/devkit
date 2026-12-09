# Interactive CLI: research and design

> Status: implemented (2026-12-06; status refreshed 2026-12-09). S1–S3 landed in
> `./cli`; deferred decisions are tracked in §7. Facts about the runtime are
> verified against `src/cli/`; behaviour claims about other tools are from their
> public documentation.

## 1. Problem

`devkit` hosts grow a command tree (`dev server|db|proxy|storage|status`, plus the
host's own groups). Today the only discovery path is `--help`, and the only way to
run a command is to remember its id and flag names. Once a host has more than a
handful of commands, the cost of "remember-and-type" dominates the cost of the
task itself.

The runtime already owns the two ingredients a picker needs: a structured command
tree (`describeCli`) and a single execution path (`buildCli` + `runCli`). The
interactive layer is a UI over those, not a second framework.

Current behaviour to preserve: bare invocation prints the help to **stderr** and
exits `0` (commander's no-action fallback), `--json` writes exactly one envelope
line to stdout, and logs go to stderr.

## 2. What modern CLIs actually do

| Pattern | Examples | Strength | Weakness |
|---|---|---|---|
| Shell completion | `git`, `gh`, `aws`, `cargo` | Zero friction for experts; stays inside the shell | Needs per-shell install; discovers nothing on its own |
| Fuzzy command palette | `fzf`, `gum filter`, `atuin` | Scales to hundreds of entries; type-to-narrow beats scrolling | Requires a TTY; no place for required arguments |
| Bare-invocation picker | `create-vite`, `create-next-app`, `npm init` | Turns "what can this do" into a first-class answer | Changing the no-arg default is a compat break |
| Auto-prompt | `aws --cli-auto-prompt` | Completes a half-typed command, fills missing required parameters, echoes the final command line | AWS-specific engine; full mode must be opted into |
| Interactive REPL | `az interactive` | Live completion, description pane, usage history | Duplicates the shell; heavy; breaks piping |
| Full-screen TUI | `lazygit`, `btop`, `k9s` | Highest information density | Owns the terminal, no scrollback or pipes; wrong for a command launcher |
| Step wizard | `@clack/prompts`, `@inquirer/prompts` (behind `npm init`) | Good for one multi-parameter task | Bad as a menu; each command needs its own flow unless generated |

The CLI guidelines (`clig.dev`) add the constraints that matter more than the
pattern choice:

- Interactive only when `stdin`/`stdout` is a TTY; skip prompting in scripts.
- Provide an explicit `--no-input` escape hatch and never *require* a prompt.
- Let the user leave at any point, and keep Ctrl-C working.
- Echo the command that will run before running it, so the picker teaches the
  syntax instead of hiding it.
- Keep `--json`, redirected output and pipes completely unaffected.

## 3. Design

### 3.1 Shape

Three steps, each optional to short-circuit:

```
$ ymmt                              # TTY, identity.interactive = true
? Select a command  dev / ▸ db      # fuzzy filter, ↑/↓, Enter
? database URL      (default: config.database.localUrl)
? dry run?          ▸ no

  → ymmt dev db
Run it? (Y/n)
```

1. **Command palette.** Flat list of every leaf command, rendered as
   `group / command — description`. Typing filters with a subsequence match over
   the id, the description and the group name.
2. **Form.** For each declared argument and option the picker asks only what is
   needed: required options without a default, free-form arguments, and booleans
   as `yes/no`. Optional options with a default stay untouched unless the user
   opts into "edit options".
3. **Review.** The composed argv is printed in full before execution. This is the
   learnability hook: the next run can be typed directly.

### 3.2 Entry points

- `mycli interactive` (also `-i`): always available, explicit.
- Bare invocation: launches the picker only when `identity.interactive` is true,
  both streams are TTYs, `--json` is off and the host is not in `--no-input`.
  Otherwise it falls back to today's behaviour (concise help, exit 0).
- Opt-in first. `identity.interactive` defaults to `false`; flipping the default
  later is a separate, documented decision.

### 3.3 Execution

The picker must not spawn a child process: a child would not share the host's
`process.env` mutations, and would duplicate startup cost. Instead it composes
argv and re-enters the runtime:

```ts
const program = buildCli({ config, version, groups, rootCommands })
await runCli(program, composedArgv)
```

`buildCli` is pure object construction, so the interactive runner builds a
**fresh** `Command` per submission rather than reusing the parsed one. This avoids
depending on commander's undocumented ability to parse the same instance twice,
and keeps `--json`, exit codes, the envelope and the banner on the normal path.
The `interactive` command itself is a normal `CommandSpec`, so it inherits
`--json`/`--quiet`/`--dry-run` and shows up in `describe`.

### 3.4 Data source

`describeCli` is already the contract shared by `describe`, doc generation and
now the picker. It needs four additive fields per option so the form can render
without reading `CommandSpec`:

| Field | Source | Purpose |
|---|---|---|
| `required` | `Option#required` | Ask only for values the command needs |
| `variadic` | `Option#variadic` | Repeat-until-empty input |
| `negate` | `Option#negate` | Render `--no-x` as a boolean, not a value |
| `attributeName` | `Option#attributeName()` | Build `--flag` without re-parsing `flags` |

Arguments already carry `required`. Groups already carry their description.
Consumers that read a subset of the JSON are unaffected; snapshot-style tests in
downstream hosts must be refreshed once.

### 3.5 Module layout

| File | Responsibility |
|---|---|
| `src/cli/prompt.ts` | Raw-key reader: arrows, Enter, Esc, Ctrl-C, backspace, printable input; `render`/`clear`; an injectable IO seam for tests |
| `src/cli/interactive.ts` | Command tree, fuzzy filter, form generation from `DescribeCommand`, argv composition, review text |
| `src/cli/completion.ts` | `completion bash|zsh|fish` scripts generated from the same tree |

No new runtime dependency. The prompt packages are not a good fit here:

- `@clack/prompts` is ESM-only (`exports.default` → `dist/index.mjs`), which would
  break the `./cli` CJS build that `package.json#exports` promises.
- `@inquirer/prompts` pulls a package per prompt type and would add more runtime
  weight than the ~200 lines this needs.

`node:readline`'s `emitKeypressEvents` plus `setRawMode` covers every key the
picker needs on Windows and POSIX terminals, and the reader stays testable by
feeding key sequences through the IO seam.

### 3.6 Interaction rules

- `NO_COLOR` / non-TTY render without ANSI; the picker works plain.
- `Esc` goes back one step; on the first step it exits `0` without running.
- `Ctrl-C` exits `130`-style through the existing signal handling, never leaves
  the terminal in raw mode.
- Filtering has no minimum length; an empty query lists everything.
- With a single selectable command, skip step 1.
- With no declared options or arguments, skip step 2.

## 4. Non-goals

- **No REPL.** A persistent prompt loop duplicates the shell and breaks pipes;
  `az interactive` shows the cost.
- **No full-screen TUI.** Scrollback, `| jq` and terminal logging matter more
  than density.
- **No new command registration path.** The picker reads `describeCli`; a command
  that works from the CLI works in the picker, and vice versa.
- **No prompting outside a TTY.** Scripts, CI and `--json` consumers never see it.
- **No business semantics in devkit.** The picker knows commands, flags and
  arguments, nothing about what they do.

## 5. Staging

| Stage | Scope | Status | Acceptance |
|---|---|---|---|
| S1 | `interactive` command: fuzzy palette, runs a command with no arguments; review + confirm | done | `bun examples/cli.ts interactive` selects `dev status` and runs it; Ctrl-C leaves the terminal usable; non-TTY prints help and exits 0 |
| S2 | Form generation for required options/arguments; `identity.interactive` bare-invocation entry | done | `dev db --url` is collected and the composed argv is printed before execution; `describe` carries the new option fields |
| S3 | `completion bash|zsh|fish` from the same tree | done | Sourced script completes groups, commands and long options |

## 6. Risks

| Risk | Mitigation |
|---|---|
| Raw-mode leaks the terminal on crash | `try/finally` restores `setRawMode(false)`; Ctrl-C handled explicitly |
| Windows key handling differs | The e2e layer drives a real `bun` process; unit tests inject keys |
| A picker hides syntax instead of teaching it | Always print the composed argv; review step is not skippable by default |
| Tree and picker drift | The picker has no registration API; it can only display what `describeCli` returns |
| Scope creep into a framework | The design is a UI over the existing runtime; see `devkit-design.md` §3 |

## 7. Deferred decisions

| # | Question | Status |
|---|---|---|
| 1 | Review step: Enter runs or confirm first | Implemented as a `Run it? (Y/n)` confirm; revisit only if a host needs Enter-to-run |
| 2 | Should `identity.interactive` default to `true` in the next major version | Deferred; opt-in today |
| 3 | "Repeat last command" from a small local history | Deferred until a real request |
| 4 | Does `completion` belong in the package or the host entry script | Resolved: in the package, generated from the same tree as `describe` |
| 5 | "Edit optional parameters" branch (small form extension) | Not implemented; the form asks required arguments and required options only |
