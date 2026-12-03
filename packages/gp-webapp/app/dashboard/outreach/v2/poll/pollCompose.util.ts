import { mergeTagToken } from '@goodparty_org/contracts'

const OPT_OUT_LINE = 'Reply STOP to opt out.'

// The sender line gp-api composes around the question: the official's name
// and office, joined the same way, so the preview is the text people get.
export const pollSenderLine = (name: string, office: string): string =>
  [name, office].filter(Boolean).join(', ')

export const pollIntro = (name: string, office: string): string =>
  `Hi ${mergeTagToken('first_name', 'serve')}, this is ${pollSenderLine(name, office)}.`

export const pollFooter = OPT_OUT_LINE

// A poll sent before gp-api kept its question in `script` has only its
// composed text, so the question is cut back out when the intro matches this
// official as they write it now. Under another name or office the end of the
// old intro cannot be told from an initial or an abbreviation, so the copy
// starts with an empty question rather than risk a second greeting.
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
  return /^Hi .+?, this is /.test(body) ? '' : body.trim()
}

export const composePollMessage = (
  question: string,
  name: string,
  office: string,
): string => `${pollIntro(name, office)} ${question} ${pollFooter}`
