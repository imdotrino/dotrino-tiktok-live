// The reader and watchLive against a fake TikTok on 127.0.0.1 (HTTP and WebSocket): nothing
// goes out to the internet. All names and texts are made up.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { decode, encode } from '../src/protobuf.js'
import { LiveReader, readFrame, eventsOf, roomOf, forgetCookie } from '../src/reader.js'
import { watchLive } from '../src/live.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return true; await sleep(10) }
  return false
}

// ---- hand-made frames ----
const common = (id, time = Date.now()) => encode([[2, BigInt(id)], [4, time]])
const who = encode([[1, 7000000000000000001n], [3, 'Ana'], [38, 'ana_1'], [999, 'unknown field']])
const message = (method, body) => encode([[1, method], [2, body]])
const chat = (id, text, time) => message('WebcastChatMessage', encode([[1, common(id, time)], [2, who], [3, text]]))
const gift = (id, repeatEnd, time) => message('WebcastGiftMessage', encode([[1, common(id, time)], [2, 5655], [5, 3], [7, who], [9, repeatEnd], [15, encode([[11, 1], [12, 1], [16, 'Rose']])]]))
const push = (messages, { ack = false, gzip = false } = {}) => {
  const r = encode([...messages.map((m) => [1, m]), ...(ack ? [[5, 'internal'], [9, 1]] : [])])
  return encode([[2, 99n], [7, 'msg'], [8, gzip ? gzipSync(r) : r]])
}
const ended = message('WebcastControlMessage', encode([[2, 3]]))

// ---- fake TikTok ----
const net = { live: true, refuse: false, cookies: 0, connections: [], received: [] }
const room = (status) => JSON.stringify({ statusCode: 0, data: { user: { roomId: '123', status }, liveRoom: { status } } })
const frameOf = (data) => {
  const n = data.length
  const head = n < 126 ? Buffer.from([0x82, n]) : Buffer.from([0x82, 126, n >> 8, n & 255])
  return Buffer.concat([head, data])
}
const server = createServer((req, res) => {
  if (req.url === '/live') return res.writeHead(200, { 'set-cookie': `ttwid=g${++net.cookies}; Max-Age=999; Path=/` }).end('x')
  res.end(room(net.live ? 2 : 4))
})
server.on('upgrade', (req, sock) => {
  if (net.refuse) return sock.end('HTTP/1.1 200 OK\r\nHandshake-Msg: DEVICE_BLOCKED\r\nContent-Length: 0\r\n\r\n')
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  net.connections.push({ sock, url: req.url, cookie: req.headers.cookie, send: (b) => sock.write(frameOf(b)) })
  let buf = Buffer.alloc(0)
  sock.on('error', () => {})
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d])
    while (buf.length >= 6) {
      let n = buf[1] & 127
      let i = 2
      if (n === 126) { n = buf.readUInt16BE(2); i = 4 }
      if (buf.length < i + 4 + n) return
      const mask = buf.subarray(i, i + 4)
      const body = Buffer.from(buf.subarray(i + 4, i + 4 + n).map((x, k) => x ^ mask[k % 4]))
      const op = buf[0] & 15
      buf = buf.subarray(i + 4 + n)
      if (op === 8) return sock.end()
      net.received.push(decode(body))
    }
  })
})
let options
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const site = `http://127.0.0.1:${server.address().port}`
  options = { site, socket: site.replace('http', 'ws'), heartbeat: 0.1, silence: 0.5, timeout: 3 }
})
after(() => { server.closeAllConnections(); server.close() })
beforeEach(() => {
  for (const c of net.connections) c.sock.destroy()
  Object.assign(net, { live: true, refuse: false, cookies: 0, connections: [], received: [] })
  forgetCookie()
})
const types = () => net.received.map((f) => String(f.get(7)[0]))

