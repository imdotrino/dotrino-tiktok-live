/**
 * Los enlaces cuenta de TikTok ↔ perfil de Dotrino. SOLO los tiene este agente (decisión del
 * dueño, 2026-12-16): en el registro va «verificado en TikTok», sin el `userId`.
 *
 * Un archivo, cifrado con la llave de la máquina (`@dotrino/vault/atrest`) y escrito con
 * rename: entero o nada. Un `userId` tiene un perfil y un perfil tiene un `userId`: enlazar de
 * nuevo reemplaza, no suma.
 */
import fs from 'node:fs'
import path from 'node:path'
import { atRestFor } from '@dotrino/vault/atrest'

/**
 * @typedef {{ profile: string, uniqueId: string, nickname: string, ts: number }} Link
 * @typedef {{ v: 1, links: Record<string, Link> }} Data   por `userId`
 */

export class LinkBook {
  /** @param {string} dir */
  constructor (dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.file = path.join(dir, 'tiktok-links.json')
    this.box = atRestFor(dir)
    // Un archivo que no se lee para el arranque: empezar de cero borraría los enlaces sin avisar.
    /** @type {Data} */
    this.data = fs.existsSync(this.file) ? JSON.parse(this.box.decrypt(fs.readFileSync(this.file, 'utf8'))) : { v: 1, links: {} }
  }

  save () {
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, this.box.encrypt(JSON.stringify(this.data)), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  /** @param {string} userId @returns {Link | null} */
  byUser (userId) { return this.data.links[userId] || null }

  /**
   * @param {string} userId @param {Omit<Link, 'ts'>} link @param {number} now
   * @returns {string[]}  los `userId` que tenía ese perfil y ya no
   */
  set (userId, link, now) {
    const dropped = this.removeProfile(link.profile).filter((u) => u !== userId)
    this.data.links[userId] = { ...link, ts: now }
    this.save()
    return dropped
  }

  /** @param {string} profile @returns {string[]}  los `userId` quitados */
  removeProfile (profile) {
    const gone = Object.keys(this.data.links).filter((u) => this.data.links[u].profile === profile)
    for (const u of gone) delete this.data.links[u]
    if (gone.length) this.save()
    return gone
  }

  /** Actualiza el nombre visible si cambió (el `userId` no cambia, el @ sí). @param {import('./protocol.js').LiveUser} u */
  touch (u) {
    const l = this.data.links[u.userId]
    if (!l || (l.uniqueId === u.uniqueId && l.nickname === u.nickname)) return
    l.uniqueId = u.uniqueId
    l.nickname = u.nickname
    this.save()
  }
}
