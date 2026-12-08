import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLogger } from '../../src/cli/index'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'devkit-log-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function collected() {
  const err: string[] = []
  const out: string[] = []
  return {
    err,
    out,
    write: (stream: 'out' | 'err', line: string): void => {
      if (stream === 'out')
        out.push(line)
      else err.push(line)
    },
  }
}

describe('compact format', () => {
  it('keeps the [name] INFO prefix', () => {
    const io = collected()
    const log = createLogger({ name: 'dev.db', write: io.write })
    log.info('ready')
    log.warn('careful', { id: 1 })
    expect(io.err).toEqual([
      '[dev.db] ready',
      '[dev.db] WARN careful {"id":1}',
    ])
  })

  it('keeps summary lines unprefixed', () => {
    const io = collected()
    createLogger({ name: 'x', write: io.write }).line('done')
    expect(io.err).toEqual(['done'])
  })

  it('does not write summary lines to the log file', () => {
    const file = join(tempDir(), 'line.ndjson')
    createLogger({
      name: 'x',
      file,
      write: () => {},
    }).line('done')
    expect(existsSync(file)).toBe(false)
  })

  it('writes NDJSON when an explicit file is given', () => {
    const file = join(tempDir(), 'x.ndjson')
    createLogger({
      name: 'dev.db',
      file,
      write: () => {},
    }).info('hi', { a: 1 })
    const line = JSON.parse(readFileSync(file, 'utf8').trim()) as Record<string, unknown>
    expect(line).toMatchObject({
      level: 'info',
      name: 'dev.db',
      message: 'hi',
      a: 1,
    })
    expect(typeof line.time).toBe('string')
  })
})

describe('plain format', () => {
  it('prints time [LEVEL] [name] message', () => {
    const io = collected()
    const log = createLogger({
      name: 'ingest',
      format: 'plain',
      fileDir: false,
      timeZone: 'utc',
      color: false,
      write: io.write,
    })
    log.warn('retrying', { attempt: 2 })
    expect(io.err[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[WARN\] \[ingest\] retrying \{"attempt":2\}$/)
  })

  it('respects the level threshold and quiet mode', () => {
    const io = collected()
    const log = createLogger({
      name: 'x',
      format: 'plain',
      level: 'warn',
      fileDir: false,
      timeZone: 'utc',
      color: false,
      write: io.write,
    })
    log.info('dropped')
    log.warn('kept')
    expect(io.err).toHaveLength(1)
    expect(io.err[0]).toContain('[WARN]')
  })

  it('logs to logs/ by default and can opt out with fileDir: false', () => {
    const cwd = process.cwd()
    const dir = tempDir()
    process.chdir(dir)
    try {
      createLogger({
        name: 'defaulted',
        format: 'plain',
        timeZone: 'utc',
        color: false,
        write: () => {},
      }).info('x')
      const date = new Date().toISOString().slice(0, 10)
      expect(() => readFileSync(join(dir, 'logs', 'defaulted', `${date}.log`), 'utf8')).not.toThrow()

      createLogger({
        name: 'off',
        format: 'plain',
        fileDir: false,
        write: () => {},
      }).info('x')
      expect(existsSync(join(dir, 'logs', 'off'))).toBe(false)
    }
    finally {
      process.chdir(cwd)
    }
  })

  it('writes the same line format to logs/<name>/<date>.log by default', () => {
    const fileDir = tempDir()
    const io = collected()
    const log = createLogger({
      name: 'sync',
      format: 'plain',
      fileDir,
      timeZone: 'utc',
      color: false,
      write: io.write,
    })
    log.error('failed', { id: 'a1' })
    const date = new Date().toISOString().slice(0, 10)
    const content = readFileSync(join(fileDir, 'sync', `${date}.log`), 'utf8').trim()
    expect(content).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[ERROR\] \[sync\] failed \{"id":"a1"\}$/)
    expect(content).not.toContain('\u001B[')
  })

  it('turns a child logger suffix into one directory segment', () => {
    const fileDir = tempDir()
    createLogger({
      name: 'db',
      format: 'plain',
      fileDir,
      color: false,
      write: () => {},
    })
      .child('ingest')
      .info('x')
    const date = new Date().toISOString().slice(0, 10)
    expect(() => readFileSync(join(fileDir, 'db-ingest', `${date}.log`), 'utf8')).not.toThrow()
  })

  it('adds colour only when enabled', () => {
    const plain = collected()
    createLogger({
      name: 'x',
      format: 'plain',
      fileDir: false,
      timeZone: 'utc',
      color: false,
      write: plain.write,
    }).info('m')
    expect(plain.err[0]).not.toContain('\u001B[')

    const colored = collected()
    createLogger({
      name: 'x',
      format: 'plain',
      fileDir: false,
      timeZone: 'utc',
      color: true,
      write: colored.write,
    }).info('m')
    expect(colored.err[0]).toContain('\u001B[36m')
  })
})
