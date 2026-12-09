import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearServicePid,
  isProcessAlive,
  readServicePid,
  servicePidPath,
  stopBackgroundService,
  writeServicePid,
} from '../../src/local/index'

let dirs: string[] = []
let children: ChildProcess[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'devkit-service-pid-'))
  dirs.push(dir)
  return dir
}

function startChild(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    children.push(child)
    child.once('spawn', () => resolve(child))
    child.once('error', reject)
  })
}

function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve()
  return new Promise(resolve => child.once('exit', () => resolve()))
}

afterEach(async () => {
  for (const child of children) {
    if (isProcessAlive(child.pid ?? 0))
      child.kill('SIGKILL')
  }
  for (const child of children)
    await exited(child)
  children = []

  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('service pid files', () => {
  it('round-trips a record and clears it', () => {
    const logsDir = tempDir()
    writeServicePid({ logsDir, service: 'proxy' }, 4321, '/usr/bin/bun')

    expect(readServicePid({ logsDir, service: 'proxy' })).toMatchObject({
      service: 'proxy',
      pid: 4321,
      command: '/usr/bin/bun',
    })
    expect(servicePidPath(logsDir, 'proxy')).toBe(join(logsDir, 'dev-proxy.pid'))

    clearServicePid({ logsDir, service: 'proxy' })
    expect(readServicePid({ logsDir, service: 'proxy' })).toBeUndefined()
  })

  it('ignores corrupt records and records for another service', () => {
    const logsDir = tempDir()
    writeFileSync(servicePidPath(logsDir, 'storage'), '{not json')
    expect(readServicePid({ logsDir, service: 'storage' })).toBeUndefined()

    writeServicePid({ logsDir, service: 'storage' }, 99, 'silo')
    expect(readServicePid({ logsDir, service: 'proxy' })).toBeUndefined()
  })

  it('reports the current process as alive and a finished one as gone', async () => {
    expect(isProcessAlive(process.pid)).toBe(true)

    const child = await startChild()
    const pid = child.pid!
    expect(isProcessAlive(pid)).toBe(true)
    child.kill('SIGKILL')
    await exited(child)
    expect(isProcessAlive(pid)).toBe(false)
  })
})

describe('stopBackgroundService', () => {
  it('treats a missing pid file as not running', async () => {
    const result = await stopBackgroundService({
      logsDir: tempDir(),
      service: 'proxy',
      verify: async () => true,
    })
    expect(result).toEqual({ service: 'proxy', status: 'not-running' })
  })

  it('removes a stale pid file', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    const pid = child.pid!
    child.kill('SIGKILL')
    await exited(child)

    writeServicePid({ logsDir, service: 'storage' }, pid, 'silo')
    const result = await stopBackgroundService({
      logsDir,
      service: 'storage',
      verify: async () => true,
    })

    expect(result).toEqual({ service: 'storage', status: 'stale', pid })
    expect(existsSync(servicePidPath(logsDir, 'storage'))).toBe(false)
  })

  it('refuses a live pid when the ownership probe fails', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    writeServicePid({ logsDir, service: 'proxy' }, child.pid!, 'bun')

    const result = await stopBackgroundService({
      logsDir,
      service: 'proxy',
      verify: async () => false,
    })

    expect(result).toMatchObject({ status: 'not-owned', pid: child.pid })
    expect(isProcessAlive(child.pid!)).toBe(true)
  })

  it('stops the recorded pid when ownership is confirmed', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    writeServicePid({ logsDir, service: 'proxy' }, child.pid!, 'bun')

    const result = await stopBackgroundService({
      logsDir,
      service: 'proxy',
      verify: async () => true,
      timeoutMs: 2000,
      pollIntervalMs: 20,
    })

    expect(result).toMatchObject({ status: 'stopped', pid: child.pid })
    await exited(child)
    expect(isProcessAlive(child.pid!)).toBe(false)
    expect(existsSync(servicePidPath(logsDir, 'proxy'))).toBe(false)
  })

  it('dry-run reports the target without signalling it', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    writeServicePid({ logsDir, service: 'proxy' }, child.pid!, 'bun')

    const result = await stopBackgroundService({
      logsDir,
      service: 'proxy',
      verify: async () => true,
      dryRun: true,
    })

    expect(result).toMatchObject({ status: 'would-stop', pid: child.pid })
    expect(isProcessAlive(child.pid!)).toBe(true)
  })

  it('force falls back to the discovered pid when the pid file is missing', async () => {
    const logsDir = tempDir()
    const child = await startChild()

    const result = await stopBackgroundService({
      logsDir,
      service: 'proxy',
      force: true,
      verify: async () => true,
      discover: async () => child.pid,
      timeoutMs: 2000,
      pollIntervalMs: 20,
    })

    expect(result).toMatchObject({ status: 'stopped', pid: child.pid })
    await exited(child)
  })
})
