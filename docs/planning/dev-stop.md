# `dev stop`: owned background services

> Status: implemented (2026-12-09). Follow-up from
> [oss-review-2026-11-20](./oss-review-2026-11-20.md) R-06. Supersedes the
> "no `dev stop`" decision in that review and in `docs/reference/commands.md`.

## 1. Problem

`dev server` leaves Postgres, the `/sql` proxy and SILO running after the
foreground command exits. `dev status` reports them, but the only way to stop a
service is `pg_ctl`, `taskkill` or Task Manager. That is error-prone and it is the
one lifecycle gap named by the review.

The risk is ownership: devkit starts the system Postgres, which may back unrelated
projects. A stop command that kills whatever answers a port would break those
projects.

## 2. Contract

`dev stop` stops **only background services devkit spawned in an earlier run**:

| Service | Stoppable | How ownership is proven |
|---|---|---|
| `/sql` proxy | yes | pid file written at spawn time, process alive, `/health` reports the same pid |
| SILO | yes | pid file written at spawn time, process alive, health endpoint up |
| Postgres | **never** | devkit does not own the data directory; `--force` does not change this |

Rules:

1. A pid file is written when and only when devkit starts the service. Migrated or
   manually started services are not adopted.
2. The default stop requires both a live pid and a matching health response. A
   mismatch is reported as `not-owned`; the command does not guess.
3. `--force` relaxes the health check, never the target: it kills the recorded pid
   (or, for the proxy only, the pid in the proxy's own `/health` response when the
   pid file is missing). It never kills a pid discovered from a port scan.
4. A pid file whose process is gone is removed and reported as `stale`.
5. `--dry-run` reports what would stop and changes nothing.
6. Stopping is idempotent: nothing running is success with an empty `stopped`
   list.

## 3. Pid files

Location: `config.paths.logs` (default `logs`), next to the service logs.

| File | Content |
|---|---|
| `dev-proxy.pid` | JSON `{ "service": "proxy", "pid": 1234, "startedAt": "<ISO>", "command": "<executable>" }` |
| `silo.pid` | JSON `{ "service": "storage", "pid": 1234, "startedAt": "<ISO>", "command": "<executable>" }` |

JSON instead of a bare number so a stale file can still describe which service
and start time it belonged to. Writes are atomic (temp file + rename); a corrupt
file is ignored and treated as missing.

## 4. Termination

1. Read the pid record and check the process is alive (`process.kill(pid, 0)`).
2. Run the ownership check for the service (§2).
3. Send `SIGTERM`; poll for up to 5 seconds.
4. Still alive: send `SIGKILL` (on Windows `SIGTERM` already terminates the
   process, so this path is POSIX-only).
5. Remove the pid file and report `stopped`.

`ESRCH` (process already gone) is treated as stopped, not as an error.

## 5. Command

```
mycli dev stop            # proxy + SILO, ownership-checked
mycli dev stop --force    # also proceed when the health check does not confirm ownership
mycli dev stop --dry-run  # report targets only
```

Envelope `data`:

```ts
{
  mode: 'local' | 'remote',
  stopped: ['proxy', 'storage'],
  results: [
    { service: 'proxy', status: 'stopped', pid: 1234 },
    { service: 'storage', status: 'not-running' },
  ],
}
```

Statuses: `stopped`, `not-running`, `stale`, `not-owned`, `would-stop`.

Exit codes:

- `0`: every service is stopped or was not running; `stale` files are cleaned.
- `1`: at least one service is running under a non-matching pid/health pair and
  `--force` was not passed. Other owned services are still stopped first.
- `3`: configuration error (missing config), as usual.

## 6. `dev status` addition

`dev status` gains `pid` and `owned` per service so a user can see what `stop`
would affect before running it:

- `proxy.pid`: pid reported by `/health`; `proxy.owned`: pid file matches it.
- `storage.pid`: pid from `silo.pid`; `storage.owned`: that process is alive.
- `database.owned`: always `false`, with the existing explanation.

## 7. Non-goals

- No Postgres stop, under any flag: shared instances are out of scope.
- No dev-server stop: those are foreground children of `dev server`.
- No port scanning to discover services.
- No daemon supervisor, restart policy or process table.

## 8. Files

| File | Change |
|---|---|
| `src/local/services.ts` | Pid record read/write, liveness, ownership check, termination |
| `src/local/util.ts` | `spawnDetached` returns the child pid |
| `src/local/proxy.ts` | Write the pid file after spawn; export the health probe |
| `src/storage/index.ts` | Write the pid file after spawn; export the health probe |
| `src/commands/index.ts` | `dev stop` spec; `dev status` adds `pid` / `owned` |
| `tests/local/service-pids.test.ts` | pid round-trip, stale cleanup, ownership refusal, real child termination |
| `tests/commands/stop.test.ts` | command contract: dry-run, not-owned exit code, never touches Postgres |

## 9. Acceptance

- After `dev server` starts the stack, `dev stop` leaves the proxy and SILO down
  and Postgres untouched; a second `dev stop` exits 0 and reports `not-running`.
- A pid file pointing at a live but unrelated process (health mismatch) is refused
  without `--force`, and `--force` kills exactly the recorded pid.
- A stale pid file is removed and does not fail the command.
- `dev status --json` exposes `owned` for proxy and storage before and after stop.
