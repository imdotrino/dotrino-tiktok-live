/**
 * Our own reader of a TikTok LIVE, with no dependencies: it joins as an anonymous viewer (the
 * `ttwid` cookie), with no signing service, account or session, and talks only to TikTok.
 * Protocol ported from PirateTok/live-js (0BSD). It is NOT official: TikTok can change it at any
 * time and there is no fallback. Everything that arrives comes from strangers: sizes are capped,
 * unused fields are skipped and one bad message takes nothing down.
 *
 * Waiting and retrying belong to the caller (live.js): one instance is one connection.
 */
import { EventEmitter } from 'node:events'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { gunzipSync } from 'node:zlib'
import { decode, encode, bytes, text, uint, int, sub } from './protobuf.js'

export const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36'
const SITE = 'https://www.tiktok.com'
const SOCKET = 'wss://webcast-ws.tiktok.com'
const PATH = '/webcast/im/ws_proxy/ws_reuse_supplement/'
const MAX = { frame: 4 << 20, inflated: 8 << 20, messages: 500 }

/** @typedef {import('./protobuf.js').Fields} Fields */
/** @typedef {{ msgId: string, createTime: string }} Common */
/** @typedef {{ userId: string, uniqueId: string, nickname: string }} RawUser */
/**
 * @typedef {object} RawEvent
 * @property {Common} common
 * @property {RawUser} [user]
 * @property {string} [comment]
 * @property {number} [likeCount]
 * @property {number} [giftId]
 * @property {number} [repeatCount]
 * @property {number} [repeatEnd]
 * @property {{ giftType: number, giftName: string, diamondCount: number }} [giftDetails]
 */
/** @typedef {'chat' | 'gift' | 'like' | 'follow' | 'share' | 'member' | 'streamEnd'} Kind */
/** @typedef {[Kind, RawEvent]} Entry */
/** @typedef {{ roomId: string, live: boolean }} Room  `roomId` is '' unless live */
/** @typedef {{ site?: string, socket?: string, heartbeat?: number, silence?: number, timeout?: number }} ReaderOptions  seconds */

/** @param {string} type @param {Buffer} body @param {bigint} [logId] */
const frame = (type,body, logId = 0n) => encode([...(logId ? /** @type {[number, bigint][]} */ ([[2, logId]]) : []), [6, 'pb'], [7, type], [8, body]])
/** @param {string} room */
export const heartbeatFrame = (room) => frame('hb',encode([[1, BigInt(room)]]))
/** @param {string} room */
export const enterFrame = (room) => frame('im_enter_room',encode([[1, BigInt(room)], [4, 12], [5, 'audience'], [9, '0']]))

/** @param {Fields} m @returns {Common} */
function commonOf (m) {
  const c = sub(m, 1)
  return { msgId: String(uint(c, 2) || ''), createTime: String(uint(c, 4) || '') }
}

/** @param {Fields} m @param {number} n @returns {RawUser | undefined} */
function userAt (m, n) {
  const u = sub(m, n)
  const id = uint(u, 1)
  return id ? { userId: String(id), uniqueId: text(u, 38), nickname: text(u, 3) } : undefined
}

const USED = new Set(['Chat', 'Member', 'Like', 'Gift', 'Social', 'Control'].map((n) => `Webcast${n}Message`))

/** One room message → [[event, data]]. @param {string} method @param {Buffer} body @returns {Entry[]} */
export function eventsOf (method, body) {
  if (!USED.has(method)) return []
  const m = decode(body)
  /** @param {number} n  field of the user @param {Omit<RawEvent, 'common' | 'user'>} [extra] @returns {RawEvent} */
  const event = (n, extra) => ({ common: commonOf(m), user: userAt(m, n), ...extra })
  switch (method) {
    case 'WebcastChatMessage': return [['chat', event(2, { comment: text(m, 3) })]]
    case 'WebcastMemberMessage': return [['member', event(2)]]
    case 'WebcastLikeMessage': return [['like', event(5, { likeCount: int(m, 2) })]]
    case 'WebcastGiftMessage': {
      const g = sub(m, 15)
      return [['gift', event(7, {
        giftId: int(m, 2),
        repeatCount: int(m, 5),
        repeatEnd: int(m, 9),
        giftDetails: { giftType: int(g, 11), giftName: text(g, 16), diamondCount: int(g, 12) }
      })]]
    }
    case 'WebcastSocialMessage': {
      const action = int(m, 4)
      if (action === 1) return [['follow', event(2)]]
      return action >= 2 && action <= 5 ? [['share', event(2)]] : []
    }
    case 'WebcastControlMessage': return int(m, 2) === 3 ? [['streamEnd', { common: commonOf(m) }]] : []
    default: return []
  }
}

