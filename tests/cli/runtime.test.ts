import type { CommandSpec } from '../../src/cli'
import { Option } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCli, defineCliHost, describeCli, runCli } from '../../src/cli'
import { UsageError } from '../../src/cli/exit'
import { createConfig } from '../testkit/config'

const config = createConfig()

function capture(): { out: string[], err: string[], restore: () => void } {
  const out: string[] = []
  const err: string[] = []
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk))
    return true
  })
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err.push(String(chunk))
    return true
  })
  return {
    out,
    err,
    restore: () => {
      outSpy.mockRestore()
      errSpy.mockRestore()
    },
  }
}

const demoSpec: CommandSpec = {
  id: 'demo.run',
  description: 'run the demo',
  options: [
    new Option('--name <name>', 'name'),
    new Option('--count <n>', 'count'),
    new Option('--verbose', 'verbose'),
  ],
  arguments: [
    { name: 'target', description: 'target' },
  ],
  async run(ctx) {
    const name = ctx.requireString('name')
    return {
      data: {
        name,
        count: ctx.integer('count', 1, 1),
        verbose: ctx.flag('verbose'),
        target: ctx.args[0],
        dryRun: ctx.dryRun,
        argv: ctx.toArgv(),
      },
    }
  },
}

const groups = [
  {
    name: 'demo',
    description: 'demo commands',
    commands: [demoSpec],
  },
]

beforeEach(() => {
  process.exitCode = undefined
  delete process.env.DEVKIT_TEST_JSON
})

afterEach(() => {
  process.exitCode = undefined
})

describe('describeCli', () => {
  it('describes the configured identity and exit codes', () => {
    const described = describeCli({ config, version: '1.2.3', groups })
    expect(described.name).toBe('devkit-test')
    expect(described.version).toBe('1.2.3')
    expect(described.exitCodes.map(code => code.code)).toEqual([0, 1, 2, 3])
    expect(described.groups[0]?.commands[0]?.id).toBe('demo.run')
    expect(described.groups[0]?.commands[0]?.arguments[0]).toEqual({
      name: 'target',
      description: 'target',
      required: true,
    })
  })
})

describe('buildCli', () => {
  it('uses the configured name and description', () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    expect(program.name()).toBe('devkit-test')
    expect(program.description()).toBe('devkit test project')
  })

  it('registers describe as a normal command', () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    expect(program.commands.map(command => command.name())).toContain('describe')
  })
})

describe('describe command', () => {
  it('prints the tree as pretty JSON in human mode', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, ['describe'])
    }
    finally {
      io.restore()
    }

    expect(process.exitCode).toBe(0)
    const described = JSON.parse(io.out.join('')) as { name: string }
    expect(described.name).toBe('devkit-test')
    expect(io.out.join('')).toContain('\n  "version"')
  })

  it('returns a single envelope with --json', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, ['describe', '--json'])
    }
    finally {
      io.restore()
    }

    expect(process.exitCode).toBe(0)
    const lines = io.out.join('').trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      ok: true,
      command: 'describe',
      data: { name: 'devkit-test', version: '1.2.3' },
      meta: { version: '1.2.3' },
    })
  })
})

describe('runCli', () => {
  it('exits 0 on --help', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, ['--help'])
    }
    finally {
      io.restore()
    }
    expect(process.exitCode).toBe(0)
    expect(io.out.join('')).toContain('Usage:')
  })

  it('exits 2 on an unknown command', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, ['nope'])
    }
    finally {
      io.restore()
    }
    expect(process.exitCode).toBe(2)
  })

  it('writes a single JSON envelope and keeps logs off stdout', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, [
        'demo',
        'run',
        'target',
        '--name',
        'value',
        '--count',
        '3',
        '--verbose',
        '--json',
      ])
    }
    finally {
      io.restore()
    }

    expect(process.exitCode).toBe(0)
    const lines = io.out.join('').trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      ok: true,
      command: 'demo.run',
      data: {
        name: 'value',
        count: 3,
        verbose: true,
        target: 'target',
        argv: [
          'target',
          '--name',
          'value',
          '--count',
          '3',
          '--verbose',
        ],
      },
      error: null,
      meta: { mode: 'remote', dryRun: false, version: '1.2.3' },
    })
  })

  it('honors the implicit JSON env var', async () => {
    const implicit = createConfig({
      identity: { name: 'devkit-test', description: 'devkit test project', jsonEnvVar: 'DEVKIT_TEST_JSON' },
    })
    process.env.DEVKIT_TEST_JSON = '1'
    const program = buildCli({ config: implicit, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, [
        'demo',
        'run',
        'target',
        '--name',
        'value',
      ])
    }
    finally {
      io.restore()
    }
    expect(JSON.parse(io.out.join('').trim())).toMatchObject({ ok: true, command: 'demo.run' })
  })

  it('maps usage errors to exit code 2 inside the envelope', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, ['demo', 'run', 'target', '--json'])
    }
    finally {
      io.restore()
    }

    expect(process.exitCode).toBe(2)
    expect(JSON.parse(io.out.join('').trim())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' },
    })
  })

  it('marks dry-run in the envelope meta', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, [
        'demo',
        'run',
        'target',
        '--name',
        'value',
        '--json',
        '--dry-run',
      ])
    }
    finally {
      io.restore()
    }
    expect(JSON.parse(io.out.join('').trim())).toMatchObject({
      data: { dryRun: true },
      meta: { dryRun: true },
    })
  })

  it('writes human errors to stderr, not stdout', async () => {
    const failing: CommandSpec = {
      id: 'demo.fail',
      description: 'fail',
      async run() {
        throw new UsageError('bad input', { hint: 'fix the input' })
      },
    }
    const program = buildCli({
      config,
      version: '1.2.3',
      groups: [
        {
          name: 'demo',
          description: 'demo',
          commands: [failing],
        },
      ],
    })
    const io = capture()
    try {
      await runCli(program, ['demo', 'fail'])
    }
    finally {
      io.restore()
    }

    expect(process.exitCode).toBe(2)
    expect(io.out.join('')).toBe('')
    expect(io.err.join('')).toContain('bad input')
    expect(io.err.join('')).toContain('Next: fix the input')
  })
})

