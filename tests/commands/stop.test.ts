import type { ChildProcess } from 'node:child_process'
import type { Server } from 'node:http'
import type { CommandContext } from '../../src/cli/index'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLogger } from '../../src/cli/index'
import { createDevCommands } from '../../src/commands/index'
import { isProcessAlive, writeServicePid } from '../../src/local/index'
import { createConfig } from '../testkit/config'

interface StopResult {
  mode: string
  stopped: string[]
  results: Array<{ service: string, status: string, pid?: number }>
}

let dirs: string[] = []
let children: ChildProcess[] = []
let server: Server | undefined
let proxyPid: number | undefined
let storageHealthy = false

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'devkit-command-stop-'))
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

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    options: {},
    args: [],
    log: createLogger({
      name: 'test',
      write: () => {},
    }),
    dryRun: false,
    json: true,
    noInput: false,
    requireString: () => '',
    integer: (_name, fallback) => fallback,
    flag: () => false,
    toArgv: () => [],
    ...overrides,
  }
}

function commandsFor(logsDir: string) {
  return createDevCommands(createConfig({
    paths: { logs: logsDir },
  })).commands
}

function resultsOf(result: { data?: unknown } | undefined | void): StopResult {
  return (result as { data?: unknown } | undefined)?.data as StopResult
}

function entry(results: StopResult, service: string) {
  return results.results.find(item => item.service === service)
}

const savedEnv = {
  LOCAL: process.env.LOCAL,
  S3_ENDPOINT: process.env.S3_ENDPOINT,
  NEON_HTTP_ENDPOINT: process.env.NEON_HTTP_ENDPOINT,
}

beforeEach(async () => {
  delete process.env.LOCAL
  proxyPid = undefined
  storageHealthy = false

  server = createServer((request, response) => {
    if (request.url?.startsWith('/health')) {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({
        ok: true,
        pid: proxyPid,
        host: 'localhost:5432',
        database: 'devkit_dev',
      }))
      return
    }
    if (request.url?.startsWith('/minio/health/live')) {
      response.statusCode = storageHealthy
        ? 200
        : 503
      response.end()
      return
    }
    response.statusCode = 404
    response.end()
  })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new Error('test server has no port')
  const endpoint = `http://127.0.0.1:${address.port}`
  process.env.NEON_HTTP_ENDPOINT = `${endpoint}/sql`
  process.env.S3_ENDPOINT = endpoint
})

afterEach(async () => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined)
      delete process.env[name]
    else
      process.env[name] = value
  }

  if (server) {
    await new Promise<void>((resolve, reject) => {
      server!.close(error => (error
        ? reject(error)
        : resolve()))
    })
    server = undefined
  }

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

describe('dev stop', () => {
  it('reports both background services as not running and leaves Postgres alone', async () => {
    const stop = commandsFor(tempDir()).find(command => command.id === 'dev.stop')!
    const result = await stop.run(context())
    const data = resultsOf(result)

    expect(result?.exitCode).toBe(0)
    expect(data.stopped).toEqual([])
    expect(entry(data, 'proxy')?.status).toBe('not-running')
    expect(entry(data, 'storage')?.status).toBe('not-running')
    expect(JSON.stringify(data)).not.toContain('postgres')
  })

  it('dry-run lists a live owned pid without stopping it', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    proxyPid = child.pid
    writeServicePid({ logsDir, service: 'proxy' }, child.pid!, 'bun')

    const stop = commandsFor(logsDir).find(command => command.id === 'dev.stop')!
    const result = await stop.run(context({ dryRun: true }))
    const data = resultsOf(result)

    expect(result?.exitCode).toBe(0)
    expect(data.stopped).toEqual([])
    expect(entry(data, 'proxy')).toMatchObject({ status: 'would-stop', pid: child.pid })
    expect(isProcessAlive(child.pid!)).toBe(true)
  })

  it('refuses a pid the health check does not confirm, with exit code 1', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    proxyPid = 999_999
    writeServicePid({ logsDir, service: 'proxy' }, child.pid!, 'bun')

    const stop = commandsFor(logsDir).find(command => command.id === 'dev.stop')!
    const result = await stop.run(context())
    const data = resultsOf(result)

    expect(entry(data, 'proxy')).toMatchObject({ status: 'not-owned', pid: child.pid })
    expect(result?.exitCode).toBe(1)
    expect(isProcessAlive(child.pid!)).toBe(true)
  })

  it('--force stops the recorded pid when the health check is unavailable', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    writeServicePid({ logsDir, service: 'storage' }, child.pid!, 'silo')

    const stop = commandsFor(logsDir).find(command => command.id === 'dev.stop')!
    const result = await stop.run(context({
      flag: name => name === 'force',
    }))
    const data = resultsOf(result)

    expect(result?.exitCode).toBe(0)
    expect(data.stopped).toEqual(['storage'])
    expect(entry(data, 'storage')).toMatchObject({ status: 'stopped', pid: child.pid })
    await exited(child)
  })

  it('removes a stale pid file and still exits 0', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    const pid = child.pid!
    child.kill('SIGKILL')
    await exited(child)
    writeServicePid({ logsDir, service: 'proxy' }, pid, 'bun')

    const stop = commandsFor(logsDir).find(command => command.id === 'dev.stop')!
    const result = await stop.run(context())
    const data = resultsOf(result)

    expect(entry(data, 'proxy')).toMatchObject({ status: 'stale', pid })
    expect(result?.exitCode).toBe(0)
  })
})

describe('dev status ownership', () => {
  it('marks a live storage pid as owned without probing in remote mode', async () => {
    const logsDir = tempDir()
    const child = await startChild()
    writeServicePid({ logsDir, service: 'storage' }, child.pid!, 'silo')

    const status = commandsFor(logsDir).find(command => command.id === 'dev.status')!
    const result = await status.run(context())

    expect(result?.data).toMatchObject({
      mode: 'remote',
      database: { owned: false },
      proxy: { owned: false },
      storage: { owned: true, pid: child.pid },
    })
  })
})
