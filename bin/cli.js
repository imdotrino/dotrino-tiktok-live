#!/usr/bin/env node
/**
 * dotrino-tiktok-live — el chat y los regalos de tu directo de TikTok, en gridgame.
 *
 *   dotrino-tiktok-live enroll '<invitación>'      lo empareja como un aparato de tu cuenta
 *   dotrino-tiktok-live info [--json]              qué aparato es
 *   dotrino-tiktok-live serve --user <usuario>     lee tu directo mientras corre
 */
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { startRemoteAgent } from '@dotrino/remote-agent/agent'
import { enroll, parseQr, loadLink, dataDir, identityFromLink } from '@dotrino/remote-agent/link'
import { deviceInfo, formatDeviceInfo } from '@dotrino/vault/device-info'
import { watchDependencies } from '@dotrino/update/deps'
import { createReputationClient } from '@dotrino/reputation'
import { APP, LABEL, audienceOf } from '../src/protocol.js'
import { readStreamer } from '../src/config.js'
import { LinkBook } from '../src/links.js'
import { createHub } from '../src/hub.js'
import { requestChecker } from '../src/request.js'
import { watchLive } from '../src/live.js'
import { codeError, describe } from '../src/errors.js'

const { version } = createRequire(import.meta.url)('../package.json')
const [cmd, ...args] = process.argv.slice(2)
const dir = process.env.TIKTOK_LIVE_DIR || dataDir('dotrino-tiktok-live')
const log = console.log

/**
 * La conexión de la app `gridgame`: la MISMA llave que el agente, en otra conexión, como quien
 * tiene el messenger y gridgame abiertos a la vez. Hace falta porque el sobre lleva la app
 * dentro y gridgame solo abre los suyos.
 * @param {any} link
 */
async function gridgameClient (link) {
  const [{ WebSocketProxyClient, identitySealing, importEncPrivate }, { keyIdentity }, { signWithDevice }] = await Promise.all([
    import('@dotrino/proxy-client'), import('@dotrino/identity/e2e'), import('@dotrino/identity/capabilities')
  ])
  if (!link.enc?.publickey || !link.enc?.privateJwk) throw codeError('no-encryption-key', 'this link has no encryption key: enroll the agent again')
  const privateKey = await importEncPrivate(link.enc.privateJwk)
  const transport = identityFromLink(link, { dir }).transport
  const client = new WebSocketProxyClient({
    url: link.proxy || undefined, app: APP, autoReconnect: true, maxReconnectAttempts: 100000, reconnectDelay: 4000,
    requireSealed: true,
    myEncPub: link.enc.publickey,
    sealing: identitySealing(keyIdentity({ encPub: link.enc.publickey, privateKey }), { app: APP }),
    // LA ESCALERA COMPLETA (CLAUDE.md, regla dura 2026-12-08).
    bluetooth: true, lan: true,
    // No abre canales directos con extraños: lo que lleva son mensajes cortos.
    acceptDirectFrom: () => false
  })
  if (transport) client.setTransport(transport)
  await client.connect()
  const identify = () => client.identifyAs({ publickey: link.device.publickey, sign: (/** @type {object} */ d) => signWithDevice({ privateJwk: link.device.privateJwk, data: d }) })
  await identify()
  client.on('token', () => { identify().catch((e) => log(`[tiktok-live] identify failed: ${describe(e)}`)) })
  return client
}

async function serve () {
  const streamer = readStreamer(process.env, args)
  const link = loadLink(dir)
  if (!link) throw codeError('not-enrolled', `run \`dotrino-tiktok-live enroll <invite>\` first (dir ${dir})`)
  const agent = await startRemoteAgent({ label: LABEL, product: LABEL, version, dir })
  const id = identityFromLink(loadLink(dir) || link, { dir })
  // A nombre de quién firma: la CUENTA (el `profileId` de la cadena), no el aparato.
  const signed = await id.signData({ probe: true })
  const myProfile = signed.profileId
  if (!myProfile) throw codeError('no-chain', 'this agent cannot prove which account it belongs to (no sealer chain): enroll it again')
  const registry = createReputationClient({
    signData: async (d) => {
      const r = await id.signData(d)
      if (!r.chain) throw codeError('no-chain', 'this agent cannot prove which account it belongs to (no sealer chain)')
      return { signature: r.signature, publickey: r.publickey, chain: /** @type {object[]} */ (r.chain) }
    },
    getPublicKeyJwk: async () => myProfile
  })
  const client = await gridgameClient(loadLink(dir) || link)
  const book = new LinkBook(dir)
  const hub = createHub({
    streamer, myProfile, book, registry, log,
    signReceipt: async (data) => {
      const r = await id.signData(data)
      if (!r.chain) throw codeError('no-chain', 'this agent cannot prove which account it belongs to (no sealer chain)')
      return { data, signature: r.signature, publickey: r.publickey, chain: r.chain }
    },
    send: (pub, payload) => client.sendSealed([pub], payload),
    checkRequest: requestChecker(audienceOf(link.device.publickey))
  })
  client.on('message', (/** @type {string} */ from, /** @type {any} */ payload, /** @type {any} */ meta) => {
    // Solo lo sellado, y de quien el sobre dice que es.
    const pub = meta?.fromPubkey || client.pubkeyOfToken?.(from)
    if (!meta?.sealed || typeof pub !== 'string') return
    hub.onMessage(pub, payload).catch((e) => log(`[tiktok-live] message not handled: ${describe(e)}`))
  })
  const live = watchLive({ streamer, log, onStatus: hub.setConnected, onEvent: (e) => { hub.onLiveEvent(e).catch((err) => log(`[tiktok-live] event not handled: ${describe(err)}`)) } })
  log(`[tiktok-live] ${version} · @${streamer} · agent ${agent.machineId}`)
  watchDependencies({ dir: fileURLToPath(new URL('..', import.meta.url)), match: /^@dotrino\//, name: LABEL, log })
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { live.stop(); client.close?.(); agent.close(); process.exit(0) })
}

try {
  if (cmd === 'serve') await serve()
  else if (cmd === 'enroll' && args[0]) {
    await enroll({
      qr: await parseQr(args[0]), dir, label: LABEL,
      onChallenge: ({ deviceId, code }) => log(`aparato ${deviceId} · aprueba en la bóveda con:  dotrino-vault approve ${code}`)
    })
    log('enrolado')
    process.exit(0)
  } else if (cmd === 'info') {
    const link = loadLink(dir)
    if (!link) throw codeError('not-enrolled', `not enrolled (dir ${dir})`)
    const i = await deviceInfo(link, { kind: LABEL, name: LABEL, version, dir })
    log(args.includes('--json') ? JSON.stringify(i, null, 2) : formatDeviceInfo(i))
  } else {
    console.error(`uso: dotrino-tiktok-live serve --user <tu @> | enroll '<invitación>' | info [--json]   (datos en ${path.resolve(dir)})`)
    process.exit(2)
  }
} catch (e) { console.error('[tiktok-live]', describe(e)); process.exit(1) }
