import { describe, expect, it } from 'vitest'
import { jobFields, jobPayload } from './schemaForm'

const SCHEMA = {
  type: 'object',
  properties: {
    campaignId: { type: 'integer', minimum: 1 },
    cohort: { type: 'string', enum: ['confirmed', 'prepared'] },
    electionDate: { type: 'string', format: 'date' },
    dryRun: { type: 'boolean' },
    note: { type: 'string' },
    filter: { type: 'object' },
  },
  required: ['campaignId', 'cohort', 'electionDate'],
}

describe('jobFields', () => {
  it('renders each property in the order the schema declared it', () => {
    expect(jobFields(SCHEMA).map((field) => field.name)).toEqual([
      'campaignId',
      'cohort',
      'electionDate',
      'dryRun',
      'note',
      'filter',
    ])
  })

  it('picks an input for each property type', () => {
    const kinds = Object.fromEntries(
      jobFields(SCHEMA).map((field) => [field.name, field.kind])
    )

    expect(kinds).toEqual({
      campaignId: 'integer',
      cohort: 'select',
      electionDate: 'date',
      dryRun: 'boolean',
      note: 'text',
      filter: 'json',
    })
  })

  it('marks only the required properties', () => {
    const required = jobFields(SCHEMA)
      .filter((field) => field.required)
      .map((field) => field.name)

    expect(required).toEqual(['campaignId', 'cohort', 'electionDate'])
  })

  it('carries the enum values a select offers', () => {
    const cohort = jobFields(SCHEMA).find((field) => field.name === 'cohort')

    expect(cohort?.options).toEqual(['confirmed', 'prepared'])
  })

  it('hides the safe-integer bound zod puts on every integer', () => {
    const unbounded = jobFields({
      type: 'object',
      properties: {
        campaignId: {
          type: 'integer',
          exclusiveMinimum: 0,
          maximum: 9007199254740991,
        },
      },
    })

    expect(unbounded[0]?.hint).toBeUndefined()
  })

  it('keeps a bound the schema author set', () => {
    const bounded = jobFields({
      type: 'object',
      properties: { minute: { type: 'integer', minimum: 0, maximum: 59 } },
    })

    expect(bounded[0]?.hint).toBe('at most 59')
  })

  it('offers nothing for a schema with no properties', () => {
    expect(jobFields({ type: 'object' })).toEqual([])
  })
})

describe('jobPayload', () => {
  const fields = jobFields(SCHEMA)

  it('sends each value as the type its property declares', () => {
    const { data, missing } = jobPayload(fields, {
      campaignId: '42',
      cohort: 'prepared',
      electionDate: '2026-11-03',
      dryRun: 'false',
      filter: '{"state":"CA"}',
    })

    expect(missing).toEqual([])
    expect(data).toEqual({
      campaignId: 42,
      cohort: 'prepared',
      electionDate: '2026-11-03',
      dryRun: false,
      filter: { state: 'CA' },
    })
  })

  it('treats a switch the operator never touched as off', () => {
    const { data, missing } = jobPayload(fields, {
      campaignId: '42',
      cohort: 'prepared',
      electionDate: '2026-11-03',
    })

    expect(missing).toEqual([])
    expect(data).toMatchObject({ dryRun: false })
  })

  it('leaves an optional blank field out of the payload', () => {
    const { data } = jobPayload(fields, {
      campaignId: '42',
      cohort: 'prepared',
      electionDate: '2026-11-03',
      note: '   ',
    })

    expect(data).not.toHaveProperty('note')
  })

  it('names a required field that is blank', () => {
    const { missing } = jobPayload(fields, { campaignId: '42' })

    expect(missing).toEqual(['cohort', 'electionDate'])
  })

  it('names a field that cannot be parsed rather than sending it', () => {
    const { data, missing } = jobPayload(fields, {
      campaignId: 'not a number',
      cohort: 'prepared',
      electionDate: '2026-11-03',
      filter: '{"state":',
    })

    expect(missing).toEqual(['campaignId', 'filter'])
    expect(data).not.toHaveProperty('campaignId')
    expect(data).not.toHaveProperty('filter')
  })
})
