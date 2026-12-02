// Mirrors Python's csv writer: quote on the delimiter, the quote char, or LF. Not CR — a
// bare CR inside a field is left unquoted by both sides, so the two writers stay identical.
const NEEDS_QUOTING = /[",\n]/

export type CsvValue = string | number | null | undefined

export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let i = 0
  const endField = () => {
    row = [...row, field]
    field = ''
  }
  const endRow = () => {
    endField()
    rows.push(row)
    row = []
  }
  while (i < text.length) {
    const char = text[i]
    i += 1
    if (quoted) {
      if (char !== '"') {
        field += char
      } else if (text[i] === '"') {
        field += '"'
        i += 1
      } else {
        quoted = false
      }
      continue
    }
    if (char === '"' && field === '') {
      quoted = true
    } else if (char === ',') {
      endField()
    } else if (char === '\n') {
      endRow()
    } else if (char === '\r') {
      if (text[i] === '\n') i += 1
      endRow()
    } else {
      field += char
    }
  }
  if (field !== '' || row.length) endRow()
  return rows
}

const renderField = (value: CsvValue) => {
  const text = value === null || value === undefined ? '' : String(value)
  return NEEDS_QUOTING.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const stringifyCsv = (
  rows: readonly (readonly CsvValue[])[],
): string => rows.map((row) => row.map(renderField).join(',')).join('\n') + '\n'
