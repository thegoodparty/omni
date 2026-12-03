import { mergeTagToken } from '@goodparty_org/contracts'

const OPT_OUT_LINE = 'Reply STOP to opt out.'

// The sender line gp-api composes around the question: the official's name
// and office, joined the same way, so the preview is the text people get.
export const pollSenderLine = (name: string, office: string): string =>
  [name, office].filter(Boolean).join(', ')

export const pollIntro = (name: string, office: string): string =>
  `Hi ${mergeTagToken('first_name', 'serve')}, this is ${pollSenderLine(name, office)}.`

export const pollFooter = OPT_OUT_LINE

// A sent poll keeps only its composed text, so a copy cuts the question back
// out. The intro is matched as this official writes it now; one sent under
// another name or office drops its first sentence instead.
export const pollQuestionFromMessage = (
  message: string,
  name: string,
  office: string,
): string => {
  const body = message.endsWith(` ${pollFooter}`)
    ? message.slice(0, -pollFooter.length - 1)
    : message
  const intro = `${pollIntro(name, office)} `
  if (body.startsWith(intro)) return body.slice(intro.length).trim()
  return body.replace(/^Hi .+?, this is .+?\.\s+/, '').trim()
}

export const composePollMessage = (
  question: string,
  name: string,
  office: string,
): string => `${pollIntro(name, office)} ${question} ${pollFooter}`
