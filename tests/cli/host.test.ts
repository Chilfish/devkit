import { describe, expect, it } from 'vitest'
import { CliHostError, defineCliHost } from '../../src/cli/host'
import { createConfig } from '../testkit/config'

describe('defineCliHost', () => {
  it('requires only identity', () => {
    const host = defineCliHost({
      identity: { name: 'tools', description: 'standalone tools' },
    })
    expect(host.identity).toEqual({
      name: 'tools',
      description: 'standalone tools',
      helpHint: 'bun run tools',
    })
    expect(host.env).toBeUndefined()
    expect(host.database).toBeUndefined()
    expect(host.storage).toBeUndefined()
  })

  it('keeps the env section but drops database defaults when absent', () => {
    const host = defineCliHost({
      identity: { name: 'tools', description: 'tools' },
      env: { file: '.env.local' },
    })
    expect(host.env).toEqual({ file: '.env.local', localFlag: 'LOCAL' })
    expect(host.database).toBeUndefined()
  })

  it('accepts an explicit database and storage section', () => {
    const host = defineCliHost({
      identity: { name: 'tools', description: 'tools' },
      database: {
        localUrl: 'postgres://localhost:5432/tools',
        proxyEndpoint: 'http://127.0.0.1:4444/sql',
        migrations: 'drizzle',
      },
      storage: { bucket: 'b' },
    })
    expect(host.database?.migrations).toBe('drizzle')
    expect(host.storage).toEqual({ bucket: 'b' })
  })

  it('carries the interactive opt-in only when true', () => {
    const off = defineCliHost({
      identity: { name: 'a', description: 'a' },
    })
    expect(off.identity).not.toHaveProperty('interactive')
    const on = defineCliHost({
      identity: { name: 'a', description: 'a', interactive: true },
    })
    expect(on.identity.interactive).toBe(true)
  })

  it('rejects an empty name with the field path', () => {
    try {
      defineCliHost({
        identity: { name: '  ', description: 'x' },
      })
      expect.unreachable('should have thrown')
    }
    catch (error) {
      expect(error).toBeInstanceOf(CliHostError)
      expect((error as CliHostError).field).toBe('identity.name')
    }
  })

  it('is assignable from defineDevkit output', () => {
    const config = createConfig()
    // A dev-stack config must satisfy the narrow host contract structurally.
    const host: Parameters<typeof defineCliHost>[0] = {
      identity: {
        name: config.identity.name,
        description: config.identity.description,
        helpHint: config.identity.helpHint,
      },
      env: config.env,
      database: config.database,
      storage: config.storage,
    }
    expect(defineCliHost(host).identity.name).toBe('devkit-test')
  })

  it('freezes the result', () => {
    const host = defineCliHost({
      identity: { name: 'a', description: 'a' },
    })
    expect(Object.isFrozen(host)).toBe(true)
    expect(Object.isFrozen(host.identity)).toBe(true)
  })
})
