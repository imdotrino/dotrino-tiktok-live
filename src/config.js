import { codeError } from './errors.js'

/**
 * El @ del directo: `TIKTOK_USER` o `--user`. Sin él no arranca.
 * @param {Record<string, string | undefined>} env @param {string[]} args
 */
export function readStreamer (env, args) {
  const i = args.indexOf('--user')
  const raw = (i >= 0 ? args[i + 1] : env.TIKTOK_USER) || ''
  const u = raw.trim().replace(/^https?:\/\/(www\.)?tiktok\.com\//, '').replace(/^@/, '').replace(/\/.*$/, '')
  if (!/^[A-Za-z0-9._]{2,24}$/.test(u)) throw codeError('missing-config', 'the TikTok user of the live is missing or invalid: pass --user <name> or set TIKTOK_USER')
  return u
}
