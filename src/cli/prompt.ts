/**
 * Minimal raw-mode prompt primitives: arrow keys, Enter, Esc, Ctrl-C and
 * printable input, with no dependency and no full-screen takeover.
 *
 * Every function takes an injected terminal and key reader so tests drive key
 * sequences without a TTY, and `runPrompt` always restores raw mode in `finally`.
 */
import { emitKeypressEvents } from 'node:readline'

export interface Key {
  /** `up` / `down` / `return` / `escape` / `backspace` / `left` / `right` / `tab`. */
  name?: string
  ctrl?: boolean
  /** The printable characters, when the key produced any. */
  sequence?: string
}

/** Opaque handle that yields one key at a time; `null` when the stream closes. */
export interface KeyReader {
  readKey: () => Promise<Key | null>
  close: () => void
}

export interface Terminal {
  /** Width in columns; used only to truncate long descriptions. */
  columns: number
  /** Whether ANSI colour and cursor movement are safe. */
  interactive: boolean
  write: (text: string) => void
}

/** Ctrl-C inside a prompt; callers map it to the interrupt exit code. */
export class PromptCancel extends Error {
  constructor() {
    super('Prompt cancelled')
    this.name = 'PromptCancel'
  }
}

/** A real terminal can only be prompted when both streams are TTYs. */
export function canPrompt(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY)
}

export function createTerminal(): Terminal {
  return {
    columns: process.stdout.columns ?? 80,
    interactive: canPrompt(),
    write: text => process.stdout.write(text),
  }
}

/**
 * Read keypresses from a TTY stream in raw mode.
 *
 * Costs one `setRawMode` toggle per prompt rather than a persistent REPL: the
 * terminal belongs to the shell between commands.
 */
export function createKeyReader(stream: NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void } = process.stdin as never): KeyReader {
  const wasRaw = (stream as { isRaw?: boolean }).isRaw === true
  const waiting: Key[] = []
  const pending: ((key: Key | null) => void)[] = []
  let closed = false

  emitKeypressEvents(stream)
  stream.setRawMode?.(true)
  stream.resume()

  const onKey = (sequence: string | undefined, key: { name?: string, ctrl?: boolean }): void => {
    if (closed)
      return
    const event: Key = {
      ...(key.name
        ? { name: key.name }
        : {}),
      ...(key.ctrl
        ? { ctrl: true }
        : {}),
      ...(sequence && ['return', 'escape', 'backspace', 'tab'].includes(key.name ?? '')
        ? {}
        : sequence
          ? { sequence }
          : {}),
    }
    const resolve = pending.shift()
    if (resolve)
      resolve(event)
    else waiting.push(event)
  }

  const onEnd = (): void => {
    closed = true
    while (pending.length > 0) pending.shift()?.(null)
  }

  stream.on('keypress', onKey)
  stream.once('end', onEnd)
  stream.once('close', onEnd)

  const close = (): void => {
    if (closed)
      return
    closed = true
    stream.off('keypress', onKey)
    stream.off('end', onEnd)
    stream.off('close', onEnd)
    stream.setRawMode?.(wasRaw)
    stream.pause()
    while (pending.length > 0) pending.shift()?.(null)
  }

  return {
    readKey: () => {
      const queued = waiting.shift()
      if (queued)
        return Promise.resolve(queued)
      if (closed)
        return Promise.resolve(null)
      return new Promise<Key | null>((resolve) => {
        pending.push(resolve)
      })
    },
    close,
  }
}

/** CSI helpers: move up `count` lines, then erase from the cursor down. */
function redrawPrevious(count: number): string {
  if (count <= 0)
    return ''
  return `\u001B[${count}A\u001B[0J`
}

function cursorHide(): string {
  return '\u001B[?25l'
}

function cursorShow(): string {
  return '\u001B[?25h'
}

