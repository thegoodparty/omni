import { describe, expect, it } from 'vitest'
import { CreateJobResponseDto } from './peerlyP2pSms.schema'
import { CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS } from './fixtures/createJobResponseWithAgents.fixture'

// The reply that broke every paid P2P send on 2026-12-10 (ENG-11883): the agent
// we assigned comes back as a map from its id to an object. Nothing reads the
// field, so the whole reply must not be rejected on it.
describe('CreateJobResponseDto', () => {
  it('parses a create-job reply whose assigned agents are objects', () => {
    expect(
      CreateJobResponseDto.create(CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS).id,
    ).toBe(CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS.id)
  })

  it('accepts a reply that carries no agents field', () => {
    expect(() =>
      CreateJobResponseDto.create({
        ...CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS,
        agents: undefined,
      }),
    ).not.toThrow()
  })

  // The job id is the one field the send needs; its absence must still 502.
  it('still rejects a reply with no job id', () => {
    expect(() =>
      CreateJobResponseDto.create({
        ...CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS,
        id: undefined,
      }),
    ).toThrow()
  })
})
