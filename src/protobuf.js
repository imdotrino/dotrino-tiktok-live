/**
 * Just enough protobuf for the TikTok LIVE socket (see reader.js). Everything read here comes
 * from strangers: sizes and counts are capped, and broken input throws a plain Error.
 */

/** Field number → its values: BigInt for integers, Buffer for the rest. @typedef {Map<number, (bigint | Buffer)[]>} Fields */

const MAX_FIELDS = 2000
const MAX_TEXT = 1000

/** @param {Buffer} buf @returns {Fields} */
export function decode (buf) {
  /** @type {Fields} */
  const out = new Map()
  let i = 0
  const varint = () => {
    let v = 0n
    for (let s = 0n; s < 70n; s += 7n) {
      if (i >= buf.length) throw new Error('truncated protobuf')
      const b = buf[i++]
      v |= BigInt(b & 0x7f) << s
      if (b < 0x80) return BigInt.asUintN(64, v)
    }
    throw new Error('integer too long')
  }
  /** @param {number} n */
  const slice = (n) => {
    if (n < 0 || i + n > buf.length) throw new Error('truncated protobuf')
    return buf.subarray(i, i += n)
  }
  for (let total = 0; i < buf.length; total++) {
    if (total >= MAX_FIELDS) throw new Error('too many fields')
    const tag = Number(varint())
    const type = tag & 7
    const n = Math.floor(tag / 8)
    if (!n) throw new Error('field 0')
    /** @type {bigint | Buffer} */
    let v
    if (type === 0) v = varint()
    else if (type === 2) v = slice(Number(varint()))
    else if (type === 1) { slice(8); continue } else if (type === 5) { slice(4); continue } else throw new Error('unknown wire type')
    const list = out.get(n)
    if (list) list.push(v)
    else out.set(n, [v])
  }
  return out
}

/** For writing: [number, value]; number/bigint → varint, string/Buffer → length-delimited. @param {[number, number | bigint | string | Buffer][]} pairs */
export function encode (pairs) {
  /** @type {Buffer[]} */
  const parts = []
  /** @param {number | bigint} v */
  const varint = (v) => {
    let x = BigInt.asUintN(64, BigInt(v))
    const b = []
    do { b.push(Number(x & 0x7fn) | (x > 0x7fn ? 0x80 : 0)); x >>= 7n } while (x)
    parts.push(Buffer.from(b))
  }
  for (const [n, v] of pairs) {
    if (typeof v === 'number' || typeof v === 'bigint') {
      varint(n * 8)
      varint(v)
    } else {
      const b = Buffer.from(v)
      varint(n * 8 + 2)
      varint(b.length)
      parts.push(b)
    }
  }
  return Buffer.concat(parts)
}

/** @param {Fields} m @param {number} n @returns {Buffer | null} */
export const bytes = (m, n) => {
  const v = m.get(n)?.at(-1)
  return Buffer.isBuffer(v) ? v : null
}
/** @param {Fields} m @param {number} n */
export const text = (m, n) => bytes(m, n)?.toString('utf8', 0, MAX_TEXT) ?? ''
/** @param {Fields} m @param {number} n @returns {bigint} */
export const uint = (m, n) => {
  const v = m.get(n)?.at(-1)
  return typeof v === 'bigint' ? v : 0n
}
/** Signed integer as a number. @param {Fields} m @param {number} n */
export const int = (m, n) => Number(BigInt.asIntN(64, uint(m, n)))
/** Nested message; empty if missing. @param {Fields} m @param {number} n @returns {Fields} */
export const sub = (m, n) => {
  const b = bytes(m, n)
  return b ? decode(b) : new Map()
}
