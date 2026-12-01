import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import type * as ZcodeAppServer from '../../app-server/zcode-app-server-connection'
import { createZcodeModelCatalogProbe } from './zcode-model-catalog-probe'

const peer = vi.hoisted(
  (): {
    script: string
    connection: ZcodeAppServerConnection | null
    firstAsk: PromiseWithResolvers<void>
    credentialAsk: PromiseWithResolvers<void>
  } => ({
    script: '',
    connection: null,
    firstAsk: Promise.withResolvers<void>(),
    credentialAsk: Promise.withResolvers<void>()
  })
)

vi.mock('../launch/zcode-headless-launch', () => ({
  zcodeHeadlessLaunch: async () => ({
    command: process.execPath,
    args: [peer.script],
    env: {}
  })
}))

vi.mock('../../app-server/zcode-app-server-connection', async (importOriginal) => {
  const original = await importOriginal<typeof ZcodeAppServer>()
  return {
    ...original,
    spawnZcodeAppServerConnection: async (
      ...[launch, handlers]: Parameters<typeof original.spawnZcodeAppServerConnection>
    ) => {
      const connection = await original.spawnZcodeAppServerConnection(launch, {
        ...handlers,
        onServerRequest: (request) => {
          handlers?.onServerRequest?.(request)
          if (request.id === 'startup') {
            peer.firstAsk.resolve()
          }
          if (request.id === 'credentials') {
            peer.credentialAsk.resolve()
          }
        }
      })
      peer.connection = connection
      // Hold spawn completion until the real transport has delivered an early frame.
      await peer.firstAsk.promise
      return connection
    }
  }
})

let root: string | null = null

afterEach(async () => {
  await peer.connection?.close()
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
  peer.connection = null
  peer.firstAsk = Promise.withResolvers<void>()
  peer.credentialAsk = Promise.withResolvers<void>()
})

async function probePeer() {
  root = await mkdtemp(join(tmpdir(), 'orca-zcode-catalog-race-'))
  peer.script = join(root, 'catalog-peer.mjs')
  await writeFile(
    peer.script,
    `
import { createInterface } from 'node:readline'
const write = frame => process.stdout.write(JSON.stringify(frame) + '\\n')
const ask = id => write({ id, method: 'session/requestRuntimePreferences', params: {} })
const answered = []
ask('startup')
createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line)
  if (!frame.method) {
    if (frame.result?.memoryEnabled === false) answered.push(frame.id)
    return
  }
  if (frame.method === 'smoke/credentials') { ask('credentials'); return }
  if (frame.method === 'session/create') {
    write({ id: frame.id, result: { session: { sessionId: 'catalog' } } })
    return
  }
  if (frame.method === 'session/subscribe') {
    const available = answered.join(',') === 'startup,credentials'
      ? [{ ref: { providerId: 'fixture', modelId: 'no-generation' } }]
      : []
    write({ id: frame.id, result: { snapshot: { settings: { model: { available } } } } })
  }
})
`
  )
  return { variable: 'ZCODE_HOME', path: root }
}

it('answers requests received before spawn completion and during credential lookup in order', async () => {
  const home = await probePeer()
  const probe = createZcodeModelCatalogProbe({
    resolveEnvironment: async () => ({}),
    resolveChatCredentials: async () => {
      peer.connection?.notify('smoke/credentials')
      await peer.credentialAsk.promise
      return null
    }
  })
  const result = await probe(home, { cwd: home.path })
  expect(result.models.map((model) => model.id)).toEqual(['fixture/no-generation'])
  expect(peer.connection?.closed).toBe(true)
})

it('reaps the already spawned process when credential lookup fails', async () => {
  const home = await probePeer()
  const probe = createZcodeModelCatalogProbe({
    resolveEnvironment: async () => ({}),
    resolveChatCredentials: async () => {
      throw new Error('credential lookup failed')
    }
  })
  await expect(probe(home, { cwd: home.path })).rejects.toThrow('credential lookup failed')
  expect(peer.connection?.closed).toBe(true)
  expect(peer.connection?.closeResult?.root).toBe('exited')
})
