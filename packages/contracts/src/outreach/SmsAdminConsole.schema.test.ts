import { describe, expect, it } from 'vitest'
import {
  checkSmsStandards,
  findSmsLinks,
  findSmsUrlIssues,
  toPlainSmsText,
} from './SmsAdminConsole.schema'

// A compliant baseline every case below edits, so a failure names the one rule
// under test rather than the four the fixture forgot.
const compliant = [
  'Hi {first_name}, it is Jane Doe running for City Council.',
  'Read the plan at https://janedoe.com/plan',
  'Paid for by Friends of Jane.',
  'Reply STOP to opt out.',
].join('\n')

const context = {
  candidateNames: ['Jane Doe'],
  committeeName: 'Friends of Jane',
}

describe('checkSmsStandards link_shortener', () => {
  it('passes a script whose links are full web addresses', () => {
    expect(checkSmsStandards(compliant, context)).toEqual({
      passed: true,
      failures: [],
    })
  })

  // The message that cost a candidate two charges on 2026-09-30: the texting
  // vendor only rejects a shortener at job creation, which happens after the
  // card is charged, so this has to fail before checkout.
  it('fails the shortened donation link the vendor rejects after payment', () => {
    const verdict = checkSmsStandards(
      compliant.replace('https://janedoe.com/plan', 'https://bit.ly/47ri12e'),
      context,
    )

    expect(verdict.passed).toBe(false)
    expect(verdict.failures).toEqual(['link_shortener'])
  })

  // A shortener does not always arrive after a space. These are the shapes a
  // real script produces: a label, a comma, the end of a sentence.
  it('catches a shortener behind any punctuation', () => {
    for (const link of [
      'link:bit.ly/abc',
      'donate,bit.ly/abc',
      'here.bit.ly/abc',
      '(bit.ly/abc)',
    ]) {
      const verdict = checkSmsStandards(
        compliant.replace('https://janedoe.com/plan', link),
        context,
      )
      expect(verdict.failures, link).toContain('link_shortener')
    }
  })

  it('catches a shortener written without a scheme or a path', () => {
    for (const link of ['bit.ly/abc', 'www.tinyurl.com/abc', 'is.gd']) {
      const verdict = checkSmsStandards(
        compliant.replace('https://janedoe.com/plan', link),
        context,
      )
      expect(verdict.failures, link).toContain('link_shortener')
    }
  })

  // The host list is matched on boundaries, not substrings: a campaign domain
  // that happens to end in a shortener's name must still be sendable.
  it('does not fire on a full domain that merely contains a shortener name', () => {
    for (const link of [
      'https://rabbit.lyrics.example.com/x',
      'https://t.community/x',
      'https://bit.lyric.example.org',
      'mybit.ly/x',
      'my-bit.ly-thing',
      // A shortener's name is also the start of longer, legitimate domains.
      'https://t.co.uk/donate',
      'https://is.gd.example.com/page',
    ]) {
      const verdict = checkSmsStandards(
        compliant.replace('https://janedoe.com/plan', link),
        context,
      )
      expect(verdict.failures, link).not.toContain('link_shortener')
    }
  })
})

describe('checkSmsStandards restricted_word', () => {
  // The wording that reached payment on 2026-10-15 (ENG-11310): the vendor
  // refused it at job creation, after the card was held.
  it.each([
    'I have fought for victims of domestic violence and sexual assault.',
    'SEXUAL assault survivors deserve better.',
    '(Stop2End)',
    'Help us transfer power back to the people.',
  ])('fails a script the vendor refuses: %s', (line) => {
    const verdict = checkSmsStandards(
      compliant.replace('Read the plan', `${line} Read the plan`),
      context,
    )

    expect(verdict.passed).toBe(false)
    expect(verdict.failures).toEqual(['restricted_word'])
  })

  // Whole words only. Nothing shows the vendor refuses these, and a false
  // block stops a candidate who could have sent.
  it.each(['asexual', 'sexuality', 'stop2ending', 'transferred'])(
    'passes a word that only contains a restricted one: %s',
    (word) => {
      const verdict = checkSmsStandards(
        compliant.replace('Read the plan', `${word} Read the plan`),
        context,
      )

      expect(verdict.failures).not.toContain('restricted_word')
    },
  )
})

