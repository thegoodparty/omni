import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type { ResidentJoinResponse } from '@goodparty_org/contracts'
import JoinPanel from './JoinPanel'

const { replace, consumePendingJoin, consumePendingJoinSource } = vi.hoisted(
  () => ({
    consumePendingJoinSource: vi.fn(),
    replace: vi.fn(),
    consumePendingJoin: vi.fn(),
  }),
)

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
}))

let signedIn = false
vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: signedIn }),
}))

vi.mock('../pendingJoin', () => ({
  consumePendingJoin,
  consumePendingJoinSource,
}))

// The form's own Clerk behaviour is covered by JoinForm.test.tsx; here the
// panel's job is which of its three states shows and when it posts.
vi.mock('./JoinForm', () => ({
  default: ({
    onSignedIn,
  }: {
    onSignedIn: (consentVersion: string) => void
  }) => (
    <button
      type="button"
      onClick={() => onSignedIn('consent-v9')}
      data-testid="stub-signed-in"
    >
      stub form
    </button>
  ),
}))

const OFFICE = 'eo-city-council'
const FRAME = {
  officialName: 'Dana Okafor',
  officeName: 'City Council',
  officialAvatarUrl: null,
  place: 'Fayetteville',
}

const joinResponse = (role: ResidentJoinResponse['role']) => ({
  status: 200 as const,
  data: {
    office: {
      officeSlug: OFFICE,
      officeName: 'City Council',
      officialName: 'Dana Okafor',
      officialAvatarUrl: null,
      place: 'Fayetteville',
    },
    role,
    alreadyMember: false,
  },
})

beforeEach(() => {
  replace.mockReset()
  consumePendingJoin.mockReset().mockReturnValue(false)
  consumePendingJoinSource.mockReset().mockReturnValue(undefined)
  signedIn = false
  api.mock('POST /v1/resident-join', joinResponse('resident'))
})

const renderPanel = () =>
  render(<JoinPanel officeSlug={OFFICE} office={FRAME} />)

describe('JoinPanel', () => {
  // Opening the page joins nobody: the POST is not made until Join is pressed
  // and Clerk has a session. This is the property that makes the link safe to
  // forward.
  it('writes nothing until a signed-in visitor presses Join', async () => {
    signedIn = true
    const writes: unknown[] = []
    api.mock('POST /v1/resident-join', ({ body }) => {
      writes.push(body)
      return joinResponse('resident')
    })
    renderPanel()

    expect(screen.getByTestId('join-start')).toBeVisible()
    expect(
      screen.getByRole('heading', {
        name: 'Will you help me make Fayetteville better?',
      }),
    ).toBeVisible()
    expect(writes).toEqual([])
  })

  it('says "our community" to a signed-in visitor when no town is on file', () => {
    signedIn = true
    render(<JoinPanel officeSlug={OFFICE} office={{ ...FRAME, place: null }} />)

    expect(
      screen.getByRole('heading', {
        name: 'Will you help me make our community better?',
      }),
    ).toBeVisible()
  })

  it('shows a logged-out visitor the sign-up form at once, and writes nothing', () => {
    const writes: unknown[] = []
    api.mock('POST /v1/resident-join', ({ body }) => {
      writes.push(body)
      return joinResponse('resident')
    })
    renderPanel()

    expect(screen.getByTestId('stub-signed-in')).toBeVisible()
    expect(screen.queryByTestId('join-start')).toBeNull()
    expect(writes).toEqual([])
  })

  it('joins straight away for a visitor who is already signed in', async () => {
    signedIn = true
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByTestId('join-start'))

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/setup/eo-city-council'),
    )
  })

  // The email and Google paths end with a session and no navigation of their
  // own: the form says so, and the panel makes the one POST from here.
  it('joins once the form reports a session, with the consent ticked there', async () => {
    const writes: unknown[] = []
    api.mock('POST /v1/resident-join', ({ body }) => {
      writes.push(body)
      return joinResponse('resident')
    })
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByTestId('stub-signed-in'))

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/setup/eo-city-council'),
    )
    expect(writes).toEqual([
      { officeSlug: OFFICE, consentVersion: 'consent-v9' },
    ])
  })

  // A signed-in visitor never saw the consent box, so the join carries none
  // and the address step asks for it.
  it('joins a signed-in visitor with no consent', async () => {
    signedIn = true
    const writes: unknown[] = []
    api.mock('POST /v1/resident-join', ({ body }) => {
      writes.push(body)
      return joinResponse('resident')
    })
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByTestId('join-start'))

    await waitFor(() => expect(writes).toEqual([{ officeSlug: OFFICE }]))
  })

  // Back from Clerk's Google handshake, the marker this tab wrote before it
  // left is the only thing that resumes the join.
  it('resumes a join the tab left pending across the Google redirect', async () => {
    signedIn = true
    consumePendingJoin.mockReturnValue(true)

    renderPanel()

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/setup/eo-city-council'),
    )
    expect(consumePendingJoin).toHaveBeenCalledWith(OFFICE)
  })

  // The handshake comes back without `?src=share`, so the source the tab left
  // with is read back from the marker.
  it('joins with the shared-link source the tab left with', async () => {
    signedIn = true
    consumePendingJoin.mockReturnValue(true)
    consumePendingJoinSource.mockReturnValue('share')
    const writes: unknown[] = []
    api.mock('POST /v1/resident-join', ({ body }) => {
      writes.push(body)
      return joinResponse('resident')
    })

    renderPanel()

    await waitFor(() =>
      expect(writes).toEqual([{ officeSlug: OFFICE, source: 'share' }]),
    )
  })

  // The marker must survive until Clerk reports a session. Consuming it while
  // signed out would burn it on a POST the API answers 401, and the Google
  // return that wrote it would land on an idle page.
  it('leaves the marker alone until there is a session', async () => {
    consumePendingJoin.mockReturnValue(true)
    render(<JoinPanel officeSlug={OFFICE} office={FRAME} />)

    expect(consumePendingJoin).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })

  it.each([
    ['owner', '/dashboard'],
    ['campaignAdmin', '/dashboard'],
    ['volunteer', '/volunteer'],
  ] as const)('sends a %s to %s', async (role, destination) => {
    signedIn = true
    api.mock('POST /v1/resident-join', joinResponse(role))
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByTestId('join-start'))

    await waitFor(() => expect(replace).toHaveBeenCalledWith(destination))
  })

  it('says so and offers a retry when the join fails', async () => {
    signedIn = true
    api.mock('POST /v1/resident-join', { status: 500, data: {} })
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByTestId('join-start'))

    expect(
      await screen.findByText('We could not sign you up. Please try again.'),
    ).toBeVisible()
    expect(screen.getByTestId('join-retry')).toBeVisible()
    expect(replace).not.toHaveBeenCalled()
  })
})
