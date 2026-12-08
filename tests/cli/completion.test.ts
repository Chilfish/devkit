import type { CliDescription, DescribeCommand } from '../../src/cli/index'
import { describe, expect, it } from 'vitest'
import { completionScript, suggestCommands } from '../../src/cli/index'

function command(id: string, options: string[] = []): DescribeCommand {
  return {
    id,
    description: `${id} description`,
    arguments: [],
    options: options.map(flags => ({
      flags,
      description: `${flags} description`,
      required: flags.includes('<'),
      variadic: false,
      negate: false,
      attributeName: flags.split(/[\s,]+/).at(-1)?.replace(/[<>]/g, '') ?? 'x',
    })),
  }
}

const tree: CliDescription = {
  name: 'tools',
  version: '1.0.0',
  exitCodes: [],
  globalOptions: [],
  commands: [
    command('describe'),
  ],
  groups: [
    {
      name: 'dev',
      description: 'dev group',
      commands: [
        command('dev.db', ['--url <url>']),
        command('dev.proxy', ['--port <n>']),
      ],
    },
  ],
}

describe('completionScript', () => {
  it('emits a bash function with three levels and the install hint', () => {
    const script = completionScript('bash', tree)
    expect(script).toContain('_tools_complete()')
    expect(script).toContain('opts="describe dev"')
    expect(script).toContain('dev) opts="db proxy"')
    expect(script).toContain('dev.db) opts="--url"')
    expect(script).toContain('complete -F _tools_complete \'tools\'')
  })

  it('emits a zsh compdef', () => {
    const script = completionScript('zsh', tree)
    expect(script).toContain('#compdef tools')
    expect(script).toContain('compdef _tools \'tools\'')
    expect(script).toContain('dev.db) _values')
  })

  it('emits fish complete lines for groups, subcommands and options', () => {
    const script = completionScript('fish', tree)
    expect(script).toContain('complete -c \'tools\' -f -n \'__fish_use_subcommand\' -a \'dev\'')
    expect(script).toContain('__fish_seen_subcommand_from dev\' -a \'db\'')
    expect(script).toContain('-l url')
  })

  it('single-quotes the binary name in every shell', () => {
    for (const shell of ['bash', 'zsh', 'fish'] as const) {
      const script = completionScript(shell, { ...tree, name: 'my-tools' })
      expect(script).toContain('\'my-tools\'')
    }
  })
})

describe('suggestCommands', () => {
  it('suggests the closest command for a near-miss', () => {
    expect(suggestCommands('dev dbb', tree)).toContain('dev.db')
  })

  it('returns nothing for a wildly different input', () => {
    expect(suggestCommands('zzzzzzzzzz', tree)).toEqual([])
  })

  it('returns nothing for empty input', () => {
    expect(suggestCommands('   ', tree)).toEqual([])
  })
})
