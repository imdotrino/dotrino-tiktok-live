/**
 * El contrato con gridgame (y con cualquier app que hable con este agente). Todo va SELLADO,
 * con la app `gridgame`. Lo que lleva una petición firmada (`req`) es lo que arma
 * `signedFor(identity, { aud: audienceOf(agentPub), fields: { op } })` de `@dotrino/identity`:
 * así el agente sabe de qué CUENTA es quien pide, no solo de qué aparato.
 *
 * De la app al agente:
 *   tiktok_live_subscribe  { req }   op:'tiktok-live-subscribe'. Solo la cuenta del agente.
 *                                    Se repite cada SUBSCRIBE_EVERY_MS; sin eso, caduca.
 *   tiktok_link_request    { req }   op:'tiktok-link'. Cualquiera: pide un código.
 *   tiktok_unlink          { req }   op:'tiktok-unlink'. Quita el enlace de esa cuenta.
 *
 * Del agente a la app:
 *   tiktok_live_status     { streamer, connected }
 *   tiktok_live_event      { ev: LiveEvent, profile: string | null, ts }   a los suscritos
 *   tiktok_link_code       { code, exp, streamer }
 *   tiktok_linked          { uniqueId, nickname }
 *   tiktok_unlinked        { removed }
 *   tiktok_error           { code, about }
 */
export const APP = 'gridgame'
export const LABEL = 'tiktok-live'

export const T = {
  SUBSCRIBE: 'tiktok_live_subscribe',
  LINK_REQUEST: 'tiktok_link_request',
  UNLINK: 'tiktok_unlink',
  STATUS: 'tiktok_live_status',
  EVENT: 'tiktok_live_event',
  LINK_CODE: 'tiktok_link_code',
  LINKED: 'tiktok_linked',
  UNLINKED: 'tiktok_unlinked',
  ERROR: 'tiktok_error'
}

export const OP = {
  SUBSCRIBE: 'tiktok-live-subscribe',
  LINK: 'tiktok-link',
  UNLINK: 'tiktok-unlink'
}

/** Cuánto vale un código dicho en el chat. */
export const CODE_TTL_MS = 5 * 60 * 1000
/** Cada cuánto repite la app su suscripción, y cuánto dura sin repetirla. */
export const SUBSCRIBE_EVERY_MS = 60 * 1000
export const SUBSCRIBE_TTL_MS = 3 * SUBSCRIBE_EVERY_MS

/**
 * PARA QUIÉN va una petición firmada: este agente y ningún otro. Sin esto, una petición
 * firmada para el agente de otro directo valdría aquí.
 * @param {string} agentPub  la llave pública del aparato del agente (JWK en texto)
 */
export const audienceOf = (agentPub) => 'dotrino-tiktok-live:' + agentPub

/**
 * @typedef {{ userId: string, uniqueId: string, nickname: string }} LiveUser
 * @typedef {object} LiveEvent
 * @property {'chat' | 'gift' | 'like' | 'follow' | 'share' | 'member'} kind
 * @property {LiveUser} user
 * @property {string} [text]                                    chat
 * @property {{ id: number, name: string, count: number, diamonds: number }} [gift]   gift: diamonds = por unidad
 * @property {number} [likes]                                   like
 */
