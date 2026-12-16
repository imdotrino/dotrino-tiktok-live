// La comprobación de verdad: una cuenta real firma con `signedFor` (lo mismo que hace gridgame)
// y el agente saca de qué cuenta es.
import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Identity } from '@dotrino/identity/node'
import { signedFor } from '@dotrino/identity/assertion'
import { requestChecker } from '../src/request.js'
import { audienceOf, OP } from '../src/protocol.js'

async function account () {
  const id = await Identity.connect({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tt-req-')) })
  const profile = (await id.profileActa())?.acta?.profileId
  return { id, profile }
}

test('saca la cuenta de una petición firmada, y rechaza la que no es para este agente o la reenvía otro', async () => {
  const ana = await account()
  const aud = audienceOf('{"agent":"A"}')
  const check = requestChecker(aud)
  const req = await signedFor(ana.id, { aud, fields: { op: OP.LINK } })
  const device = req.publickey

  const ok = await check(req, OP.LINK, device)
  assert.deepEqual(ok, { ok: true, profile: ana.profile })

  assert.equal((await check(req, OP.UNLINK, device)).reason, 'wrong-op')
  assert.equal((await check(req, OP.LINK, '{"otro":"aparato"}')).reason, 'signer-is-not-sender')
  const other = await signedFor(ana.id, { aud: audienceOf('{"agent":"B"}'), fields: { op: OP.LINK } })
  assert.equal((await check(other, OP.LINK, device)).ok, false, 'firmada para otro agente')
  assert.equal((await check({ ...req, body: { ...req.body, op: OP.LINK, nonce: 'x' } }, OP.LINK, device)).ok, false, 'tocada')
})
