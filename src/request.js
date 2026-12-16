/**
 * ¿De qué CUENTA es esta petición? La firma un aparato (`publickey`) y la cadena de selladores
 * prueba que ese aparato habla por la cuenta. Además, el aparato que firmó tiene que ser el que
 * selló el mensaje: si no, cualquiera reenviaría una petición firmada por otro.
 */
import { verifySignedFor } from '@dotrino/identity/assertion'

/**
 * @param {string} audience   `audienceOf(agentPub)`
 * @returns {(req: any, op: string, fromPub: string) => Promise<import('./hub.js').Checked>}
 */
export function requestChecker (audience) {
  return async (req, op, fromPub) => {
    if (!req || typeof req !== 'object' || !req.body || typeof req.body !== 'object') return { ok: false, reason: 'no-request' }
    if (req.body.op !== op) return { ok: false, reason: 'wrong-op' }
    if (req.publickey !== fromPub) return { ok: false, reason: 'signer-is-not-sender' }
    const r = await verifySignedFor({ data: req.body, signature: req.signature, publickey: req.publickey, chain: req.chain, audience })
    if (!r.ok || typeof r.profileId !== 'string' || !r.profileId) return { ok: false, reason: r.ok ? 'no-profile' : String(r.reason) }
    return { ok: true, profile: r.profileId }
  }
}