test('frames: events, ack, and one broken message does not drop the rest', () => {
  const r = readFrame(push([
    chat(1, 'hola, ¿qué tal?'),
    message('WebcastMemberMessage', encode([[1, common(2)], [2, who]])),
    message('WebcastLikeMessage', encode([[1, common(3)], [2, 15], [5, who]])),
    message('WebcastSocialMessage', encode([[1, common(4)], [2, who], [4, 1]])),
    message('WebcastSocialMessage', encode([[1, common(6)], [2, who], [4, 3]])),
    gift(5, 1),
    ended,
    message('WebcastControlMessage', encode([[2, 1]])),
    message('WebcastSomethingNew', Buffer.from([0xff, 0xff])),
    message('WebcastChatMessage', Buffer.from([0x0a, 0x50, 0x01]))
  ], { ack: true, gzip: true }))
  assert.deepEqual(r.events.map((e) => e[0]), ['chat', 'member', 'like', 'follow', 'share', 'gift', 'streamEnd'])
  assert.equal(r.bad, 1)
  const [, c] = r.events[0]
  assert.deepEqual([c.user, c.comment, c.common.msgId], [{ userId: '7000000000000000001', uniqueId: 'ana_1', nickname: 'Ana' }, 'hola, ¿qué tal?', '1'])
  assert.equal(r.events[2][1].likeCount, 15)
  assert.deepEqual([r.events[5][1].repeatEnd, r.events[5][1].repeatCount, r.events[5][1].giftDetails], [1, 3, { giftType: 1, giftName: 'Rose', diamondCount: 1 }])
  const ack = decode(r.ack)
  assert.deepEqual([ack.get(2)[0], String(ack.get(7)[0]), String(ack.get(8)[0])], [99n, 'ack', 'internal'])
  assert.equal(readFrame(push([chat(1, 'x')])).ack, null)
  assert.equal(readFrame(encode([[7, 'hb']])).events.length, 0)
  assert.equal(readFrame(push([chat(1, 'a'.repeat(5000))])).events[0][1].comment.length, 1000)
})

test('frames: truncated, huge, gzip bomb and noise are rejected with plain errors', () => {
  assert.throws(() => readFrame(Buffer.from([0x3a, 0x7f, 0x01])))
  assert.throws(() => readFrame(Buffer.alloc(20, 0xff)))
  assert.throws(() => readFrame(Buffer.alloc((4 << 20) + 1)))
  assert.throws(() => readFrame(encode([[7, 'msg'], [8, gzipSync(Buffer.alloc(9 << 20))]])))
  for (let i = 0; i < 3000; i++) {
    const b = Buffer.from(Array.from({ length: i % 60 }, () => Math.random() * 256 | 0))
    try { readFrame(b); eventsOf('WebcastGiftMessage', b) } catch (e) { assert.ok(e instanceof Error) }
  }
})

test('room: live, ended, unknown user and block', () => {
  assert.deepEqual(roomOf(200, room(2)), { roomId: '123', live: true })
  assert.deepEqual(roomOf(200, room(4)), { roomId: '', live: false })
  assert.throws(() => roomOf(200, '{"statusCode":19881007}'), /user_not_found/)
  assert.throws(() => roomOf(403, '<html>'), /403/)
})

test('reader: joins anonymously, beats, acks, survives garbage, notices silence and cuts', async () => {
  const reader = new LiveReader('somebody', options)
  const seen = []
  for (const k of ['chat', 'streamEnd', 'disconnected', 'warning']) reader.on(k, () => seen.push(k))
  await reader.connect()
  const c = net.connections[0]
  assert.equal(c.cookie, 'ttwid=g1')
  assert.ok(c.url.includes('room_id=123'))
  assert.ok(await until(() => types().includes('im_enter_room') && types().filter((t) => t === 'hb').length >= 3))
  c.send(push([chat(1, 'hola')], { ack: true }))
  assert.ok(await until(() => seen.includes('chat') && types().includes('ack')))
  c.send(Buffer.from([0xff, 0xff, 0xff]))
  c.send(push([ended]))
  assert.ok(await until(() => seen.includes('streamEnd') && seen.includes('warning')))
  assert.ok(await until(() => seen.includes('disconnected'), 3000), 'silence')
  await reader.connect()
  assert.deepEqual([net.connections.length, net.cookies], [2, 1])
  net.connections[1].sock.destroy()
  assert.ok(await until(() => seen.filter((k) => k === 'disconnected').length === 2), 'server cut')
  await reader.connect()
  reader.disconnect()
  await sleep(100)
  assert.equal(seen.filter((k) => k === 'disconnected').length, 2, 'disconnect() is not a cut')
})

