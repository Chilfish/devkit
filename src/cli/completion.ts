/**
 * Shell completion generated from the described command tree.
 *
 * The same `CliDescription` that feeds `describe` and the interactive picker
 * feeds these scripts, so a command that exists is completable and vice versa.
 */
import type { CliDescription } from './runtime'

export type CompletionShell = 'bash' | 'zsh' | 'fish'

/** Top-level words: group names and root command ids. */
function topLevelWords(description: CliDescription): string[] {
  const words = new Set<string>()
  for (const group of description.groups) words.add(group.name)
  for (const command of description.commands) {
    const [head] = command.id.split('.')
    if (head)
      words.add(head)
  }
  return [...words].sort()
}

/** Subcommands of a group, or long options of a leaf command. */
function subWords(description: CliDescription, head: string): string[] {
  const group = description.groups.find(item => item.name === head)
  if (group)
    return group.commands.map(command => command.id.split('.').at(-1) ?? command.id).sort()

  const leaf = [
    ...description.commands,
    ...description.groups.flatMap(item => item.commands),
  ]
    .find(command => command.id === head)
  if (!leaf)
    return []
  return leaf.options
    .map(option => option.flags.split(/[\s,|]+/).find(part => part.startsWith('--')))
    .filter((flag): flag is string => Boolean(flag))
    .sort()
}

/** Long options of the leaf reached by `group sub`, as `group.sub` ids. */
function leafOptions(description: CliDescription): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const group of description.groups) {
    for (const command of group.commands) {
      map.set(`${group.name}.${command.id.split('.').at(-1) ?? command.id}`, subWords(description, command.id))
    }
  }
  for (const command of description.commands)
    map.set(command.id, subWords(description, command.id))
  return map
}

/** Group → subcommand words, reused by all three shells. */
function tree(description: CliDescription): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const word of topLevelWords(description))
    map.set(word, subWords(description, word))
  return map
}

/** POSIX single-quote a value for embedding in a generated script. */
function shellQuote(value: string): string {
  return `'${value.replaceAll('\'', `'\\''`)}'`
}

function bashScript(binary: string, description: CliDescription): string {
  const words = topLevelWords(description)
  const fn = `_${binary.replaceAll(/\W/g, '_')}_complete`
  const groupCases = [
    ...tree(description),
  ]
    .filter(([head]) => description.groups.some(group => group.name === head))
    .map(([head, subs]) => `    ${head}) opts="${subs.join(' ')}" ;;`)
    .join('\n')
  const leafCases = [
    ...leafOptions(description),
  ]
    .filter(([, options]) => options.length > 0)
    .map(([path, options]) => `    ${path}) opts="${options.join(' ')}" ;;`)
    .join('\n')
  return `# ${binary} completion for bash
# Install: ${binary} completion bash > ~/.local/share/bash-completion/completions/${binary}
${fn}() {
  local cur opts
  cur="\${COMP_WORDS[COMP_CWORD]}"
  opts=""
  if [ "\${COMP_CWORD}" -eq 1 ]; then
    opts="${words.join(' ')}"
  elif [ "\${COMP_CWORD}" -eq 2 ]; then
    case "\${COMP_WORDS[1]}" in
${groupCases}
    esac
  else
    case "\${COMP_WORDS[1]}.\${COMP_WORDS[2]}" in
${leafCases}
    esac
  fi
  COMPREPLY=( $(compgen -W "\${opts}" -- "\${cur}") )
}
complete -F ${fn} ${shellQuote(binary)}
`
}

function zshScript(binary: string, description: CliDescription): string {
  const fn = `_${binary.replaceAll(/\W/g, '_')}`
  const roots = topLevelWords(description).join(' ')
  const groupCases = [
    ...tree(description),
  ]
    .map(([head, subs]) => `    ${head}) _values 'subcommand' ${subs.map(sub => shellQuote(sub)).join(' ')} ;;`)
    .join('\n')
  const leafCases = [
    ...leafOptions(description),
  ]
    .filter(([, options]) => options.length > 0)
    .map(([path, options]) => `    ${path}) _values 'option' ${options.map(option => shellQuote(option)).join(' ')} ;;`)
    .join('\n')
  return `#compdef ${binary}
