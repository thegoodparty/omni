import { mergeTagToken } from '@goodparty_org/contracts'

const OPT_OUT_LINE = 'Reply STOP to opt out.'

// The sender line gp-api composes around the question: the official's name
// and office, joined the same way, so the preview is the text people get.
export const pollSenderLine = (name: string, office: string): string =>
  [name, office].filter(Boolean).join(', ')

export const pollIntro = (name: string, office: string): string =>
  `Hi ${mergeTagToken('first_name', 'serve')}, this is ${pollSenderLine(name, office)}.`

export const pollFooter = OPT_OUT_LINE

// Words whose period does not end the intro: titles and place words such as
// "St.", "Jr." or "Rep.", and dotted initials such as "U.S.". A bare state
// code such as "DC" does end it.
const ABBREVIATION =
  /(?:^|[\s,])(?:St|Ste|Mt|Ft|Dr|Jr|Sr|Mr|Mrs|Ms|No|Rep|Sen|Gov|Hon|Lt|Co|Twp|Ave|[A-Z]|[A-Za-z]\.[A-Za-z.]*)$/

// A sent poll keeps only its composed text, so a copy cuts the question back
// out. The intro is matched as this official writes it now; one sent under
// another name or office ends at the first period after "this is" that
// closes a word rather than an abbreviation.
export const pollQuestionFromMessage = (
  message: string,
  name: string,
  office: string,
): string => {
  const body = message.endsWith(` ${pollFooter}`)
    ? message.slice(0, -pollFooter.length - 1)
    : message
  for (const intro of [pollIntro(name, office), pollIntro(name, '')]) {
    if (body.startsWith(`${intro} `)) return body.slice(intro.length).trim()
  }
  const sender = body.match(/^Hi .+?, this is /)
  if (!sender) return body.trim()
  for (const stop of body.matchAll(/\.\s+/g)) {
    if (stop.index < sender[0].length) continue
    // A period right after another is the one pollIntro adds after the office.
    const afterPeriod = body[stop.index - 1] === '.'
    if (
      !afterPeriod &&
      ABBREVIATION.test(body.slice(sender[0].length, stop.index))
    )
      continue
    return body.slice(stop.index + stop[0].length).trim()
  }
  // Better an empty question than one that sends a second greeting.
  return ''
}

export const composePollMessage = (
  question: string,
  name: string,
  office: string,
): string => `${pollIntro(name, office)} ${question} ${pollFooter}`