describe('checkSmsStandards invalid_url', () => {
  const withLink = (link: string) =>
    compliant.replace('https://janedoe.com/plan', link)

  it.each([
    ['https://janedoe.com/plan.', 'https://janedoe.com/plan'],
    ['janedoe.com.', 'janedoe.com'],
    ['www.janedoe.com,', 'www.janedoe.com'],
    ['janedoe.com/vote!', 'janedoe.com/vote'],
    ['(janedoe.com.)', 'janedoe.com'],
  ])('flags trailing punctuation on %s', (link, fixed) => {
    const verdict = checkSmsStandards(withLink(link), context)

    expect(verdict.failures).toEqual(['invalid_url'])
    expect(findSmsUrlIssues(withLink(link))).toEqual([
      expect.objectContaining({ issue: 'trailing_punctuation', fixed }),
    ])
  })

  it.each([
    'htps://janedoe.com',
    'https:/janedoe.com',
    'https//janedoe.com',
    'https:///janedoe.com',
    'https://janedoe',
    'https://janedoe..com',
    'janedoe..com',
    'www.janedoe',
    'https://www.janedoe',
  ])('flags a malformed address: %s', (link) => {
    expect(checkSmsStandards(withLink(link), context).failures).toEqual([
      'invalid_url',
    ])
    expect(findSmsUrlIssues(withLink(link))).toEqual([
      expect.objectContaining({ issue: 'malformed' }),
    ])
  })

  it.each([
    'https://janedoe.com/plan',
    'https://janedoe.com/plan?ref=sms#top',
    '(janedoe.com)',
    '(see janedoe.com).',
    '"janedoe.com",',
    'JaneDoe.org',
    'Email help@janedoe.com.',
    'Meet us in St. Louis, e.g. downtown, U.S. 1.',
    'Note: polls open at 7.',
  ])('passes %s', (link) => {
    expect(checkSmsStandards(withLink(link), context).failures).toEqual([])
  })
})

describe('styled letters', () => {
  // What the compose bar writes for bold and italic.
  const bold = '𝗩𝗼𝘁𝗲 𝘁𝗿𝗮𝗻𝘀𝗳𝗲𝗿'
  const italic = '𝘑𝘢𝘯𝘦'

  it('reads bold and italic letters as plain', () => {
    expect(toPlainSmsText(`${bold} ${italic} 🗳️`)).toBe('Vote transfer Jane 🗳️')
  })

  it('catches a styled restricted word', () => {
    const verdict = checkSmsStandards(
      compliant.replace('Read the plan', `${bold}. Read the plan`),
      context,
    )
    expect(verdict.failures).toEqual(['restricted_word'])
  })

  it('counts a styled name as the name', () => {
    const verdict = checkSmsStandards(
      compliant.replace('Jane Doe', '𝗝𝗮𝗻𝗲 𝗗𝗼𝗲'),
      context,
    )
    expect(verdict.failures).toEqual([])
  })

  it('finds where each link sits', () => {
    const script = 'See (janedoe.com) or https://x.org/a. St. Louis'
    expect(
      findSmsLinks(script).map(({ start, end }) => script.slice(start, end)),
    ).toEqual(['janedoe.com)', 'https://x.org/a.'])
  })

  it('fails a styled opt-out or disclaimer, which carriers read as styled', () => {
    expect(
      checkSmsStandards(compliant.replace('Reply STOP', '𝗥𝗲𝗽𝗹𝘆 𝗦𝗧𝗢𝗣'), context)
        .failures,
    ).toEqual(['opt_out_line'])
    expect(
      checkSmsStandards(
        compliant.replace(
          'Paid for by Friends of Jane',
          '𝗣𝗮𝗶𝗱 𝗳𝗼𝗿 𝗯𝘆 Friends of Jane',
        ),
        context,
      ).failures,
    ).toEqual(['paid_for_by'])
  })

  it('flags a styled link, which a phone cannot open', () => {
    const script = compliant.replace('https://janedoe.com/plan', '𝗷𝗮𝗻𝗲𝗱𝗼𝗲.𝗰𝗼𝗺')
    expect(checkSmsStandards(script, context).failures).toEqual(['invalid_url'])
  })
})

describe('checkSmsStandards opt_out_line', () => {
  const failures = (script: string) =>
    checkSmsStandards(`Hi {first_name}. ${script}`).failures

  it('passes the opt-out instruction however it is punctuated', () => {
    for (const line of [
      'Reply STOP to opt out.',
      'reply stop',
      'Reply STOP.',
      'Reply STOP, and we will stop.',
      'Reply "STOP" to opt out.',
      'reply “stop” to opt out',
      "Reply 'STOP' to opt out.",
    ]) {
      expect(failures(line)).not.toContain('opt_out_line')
    }
  })

  it('fails "stop" that is only the start of a longer word', () => {
    expect(failures('Reply stoppage is not an opt-out.')).toContain(
      'opt_out_line',
    )
  })
})