/** Clamp a string to `width` columns, appending an ellipsis when cut. */
export function clamp(text: string, width: number): string {
  if (text.length <= width)
    return text
  if (width <= 1)
    return text.slice(0, width)
  return `${text.slice(0, width - 1)}…`
}

interface RenderState {
  /** Lines drawn by the previous render, to erase before the next one. */
  drawn: number
}

/**
 * Paint a frame and remember how many lines it occupied.
 *
 * Non-interactive terminals get one plain line and no cursor movement, so a
 * redirected prompt never fills a log with escape codes.
 */
export function paint(terminal: Terminal, state: RenderState, lines: string[]): void {
  if (!terminal.interactive) {
    terminal.write(`${lines.join('\n')}\n`)
    state.drawn = 0
    return
  }
  terminal.write(`${redrawPrevious(state.drawn)}${lines.join('\n')}\n`)
  state.drawn = lines.length
}

export interface SelectOption<T> {
  label: string
  hint?: string
  value: T
}

export interface SelectOptions<T> {
  message: string
  options: readonly SelectOption<T>[]
  terminal: Terminal
  reader: KeyReader
  /** Visible rows before windowing. Defaults to 10. */
  maxRows?: number
  /** Subsequence filter; defaults to every character in order, case-insensitive. */
  filter?: (option: SelectOption<T>, query: string) => boolean
}

/** Case-insensitive subsequence match: `dvc` matches `dev server`. */
export function subsequence(option: SelectOption<unknown>, query: string): boolean {
  const haystack = `${option.label} ${option.hint ?? ''}`.toLowerCase()
  const needle = query.toLowerCase().replaceAll(' ', '')
  if (needle.length === 0)
    return true
  let index = 0
  for (const char of haystack.replaceAll(' ', '')) {
    if (char === needle[index])
      index += 1
    if (index === needle.length)
      return true
  }
  return false
}

/**
 * Arrow-key list with a type-to-filter query.
 *
 * Enter returns the highlighted value, Esc and Ctrl-C throw `PromptCancel`.
 */
