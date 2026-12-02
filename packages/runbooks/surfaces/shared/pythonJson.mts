const FLOAT = Symbol('pythonFloat')

const isPyFloat = (value: unknown): value is { [FLOAT]: number } =>
  typeof value === 'object' && value !== null && FLOAT in value

export const pyFloat = (value: number) => ({ [FLOAT]: value })

export const pySorted = (values: Iterable<string>): string[] =>
  [...values].sort((left, right) => {
    const a = [...left].map((char) => char.codePointAt(0) as number)
    const b = [...right].map((char) => char.codePointAt(0) as number)
    for (let index = 0; index < Math.min(a.length, b.length); index += 1)
      if (a[index] !== b[index]) return a[index] - b[index]
    return a.length - b.length
  })

const ESCAPES: Record<number, string> = {
  8: '\\b',
  9: '\\t',
  10: '\\n',
  12: '\\f',
  13: '\\r',
}

const quote = (text: string): string => {
  let out = '"'
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    const escape = ESCAPES[code]
    if (code === 0x22) out += '\\"'
    else if (code === 0x5c) out += '\\\\'
    else if (escape) out += escape
    else if (code < 0x20 || code >= 0x7f)
      out += `\\u${code.toString(16).padStart(4, '0')}`
    else out += text[index]
  }
  return `${out}"`
}

const floatRepr = (value: number): string => {
  if (Number.isNaN(value)) return 'NaN'
  if (value === Infinity) return 'Infinity'
  if (value === -Infinity) return '-Infinity'
  if (Object.is(value, -0)) return '-0.0'
  const [mantissa, exponent] = value.toExponential().split('e')
  const sign = mantissa.startsWith('-') ? '-' : ''
  const digits = mantissa.replace('-', '').replace('.', '')
  const power = Number(exponent)
  if (power < -4 || power >= 16) {
    const tail = digits.slice(1)
    const shown = Math.abs(power).toString().padStart(2, '0')
    return `${sign}${digits[0]}${tail ? `.${tail}` : ''}e${power < 0 ? '-' : '+'}${shown}`
  }
  if (power < 0) return `${sign}0.${'0'.repeat(-power - 1)}${digits}`
  if (power + 1 >= digits.length)
    return `${sign}${digits}${'0'.repeat(power + 1 - digits.length)}.0`
  return `${sign}${digits.slice(0, power + 1)}.${digits.slice(power + 1)}`
}

export const writeJson = (value: unknown): string => {
  if (value === null) return 'null'
  if (typeof value === 'string') return quote(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number')
    return Number.isInteger(value)
      ? Number.isSafeInteger(value)
        ? value.toString()
        : BigInt(value).toString()
      : floatRepr(value)
  if (isPyFloat(value)) return floatRepr(value[FLOAT])
  if (Array.isArray(value)) return `[${value.map(writeJson).join(',')}]`
  if (typeof value === 'object')
    return `{${Object.entries(value)
      .map(([key, item]) => `${quote(key)}:${writeJson(item)}`)
      .join(',')}}`
  throw new TypeError(`cannot serialize ${typeof value}`)
}

const INTEGER_TOKEN = /^-?\d+$/
const ARRAY_INDEX_KEY = /^(0|[1-9]\d*)$/

export const readJson = (text: string): any => {
  const revive = (
    _key: string,
    value: unknown,
    context?: { source?: string },
  ) => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value))
      for (const key of Object.keys(value))
        if (ARRAY_INDEX_KEY.test(key))
          throw new Error(
            `object key ${JSON.stringify(key)} would be reordered; python keeps source order`,
          )
    const source = context?.source
    if (typeof value === 'number' && source) {
      if (INTEGER_TOKEN.test(source))
        return Number.isSafeInteger(value) ? value : BigInt(source)
      return pyFloat(value)
    }
    return value
  }
  return JSON.parse(text, revive as (key: string, value: unknown) => unknown)
}
