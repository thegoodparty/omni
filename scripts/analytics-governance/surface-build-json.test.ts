// Every page embeds its snapshot with Python's `json.dumps(..., separators=(',', ':'))`,
// so the port has to reproduce that byte for byte: an int stays an int, a float keeps its
// `.0`, and a key order that Python read from the file is not re-sorted. These pin the
// two edges the build depends on.
import { describe, expect, it } from 'vitest'
import {
  pyFloat,
  pySorted,
  readJson,
  writeJson,
} from '../../packages/runbooks/surfaces/shared/pythonJson.mts'

const roundTrip = (json: string) => writeJson(readJson(json))

describe('python json', () => {
  it.each([
    ['1', '1'],
    ['-1', '-1'],
    ['1.0', '1.0'],
    ['0.0', '0.0'],
    ['-0.0', '-0.0'],
    ['100.0', '100.0'],
    ['0.423', '0.423'],
    ['1000000000000000.0', '1000000000000000.0'],
    ['1e16', '1e+16'],
    ['1e-5', '1e-05'],
    ['0.0001', '0.0001'],
    ['5e-324', '5e-324'],
    ['1.2345678901234568e+17', '1.2345678901234568e+17'],
    ['123456789012345678.0', '1.2345678901234568e+17'],
    ['1E5', '100000.0'],
  ])('writes %s the way python does', (source, expected) => {
    expect(roundTrip(`{"v":${source}}`)).toBe(`{"v":${expected}}`)
  })

  it('keeps integer tokens as integers and strings as strings', () => {
    expect(roundTrip('{"a":770,"b":"1.0","c":[1,2.0]}')).toBe(
      '{"a":770,"b":"1.0","c":[1,2.0]}',
    )
  })

  it('escapes only what python escapes', () => {
    expect(writeJson('a<b>&/|é\u007f\t"\\')).toBe(
      '"a<b>&/|\\u00e9\\u007f\\t\\"\\\\"',
    )
    expect(writeJson(pyFloat(0.1 + 0.2))).toBe('0.30000000000000004')
  })

  it('serializes without spaces and keeps insertion order', () => {
    expect(writeJson({ b: 1, a: [true, null, 'x'] })).toBe(
      '{"b":1,"a":[true,null,"x"]}',
    )
  })

  it('refuses an object key it would reorder', () => {
    expect(() => roundTrip('{"0":"x"}')).toThrow(/reordered/)
  })

  it('sorts like python rather than by utf-16 code unit', () => {
    expect(pySorted(['b', 'A', 'a'])).toEqual(['A', 'a', 'b'])
    expect(pySorted(['\u{1F600}', '\uFFFF'])).toEqual(['\uFFFF', '\u{1F600}'])
  })
})
