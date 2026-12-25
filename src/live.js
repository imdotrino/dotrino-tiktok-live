/**
 * El directo de TikTok, con el lector propio (`reader.js`): la conexión va directa a TikTok, sin
 * terceros. No es oficial. Convierte cada evento a `LiveEvent` y deja fuera lo demás.
 *
 * Un directo que no está en el aire no es un error: se vuelve a mirar cada `retryMs`. Un fallo o
 * un corte se reintenta con esperas crecientes (`delaysMs`), y nunca hay más de `maxPerHour`
 * conexiones en una hora.
 */
import { LiveReader } from './reader.js'
import { describe } from './errors.js'

/** @typedef {import('./protocol.js').LiveEvent} LiveEvent @typedef {import('./protocol.js').LiveUser} LiveUser */

export const DELAYS_MS = [5000, 15_000, 30_000, 60_000, 120_000]
export const MAX_PER_HOUR = 20
const HOUR_MS = 3_600_000
/** Una conexión que dura esto se da por buena: el siguiente corte vuelve a la primera espera. */
const STABLE_MS = 60_000
/** Margen de reloj para lo que TikTok reenvía de antes de empezar a mirar. */
const HISTORY_SLACK_MS = 5000

/**
 * Lo que llega es de fuera: se mira campo a campo.
 * @param {unknown} v @returns {Record<string, unknown>}
 */
const fields = (v) => (v && typeof v === 'object' ? /** @type {Record<string, unknown>} */ (v) : {})

/** @param {unknown} data @returns {LiveUser | null} */
export function userOf (data) {
  const u = fields(data)
  if (typeof u.userId !== 'string' || !/^\d+$/.test(u.userId)) return null
  return { userId: u.userId, uniqueId: String(u.uniqueId || ''), nickname: String(u.nickname || u.uniqueId || '') }
}

/**
 * Un evento del lector → `LiveEvent`, o null si no se pasa.
 *
 * Los regalos de racha (tipo 1) llegan una vez por cada golpe de la racha, con la cuenta que
 * va; solo cuenta el último (`repeatEnd`). Los demás llegan una vez.
 * @param {'chat' | 'gift' | 'like' | 'follow' | 'share' | 'member'} kind @param {unknown} data
 * @returns {LiveEvent | null}
 */
export function normalize (kind, data) {
  const d = fields(data)
  const user = userOf(d.user)
  if (!user) return null
  if (kind === 'chat') return typeof d.comment === 'string' && d.comment ? { kind, user, text: d.comment.slice(0, 300) } : null
  if (kind === 'gift') {
    const g = fields(d.giftDetails)
    if (g.giftType === 1 && !d.repeatEnd) return null
    return { kind, user, gift: { id: Number(d.giftId) || 0, name: String(g.giftName || ''), count: Math.max(1, Number(d.repeatCount) || 1), diamonds: Math.max(0, Number(g.diamondCount) || 0) } }
  }
  if (kind === 'like') return { kind, user, likes: Math.max(1, Number(d.likeCount) || 1) }
  return { kind, user }
}

/**
 * Al (re)conectar, TikTok reenvía lo último. Un regalo repetido daría otro recibo firmado: se
 * deja pasar cada mensaje una sola vez, y nada anterior a cuando se empezó a mirar.
 * @param {number} since
 * @returns {(data: unknown) => boolean}
 */
function onlyNew (since) {
  /** @type {Set<string>} */
  const seen = new Set()
  return (data) => {
    const common = fields(fields(data).common)
    const id = String(common.msgId || '')
    const raw = Number(common.createTime) || 0
    const time = raw && raw < 1e12 ? raw * 1000 : raw // en segundos o en milisegundos
    if (time && time < since - HISTORY_SLACK_MS) return false
    if (!id) return true
    if (seen.has(id)) return false
    seen.add(id)
    if (seen.size > 2000) seen.delete(/** @type {string} */ (seen.values().next().value))
    return true
  }
}

const KINDS = /** @type {const} */ (['chat', 'gift', 'like', 'follow', 'share', 'member'])

/**
 * @param {{ streamer: string, onEvent: (e: LiveEvent) => void, onStatus: (connected: boolean) => void,
 *   log?: (m: string) => void, retryMs?: number, delaysMs?: number[], maxPerHour?: number,
 *   reader?: import('./reader.js').ReaderOptions }} o
 * @returns {{ stop: () => void }}
 */
export function watchLive ({ streamer, onEvent, onStatus, log = console.log, retryMs = 60_000, delaysMs = DELAYS_MS, maxPerHour = MAX_PER_HOUR, reader }) {
  /** @type {LiveReader | null} */
  let conn = null
  let stopped = false
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  let fails = 0
  /** @type {number[]} cuándo se conectó en la última hora */
  let attempts = []
  const isNew = onlyNew(Date.now())

  const release = () => {
    const c = conn
    conn = null
    c?.removeAllListeners()
    c?.disconnect()
  }
  /** Suelta la conexión y vuelve a mirar en `ms`. @param {number} ms */
  const retry = (ms) => {
    release()
    if (!stopped) timer = setTimeout(start, ms)
  }
  const backoff = () => delaysMs[Math.min(fails++, delaysMs.length - 1)]
  /** @param {number} ms */
  const seconds = (ms) => Math.round(ms / 1000)

  async function start () {
    timer = null
    const c = conn = new LiveReader(streamer, reader)
    let joinedAt = 0
    for (const kind of KINDS) {
      c.on(kind, (/** @type {unknown} */ d) => {
        if (!isNew(d)) return
        const e = normalize(kind, d)
        if (e) onEvent(e)
      })
    }
    c.on('warning', (/** @type {string} */ m) => log(`[tiktok-live] reader: ${m.slice(0, 120)}`))
    c.on('streamEnd', () => { log(`[tiktok-live] @${streamer}: the live ended`); onStatus(false); fails = 0; retry(retryMs) })
    c.on('disconnected', () => {
      if (Date.now() - joinedAt >= STABLE_MS) fails = 0
      const ms = backoff()
      log(`[tiktok-live] @${streamer}: connection lost, retrying in ${seconds(ms)} s`)
      onStatus(false)
      retry(ms)
    })
    try {
      // Mirar la sala no cuenta para el tope: solo las conexiones al chat.
      const room = await c.fetchRoom()
      if (conn !== c) return
      if (!room.live) {
        fails = 0
        log(`[tiktok-live] @${streamer} is not live: looking again in ${seconds(retryMs)} s`)
        onStatus(false)
        return retry(retryMs)
      }
      const t = Date.now()
      attempts = attempts.filter((a) => t - a < HOUR_MS)
      if (attempts.length >= maxPerHour) {
        const ms = attempts[0] + HOUR_MS - t
        log(`[tiktok-live] @${streamer}: ${maxPerHour} connections in the last hour, waiting ${seconds(ms)} s`)
        onStatus(false)
        return retry(ms)
      }
      attempts.push(t)
      joinedAt = t
      await c.connect()
      if (conn !== c) return
      log(`[tiktok-live] connected to @${streamer}`)
      onStatus(true)
    } catch (e) {
      if (conn !== c) return
      const ms = backoff()
      log(`[tiktok-live] @${streamer} not connected (${describe(e)}): retrying in ${seconds(ms)} s`)
      onStatus(false)
      retry(ms)
    }
  }

  start()
  return {
    stop () {
      stopped = true
      if (timer) clearTimeout(timer)
      release()
    }
  }
}