export async function select<T>(input: SelectOptions<T>): Promise<T> {
  const { terminal, reader } = input
  const maxRows = input.maxRows ?? 10
  const matches = (query: string): SelectOption<T>[] =>
    input.options.filter(option => (input.filter ?? subsequence)(option, query))

  let query = ''
  let view = matches(query)
  let cursor = 0
  const state: RenderState = { drawn: 0 }

  const frame = (): string[] => {
    const lines = [`? ${input.message}${query
      ? ` \u001B[36m${query}\u001B[0m`
      : ''}`]
    if (view.length === 0) {
      lines.push('  no matches  (Esc to cancel)')
      return lines
    }
    const rows = Math.min(maxRows, view.length)
    // Keep the cursor inside the window with context above and below.
    const start = Math.max(0, Math.min(cursor - Math.floor(rows / 2), view.length - rows))
    for (let index = start; index < start + rows; index += 1) {
      const option = view[index] as SelectOption<T>
      const marker = index === cursor
        ? '\u001B[36m▸\u001B[0m'
        : ' '
      const hint = option.hint
        ? `  \u001B[90m${clamp(option.hint, Math.max(10, terminal.columns - option.label.length - 8))}\u001B[0m`
        : ''
      lines.push(`${marker} ${option.label}${hint}`)
    }
    if (view.length > rows) {
      const more = start + rows < view.length
        ? `${start + rows + 1}-${view.length}`
        : 'end'
      lines.push(`  \u001B[90m${start + 1}-${start + rows} of ${view.length} (${more})\u001B[0m`)
    }
    return lines
  }

  if (terminal.interactive)
    terminal.write(cursorHide())

  try {
    for (;;) {
      paint(terminal, state, frame())
      const key = await reader.readKey()
      if (key === null)
        throw new PromptCancel()

      if (key.ctrl && key.name === 'c')
        throw new PromptCancel()
      if (key.name === 'escape')
        throw new PromptCancel()

      if (key.name === 'up' || (key.ctrl && key.name === 'p')) {
        cursor = view.length === 0
          ? 0
          : (cursor - 1 + view.length) % view.length
        continue
      }
      if (key.name === 'down' || (key.ctrl && key.name === 'n')) {
        cursor = view.length === 0
          ? 0
          : (cursor + 1) % view.length
        continue
      }
      if (key.name === 'return' || key.name === 'enter') {
        const chosen = view[cursor]
        if (chosen)
          return chosen.value
        continue
      }
      if (key.name === 'backspace') {
        query = query.slice(0, -1)
        view = matches(query)
        cursor = Math.min(cursor, Math.max(0, view.length - 1))
        continue
      }
      if (key.sequence && !key.ctrl) {
        query += key.sequence
        view = matches(query)
        cursor = 0
      }
    }
  }
  finally {
    if (terminal.interactive)
      terminal.write(cursorShow())
  }
}

export interface TextOptions {
  message: string
  terminal: Terminal
  reader: KeyReader
  /** Prefilled value; Enter with an empty buffer returns it. */
  initial?: string
  placeholder?: string
}

/** Single-line text input with a prefilled value and Esc to cancel. */
export async function text(input: TextOptions): Promise<string> {
  const { terminal, reader } = input
  let buffer = input.initial ?? ''
  const state: RenderState = { drawn: 0 }

  const frame = (): string[] => {
    const shown = buffer.length > 0
      ? buffer
      : `\u001B[90m${input.placeholder ?? ''}\u001B[0m`
    return [`? ${input.message} ${shown}`]
  }

  if (terminal.interactive)
    terminal.write(cursorHide())

  try {
    for (;;) {
      paint(terminal, state, frame())
      const key = await reader.readKey()
      if (key === null)
        throw new PromptCancel()
      if ((key.ctrl && key.name === 'c') || key.name === 'escape')
        throw new PromptCancel()
      if (key.name === 'return' || key.name === 'enter') {
        return buffer.length > 0
          ? buffer
          : (input.initial ?? '')
      }
      if (key.name === 'backspace') {
        buffer = buffer.slice(0, -1)
        continue
      }
      if (key.sequence && !key.ctrl)
        buffer += key.sequence
    }
  }
  finally {
    if (terminal.interactive)
      terminal.write(cursorShow())
  }
}

export interface ConfirmOptions {
  message: string
  terminal: Terminal
  reader: KeyReader
  /** Answer used when the user presses Enter. Defaults to true. */
  initial?: boolean
}

/** Yes/no prompt: `y` / `n` answer immediately, Enter returns the default. */
export async function confirm(input: ConfirmOptions): Promise<boolean> {
  const { terminal, reader } = input
  const initial = input.initial ?? true
  const state: RenderState = { drawn: 0 }

  if (terminal.interactive)
    terminal.write(cursorHide())

  try {
    for (;;) {
      paint(terminal, state, [`? ${input.message} ${initial
        ? '(Y/n)'
        : '(y/N)'}`])
      const key = await reader.readKey()
      if (key === null)
        throw new PromptCancel()
      if ((key.ctrl && key.name === 'c') || key.name === 'escape')
        throw new PromptCancel()
      if (key.name === 'return' || key.name === 'enter')
        return initial
      const answer = key.sequence?.toLowerCase()
      if (answer === 'y')
        return true
      if (answer === 'n')
        return false
    }
  }
  finally {
    if (terminal.interactive)
      terminal.write(cursorShow())
  }
}

/** Run a prompt body with a key reader and always restore the terminal. */
export async function withPrompt<T>(body: (reader: KeyReader, terminal: Terminal) => Promise<T>): Promise<T> {
  const reader = createKeyReader()
  const terminal = createTerminal()
  try {
    return await body(reader, terminal)
  }
  finally {
    reader.close()
  }
}
