/**
 * El directo de TikTok, por `tiktok-live-connector` (no oficial: lee el mismo canal que la web
 * de TikTok). Convierte cada evento a `LiveEvent` y deja fuera lo demás.
 *
 * La conexión la firma el servidor de Euler Stream (el de la librería): ese tercero ve a qué
 * directo te conectas. No ve nada de Dotrino.
 *
 * Un directo que no está en el aire no es un error: se vuelve a mirar cada `retryMs`.
 */
import { TikTokLiveConnection, WebcastEvent } from 'tiktok-live-connector'
import { describe } from './errors.js'

/** @typedef {import('./protocol.js').LiveEvent} LiveEvent @typedef {import('./protocol.js').LiveUser} LiveUser */

/** @param {any} u @returns {LiveUser | null} */
export function userOf (u) {
  if (!u || typeof u.userId !== 'string' || !/^\d+$/.test(u.userId)) return null
  return { userId: u.userId, uniqueId: String(u.uniqueId || ''), nickname: String(u.nickname || u.uniqueId || '') }
}

/**
 * Un evento de la librería → `LiveEvent`, o null si no se pasa.
 *
 * Los regalos de racha (tipo 1) llegan una vez por cada golpe de la racha, con la cuenta que
 * va; solo cuenta el último (`repeatEnd`). Los demás llegan una vez.
 * @param {'chat' | 'gift' | 'like' | 'follow' | 'share' | 'member'} kind @param {any} d
 * @returns {LiveEvent | null}
 */
export function normalize (kind, d) {
  const user = userOf(d?.user)
  if (!user) return null
  if (kind === 'chat') return typeof d.comment === 'string' && d.comment ? { kind, user, text: d.comment.slice(0, 300) } : null
  if (kind === 'gift') {
    const g = d.giftDetails || {}
    if (g.giftType === 1 && !d.repeatEnd) return null
    return { kind, user, gift: { id: Number(d.giftId) || 0, name: String(g.giftName || ''), count: Math.max(1, Number(d.repeatCount) || 1), diamonds: Math.max(0, Number(g.diamondCount) || 0) } }
  }
  if (kind === 'like') return { kind, user, likes: Math.max(1, Number(d.likeCount) || 1) }
  return { kind, user }
}

const EVENTS = /** @type {const} */ ([
  ['chat', WebcastEvent.CHAT], ['gift', WebcastEvent.GIFT], ['like', WebcastEvent.LIKE],
  ['follow', WebcastEvent.FOLLOW], ['share', WebcastEvent.SHARE], ['member', WebcastEvent.MEMBER]
])

/**
 * @param {{ streamer: string, onEvent: (e: LiveEvent) => void, onStatus: (connected: boolean) => void,
 *   log?: (m: string) => void, retryMs?: number }} o
 */
export function watchLive ({ streamer, onEvent, onStatus, log = console.log, retryMs = 60_000 }) {
  /** @type {any} */
  let conn = null
  let stopped = false
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  const retry = () => { if (!stopped) timer = setTimeout(start, retryMs) }

  async function start () {
    timer = null
    conn = new TikTokLiveConnection(streamer, { enableExtendedGiftInfo: true })
    for (const [kind, ev] of EVENTS) {
      conn.on(ev, (/** @type {any} */ d) => {
        const e = normalize(kind, d)
        if (e) onEvent(e)
      })
    }
    conn.on(WebcastEvent.STREAM_END, () => { log(`[tiktok-live] @${streamer}: the live ended`); onStatus(false); retry() })
    conn.on('disconnected', () => { onStatus(false); if (!timer) retry() })
    try {
      await conn.connect()
      log(`[tiktok-live] connected to @${streamer}`)
      onStatus(true)
    } catch (e) {
      log(`[tiktok-live] @${streamer} not connected (${describe(e)}): retrying in ${Math.round(retryMs / 1000)} s`)
      onStatus(false)
      retry()
    }
  }

  start()
  return {
    stop () {
      stopped = true
      if (timer) clearTimeout(timer)
      conn?.disconnect().catch(() => {})
    }
  }
}
