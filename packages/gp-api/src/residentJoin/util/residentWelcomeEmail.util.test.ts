import { describe, expect, it } from 'vitest'
import {
  ResidentWelcomeEmailInput,
  residentWelcomeEmailFrom,
  residentWelcomeEmailHtml,
  residentWelcomeEmailSubject,
  residentWelcomeEmailText,
} from './residentWelcomeEmail.util'

const input = (
  overrides: Partial<ResidentWelcomeEmailInput> = {},
): ResidentWelcomeEmailInput => ({
  residentFirstName: 'Tom',
  officialName: 'Carla Reyes',
  officialFirstName: 'Carla',
  officeName: 'Maplewood City Council',
  place: 'Maplewood',
  officialAvatarUrl: 'https://assets.goodparty.org/carla.jpg',
  phone: '(555) 555-0100',
  shareUrl: 'https://goodparty.org/join/eo-carla?src=share',
  ...overrides,
})

describe('residentWelcomeEmailFrom', () => {
  it('strips quotes, angle brackets, line breaks and backslashes', () => {
    expect(residentWelcomeEmailFrom('Carla "x" <y>\r\nBcc: a\\b')).toBe(
      '"Carla x yBcc: ab via GoodParty.org" <noreply@goodparty.org>',
    )
  })
})

describe('residentWelcomeEmailSubject', () => {
  it('drops the name when there is none', () => {
    expect(residentWelcomeEmailSubject(null)).toBe('Thanks for joining')
  })
})

describe('residentWelcomeEmailHtml', () => {
  it('escapes names typed by people', () => {
    const html = residentWelcomeEmailHtml(
      input({
        residentFirstName: '<b>Tom</b>',
        officialName: `Carla "C" O'Reyes`,
        officialFirstName: '<i>Carla</i>',
        officeName: '<script>x</script>',
      }),
    )

    expect(html).not.toContain('<b>Tom</b>')
    expect(html).toContain('Hi &lt;b&gt;Tom&lt;/b&gt;,')
    expect(html).toContain('Carla &quot;C&quot; O&#39;Reyes')
    expect(html).toContain('&lt;i&gt;Carla&lt;/i&gt;')
    expect(html).not.toContain('<script>')
  })

  it('keeps a quote in a URL from leaving its attribute', () => {
    const html = residentWelcomeEmailHtml(
      input({
        officialAvatarUrl: 'https://x.org/a.jpg" onerror="alert(1)',
        shareUrl: 'https://x.org/join" onclick="alert(1)',
      }),
    )

    expect(html).not.toContain('" onerror="')
    expect(html).not.toContain('" onclick="')
    expect(html).toContain('a.jpg&quot; onerror=&quot;alert(1)')
  })

  it('leaves out what it does not have', () => {
    const html = residentWelcomeEmailHtml(
      input({
        residentFirstName: null,
        officialAvatarUrl: null,
        officeName: null,
        phone: null,
        place: null,
      }),
    )

    expect(html).toContain('Hi,')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('Maplewood City Council')
    expect(html).toContain('I’ll text you a short question')
    expect(html).toContain('I want to hear what matters to you.')
  })
})

describe('residentWelcomeEmailText', () => {
  it('reads without a name or phone', () => {
    const text = residentWelcomeEmailText(
      input({ residentFirstName: null, phone: null }),
    )

    expect(text.startsWith('Hi,')).toBe(true)
    expect(text).toContain('I’ll text you a short question')
    expect(text).toContain('eo-carla?src=share')
  })
})
