import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils'
import { CaseScoutCaseListsService } from './caseScoutCaseLists.service'

const assertionCase = (id: string, condition: string) => ({
  id,
  turns: ['Hi'],
  condition,
  statements: ['The reply says hello.'],
})

const SUITE = JSON.stringify({
  active: [assertionCase('active-case', 'A passing case.')],
  knownFailing: [assertionCase('failing-case', 'A known failure.')],
})

const LIST = JSON.stringify({
  note: 'The fixture account.',
  cases: [
    { caseId: 'pairwise-case', condition: 'A paused pairwise case.' },
    { caseId: 'json-only', condition: 'Only in the JSON.' },
  ],
})

// Answers the assertion list and the legacy JSON by URL; `false` makes that
// file a 404.
const stubMain = (files: { suite: string | false; list: string | false }) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const body = String(input).endsWith('.cases.json')
      ? files.suite
      : files.list
    return body === false
      ? new Response('Not Found', { status: 404 })
      : new Response(body, { status: 200 })
  })

const caseLists = () => new CaseScoutCaseListsService(createMockLogger())

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CaseScoutCaseListsService.read', () => {
  it('reads both sides of the assertion list and the note from the JSON', async () => {
    const fetchSpy = stubMain({ suite: SUITE, list: LIST })
    const errors: string[] = []

    const list = await caseLists().read('chief_of_staff', errors)

    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
      'https://raw.githubusercontent.com/thegoodparty/omni/main/' +
        'packages/gp-api/src/chats/general/chief-of-staff/' +
        'chief_of_staff_checks.cases.json',
      'https://raw.githubusercontent.com/thegoodparty/omni/main/' +
        'packages/gp-api/src/chats/evals/judge/cases/chief_of_staff.json',
    ])
    expect(list).toEqual({
      agentId: 'chief_of_staff',
      caseCount: 2,
      caseIds: new Set(['active-case', 'failing-case']),
      conditions: [
        { caseId: 'active-case', condition: 'A passing case.' },
        { caseId: 'failing-case', condition: 'A known failure.' },
      ],
      fixtureDescription: 'The fixture account.',
    })
    expect(errors).toEqual([])
  })

  it('reads only the JSON for an agent with no assertion list', async () => {
    const fetchSpy = stubMain({ suite: SUITE, list: LIST })

    const list = await caseLists().read('campaign_assistant')

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(list.caseIds).toEqual(new Set(['pairwise-case', 'json-only']))
  })

  it('falls back to the JSON when the assertion list fails', async () => {
    stubMain({ suite: false, list: LIST })
    const errors: string[] = []

    const list = await caseLists().read('chief_of_staff', errors)

    expect(list.caseIds).toEqual(new Set(['pairwise-case', 'json-only']))
    expect(list.fixtureDescription).toBe('The fixture account.')
    expect(errors).toEqual(['suite chief_of_staff could not be read'])
  })

  it('treats a list that fails its schema as unread', async () => {
    stubMain({
      suite: JSON.stringify({ active: [], knownFailing: [] }),
      list: LIST,
    })
    const errors: string[] = []

    await caseLists().read('chief_of_staff', errors)

    expect(errors).toEqual(['suite chief_of_staff could not be read'])
  })

  it('reads the assertion list alone when the JSON fails', async () => {
    stubMain({ suite: SUITE, list: false })
    const errors: string[] = []

    const list = await caseLists().read('chief_of_staff', errors)

    expect(list.caseCount).toBe(2)
    expect(list.fixtureDescription).toBe('')
    expect(errors).toEqual(['case list chief_of_staff.json could not be read'])
  })

  it('throws when neither source can be read', async () => {
    stubMain({ suite: false, list: false })
    const errors: string[] = []

    await expect(caseLists().read('chief_of_staff', errors)).rejects.toThrow(
      'no case list for chief_of_staff could be read',
    )
  })

  it('keeps readOrEmpty returning an empty list on a total miss', async () => {
    stubMain({ suite: false, list: false })
    const errors: string[] = []

    const list = await caseLists().readOrEmpty('chief_of_staff', errors)

    expect(list.caseCount).toBe(0)
    expect(errors).toEqual([
      'suite chief_of_staff could not be read',
      'case list chief_of_staff.json could not be read',
      'case list chief_of_staff could not be read',
    ])
  })
})
