/**
 * Un error con `code`, para decidir sin leer el texto.
 * @param {string} code @param {string} message @param {{ status?: number, meta?: number | null }} [extra]
 * @returns {Error & { code: string, status?: number, meta?: number | null }}
 */
export const codeError = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra })

/** @param {unknown} e @returns {string} */
export const describe = (e) => {
  const err = /** @type {{ code?: string | number, message?: string }} */ (e)
  return err?.code ? `${err.code}: ${err.message}` : String(err?.message || e)
}
