import { describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import ResidentFrame from './ResidentFrame'

const OFFICE = {
  officialName: 'Carla Reyes',
  officeName: 'City Council',
  officialAvatarUrl: null,
}

describe('ResidentFrame', () => {
  it('heads every screen with the official, and keeps GoodParty to one line', () => {
    render(
      <ResidentFrame office={OFFICE}>
        <p>step</p>
      </ResidentFrame>,
    )

    expect(screen.getByTestId('resident-official')).toHaveTextContent(
      'Carla Reyes',
    )
    expect(screen.getByText('City Council')).toBeVisible()
    // No photo on file: her initials stand in.
    expect(screen.getByText('CR')).toBeVisible()
    expect(screen.getByTestId('resident-bottom-bar')).toHaveTextContent(
      'Powered by',
    )
    expect(screen.queryByTestId('resident-back')).toBeNull()
  })

  it('shows the step bar and a Back arrow when a step asks for them', async () => {
    const onBack = vi.fn()
    render(
      <ResidentFrame
        office={OFFICE}
        onBack={onBack}
        step={{ current: 2, total: 3 }}
        actions={<span>Continue</span>}
      >
        <p>step</p>
      </ResidentFrame>,
    )

    expect(
      screen.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 2 of 3')
    expect(screen.getByTestId('resident-bottom-bar')).toHaveTextContent(
      'Continue',
    )
    await userEvent.click(screen.getByTestId('resident-back'))
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('keeps the official but drops the office name in the slim header', () => {
    render(
      <ResidentFrame office={OFFICE} header="slim">
        <p>step</p>
      </ResidentFrame>,
    )

    expect(screen.getByTestId('resident-official')).toHaveTextContent(
      'Carla Reyes',
    )
    expect(screen.queryByText('City Council')).toBeNull()
  })

  it('renders no header at all when asked for none, and keeps the bottom bar', () => {
    render(
      <ResidentFrame office={OFFICE} header="none">
        <p>thanks</p>
      </ResidentFrame>,
    )

    expect(screen.queryByTestId('resident-official')).toBeNull()
    expect(screen.queryByRole('banner')).toBeNull()
    expect(screen.getByText('thanks')).toBeVisible()
    expect(screen.getByTestId('resident-bottom-bar')).toHaveTextContent(
      'Powered by',
    )
  })

  it('falls back to plain words when no official is on file', () => {
    render(
      <ResidentFrame
        office={{
          officialName: null,
          officeName: null,
          officialAvatarUrl: null,
        }}
      >
        <p>step</p>
      </ResidentFrame>,
    )

    expect(screen.getByTestId('resident-official')).toHaveTextContent(
      'Your elected official',
    )
  })
})