/**
 * One socket frame → `{ events, ack, bad }`. Throws only if the frame as a whole is unreadable.
 * @param {Buffer} data @returns {{ events: Entry[], ack: Buffer | null, bad: number }}
 */
export function readFrame (data) {
  if (data.length > MAX.frame) throw new Error('frame too large')
  const f = decode(data)
  /** @type {{ events: Entry[], ack: Buffer | null, bad: number }} */
  const out = { events: [], ack: null, bad: 0 }
  if (text(f, 7) !== 'msg') return out
  let body = bytes(f, 8) ?? Buffer.alloc(0)
  if (body[0] === 0x1f && body[1] === 0x8b) body = gunzipSync(body, { maxOutputLength: MAX.inflated })
  const r = decode(body)
  const internal = bytes(r, 5)
  if (uint(r, 9) && internal?.length) out.ack = frame('ack',internal, uint(f, 2))
  for (const b of (r.get(1) ?? []).slice(0, MAX.messages)) {
    try {
      if (!Buffer.isBuffer(b)) throw new Error('not a message')
      const msg = decode(b)
      out.events.push(...eventsOf(text(msg, 1), bytes(msg, 2) ?? Buffer.alloc(0)))
    } catch { out.bad++ }
  }
  return out
}

// ---- anonymous HTTP ----

/** @type {{ value: string, until: number } | null}  anonymous, kept in memory only */
let cookie = null
export const forgetCookie = () => { cookie = null }

