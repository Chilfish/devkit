# Local development

The local stack is split into independent background services:

| Service | Entry | Lifecycle |
|---|---|---|
| Postgres | `ensurePostgresRunning` | Background; survives the dev server |
| `/sql` proxy | `ensureDevProxy` + `./bin/proxy` | Background; reused after a health check |
| SILO | `ensureSiloRunning` | Background; optional |

`ensureDevServices` runs the whole chain: Postgres → database → migrations → env file → proxy → SILO.

## Why the proxy exists

workerd (astro dev / preview) cannot open TCP connections, and `@neondatabase/serverless` only speaks Neon's HTTP `/sql` protocol. The proxy translates:

- `POST /sql` with `{ query, params }` or `{ queries: [...] }`
- `GET /health` with pid, host, database and counters

Batch requests run on one pooled connection inside `BEGIN` / `COMMIT`, honoring `Neon-Batch-Isolation-Level`, `Neon-Batch-Read-Only` and `Neon-Batch-Deferrable`, so the driver's `transaction()` stays atomic. A failing statement rolls the whole batch back.

PostgreSQL error fields (`code`, `severity`, `detail`, `hint`, `constraint`, ...) are returned in the HTTP 400 body, so callers can keep branching on SQLSTATE (for example `23505`).

Only local database URLs are accepted, so a remote database is never exposed on localhost.

The background entry is resolved by absolute path inside the package, never from `cwd` or the host project's scripts.

## Status and stop

`dev status` reports Postgres reachability, proxy health and SILO health without starting anything. Each service also carries `owned`: `true` only when devkit wrote the pid file for the running process, which is exactly what `dev stop` would stop.

`dev stop` stops the background proxy and SILO that devkit started in an earlier run:

```bash
bun run ymmt dev stop            # ownership-checked
bun run ymmt dev stop --force    # proceed when the health check cannot confirm the pid
bun run ymmt dev stop --dry-run  # report targets only
```

- Postgres is **never** stopped, with or without `--force`: devkit does not own the system instance and another project may share it.
- The pid files live next to the service logs: `paths.logs/dev-proxy.pid` and `paths.logs/silo.pid`. A missing pid file means "not owned": a service started by hand or by an older devkit is left alone.
- The default check requires a live pid and a matching `/health` response. `--force` relaxes the health confirmation but still targets only the recorded pid (for the proxy, also the pid in its own `/health`). It never scans ports.
- A stale pid file is removed and reported as `stale`; stopping again is a no-op that exits `0`.
- An unverified service exits `1` after the owned services are stopped, so scripts can detect that something is still running.

## Environment layering

`loadEnvFile` applies this order:

1. Process environment wins over every file.
2. The local flag resolves as process environment > base file.
3. Load the base `env.file`, then the mode file: `<file>.dev` when the flag is on, `<file>.prod` when it is off. A missing mode file is skipped and later files override earlier ones.
4. Local mode: force `DATABASE_URL` and `NEON_HTTP_ENDPOINT` to local values, derive the public media base.
5. Remote mode: if `DATABASE_URL` still points at localhost, clear it and warn; the remote value belongs in `<file>.prod`.

`ensureEnvFile` writes the local addresses into `<file>.dev` when that file exists, otherwise into the base file. It never touches `<file>.prod`, so localhost addresses cannot leak into a deployment file.

The banner prints mode, database host/name and storage address only. It never prints credentials.

## One env file per environment

Each environment keeps its own file instead of suffixed keys:

```text
.env.example  # committed template with the local defaults
.env          # your local copy, ignored
.env.dev      # optional local overrides, ignored
.env.prod     # deployment values, injected by the platform or ignored
```

Deployment needs no key rewriting: it sets `LOCAL=0` (or leaves it unset), and `<file>.prod` supplies the remote values under the same key names. Anything the platform injects into the process environment wins over both files. `devkit` ships `.env.example` with the local defaults, so `cp .env.example .env` is enough to start the local stack.

## Postgres discovery

`resolvePostgresInstall` looks for `pg_ctl` in this order: `PG_CTL` → `PATH` → Scoop → standard install directories. `PGDATA` always wins for the data directory.

If startup fails, the tail of `paths.logs/postgres.log` is attached to the error.

## Storage (SILO)

- Binary lookup: `SILO_BIN` → `PATH` → Scoop → MinIO fallback.
- Data directory: `SILO_DATA` → `storage.dataDir`.
- Endpoint: `S3_ENDPOINT` / `MINIO_ENDPOINT`, default `http://127.0.0.1:9000`.
- Bucket: `R2_BUCKET` → `storage.bucket` → `devkit-local`.
- Credentials: `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` → `MINIO_ROOT_*` → `silo-admin`.

On startup the bucket is created and made anonymously readable, so browsers can fetch media directly. A missing binary does not block the database stack: `dev server` warns and continues.

## Stop and reset

Background services are not children of the dev server, so closing the terminal leaves them running. Stop the ones devkit owns with `dev stop`; Postgres and local data stay under your control:

```bash
# proxy + SILO, ownership-checked
bun run ymmt dev stop

# Postgres is never stopped by devkit
pg_ctl status -D <data dir>
pg_ctl stop -D <data dir>

# full reset of local data
rm -rf temp/silo-data
dropdb ymmt_dev
```

## Port conflicts

If the proxy port is healthy but connected to a different database, devkit fails with both targets instead of silently reusing it. Change the endpoint or stop the other proxy.
