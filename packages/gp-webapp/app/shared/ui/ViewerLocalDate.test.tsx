import { render } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortDateTexts } from '@shared/briefings/dateHelpers'
import { shortOutreachDateTexts } from 'app/dashboard/outreach/v2/outreachDate.util'
import ViewerLocalDate from './ViewerLocalDate'

// Dec 10 in UTC, Dec 9 in Los Angeles and New York: the mismatch the two
// texts exist to absorb.
const INSTANT = '2026-12-10T03:00:00.000Z'

// `renderToString` runs the component's first pass, the one hydration
// compares the server's HTML against. React recovers a text-node difference
// without an error in this environment, so the guard is that both passes
// produce the same text: assert on the markup, not on a console message.
const firstPass = (ui: React.JSX.Element): string => renderToString(ui)

const hydrate = (ui: React.JSX.Element, serverHtml: string): HTMLElement => {
  const container = document.createElement('div')
  container.innerHTML = serverHtml
  document.body.appendChild(container)
  render(ui, { container, hydrate: true })
  return container
}

describe('ViewerLocalDate', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    window.document.body.innerHTML = ''
  })

  it('renders the stable text on the first pass, then the viewer text', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    const texts = shortDateTexts(INSTANT)
    expect(texts).toEqual({ stable: 'Dec 10', local: 'Dec 9' })

    const serverHtml = firstPass(<ViewerLocalDate {...texts} />)
    expect(serverHtml).toBe('Dec 10')

    expect(
      hydrate(<ViewerLocalDate {...texts} />, serverHtml).textContent,
    ).toBe('Dec 9')
  })

  it('renders the same first pass whatever the runtime zone', () => {
    // The server runs in one zone for every viewer; the stable text must not
    // depend on which. A western and an eastern runtime disagree on the
    // viewer's text and must not disagree here.
    vi.stubEnv('TZ', 'America/Los_Angeles')
    const west = firstPass(<ViewerLocalDate {...shortDateTexts(INSTANT)} />)
    vi.stubEnv('TZ', 'Asia/Tokyo')
    const east = firstPass(<ViewerLocalDate {...shortDateTexts(INSTANT)} />)

    expect(west).toBe('Dec 10')
    expect(east).toBe('Dec 10')
  })

  it('hydrates a history row date the same way', () => {
    // 7 PM Eastern was midnight UTC: the email case that put a viewer-local
    // day into server markup.
    vi.stubEnv('TZ', 'America/New_York')
    const texts = shortOutreachDateTexts(INSTANT, { instant: true })
    expect(texts).toEqual({ stable: 'Dec 10', local: 'Dec 9' })

    const serverHtml = firstPass(<ViewerLocalDate {...texts} />)
    expect(
      hydrate(<ViewerLocalDate {...texts} />, serverHtml).textContent,
    ).toBe('Dec 9')
  })

  it('leaves identical texts alone, as a date-only row has', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    const texts = shortOutreachDateTexts('2026-09-07')
    expect(texts.stable).toBe(texts.local)

    const serverHtml = firstPass(<ViewerLocalDate {...texts} />)
    expect(
      hydrate(<ViewerLocalDate {...texts} />, serverHtml).textContent,
    ).toBe('Sep 7')
  })

  it('keeps the stable text when the local text is blank', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    const serverHtml = firstPass(<ViewerLocalDate stable="Dec 10" local="" />)
    expect(
      hydrate(<ViewerLocalDate stable="Dec 10" local="" />, serverHtml)
        .textContent,
    ).toBe('Dec 10')
  })
})