test('reader: a refusal says why and asks for a new cookie; no live, no socket', async () => {
  const reader = new LiveReader('somebody', options)
  net.refuse = true
  await assert.rejects(reader.connect(), /HTTP 200 DEVICE_BLOCKED/)
  net.refuse = false
  await reader.connect()
  assert.equal(net.cookies, 2)
  reader.disconnect()
  net.live = false
  await assert.rejects(new LiveReader('somebody', options).connect(), { name: 'UserOfflineError' })
  assert.equal(net.connections.length, 1)
})

function watch (extra = {}) {
  const events = []
  const status = []
  const lines = []
  const live = watchLive({
    streamer: 'somebody', reader: { ...options, silence: 5 }, retryMs: 100, delaysMs: [20, 60],
    onEvent: (e) => events.push(e), onStatus: (s) => status.push(s), log: (m) => lines.push(m), ...extra
  })
  return { live, events, status, lines }
}

test('watchLive: comments and streaks; what TikTok resends does not count twice', async () => {
  const w = watch()
  try {
    assert.ok(await until(() => w.status.at(-1) === true))
    const old = Date.now() - 60_000
    net.connections[0].send(push([gift(10, 1, old), chat(11, 'hola'), gift(12, 0), gift(13, 1)]))
    assert.ok(await until(() => w.events.length === 2))
    assert.deepEqual(w.events.map((e) => e.kind), ['chat', 'gift'])
    assert.equal(w.events[1].gift.count, 3)
    net.connections[0].sock.destroy()
    assert.ok(await until(() => net.connections.length === 2 && w.status.at(-1) === true), 'reconnects')
    net.connections[1].send(push([chat(11, 'hola'), gift(13, 1), chat(14, 'otra')]))
    assert.ok(await until(() => w.events.length === 3))
    await sleep(50)
    assert.deepEqual(w.events.map((e) => e.kind), ['chat', 'gift', 'chat'])
    assert.ok(w.status.includes(false))
  } finally { w.live.stop() }
})

test('watchLive: the live ends, it waits, and comes back', async () => {
  const w = watch()
  try {
    assert.ok(await until(() => w.status.at(-1) === true))
    net.live = false
    net.connections[0].send(push([ended]))
    assert.ok(await until(() => w.lines.some((l) => l.includes('is not live'))))
    assert.equal(w.status.at(-1), false)
    assert.equal(net.connections.length, 1)
    net.live = true
    assert.ok(await until(() => net.connections.length === 2 && w.status.at(-1) === true))
  } finally { w.live.stop() }
})

test('watchLive: spaced retries and no more than maxPerHour connections', async () => {
  net.refuse = true
  const w = watch({ maxPerHour: 3 })
  try {
    assert.ok(await until(() => w.lines.some((l) => l.includes('3 connections in the last hour'))))
    assert.equal(w.lines.filter((l) => l.includes('not connected')).length, 3)
    assert.equal(w.status.includes(true), false)
  } finally { w.live.stop() }
})

test('watchLive: stop() closes and does not reconnect', async () => {
  const w = watch()
  assert.ok(await until(() => w.status.at(-1) === true))
  w.live.stop()
  await sleep(200)
  assert.equal(net.connections.length, 1)
})
