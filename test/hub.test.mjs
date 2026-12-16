import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHub } from '../src/hub.js'
import { LinkBook } from '../src/links.js'
import { normalize } from '../src/live.js'
import { readStreamer } from '../src/config.js'
import { T, OP, CODE_TTL_MS, GIFT_AUD } from '../src/protocol.js'

const STREAMER_PROFILE = 'perfil-del-streamer'

function setup () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-live-'))
  const book = new LinkBook(dir)
  const sent = []
  const calls = []
  let t = 1_000_000
  const hub = createHub({
    streamer: 'mi_live', myProfile: STREAMER_PROFILE, book, log: () => {},
    now: () => t,
    send: async (pub, payload) => { sent.push({ pub, payload }) },
    // La petición de prueba dice su cuenta y su op; la de verdad la comprueba request.js.
    checkRequest: async (req, op) => (req?.op === op ? { ok: true, profile: req.profile } : { ok: false, reason: 'wrong-op' }),
    registry: { verify: async (i) => { calls.push(['verify', i]) }, unverify: async (i) => { calls.push(['unverify', i]) } },
    signReceipt: async (data) => ({ data, signature: 'firma', publickey: 'agente', chain: [] })
  })
  return { hub, book, sent, calls, dir, advance: (ms) => { t += ms } }
}
const chat = (userId, text, uniqueId = 'ana_tt') => ({ kind: 'chat', user: { userId, uniqueId, nickname: 'Ana' }, text })
const last = (sent) => sent[sent.length - 1]

test('enlazar: código por mensaje, dicho en el chat, enlace guardado y atestado sin el userId', async () => {
  const { hub, book, sent, calls } = setup()
  await hub.onMessage('aparato-ana', { type: T.LINK_REQUEST, req: { op: OP.LINK, profile: 'perfil-ana' } })
  const { code } = last(sent).payload
  assert.equal(last(sent).payload.type, T.LINK_CODE)
  assert.match(code, /^DT-/)

  await hub.onLiveEvent(chat('6800000000000000001', `hola ${code.toLowerCase()}!`))
  assert.equal(book.byUser('6800000000000000001').profile, 'perfil-ana')
  assert.deepEqual(calls, [['verify', { subject: 'perfil-ana', channel: 'tiktok' }]])
  assert.ok(sent.some((s) => s.pub === 'aparato-ana' && s.payload.type === T.LINKED && s.payload.uniqueId === 'ana_tt'))

  // De un solo uso: decirlo otra vez desde otra cuenta no enlaza nada.
  await hub.onLiveEvent(chat('6800000000000000002', code, 'otro'))
  assert.equal(book.byUser('6800000000000000002'), null)
})

test('un código caducado no enlaza; pedir otro anula el anterior', async () => {
  const { hub, book, sent, advance } = setup()
  await hub.onMessage('aparato-ana', { type: T.LINK_REQUEST, req: { op: OP.LINK, profile: 'perfil-ana' } })
  const first = last(sent).payload.code
  await hub.onMessage('aparato-ana', { type: T.LINK_REQUEST, req: { op: OP.LINK, profile: 'perfil-ana' } })
  const second = last(sent).payload.code
  await hub.onLiveEvent(chat('6800000000000000001', first))
  assert.equal(book.byUser('6800000000000000001'), null, 'el primero ya no vale')
  advance(CODE_TTL_MS + 1)
  await hub.onLiveEvent(chat('6800000000000000001', second))
  assert.equal(book.byUser('6800000000000000001'), null, 'caducó')
})

test('enlazar otra cuenta de TikTok al mismo perfil reemplaza la anterior', async () => {
  const { hub, book, sent } = setup()
  for (const uid of ['6800000000000000001', '6800000000000000009']) {
    await hub.onMessage('aparato-ana', { type: T.LINK_REQUEST, req: { op: OP.LINK, profile: 'perfil-ana' } })
    await hub.onLiveEvent(chat(uid, last(sent.filter((s) => s.payload.type === T.LINK_CODE)).payload.code))
  }
  assert.equal(book.byUser('6800000000000000001'), null)
  assert.equal(book.byUser('6800000000000000009').profile, 'perfil-ana')
})

test('desenlazar quita el enlace aquí y en el registro', async () => {
  const { hub, book, sent, calls } = setup()
  book.set('6800000000000000001', { profile: 'perfil-ana', uniqueId: 'ana_tt', nickname: 'Ana' }, 1)
  await hub.onMessage('aparato-ana', { type: T.UNLINK, req: { op: OP.UNLINK, profile: 'perfil-ana' } })
  assert.equal(book.byUser('6800000000000000001'), null)
  assert.deepEqual(last(calls), ['unverify', { subject: 'perfil-ana', verifier: STREAMER_PROFILE, channel: 'tiktok' }])
  assert.deepEqual(last(sent).payload, { type: T.UNLINKED, removed: 1 })
})

