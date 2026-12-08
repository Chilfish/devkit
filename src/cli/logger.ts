import type { LogLike } from '../shared/index'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}
const LEVEL_LABEL: Record<LogLevel, string> = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
}

/** Single level-to-colour map, shared by the console and file writers. */
const LEVEL_COLOR: Record<LogLevel, string> = {
  debug: '\u001B[90m',
  info: '\u001B[36m',
  warn: '\u001B[33m',
  error: '\u001B[31m',
}
const COLOR_RESET = '\u001B[0m'

export type LogFormat = 'compact' | 'plain'

export interface LoggerOptions {
  /** Log prefix, usually the command id. */
  name: string
  /** Lines below this level are dropped. Defaults to info. */
  level?: LogLevel
  /** Summary only: suppress info/debug, keep warn/error. */
  quiet?: boolean
  /** Append NDJSON lines (object per line with time and level). */
  file?: string
  /**
   * Directory for the daily plain-text file.
   *
   * `plain` defaults to `logs`; `compact` writes only when `file` is given.
   * Pass `false` to disable the file entirely.
   */
  fileDir?: string | false
  /** Drop `output()`. The runtime owns stdout in `--json` mode. */
  silentOutput?: boolean
  /**
   * `compact` (default) prints `[name] INFO msg`; `plain` prints
   * `YYYY-MM-DD HH:mm:ss [INFO] [name] msg` and writes the same line to a file.
   */
  format?: LogFormat
  /** Timestamp zone for `plain`. Defaults to the host's local zone. */
  timeZone?: 'local' | 'utc'
  /** Force ANSI colour on or off. Defaults to a TTY + `NO_COLOR` check. */
  color?: boolean
  /** Injected writer, for tests. */
  write?: (stream: 'out' | 'err', line: string) => void
}

export interface Logger extends LogLike {
  readonly name: string
  /** Child prefix, e.g. `db.ingest` → `db.ingest/nonoka`. */
  child: (suffix: string) => Logger
  /** Command data output to stdout; the runtime owns stdout in `--json` mode. */
  output: (message: string) => void
}

function defaultWrite(stream: 'out' | 'err', line: string): void {
  if (stream === 'err')
    process.stderr.write(`${line}\n`)
  else process.stdout.write(`${line}\n`)
}

function detectColor(): boolean {
  if (process.env.NO_COLOR !== undefined)
    return false
  if (process.env.TERM === 'dumb')
    return false
  return Boolean(process.stderr.isTTY)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** `YYYY-MM-DD HH:mm:ss` in the requested zone; no milliseconds. */
function formatTimestamp(date: Date, zone: 'local' | 'utc'): string {
  if (zone === 'utc') {
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
      + ` ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** `YYYY-MM-DD` in the requested zone, used for the daily file name. */
function formatDate(date: Date, zone: 'local' | 'utc'): string {
  if (zone === 'utc')
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A child logger name (`a/b`) becomes a single directory segment (`a-b`). */
function nameSegment(name: string): string {
  return name.replace(/[\\/]+/g, '-')
}

/**
 * Create a command logger.
 *
 * Human-readable logs always go to stderr; stdout is reserved for command data
 * (ids, JSON envelopes), so `value=$(cmd 2>/dev/null)` stays clean.
 */
export function createLogger(options: LoggerOptions): Logger {
  const { name } = options
  const threshold = LEVEL_RANK[options.level ?? 'info']
  const write = options.write ?? defaultWrite
  const format = options.format ?? 'compact'
  const zone = options.timeZone ?? 'local'
  const color = options.color ?? detectColor()
  const file = options.file
  // `plain` is the "log to a file" format, so its daily file is on unless the
  // caller opts out; `compact` stays write-on-explicit-path.
  const fileDir = options.fileDir === false
    ? undefined
    : options.fileDir ?? (format === 'plain' && !file
      ? 'logs'
      : undefined)
  let fileReady = false

  function paint(level: LogLevel, label: string): string {
    return color
      ? `${LEVEL_COLOR[level]}${label}${COLOR_RESET}`
      : label
  }

  /** Line written to stderr; `plain` and `compact` differ only here. */
  function consoleLine(level: LogLevel, message: string, fields?: Record<string, unknown>): string {
    const suffix = fields && Object.keys(fields).length > 0
      ? ` ${JSON.stringify(fields)}`
      : ''
    if (format === 'plain')
      return `${formatTimestamp(new Date(), zone)} ${paint(level, `[${LEVEL_LABEL[level]}]`)} [${name}] ${message}${suffix}`

    const prefix = level === 'info'
      ? `[${name}]`
      : `[${name}] ${LEVEL_LABEL[level]}`
    return `${prefix} ${message}${suffix}`
  }

  /** The same content without ANSI, for the file. */
  function fileLine(level: LogLevel, message: string, fields?: Record<string, unknown>): string {
    const suffix = fields && Object.keys(fields).length > 0
      ? ` ${JSON.stringify(fields)}`
      : ''
    return `${formatTimestamp(new Date(), zone)} [${LEVEL_LABEL[level]}] [${name}] ${message}${suffix}`
  }

  /** Resolve the file for a line: an explicit path, or `fileDir/<name>/<date>.log`. */
  function filePath(now: Date): string | undefined {
    if (file)
      return file
    if (fileDir)
      return join(resolve(fileDir), nameSegment(name), `${formatDate(now, zone)}.log`)
    return undefined
  }

  function appendLine(now: Date, content: string): void {
    const path = filePath(now)
    if (!path)
      return
    try {
      if (!fileReady) {
        mkdirSync(dirname(path), { recursive: true })
        fileReady = true
      }
      appendFileSync(path, `${content}\n`, 'utf8')
    }
    catch {
      // Log write failures must not change the command result.
    }
  }

  function writeFile(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    const now = new Date()
    if (!filePath(now))
      return
    // NDJSON is the documented `file` contract; `plain` keeps one line format.
    const content = format === 'compact' && file
      ? JSON.stringify({
          time: now.toISOString(),
          level,
          name,
          message,
          ...fields,
        })
      : fileLine(level, message, fields)
    appendLine(now, content)
  }

  function emit(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (options.quiet && LEVEL_RANK[level] < LEVEL_RANK.warn)
      return
    if (LEVEL_RANK[level] < threshold)
      return

    write('err', consoleLine(level, message, fields))

    writeFile(level, message, fields)
  }

  return {
    name,
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
    line: (message) => {
      if (options.quiet)
        return
      if (threshold > LEVEL_RANK.info)
        return
      // Console only: a closing summary is not a log record and must not change
      // `--log-file` contents. Use `info()` when a line belongs in the file.
      write('err', format === 'plain'
        ? `${formatTimestamp(new Date(), zone)} [${name}] ${message}`
        : message)
    },
    output: (message) => {
      if (options.silentOutput)
        return
      write('out', message)
    },
    child: suffix => createLogger({ ...options, name: `${name}/${suffix}` }),
  }
}
