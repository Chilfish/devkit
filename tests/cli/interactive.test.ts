import type { CliDescription, DescribeCommand } from '../../src/cli/index'
import type { Key, KeyReader, Terminal } from '../../src/cli/prompt'
import { describe, expect, it } from 'vitest'
import {
  composeArgv,
  formatCommandLine,
  optionToken,
  paletteEntries,
  paletteLabel,
  requiredInputs,
  runInteractive,
} from '../../src/cli/index'

function command(overrides: Partial<DescribeCommand> & { id: string }): DescribeCommand {
  return {
    description: `${overrides.id} command`,
    options: [],
    arguments: [],
    ...overrides,
  }
}

function description(commands: DescribeCommand[], groups: { name: string, commands: DescribeCommand[] }[] = []): CliDescription {
  return {
    name: 'tools',
    version: '1.0.0',
    exitCodes: [],
    globalOptions: [],
    commands,
    groups: groups.map(group => ({ description: `${group.name} group`, ...group })),
  }
}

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

const enter: Key = { name: 'return' }
const char = (sequence: string): Key => ({ sequence })

describe('paletteEntries', () => {
  it('lists grouped and root commands and skips navigation commands', () => {
    const entries = paletteEntries(description(
      [
        command({ id: 'describe' }),
      ],
      [
        {
          name: 'dev',
          commands: [
            command({ id: 'dev.db' }),
            command({ id: 'dev.server' }),
          ],
        },
      ],
    ))
    expect(entries.map(entry => entry.id)).toEqual(['dev.db', 'dev.server'])
    expect(entries[0]?.group).toBe('dev')
  })

  it('labels entries as a path', () => {
    const entries = paletteEntries(description([], [
      {
        name: 'dev',
        commands: [
          command({ id: 'dev.db' }),
        ],
      },
    ]))
    expect(paletteLabel(entries[0]!)).toBe('dev / db')
  })
})

describe('optionToken', () => {
  it('prefers the long flag and drops the value placeholder', () => {
    expect(optionToken('-u, --url <url>')).toBe('--url')
    expect(optionToken('--port <n>')).toBe('--port')
    expect(optionToken('--verbose')).toBe('--verbose')
  })
})

describe('requiredInputs', () => {
  it('keeps required arguments and options without a default', () => {
    const inputs = requiredInputs(command({
      id: 'x',
      arguments: [
        { name: 'a', description: 'a', required: true },
        { name: 'b', description: 'b', required: false },
      ],
      options: [
        {
          flags: '--needed <v>',
          description: 'n',
          required: true,
          variadic: false,
          negate: false,
          attributeName: 'needed',
        },
        {
          flags: '--defaulted <v>',
          description: 'd',
          required: true,
          default: 'x',
          variadic: false,
          negate: false,
          attributeName: 'defaulted',
        },
        {
          flags: '--switch',
          description: 's',
          required: false,
          variadic: false,
          negate: false,
          attributeName: 'switch',
        },
      ],
    }))
    expect(inputs.arguments.map(argument => argument.name)).toEqual(['a'])
    expect(inputs.options.map(option => option.attributeName)).toEqual(['needed'])
  })
})

describe('composeArgv', () => {
  it('orders arguments first, then options', () => {
    const argv = composeArgv(command({
      id: 'dev.db',
      arguments: [
        { name: 'target', description: 't', required: true },
      ],
      options: [
        {
          flags: '--url <url>',
          description: 'u',
          required: true,
          variadic: false,
          negate: false,
          attributeName: 'url',
        },
      ],
    }), [
      { key: 'url', value: 'postgres://localhost/x' },
      { key: 'target', value: 'primary' },
    ])
    expect(argv).toEqual([
      'dev',
      'db',
      'primary',
      '--url',
      'postgres://localhost/x',
    ])
  })

  it('skips empty answers and unsupplied options', () => {
    const argv = composeArgv(command({
      id: 'x',
      arguments: [
        { name: 'a', description: 'a', required: false },
      ],
      options: [
        {
          flags: '--switch',
          description: 's',
          required: false,
          variadic: false,
          negate: false,
          attributeName: 'switch',
        },
      ],
    }), [
      { key: 'a', value: '' },
    ])
    expect(argv).toEqual(['x'])
  })
})

describe('formatCommandLine', () => {
  it('quotes values that need it', () => {
    expect(formatCommandLine('ymmt', [
      'dev',
      'db',
      '--url',
      'postgres://localhost/a b',
    ]))
      .toBe('ymmt dev db --url "postgres://localhost/a b"')
  })
})

describe('runInteractive', () => {
  const tree = description(
    [
      command({ id: 'describe' }),
    ],
    [
      {
        name: 'dev',
        commands: [
          command({
            id: 'dev.db',
            options: [
              {
                flags: '--url <url>',
                description: 'database url',
                required: true,
                variadic: false,
                negate: false,
                attributeName: 'url',
              },
            ],
          }),
        ],
      },
    ],
  )

  it('collects required inputs, echoes the command and executes it', async () => {
    const executed: string[][] = []
    const out = terminal()
    const done = await runInteractive({
      description: tree,
      binary: 'tools',
      async execute(argv) {
        executed.push(argv)
      },
    }, {
      reader: reader([
        char('p'),
        char('g'),
        enter,
        char('y'),
      ]),
      terminal: out,
    })
    expect(done).toBe(true)
    expect(executed).toEqual([
      ['dev', 'db', '--url', 'pg'],
    ])
    expect(out.written.join('')).toContain('tools dev db --url pg')
  })

  it('does not execute when the user declines at the confirmation', async () => {
    const executed: string[][] = []
    const done = await runInteractive({
      description: tree,
      binary: 'tools',
      async execute(argv) {
        executed.push(argv)
      },
    }, {
      reader: reader([
        char('x'),
        enter,
        char('n'),
      ]),
      terminal: terminal(),
    })
    expect(done).toBe(false)
    expect(executed).toEqual([])
  })

  it('returns false when cancelled with Esc', async () => {
    const done = await runInteractive({
      description: tree,
      binary: 'tools',
      async execute() {},
    }, {
      reader: reader([
        { name: 'escape' },
      ]),
      terminal: terminal(),
    })
    expect(done).toBe(false)
  })

  it('skips the palette when only one command exists', async () => {
    const single = description([], [
      {
        name: 'dev',
        commands: [
          command({ id: 'dev.status' }),
        ],
      },
    ])
    const executed: string[][] = []
    const done = await runInteractive({
      description: single,
      binary: 'tools',
      async execute(argv) {
        executed.push(argv)
      },
    }, {
      reader: reader([
        enter,
        char('y'),
      ]),
      terminal: terminal(),
    })
    expect(done).toBe(true)
    expect(executed).toEqual([
      ['dev', 'status'],
    ])
  })
})