test('la cuenta del agente ve todo el directo; otra cuenta, solo lo que hizo ella', async () => {
  const { hub, book, sent, advance } = setup()
  await hub.onMessage('aparato-de-ana', { type: T.SUBSCRIBE, req: { op: OP.SUBSCRIBE, profile: 'perfil-ana' } })
  assert.deepEqual(last(sent).payload, { type: T.STATUS, streamer: 'mi_live', connected: false, mine: false })
  await hub.onMessage('aparato-de-beto', { type: T.SUBSCRIBE, req: { op: OP.SUBSCRIBE, profile: 'perfil-beto' } })
  await hub.onMessage('pc-del-streamer', { type: T.SUBSCRIBE, req: { op: OP.SUBSCRIBE, profile: STREAMER_PROFILE } })
  assert.deepEqual(last(sent).payload, { type: T.STATUS, streamer: 'mi_live', connected: false, mine: true })

  book.set('6800000000000000001', { profile: 'perfil-ana', uniqueId: 'ana_tt', nickname: 'Ana' }, 1)
  sent.length = 0
  await hub.onLiveEvent({ kind: 'gift', user: { userId: '6800000000000000001', uniqueId: 'ana_tt', nickname: 'Ana' }, gift: { id: 5655, name: 'Rose', count: 3, diamonds: 1 } })
  await hub.onLiveEvent(chat('6800000000000000002', 'hola', 'beto'))
  assert.deepEqual(sent.map((s) => [s.pub, s.payload.ev.kind, s.payload.profile]).sort(), [
    ['aparato-de-ana', 'gift', 'perfil-ana'], ['pc-del-streamer', 'chat', null], ['pc-del-streamer', 'gift', 'perfil-ana']
  ])
  assert.ok(!sent.some((s) => s.pub === 'aparato-de-beto'), 'beto no ve lo de los demás')

  advance(10 * 60 * 1000)
  sent.length = 0
  await hub.onLiveEvent(chat('6800000000000000002', 'sigo', 'beto'))
  assert.equal(sent.length, 0, 'sin renovar, la suscripción caduca')
})

test('una petición que no pasa la comprobación no hace nada', async () => {
  const { hub, sent } = setup()
  await hub.onMessage('x', { type: T.LINK_REQUEST, req: { op: OP.UNLINK, profile: 'p' } })
  assert.equal(last(sent).payload.type, T.ERROR)
  assert.equal(hub._pending.size, 0)
})

test('los enlaces se guardan cifrados y sobreviven a un reinicio', () => {
  const { book, dir } = setup()
  book.set('6800000000000000001', { profile: 'perfil-ana', uniqueId: 'ana_tt', nickname: 'Ana' }, 1)
  const raw = fs.readFileSync(path.join(dir, 'tiktok-links.json'), 'utf8')
  assert.ok(!raw.includes('perfil-ana') && !raw.includes('6800000000000000001'), 'en claro en el disco')
  assert.equal(new LinkBook(dir).byUser('6800000000000000001').profile, 'perfil-ana')
})

test('normalize: racha de regalos cuenta solo al final; usuario sin userId numérico no pasa', () => {
  const user = { userId: '6800000000000000001', uniqueId: 'ana_tt', nickname: 'Ana' }
  assert.equal(normalize('gift', { user, giftId: 5655, repeatCount: 2, repeatEnd: 0, giftDetails: { giftType: 1, giftName: 'Rose', diamondCount: 1 } }), null)
  assert.deepEqual(normalize('gift', { user, giftId: 5655, repeatCount: 7, repeatEnd: 1, giftDetails: { giftType: 1, giftName: 'Rose', diamondCount: 1 } }).gift, { id: 5655, name: 'Rose', count: 7, diamonds: 1 })
  assert.deepEqual(normalize('gift', { user, giftId: 1, repeatCount: 1, giftDetails: { giftType: 2, giftName: 'Lion', diamondCount: 29999 } }).gift.diamonds, 29999)
  assert.equal(normalize('chat', { user: { userId: 'x' }, comment: 'hola' }), null)
  assert.equal(normalize('chat', { user, comment: 'hola' }).text, 'hola')
})

test('el @ del directo: de --user o de TIKTOK_USER, con o sin @ o URL', () => {
  assert.equal(readStreamer({}, ['--user', '@mi_live']), 'mi_live')
  assert.equal(readStreamer({ TIKTOK_USER: 'https://www.tiktok.com/@mi.live/live' }, []), 'mi.live')
  assert.throws(() => readStreamer({}, []), /TIKTOK_USER/)
})

test('un regalo de alguien enlazado sale con su recibo, firmado por la cuenta del agente', async () => {
  const { hub, book, sent } = setup()
  book.set('111', { profile: 'perfil-ana', uniqueId: 'ana_tt', nickname: 'Ana' }, 1)
  await hub.onMessage('aparato-de-ana', { type: T.SUBSCRIBE, req: { op: OP.SUBSCRIBE, profile: 'perfil-ana' } })
  sent.length = 0
  await hub.onLiveEvent({ kind: 'gift', user: { userId: '111', uniqueId: 'ana_tt', nickname: 'Ana' }, gift: { id: 5655, name: 'Rose', count: 3, diamonds: 1 } })
  await hub.onLiveEvent({ kind: 'gift', user: { userId: '999', uniqueId: 'otro', nickname: 'Otro' }, gift: { id: 5655, name: 'Rose', count: 1, diamonds: 1 } })
  assert.equal(sent.length, 1, 'el regalo de alguien sin enlazar no le llega a Ana')
  const r = sent[0].payload.receipt.data
  assert.equal(r.aud, GIFT_AUD)
  assert.equal(r.to, 'perfil-ana')
  assert.equal(r.streamer, 'mi_live')
  assert.deepEqual(r.gift, { name: 'Rose', count: 3, diamonds: 1 })
  assert.ok(r.id && !('exp' in r), 'tiene id y no caduca')
})
