import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { sleep } from './util'

/** Background services devkit can start and stop. Postgres is never included. */
export type BackgroundService = 'proxy' | 'storage'

export interface ServicePidRecord {
  service: BackgroundService
  pid: number
  startedAt: string
  command: string
}

export interface ServicePidContext {
  logsDir: string
  service: BackgroundService
}

const PID_FILES: Record<BackgroundService, string> = {
  proxy: 'dev-proxy.pid',
  storage: 'silo.pid',
}

export type StopServiceStatus = 'stopped' | 'not-running' | 'stale' | 'not-owned' | 'would-stop'

export interface StopServiceResult {
  service: BackgroundService
  status: StopServiceStatus
  pid?: number
  reason?: string
}

export interface StopServiceOptions extends ServicePidContext {
  force?: boolean
  dryRun?: boolean
  /** Time to wait after `SIGTERM` before `SIGKILL`. */
  timeoutMs?: number
  pollIntervalMs?: number
  /** Ownership probe supplied by the caller (health endpoint). */
  verify: (record: ServicePidRecord) => Promise<boolean>
  /** Fallback target used only with `--force` when the pid file is missing. */
  discover?: () => Promise<number | undefined>
}

/** Absolute path of the pid file for a service. */
export function servicePidPath(logsDir: string, service: BackgroundService): string {
  return resolve(logsDir, PID_FILES[service])
}

/** Write the record atomically; the pid file is the only ownership proof. */
export function writeServicePid(
  context: ServicePidContext,
  pid: number,
  command: string,
): void {
  const path = servicePidPath(context.logsDir, context.service)
  mkdirSync(dirname(path), { recursive: true })
  const record: ServicePidRecord = {
    service: context.service,
    pid,
    startedAt: new Date().toISOString(),
    command,
  }
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(record)}\n`)
  renameSync(temp, path)
}

/** Read the record; a missing or corrupt file is treated as absent. */
export function readServicePid(context: ServicePidContext): ServicePidRecord | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(servicePidPath(context.logsDir, context.service), 'utf8'))
  }
  catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null)
    return undefined

  const record = parsed as Record<string, unknown>
  const pid = record.pid
  if (record.service !== context.service || typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0)
    return undefined

  return {
    service: context.service,
    pid,
    startedAt: typeof record.startedAt === 'string'
      ? record.startedAt
      : '',
    command: typeof record.command === 'string'
      ? record.command
      : '',
  }
}

export function clearServicePid(context: ServicePidContext): void {
  rmSync(servicePidPath(context.logsDir, context.service), { force: true })
}

/** Whether a pid is alive; `EPERM` means alive but not signalable. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Stop one background service.
 *
 * The default path requires a live pid file and a positive ownership probe.
 * `--force` relaxes the probe but never invents a target beyond the recorded
 * pid or, for the proxy, its own `/health` pid.
 */
export async function stopBackgroundService(options: StopServiceOptions): Promise<StopServiceResult> {
  const { service, force = false, dryRun = false } = options
  const record = readServicePid(options)

  if (!record) {
    if (force && options.discover) {
      const pid = await options.discover()
      if (pid !== undefined && isProcessAlive(pid)) {
        if (dryRun)
          return { service, status: 'would-stop', pid }
        await terminate(pid, options)
        return { service, status: 'stopped', pid }
      }
    }
    return { service, status: 'not-running' }
  }

  if (!isProcessAlive(record.pid)) {
    clearServicePid(options)
    return { service, status: 'stale', pid: record.pid }
  }

  const owned = await options.verify(record)
  if (!owned && !force) {
    return {
      service,
      status: 'not-owned',
      pid: record.pid,
      reason: 'the health check does not confirm this pid',
    }
  }

  if (dryRun)
    return { service, status: 'would-stop', pid: record.pid }

  await terminate(record.pid, options)
  clearServicePid(options)
  return { service, status: 'stopped', pid: record.pid }
}

async function terminate(
  pid: number,
  options: { timeoutMs?: number, pollIntervalMs?: number },
): Promise<void> {
  try {
    process.kill(pid, 'SIGTERM')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH')
      return
    throw error
  }

  const timeoutMs = options.timeoutMs ?? 5000
  const intervalMs = options.pollIntervalMs ?? 100
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid))
      return
    await sleep(intervalMs)
  }

  if (!isProcessAlive(pid))
    return
  try {
    process.kill(pid, 'SIGKILL')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
      throw error
  }
}
