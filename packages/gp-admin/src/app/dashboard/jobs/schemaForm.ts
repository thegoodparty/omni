export type JobFieldKind =
  | 'text'
  | 'date'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'select'
  | 'json'

export type JobField = {
  name: string
  kind: JobFieldKind
  required: boolean
  // For 'select', the allowed values, rendered and passed through as-is.
  options?: Array<string | number>
  hint?: string
}

type JsonSchemaNode = {
  type?: string
  format?: string
  enum?: Array<string | number | boolean>
  description?: string
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
}

const nodeOf = (properties: Record<string, unknown>, name: string) =>
  (properties[name] ?? {}) as JsonSchemaNode

// Boolean members are dropped: a property whose enum is only booleans is a
// boolean, not a choice of two values.
const selectOptions = (
  values: JsonSchemaNode['enum']
): Array<string | number> =>
  (values ?? []).filter(
    (value): value is string | number => typeof value !== 'boolean'
  )

// A property the console cannot render as a plain input gets a text area
// holding its JSON, so a schema this does not understand is still runnable
// instead of hidden.
const kindOf = (node: JsonSchemaNode): JobFieldKind => {
  if (node.enum && selectOptions(node.enum).length === node.enum.length) {
    return 'select'
  }
  if (node.type === 'boolean') return 'boolean'
  if (node.type === 'integer') return 'integer'
  if (node.type === 'number') return 'number'
  if (node.type === 'string') return node.format === 'date' ? 'date' : 'text'
  return 'json'
}

// zod bounds every integer by the JS safe-integer range, which is noise on a
// field staff type an id into.
const MEANINGFUL_MAXIMUM = 9_007_199_254_740_991

const hintOf = (node: JsonSchemaNode): string | undefined => {
  const bounds: string[] = []
  if (node.minimum !== undefined && node.minimum !== 0) {
    bounds.push(`at least ${node.minimum}`)
  }
  if (node.maximum !== undefined && node.maximum !== MEANINGFUL_MAXIMUM) {
    bounds.push(`at most ${node.maximum}`)
  }
  if (bounds.length > 0) return bounds.join(', ')
  return node.description
}

// The form for one job, from the JSON Schema JobsService derived from its
// payload schema. Properties in the order zod declared them, required ones
// marked; anything not under `properties` is not offered.
export const jobFields = (inputSchema: Record<string, unknown>): JobField[] => {
  const properties = (inputSchema.properties ?? {}) as Record<string, unknown>
  const required = (inputSchema.required ?? []) as string[]
  return Object.keys(properties).map((name) => {
    const node = nodeOf(properties, name)
    const kind = kindOf(node)
    return {
      name,
      kind,
      required: required.includes(name),
      ...(kind === 'select' && { options: selectOptions(node.enum) }),
      ...(hintOf(node) && { hint: hintOf(node) }),
    }
  })
}

export type FormValues = Record<string, string>

// A switch the operator never touched reads as off, so an unset boolean is
// false rather than a blank required field.
const rawValueOf = (field: JobField, values: FormValues): string =>
  (values[field.name] ?? (field.kind === 'boolean' ? 'false' : '')).trim()

// The payload for the schema, or the names of the fields that cannot be sent
// yet. A blank optional field is left out of the payload rather than sent as
// an empty string, which would fail the job's own schema.
export const jobPayload = (
  fields: JobField[],
  values: FormValues
): { data: Record<string, unknown>; missing: string[] } => {
  const data: Record<string, unknown> = {}
  const missing: string[] = []
  for (const field of fields) {
    const raw = rawValueOf(field, values)
    if (raw === '') {
      if (field.required) missing.push(field.name)
      continue
    }
    if (field.kind === 'boolean') {
      data[field.name] = raw === 'true'
      continue
    }
    if (field.kind === 'integer') {
      const parsed = Number(raw)
      if (!Number.isInteger(parsed)) {
        missing.push(field.name)
        continue
      }
      data[field.name] = parsed
      continue
    }
    if (field.kind === 'number') {
      const parsed = Number(raw)
      if (Number.isNaN(parsed)) {
        missing.push(field.name)
        continue
      }
      data[field.name] = parsed
      continue
    }
    if (field.kind === 'select') {
      const option = field.options?.find((value) => String(value) === raw)
      if (option === undefined) {
        missing.push(field.name)
        continue
      }
      data[field.name] = option
      continue
    }
    if (field.kind === 'json') {
      try {
        data[field.name] = JSON.parse(raw)
      } catch {
        missing.push(field.name)
      }
      continue
    }
    data[field.name] = raw
  }
  return { data, missing }
}
