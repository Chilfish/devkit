# Planning

This directory holds design and decision records: the problem, the contract and
the staged plan. A document stays here while it remains the reference for the
code, even after implementation. Move a document to `../archive/` only when it is
superseded, and update `../README.md` when the directory changes.

| Document | Status | Description |
|---|---|---|
| [current-state.md](./current-state.md) | Final (2026-11-19) | Audit of duplicated infrastructure in the two downstream projects |
| [devkit-design.md](./devkit-design.md) | Current contract (2026-12-09) | Package shape, public API, migration stages and acceptance criteria |
| [oss-review-2026-11-20.md](./oss-review-2026-11-20.md) | Implemented (2026-11-20); `dev doctor` backlog | Independent review, findings and the execution backlog |
| [concurrency-framework.md](./concurrency-framework.md) | Implemented (2026-11-23) | `./pipeline`: bounded concurrency, stage state machine, resume |
| [interactive-cli.md](./interactive-cli.md) | Implemented (2026-12-06) | Interactive command picker: palette, generated form, review-then-run (S1–S2); shell completion (S3) |
| [downstream-cli-adapter.md](./downstream-cli-adapter.md) | Implemented (2026-12-06) | Decouple the CLI runtime from `DevkitConfig`; plain-text logger for non-dev-stack hosts |
| [dev-stop.md](./dev-stop.md) | Implemented (2026-12-09) | `dev stop`: pid-file ownership, termination rules and `dev status` additions |

## Conventions

- Every document starts with a status line: `draft`, `implementing`, `implemented`
  or `final`, plus the date. Refresh the status when the code moves.
- A document must not present unfinished work as current state; move open items
  into a "Deferred decisions" or "Deferred work" section with a trigger.
- When the document and code disagree, the code wins and the document is fixed in
  place.
- New planning documents must be registered in the [index](../README.md);
  `bun run check:docs` enforces this.
- Paths, commands and field names in a plan must exist in the repository or a
  downstream project; no invented APIs.