describe('describeCli option metadata', () => {
  it('includes the built-in commands and --no-input', () => {
    const described = describeCli({ config, version: '1.2.3', groups })
    expect(described.commands.map(command => command.id)).toEqual(
      expect.arrayContaining(['describe', 'completion', 'interactive']),
    )
    expect(described.globalOptions.map(option => option.flags)).toContain('--no-input')
  })

  it('reports required, variadic, negate and the attribute name', () => {
    const specs: CommandSpec = {
      id: 'demo.opts',
      description: 'options',
      options: [
        new Option('--url <url>', 'url'),
        new Option('--tag <tag...>', 'tags'),
        new Option('--no-color', 'negate'),
        new Option('--verbose', 'switch'),
      ],
      async run() {},
    }
    const described = describeCli({
      config,
      version: '1.2.3',
      groups: [
        {
          name: 'demo',
          description: 'demo',
          commands: [specs],
        },
      ],
    })
    const options = described.groups[0]?.commands[0]?.options ?? []
    expect(options.find(option => option.flags === '--url <url>')).toMatchObject({
      required: true,
      variadic: false,
      negate: false,
      attributeName: 'url',
    })
    expect(options.find(option => option.flags === '--tag <tag...>')?.variadic).toBe(true)
    expect(options.find(option => option.flags === '--no-color')).toMatchObject({
      negate: true,
      attributeName: 'color',
    })
    expect(options.find(option => option.flags === '--verbose')?.required).toBe(false)
  })
})

describe('buildCli host options', () => {
  it('registers interactive and completion as normal commands', () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    expect(program.commands.map(command => command.name())).toEqual(
      expect.arrayContaining(['describe', 'interactive', 'completion']),
    )
  })

  it('exposes --no-input as ctx.noInput', async () => {
    const seen: boolean[] = []
    const program = buildCli({
      config,
      version: '1.2.3',
      groups: [
        {
          name: 'demo',
          description: 'demo',
          commands: [
            {
              id: 'demo.check',
              description: 'check',
              async run(ctx) {
                seen.push(ctx.noInput)
              },
            },
          ],
        },
      ],
    })
    const io = capture()
    try {
      await runCli(program, ['demo', 'check', '--no-input'])
      await runCli(program, ['demo', 'check'])
    }
    finally {
      io.restore()
    }
    expect(seen).toEqual([true, false])
  })

  it('accepts a host without env and skips the banner', async () => {
    const host = defineCliHost({
      identity: { name: 'tools', description: 'standalone tools' },
    })
    const program = buildCli({ config: host, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, [
        'demo',
        'run',
        'target',
        '--name',
        'value',
      ])
    }
    finally {
      io.restore()
    }
    expect(process.exitCode).toBe(0)
    expect(io.err.join('')).not.toContain('remote mode')
    // No env section means no `loadEnvFile`, so nothing else writes to stderr.
    expect(io.err.join('')).toBe('')
  })

  it('reports meta.mode remote for a host without env', async () => {
    const host = defineCliHost({
      identity: { name: 'tools', description: 'tools' },
    })
    const program = buildCli({ config: host, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, [
        'demo',
        'run',
        'target',
        '--name',
        'value',
        '--json',
      ])
    }
    finally {
      io.restore()
    }
    expect(JSON.parse(io.out.join('').trim())).toMatchObject({
      meta: { mode: 'remote' },
    })
  })

  it('can suppress the banner without suppressing env loading', async () => {
    const program = buildCli({
      config,
      version: '1.2.3',
      groups,
      banner: false,
    })
    const io = capture()
    try {
      await runCli(program, [
        'demo',
        'run',
        'target',
        '--name',
        'value',
      ])
    }
    finally {
      io.restore()
    }
    expect(io.err.join('')).not.toContain('remote mode')
  })

  it('opens the picker on an empty argv only when opted in and interactive', async () => {
    const interactive = createConfig({
      identity: { name: 'devkit-test', description: 'devkit test project', interactive: true },
    })
    const program = buildCli({ config: interactive, version: '1.2.3', groups })
    const io = capture()
    try {
      // Not a TTY under vitest, so the guard rejects instead of hanging.
      await runCli(program, ['interactive'])
    }
    finally {
      io.restore()
    }
    expect(process.exitCode).toBe(2)
    expect(io.err.join('')).toContain('interactive mode needs an interactive terminal')
  })

  it('keeps bare invocation as help when interactive is not enabled', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, [])
    }
    finally {
      io.restore()
    }
    expect(process.exitCode).toBe(0)
    expect(io.err.join('')).toContain('Usage:')
  })

  it('rejects interactive with --json', async () => {
    const program = buildCli({ config, version: '1.2.3', groups })
    const io = capture()
    try {
      await runCli(program, ['interactive', '--json'])
    }
    finally {
      io.restore()
    }
    expect(process.exitCode).toBe(2)
    expect(JSON.parse(io.out.join('').trim())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' },
    })
  })
})
