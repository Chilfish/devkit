/**
 * What the CLI runtime needs from a host, and nothing more.
 *
 * `DevkitConfig` satisfies this interface, so dev-stack projects keep passing
 * `defineDevkit(...)` output unchanged. Hosts without an environment layer, a
 * database or object storage pass `defineCliHost(...)` instead and get the same
 * machine contract (`--json` envelope, exit codes, `describe`) without the dev
 * stack.
 */

/** Identity plus the optional infrastructure sections the runtime can use. */
export interface CliHost {
  readonly identity: {
    readonly name: string
    readonly description: string
    readonly helpHint: string
    readonly jsonEnvVar?: string
    /** Launch the picker on a bare invocation. Defaults to false. */
    readonly interactive?: boolean
  }
  /** Env files to layer. Omit to skip `loadEnvFile` and the banner. */
  readonly env?: {
    readonly file: string
    readonly localFlag: string
  }
  /** Database addressing, used only for `meta.mode` and the banner. */
  readonly database?: {
    readonly localUrl: string
    readonly proxyEndpoint: string
    readonly migrations: string
  }
  /** Storage addressing, used only for the banner. */
  readonly storage?: {
    readonly bucket?: string
    readonly publicBaseEnv?: string
  }
}

export interface CliHostInput {
  identity: {
    name: string
    description: string
    helpHint?: string
    jsonEnvVar?: string
    interactive?: boolean
  }
  env?: {
    file?: string
    localFlag?: string
  }
  database?: {
    localUrl: string
    proxyEndpoint: string
    migrations: string
  }
  storage?: {
    bucket?: string
    publicBaseEnv?: string
  }
}

/** Thrown for an invalid host definition; `field` points at the exact location. */
export class CliHostError extends Error {
  readonly code = 'INVALID_HOST'
  readonly field: string

  constructor(field: string, message: string) {
    super(`Invalid host ${field}: ${message}`)
    this.name = 'CliHostError'
    this.field = field
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0)
    throw new CliHostError(field, 'must be a non-empty string')
  return value
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined)
    return undefined
  return requireString(value, field)
}

/**
 * Validate and freeze a host definition without the dev-stack sections.
 *
 * Only `identity` is required; a host that passes `env` gets environment
 * loading and the banner, and a host that passes `database` gets a truthful
 * `meta.mode`. Everything is optional so a plain tool collection can use the
 * runtime as-is.
 */
export function defineCliHost(input: CliHostInput): CliHost {
  const name = requireString(input.identity?.name, 'identity.name')
  const description = requireString(input.identity?.description, 'identity.description')
  const helpHint = optionalString(input.identity?.helpHint, 'identity.helpHint') ?? `bun run ${name}`
  const jsonEnvVar = optionalString(input.identity?.jsonEnvVar, 'identity.jsonEnvVar')

  const file = optionalString(input.env?.file, 'env.file') ?? '.env'
  const localFlag = optionalString(input.env?.localFlag, 'env.localFlag') ?? 'LOCAL'

  const hasDatabase = input.database !== undefined
  const localUrl = hasDatabase
    ? requireString(input.database?.localUrl, 'database.localUrl')
    : undefined
  const proxyEndpoint = hasDatabase
    ? requireString(input.database?.proxyEndpoint, 'database.proxyEndpoint')
    : undefined
  const migrations = hasDatabase
    ? requireString(input.database?.migrations, 'database.migrations')
    : undefined

  const bucket = optionalString(input.storage?.bucket, 'storage.bucket')
  const publicBaseEnv = optionalString(input.storage?.publicBaseEnv, 'storage.publicBaseEnv')

  const host: CliHost = {
    identity: {
      name,
      description,
      helpHint,
      ...(jsonEnvVar
        ? { jsonEnvVar }
        : {}),
      ...(input.identity?.interactive === true
        ? { interactive: true }
        : {}),
    },
    ...(input.env
      ? {
          env: { file, localFlag },
        }
      : {}),
    ...(localUrl && proxyEndpoint && migrations
      ? {
          database: { localUrl, proxyEndpoint, migrations },
        }
      : {}),
    ...(bucket || publicBaseEnv
      ? {
          storage: {
            ...(bucket
              ? { bucket }
              : {}),
            ...(publicBaseEnv
              ? { publicBaseEnv }
              : {}),
          },
        }
      : {}),
  }

  return deepFreeze(host)
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const nested of Object.values(value))
      deepFreeze(nested)
    Object.freeze(value)
  }
  return value
}
