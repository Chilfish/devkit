import type { Key, KeyReader, Terminal } from '../../src/cli/prompt'
import { describe, expect, it } from 'vitest'
import { clamp, confirm, PromptCancel, select, subsequence, text } from '../../src/cli/prompt'

function reader(keys: Key[]): KeyReader {
  const queue = [...keys]
  return {
    readKey: async () => queue.shift() ?? null,
    close: () => {},
  }
}

function terminal(): Terminal & { written: string[] } {
  const written: string[] = []
  return {
    columns: 80,
    interactive: true,
    written,
    write: (value: string) => {
      written.push(value)
    },
  }
}

const up: Key = { name: 'up' }
const down: Key = { name: 'down' }
const enter: Key = { name: 'return' }
const escape: Key = { name: 'escape' }
const ctrlC: Key = { name: 'c', ctrl: true }
const char = (sequence: string): Key => ({ sequence })

describe('subsequence', () => {
  it('matches characters in order, ignoring case and spaces', () => {
    const option = { label: 'dev / server', value: 1 }
    expect(subsequence(option, 'dvc')).toBe(false)
    expect(subsequence(option, 'devsrv')).toBe(true)
    expect(subsequence(option, 'DVS')).toBe(true)
  })

  it('treats an empty query as a match', () => {
    expect(subsequence({ label: 'x', value: 1 }, '')).toBe(true)
  })

  it('searches the hint too', () => {
    expect(subsequence({ label: 'db', hint: 'initialize redis', value: 1 }, 'pg')).toBe(false)
    expect(subsequence({ label: 'db', hint: 'postgres', value: 1 }, 'pgr')).toBe(true)
  })
})

describe('clamp', () => {
  it('leaves short text alone and ellipsizes long text', () => {
    expect(clamp('abc', 10)).toBe('abc')
    expect(clamp('abcdef', 4)).toBe('abc…')
  })
})

describe('select', () => {
  it('returns the highlighted option on Enter', async () => {
    const out = terminal()
    const value = await select({
      message: 'pick',
      terminal: out,
      reader: reader([down, enter]),
      options: [
        { label: 'a', value: 'a' },
        { label: 'b', value: 'b' },
      ],
    })
    expect(value).toBe('b')
  })

  it('filters by typed characters and wraps the cursor', async () => {
    const out = terminal()
    const value = await select({
      message: 'pick',
      terminal: out,
      reader: reader([
        char('b'),
        up,
        enter,
      ]),
      options: [
        { label: 'alpha', value: 'alpha' },
        { label: 'beta', value: 'beta' },
        { label: 'gamma', value: 'gamma' },
      ],
    })
    expect(value).toBe('beta')
  })

  it('cancels on Esc and Ctrl-C', async () => {
    await expect(select({
      message: 'pick',
      terminal: terminal(),
      reader: reader([escape]),
      options: [
        { label: 'a', value: 'a' },
      ],
    })).rejects.toBeInstanceOf(PromptCancel)

    await expect(select({
      message: 'pick',
      terminal: terminal(),
      reader: reader([ctrlC]),
      options: [
        { label: 'a', value: 'a' },
      ],
    })).rejects.toBeInstanceOf(PromptCancel)
  })

  it('hides and restores the cursor', async () => {
    const out = terminal()
    await select({
      message: 'pick',
      terminal: out,
      reader: reader([enter]),
      options: [
        { label: 'a', value: 'a' },
      ],
    })
    expect(out.written[0]).toContain('\u001B[?25l')
    expect(out.written.join('')).toContain('\u001B[?25h')
  })

  it('writes plain lines without escape codes on a non-interactive terminal', async () => {
    const written: string[] = []
    await select({
      message: 'pick',
      terminal: {
        columns: 40,
        interactive: false,
        write: value => written.push(value),
      },
      reader: reader([
        char('z'),
        enter,
      ]),
      options: [
        { label: 'zed', value: 'zed' },
      ],
    })
    expect(written.some(line => line.includes('\u001B[?25'))).toBe(false)
  })
})

describe('text', () => {
  it('returns the typed value and honors backspace', async () => {
    const value = await text({
      message: 'url',
      terminal: terminal(),
      reader: reader([
        char('a'),
        char('b'),
        { name: 'backspace' },
        char('c'),
        enter,
      ]),
    })
    expect(value).toBe('ac')
  })

  it('returns the initial value when nothing is typed', async () => {
    const value = await text({
      message: 'url',
      terminal: terminal(),
      reader: reader([enter]),
      initial: 'postgres://localhost',
    })
    expect(value).toBe('postgres://localhost')
  })

  it('cancels on Escape', async () => {
    await expect(text({
      message: 'url',
      terminal: terminal(),
      reader: reader([escape]),
    })).rejects.toBeInstanceOf(PromptCancel)
  })
})

describe('confirm', () => {
  it('answers y and n immediately', async () => {
    expect(await confirm({
      message: 'run',
      terminal: terminal(),
      reader: reader([
        char('y'),
      ]),
    })).toBe(true)
    expect(await confirm({
      message: 'run',
      terminal: terminal(),
      reader: reader([
        char('n'),
      ]),
    })).toBe(false)
  })

  it('returns the default on Enter', async () => {
    expect(await confirm({
      message: 'run',
      terminal: terminal(),
      reader: reader([enter]),
    })).toBe(true)
    expect(await confirm({
      message: 'run',
      terminal: terminal(),
      reader: reader([enter]),
      initial: false,
    })).toBe(false)
  })

  it('cancels on Ctrl-C', async () => {
    await expect(confirm({
      message: 'run',
      terminal: terminal(),
      reader: reader([ctrlC]),
    })).rejects.toBeInstanceOf(PromptCancel)
  })
})
