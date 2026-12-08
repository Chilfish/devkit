import type { KeyReader, Terminal } from './prompt'
/**
 * Interactive command picker: a three-step UI over the existing runtime.
 *
 * This module never parses argv and never spawns a process. It reads the same
 * `CliDescription` that `describe` prints, composes an argv, shows it, and hands
 * it back to the caller's `execute` callback, which re-enters `buildCli` +
 * `runCli`. That keeps `--json`, exit codes, the envelope and the banner on the
 * normal path instead of duplicating them here.
 */
import type { CliDescription, DescribeCommand } from './runtime'
import { clamp, confirm, PromptCancel, select, subsequence, text, withPrompt } from './prompt'

/** Commands the picker must not offer: they are how you navigate, not what you run. */
const INTERNAL_COMMANDS = new Set([
  'describe',
  'interactive',
  'completion',
  'help',
])

export interface PaletteEntry {
  /** Full command id, e.g. `dev.db`. */
  id: string
  /** Group label; empty for root commands. */
  group: string
  description: string
  command: DescribeCommand
}

export interface FormAnswer {
  /** Option key or argument name. */
  key: string
  value: string
}

/** Prompt surface, injectable so tests drive answers without a TTY. */
export interface PromptApi {
  select: typeof select
  text: typeof text
  confirm: typeof confirm
}

const defaultPrompt: PromptApi = { select, text, confirm }

/** Flatten the described tree into the picker list, grouped and ordered. */
export function paletteEntries(description: CliDescription): PaletteEntry[] {
  const entries: PaletteEntry[] = []
  for (const command of description.commands) {
    const leaf = command.id.split('.').at(-1) ?? command.id
    if (INTERNAL_COMMANDS.has(leaf))
      continue
    entries.push({
      id: command.id,
      group: '',
      description: command.description,
      command,
    })
  }
  for (const group of description.groups) {
    for (const command of group.commands) {
      const leaf = command.id.split('.').at(-1) ?? command.id
      if (INTERNAL_COMMANDS.has(leaf))
        continue
      entries.push({
        id: command.id,
        group: group.name,
        description: command.description,
        command,
      })
    }
  }
  return entries
}

/** Picker label: `dev / db` with the description as the hint. */
export function paletteLabel(entry: PaletteEntry): string {
  const path = entry.id.replaceAll('.', ' / ')
  return path.length > 0
    ? path
    : entry.id
}

/** Long flag token for argv, e.g. `-p, --port <n>` → `--port`. */
export function optionToken(flags: string): string {
  const parts = flags.split(/[\s,|]+/).filter(Boolean)
  const long = parts.find(part => part.startsWith('--')) ?? parts[0] ?? flags
  return long.replace(/[<[].*$/, '')
}

/** Options and arguments that need a value before the command can run. */
export function requiredInputs(command: DescribeCommand): {
  arguments: DescribeCommand['arguments']
  options: DescribeCommand['options']
} {
  return {
    arguments: command.arguments.filter(argument => argument.required),
    options: command.options.filter(option => option.required && option.default === undefined),
  }
}

/** Build argv from the command id plus collected answers, in declaration order. */
export function composeArgv(command: DescribeCommand, answers: readonly FormAnswer[]): string[] {
  const argv = command.id.split('.')
  const byKey = new Map(answers.map(answer => [answer.key, answer.value]))
  for (const argument of command.arguments) {
    const value = byKey.get(argument.name)
    if (value !== undefined && value.length > 0)
      argv.push(value)
  }
  for (const option of command.options) {
    const value = byKey.get(option.attributeName)
    if (value === undefined)
      continue
    if (option.required)
      argv.push(optionToken(option.flags), value)
    else if (value === 'true')
      argv.push(optionToken(option.flags))
  }
  return argv
}

/** Copy-pasteable line shown before running, so the picker teaches the syntax. */
export function formatCommandLine(binary: string, argv: readonly string[]): string {
  return [
    binary,
    ...argv.map(quoteIfNeeded),
  ].join(' ')
}

function quoteIfNeeded(value: string): string {
  return /[\s"'\\$`]/.test(value)
    ? `"${value.replaceAll('"', '\\"')}"`
    : value
}

export interface InteractiveDeps {
  /** Command tree to display; call `describeCli({...})` for it. */
  description: CliDescription
  /** CLI binary name, used in the review line. */
  binary: string
  /** Re-enter the normal runtime with the composed argv. */
  execute: (argv: string[]) => Promise<void>
  /** Injected prompts for tests. */
  prompt?: PromptApi
  /** Terminal used for the plain-text review block. */
  terminal?: Pick<Terminal, 'write' | 'columns'>
}

export interface InteractiveIo {
  reader: KeyReader
  terminal: Terminal
}

/**
 * Walk the three steps and run the chosen command.
 *
 * Returns `false` when the user cancelled before executing anything, so the
 * caller can turn that into exit code 0 without a stack trace.
 *
 * `io` is optional: without it a real raw-mode key reader is used, so a host can
 * call `runInteractive(deps)` directly without importing prompt internals.
 */
export async function runInteractive(deps: InteractiveDeps, io?: InteractiveIo): Promise<boolean> {
  const prompts = deps.prompt ?? defaultPrompt
  const entries = paletteEntries(deps.description)
  if (entries.length === 0)
    return false

  if (!io)
    return withPrompt((reader, terminal) => runInteractive(deps, { reader, terminal }))

  const { reader, terminal } = io

  try {
    const chosen = entries.length === 1 && entries[0]
      ? entries[0]
      : await prompts.select<PaletteEntry>({
          message: 'Select a command',
          terminal,
          reader,
          options: entries.map(entry => ({
            label: paletteLabel(entry),
            hint: clamp(entry.description, Math.max(20, terminal.columns - paletteLabel(entry).length - 6)),
            value: entry,
          })),
        })

    const answers: FormAnswer[] = []
    const inputs = requiredInputs(chosen.command)

    for (const argument of inputs.arguments) {
      const value = await prompts.text({
        message: `${argument.name}: ${argument.description}`,
        terminal,
        reader,
      })
      if (value.length > 0)
        answers.push({ key: argument.name, value })
    }

    for (const option of inputs.options) {
      if (option.choices && option.choices.length > 0) {
        const value = await prompts.select<string>({
          message: `${optionToken(option.flags)}: ${option.description}`,
          terminal,
          reader,
          options: option.choices.map(choice => ({ label: choice, value: choice })),
        })
        answers.push({ key: option.attributeName, value })
        continue
      }
      const value = await prompts.text({
        message: `${optionToken(option.flags)}: ${option.description}`,
        terminal,
        reader,
      })
      if (value.length > 0)
        answers.push({ key: option.attributeName, value })
    }

    const argv = composeArgv(chosen.command, answers)
    const line = formatCommandLine(deps.binary, argv)
    const out = deps.terminal ?? terminal
    out.write(`\n  ${line}\n\n`)

    const run = await prompts.confirm({
      message: 'Run it?',
      terminal,
      reader,
    })
    if (!run)
      return false

    await deps.execute(argv)
    return true
  }
  catch (error) {
    if (error instanceof PromptCancel)
      return false
    throw error
  }
}

/** Re-exported so callers can keep the filter in one place. */
export { subsequence }
