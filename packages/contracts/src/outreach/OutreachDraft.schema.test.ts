import { describe, expect, it } from 'vitest'
import { CreateOutreachDraftRequestSchema } from './OutreachDraft.schema'

const KEY = '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7'

const textDraft = {
  outreachType: 'p2p',
  name: 'Weekend texts',
  voterFileFilterId: '41',
  script: 'Early voting opens Saturday.',
}

describe('CreateOutreachDraftRequestSchema proposalKey', () => {
  it('takes a card key on a texting draft', () => {
    const parsed = CreateOutreachDraftRequestSchema.parse({
      ...textDraft,
      proposalKey: KEY,
    })
    expect(parsed.proposalKey).toBe(KEY)
  })

  it('leaves a hub draft keyless', () => {
    expect(
      CreateOutreachDraftRequestSchema.parse(textDraft),
    ).not.toHaveProperty('proposalKey')
  })

  it('refuses a key that is not a uuid', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      ...textDraft,
      proposalKey: 'not-a-key',
    })
    expect(result.success).toBe(false)
  })

  it('refuses a key on a robocall draft', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      outreachType: 'robocall',
      name: 'Call',
      voterFileFilterId: 41,
      audioKey: 'robocall/9/clip.webm',
      callbackNumber: '+15125550123',
      proposalKey: KEY,
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(['proposalKey'])
  })
})

describe('CreateOutreachDraftRequestSchema script', () => {
  it('keeps the message line breaks a multipart upload turned into CRLF', () => {
    const parsed = CreateOutreachDraftRequestSchema.parse({
      outreachType: 'p2p',
      name: 'Likely voters',
      voterFileFilterId: '41',
      script: 'Hello {first_name}.\r\n\r\nPaid for by Jane.',
    })

    expect(parsed.script).toBe('Hello {first_name}.\n\nPaid for by Jane.')
  })
})

describe('CreateOutreachDraftRequestSchema flow drafts', () => {
  const socialState = {
    channel: 'social',
    step: 'compose',
    purpose: 'event_invite',
    tone: 'warm',
    message: 'Town hall Friday.',
    ownWords: true,
    platforms: [],
  }

  it('takes a social draft with no voter list', () => {
    const parsed = CreateOutreachDraftRequestSchema.parse({
      outreachType: 'socialMedia',
      name: 'Town hall post',
      draftState: socialState,
    })
    expect(parsed.draftState?.channel).toBe('social')
  })

  it('refuses a social draft with no state', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      outreachType: 'socialMedia',
      name: 'Town hall post',
    })
    expect(result.success).toBe(false)
  })

  it('refuses a state for another channel', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      outreachType: 'nativePhoneBanking',
      name: 'Calls',
      draftState: socialState,
    })
    expect(result.success).toBe(false)
  })

  it('refuses a state on a texting draft', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      ...textDraft,
      draftState: socialState,
    })
    expect(result.success).toBe(false)
  })

  it('still requires a voter list on a texting draft', () => {
    const { voterFileFilterId, ...withoutList } = textDraft
    expect(voterFileFilterId).toBeDefined()
    const result = CreateOutreachDraftRequestSchema.safeParse(withoutList)
    expect(result.success).toBe(false)
  })
})

describe('CreateOutreachDraftRequestSchema door knocking drafts', () => {
  const doorKnockingState = {
    channel: 'doorKnocking',
    stage: 'draw',
    purpose: 'introduce_myself',
    savedListId: null,
    audiencePicked: true,
    filters: { age18to25: true },
    precincts: [],
    votedStatus: [],
    talkingPoints: '',
    pointsEdited: false,
    instructions: '',
    name: 'Saturday walk',
    turfs: [
      {
        name: 'Elm St',
        color: '#22aa55',
        assigneeId: null,
        polygon: [
          [-87.66, 41.89],
          [-87.64, 41.89],
          [-87.65, 41.91],
        ],
      },
    ],
  }

  it('takes a door knocking draft with its turfs and no list', () => {
    const parsed = CreateOutreachDraftRequestSchema.parse({
      outreachType: 'nativeDoorKnocking',
      name: 'Saturday walk',
      draftState: doorKnockingState,
    })
    expect(parsed.draftState).toMatchObject({ channel: 'doorKnocking' })
  })

  it('refuses a door knocking state on a phone banking draft', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      outreachType: 'nativePhoneBanking',
      name: 'Calls',
      draftState: doorKnockingState,
    })
    expect(result.success).toBe(false)
  })
})

describe('CreateOutreachDraftRequestSchema civic panel invite', () => {
  const invite = {
    outreachType: 'text',
    name: 'Civic panel invite',
    script: 'Hi {{firstName}}, this is Mayor Post.',
    draftState: JSON.stringify({ channel: 'managed_invite' }),
  }

  it('takes the invite with no list, as multipart sends it', () => {
    const parsed = CreateOutreachDraftRequestSchema.parse(invite)
    expect(parsed.draftState).toEqual({ channel: 'managed_invite' })
    expect(parsed.voterFileFilterId).toBeUndefined()
  })

  it('refuses a card key on the invite', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      ...invite,
      proposalKey: KEY,
    })
    expect(result.success).toBe(false)
  })

  it.each([
    ['a list', { voterFileFilterId: '41' }],
    ['a recipient count', { plannedRecipientCount: '5000' }],
  ])('refuses %s on the invite', (_name, extra) => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      ...invite,
      ...extra,
    })
    expect(result.success).toBe(false)
  })

  it('refuses the invite state on another channel', () => {
    const result = CreateOutreachDraftRequestSchema.safeParse({
      ...invite,
      outreachType: 'p2p',
      voterFileFilterId: '41',
    })
    expect(result.success).toBe(false)
  })

  it('still requires a list on any other text', () => {
    const { draftState: _, ...plain } = invite
    const result = CreateOutreachDraftRequestSchema.safeParse(plain)
    expect(result.success).toBe(false)
  })
})
