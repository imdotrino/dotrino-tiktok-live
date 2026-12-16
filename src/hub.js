/**
 * El núcleo del agente, sin red: qué hace con cada mensaje sellado que llega y con cada
 * evento del directo. Todo lo de fuera se le pasa (`send`, `checkRequest`, `registry`), así se
 * prueba entero sin proxio ni TikTok.
 *
 * Enlazar:
 *   1. Un espectador pide un código (`tiktok_link_request`, firmado por su cuenta).
 *   2. Se lo damos sellado a su aparato. Vale CODE_TTL_MS y es de un solo uso.
 *   3. Lo escribe en el chat del directo. Solo el dueño de una cuenta de TikTok puede comentar
 *      con ella: eso es la prueba.
 *   4. Guardamos el enlace (`userId` → perfil), lo atestamos en el registro SIN el `userId`
 *      (`verify`) y se lo decimos a su aparato.
 */
import { makeChallengeCode, findChallengeCode } from '@dotrino/verifier'
import { randomUUID } from 'node:crypto'
import { T, OP, CODE_TTL_MS, SUBSCRIBE_TTL_MS, GIFT_AUD } from './protocol.js'
import { describe } from './errors.js'

/** @typedef {import('./protocol.js').LiveEvent} LiveEvent */
/** @typedef {{ ok: true, profile: string } | { ok: false, reason: string }} Checked */

/**
 * @param {object} o
 * @param {string} o.streamer                       el @ del directo, sin @
 * @param {string} o.myProfile                      la cuenta del agente (la del que transmite)
 * @param {import('./links.js').LinkBook} o.book
 * @param {(pub: string, payload: object) => Promise<unknown>} o.send     sellado, a un aparato
 * @param {(req: unknown, op: string, fromPub: string) => Promise<Checked>} o.checkRequest
 * @param {{ verify: (i: { subject: string, channel: string }) => Promise<unknown>,
 *   unverify: (i: { subject: string, verifier: string, channel: string }) => Promise<unknown> }} o.registry
 * @param {(data: object) => Promise<object>} o.signReceipt   firma con la cuenta del agente (`{ data, signature, publickey, chain }`)
 * @param {() => number} [o.now]
 * @param {(m: string) => void} [o.log]
 */
export function createHub ({ streamer, myProfile, book, send, checkRequest, registry, signReceipt, now = Date.now, log = console.log }) {
  /** @type {Map<string, { profile: string, device: string, exp: number }>} código → quién lo pidió */
  const pending = new Map()
  /** @type {Map<string, { profile: string, exp: number }>} aparato suscrito → de qué cuenta y hasta cuándo */
  const subscribers = new Map()
  let connected = false

  /** @param {string} pub @param {object} payload */
  const reply = (pub, payload) => send(pub, payload).catch((e) => log(`[tiktok-live] could not answer ${pub.slice(0, 40)}…: ${describe(e)}`))

  const prune = () => {
    const t = now()
    for (const [c, p] of pending) if (p.exp <= t) pending.delete(c)
    for (const [d, sub] of subscribers) if (sub.exp <= t) subscribers.delete(d)
  }

  /**
   * A los suscritos. `about`: el perfil enlazado con quien lo hizo. La cuenta del agente lo
   * recibe todo; cualquier otra, solo lo que hizo ella (sus regalos, para su propia partida).
   * @param {object} payload @param {string | null | undefined} [about]  `undefined` = es para todos
   */
  const toSubscribers = (payload, about) => {
    prune()
    for (const [d, sub] of subscribers) {
      if (sub.profile === myProfile || about === undefined || (about && sub.profile === about)) reply(d, payload)
    }
  }

  /** @param {string} from @param {any} payload */
  async function onMessage (from, payload) {
    if (!payload || typeof payload.type !== 'string') return
    const op = payload.type === T.SUBSCRIBE ? OP.SUBSCRIBE : payload.type === T.LINK_REQUEST ? OP.LINK : payload.type === T.UNLINK ? OP.UNLINK : null
    if (!op) return
    const chk = await checkRequest(payload.req, op, from)
    if (!chk.ok) return reply(from, { type: T.ERROR, code: 'bad-request', about: chk.reason })

    if (op === OP.SUBSCRIBE) {
      // Cualquiera se suscribe, pero lo que recibe depende de quién es: la cuenta del agente
      // ve todo el directo; los demás, solo lo suyo (toSubscribers).
      subscribers.set(from, { profile: chk.profile, exp: now() + SUBSCRIBE_TTL_MS })
      return reply(from, { type: T.STATUS, streamer, connected, mine: chk.profile === myProfile })
    }

    if (op === OP.LINK) {
      prune()
      // Un código vivo por cuenta: pedir otro anula el anterior.
      for (const [c, p] of pending) if (p.profile === chk.profile) pending.delete(c)
      let code = makeChallengeCode()
      while (pending.has(code)) code = makeChallengeCode()
      const exp = now() + CODE_TTL_MS
      pending.set(code, { profile: chk.profile, device: from, exp })
      return reply(from, { type: T.LINK_CODE, code, exp, streamer })
    }

    // OP.UNLINK
    const removed = book.removeProfile(chk.profile)
    if (removed.length) {
      await registry.unverify({ subject: chk.profile, verifier: myProfile, channel: 'tiktok' })
        .catch((e) => log(`[tiktok-live] unlinked here, but the registry did not take the unverify: ${describe(e)}`))
    }
    return reply(from, { type: T.UNLINKED, removed: removed.length })
  }

  /** @param {LiveEvent} ev */
  async function onLiveEvent (ev) {
    if (ev.kind === 'chat') {
      const code = findChallengeCode(ev.text)
      const p = code ? pending.get(code) : null
      if (code && p && p.exp > now()) {
        pending.delete(code)
        book.set(ev.user.userId, { profile: p.profile, uniqueId: ev.user.uniqueId, nickname: ev.user.nickname }, now())
        log(`[tiktok-live] linked @${ev.user.uniqueId}`)
        await registry.verify({ subject: p.profile, channel: 'tiktok' })
          .catch((e) => log(`[tiktok-live] linked here, but the registry did not take the verify: ${describe(e)}`))
        reply(p.device, { type: T.LINKED, uniqueId: ev.user.uniqueId, nickname: ev.user.nickname })
      }
    }
    book.touch(ev.user)
    const link = book.byUser(ev.user.userId)
    // Un regalo de alguien enlazado lleva su recibo firmado: es lo que le da el objeto en SU partida.
    /** @type {object | null} */
    let receipt = null
    if (link && ev.kind === 'gift' && ev.gift) {
      receipt = await signReceipt({ aud: GIFT_AUD, v: 1, id: randomUUID(), to: link.profile, streamer, gift: { name: ev.gift.name, count: ev.gift.count, diamonds: ev.gift.diamonds }, iat: now() })
        .catch((e) => { log(`[tiktok-live] gift not signed: ${describe(e)}`); return null })
    }
    toSubscribers({ type: T.EVENT, ev, profile: link ? link.profile : null, ...(receipt ? { receipt } : {}), ts: now() }, link ? link.profile : null)
  }

  /** @param {boolean} on */
  function setConnected (on) {
    if (on === connected) return
    connected = on
    for (const [d, sub] of subscribers) reply(d, { type: T.STATUS, streamer, connected, mine: sub.profile === myProfile })
  }

  return { onMessage, onLiveEvent, setConnected, _pending: pending, _subscribers: subscribers }
}