/** @param {string} site @param {number} ms */
async function ttwid (site, ms) {
  if (cookie && Date.now() < cookie.until) return cookie.value
  let status = 0
  for (let n = 0; n < 3; n++) {
    // The front page does not always set it; /live does.
    const r = await fetch(`${site}/live`, { headers: { 'user-agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(ms) })
    status = r.status
    await r.body?.cancel()
    for (const c of r.headers.getSetCookie()) {
      const value = /^ttwid=([^;]+)/.exec(c)?.[1]
      if (!value) continue
      const life = Number(/max-age=(\d+)/i.exec(c)?.[1]) || 3600
      cookie = { value, until: Date.now() + life * 1000 }
      return value
    }
  }
  throw new Error(`no ttwid cookie (HTTP ${status})`)
}

/** The answer of api-live/user/room (status 2 = live). @param {number} status @param {string} body @returns {Room} */
export function roomOf (status, body) {
  /** @typedef {{ statusCode?: number, data?: { user?: { roomId?: string, status?: number }, liveRoom?: { status?: number } } }} Answer */
  /** @type {Answer | null} */
  let d
  try { d = JSON.parse(body) } catch { throw new Error(`TikTok does not answer about the room (HTTP ${status})`) }
  if (d?.statusCode === 19881007) throw new Error('user_not_found')
  if (d?.statusCode !== 0) throw new Error(`TikTok does not answer about the room (HTTP ${status}, statusCode ${Number(d?.statusCode)})`)
  const roomId = String(d.data?.user?.roomId ?? '')
  const live = /^[1-9]\d{0,19}$/.test(roomId) && (d.data?.liveRoom?.status === 2 || d.data?.user?.status === 2)
  return { roomId: live ? roomId : '', live }
}

/** Node's WebSocket takes headers; the DOM types do not say so. */
const HeaderSocket = /** @type {new (url: string, init: { headers: Record<string, string> }) => WebSocket} */ (/** @type {unknown} */ (WebSocket))

/**
 * One connection to one live.
 *
 * Emits `chat`, `gift`, `like`, `follow`, `share`, `member`, `streamEnd` (RawEvent), `connected`,
 * `disconnected` (only after it had connected, never after `disconnect()`) and `warning` (string).
 */
export class LiveReader extends EventEmitter {
  /** @param {string} user  the @ of the live, without @ @param {ReaderOptions} [options] */
  constructor (user, { site = SITE, socket = SOCKET, heartbeat = 10, silence = 60, timeout = 10 } = {}) {
    super()
    this.user = user
    this.options = { site, socket, heartbeat, silence, timeout }
    this.roomId = ''
    /** @type {WebSocket | null} */
    this.ws = null
    /** @type {symbol | null} */
    this.attempt = null
    /** @type {ReturnType<typeof setInterval> | undefined} */
    this.beat = undefined
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.quiet = undefined
  }

  /** @returns {Promise<Room>} */
  async fetchRoom () {
    const q = new URLSearchParams({ aid: '1988', app_name: 'tiktok_web', device_platform: 'web_pc', app_language: 'en', browser_language: 'en-US', region: 'US', user_is_login: 'false', sourceType: '54', staleTime: '600000', uniqueId: this.user })
    const r = await fetch(`${this.options.site}/api-live/user/room?${q}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(this.options.timeout * 1000) })
    const room = roomOf(r.status, await r.text())
    this.roomId = room.roomId
    return room
  }

  /** Resolves once joined. Throws `UserOfflineError` if there is no live. */
  async connect () {
    if (this.ws) return
    const attempt = this.attempt = Symbol('attempt')
    if (!this.roomId) await this.fetchRoom()
    if (!this.roomId) throw Object.assign(new Error('not live'), { name: 'UserOfflineError' })
    const { socket, heartbeat, timeout } = this.options
    const session = await ttwid(this.options.site, timeout * 1000)
    if (attempt !== this.attempt) return // disconnected meanwhile
    const room = this.roomId
    const q = new URLSearchParams({ version_code: '180800', device_platform: 'web', cookie_enabled: 'true', screen_width: '1920', screen_height: '1080', browser_language: 'en-US', browser_platform: 'Linux x86_64', browser_name: 'Mozilla', browser_version: '5.0 (X11)', browser_online: 'true', tz_name: 'Etc/UTC', app_name: 'tiktok_web', sup_ws_ds_opt: '1', update_version_code: '2.0.0', compress: 'gzip', webcast_language: 'en', ws_direct: '1', aid: '1988', live_id: '12', app_language: 'en', client_enter: '1', room_id: room, identity: 'audience', history_comment_count: '6', heartbeat_duration: String(heartbeat * 1000), resp_content_type: 'protobuf', did_rule: '3' })
    // Node's WebSocket does not say what the server answered when it refuses: undici does.
    let refusal = ''
    /** @param {unknown} message */
    const watch = (message) => {
      const { request, response } = /** @type {{ request: { path: string }, response: { statusCode: number, headers: unknown[] } }} */ (message)
      if (!request.path.startsWith(PATH)) return
      const headers = response.headers.map(String)
      const at = headers.findIndex((h) => h.toLowerCase() === 'handshake-msg')
      refusal = `HTTP ${response.statusCode}${at >= 0 ? ` ${String(headers[at + 1]).slice(0, 60)}` : ''}`
    }
    subscribe('undici:request:headers', watch)
    try {
      await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
        const ws = this.ws = new HeaderSocket(`${socket}${PATH}?${q}`, { headers: { 'user-agent': UA, cookie: `ttwid=${session}`, origin: SITE, referer: `${SITE}/`, 'accept-language': 'en-US,en;q=0.9' } })
        ws.binaryType = 'arraybuffer'
        const limit = setTimeout(() => drop(), timeout * 1000)
        let open = false
        /** @param {number} [code] */
        const drop = (code) => {
          clearTimeout(limit)
          if (this.ws !== ws) return reject(new Error('connection closed'))
          this.#release()
          if (open) return void this.emit('disconnected', { code })
          if (refusal) forgetCookie()
          reject(new Error(`TikTok refused the connection (${refusal || `no answer${code ? `, close ${code}` : ''}`})`))
        }
        ws.onopen = () => {
          if (this.ws !== ws) return
          clearTimeout(limit)
          open = true
          ws.send(heartbeatFrame(room))
          ws.send(enterFrame(room))
          this.beat = setInterval(() => { if (ws.readyState === 1) ws.send(heartbeatFrame(room)) }, heartbeat * 1000)
          this.#heard(drop)
          resolve()
          this.emit('connected', { roomId: room })
        }
        ws.onmessage = ({ data }) => {
          if (this.ws !== ws) return
          this.#heard(drop)
          this.#frame(ws, data)
        }
        ws.onerror = () => drop()
        ws.onclose = (e) => drop(e.code)
      }))
    } finally {
      unsubscribe('undici:request:headers', watch)
    }
  }

  /** Nothing for `silence` seconds means it is down. @param {() => void} drop */
  #heard (drop) {
    clearTimeout(this.quiet)
    this.quiet = setTimeout(drop, this.options.silence * 1000)
  }

  /** @param {WebSocket} ws @param {unknown} data */
  #frame (ws, data) {
    if (!(data instanceof ArrayBuffer)) return
    let r
    try {
      r = readFrame(Buffer.from(data))
    } catch (e) {
      return void this.emit('warning', e instanceof Error ? e.message : String(e))
    }
    if (r.ack && ws.readyState === 1) ws.send(r.ack)
    if (r.bad) this.emit('warning', `${r.bad} messages that cannot be read`)
    for (const [kind, d] of r.events) {
      if (this.ws !== ws) return // someone disconnected on the previous one
      try { this.emit(kind, d) } catch (e) { this.emit('warning', e instanceof Error ? e.message : String(e)) }
    }
  }

  #release () {
    const ws = this.ws
    this.ws = null
    clearInterval(this.beat)
    clearTimeout(this.quiet)
    try { ws?.close() } catch { /* not open yet */ }
  }

  disconnect () {
    this.attempt = null
    this.#release()
  }
}