# ${binary} completion for zsh
# Install: ${binary} completion zsh > "\${fpath[1]}/_${binary}"
${fn}() {
  local -a subcommands options
  if (( CURRENT == 2 )); then
    subcommands=(${roots})
    _describe 'command' subcommands
    return
  fi
  case "\${words[2]}.\${words[3]}" in
${leafCases}
    *)
      case "\${words[2]}" in
${groupCases}
      esac
      ;;
  esac
}
compdef ${fn} ${shellQuote(binary)}
`
}

function fishScript(binary: string, description: CliDescription): string {
  const name = shellQuote(binary)
  const lines: string[] = [`# ${binary} completion for fish`, `# Install: ${binary} completion fish > ~/.config/fish/completions/${binary}.fish`]
  for (const command of description.commands) {
    const parts = command.id.split('.')
    lines.push(`complete -c ${name} -f -n '__fish_use_subcommand' -a ${shellQuote(parts[0] ?? command.id)} -d ${shellQuote(command.description)}`)
  }
  for (const group of description.groups) {
    lines.push(`complete -c ${name} -f -n '__fish_use_subcommand' -a ${shellQuote(group.name)} -d ${shellQuote(group.description)}`)
    for (const command of group.commands) {
      const leaf = command.id.split('.').at(-1) ?? command.id
      lines.push(`complete -c ${name} -f -n '__fish_seen_subcommand_from ${group.name}' -a ${shellQuote(leaf)} -d ${shellQuote(command.description)}`)
      for (const option of command.options) {
        const long = option.flags.split(/[\s,|]+/).find(part => part.startsWith('--'))
        if (!long)
          continue
        const flag = long.replace(/[<[].*$/, '')
        lines.push(`complete -c ${name} -n '__fish_seen_subcommand_from ${group.name}' -l ${flag.replace(/^--/, '')} -d ${shellQuote(option.description)}`)
      }
    }
  }
  return `${lines.join('\n')}\n`
}

/** Render the completion script for one shell. */
export function completionScript(shell: CompletionShell, description: CliDescription): string {
  const binary = description.name
  if (shell === 'bash')
    return bashScript(binary, description)
  if (shell === 'zsh')
    return zshScript(binary, description)
  return fishScript(binary, description)
}

/** Every leaf command id, for "did you mean" suggestions. */
function commandIds(description: CliDescription): string[] {
  return [
    ...description.commands.map(command => command.id),
    ...description.groups.flatMap(group => group.commands.map(command => command.id)),
  ]
}

/** Levenshtein distance, bounded by the shorter string. */
function distance(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  let previous = Array.from({ length: cols }, (_, index) => index)
  for (let row = 1; row < rows; row += 1) {
    const current = [row]
    for (let col = 1; col < cols; col += 1) {
      const cost = a[row - 1] === b[col - 1]
        ? 0
        : 1
      current[col] = Math.min(
        (current[col - 1] as number) + 1,
        (previous[col] as number) + 1,
        (previous[col - 1] as number) + cost,
      )
    }
    previous = current
  }
  return previous[cols - 1] as number
}

/**
 * Closest command ids for an unrecognized input.
 *
 * Used to turn "unknown command" into a next step without running anything the
 * user did not type.
 */
export function suggestCommands(input: string, description: CliDescription): string[] {
  const normalized = input.trim().replace(/\s+/g, '.').toLowerCase()
  if (normalized.length === 0)
    return []
  return commandIds(description)
    .map(id => ({
      id,
      score: distance(normalized, id.toLowerCase()),
    }))
    .filter(item => item.score <= Math.max(2, Math.floor(normalized.length / 3)))
    .sort((a, b) => a.score - b.score)
    .slice(0, 3)
    .map(item => item.id)
}
