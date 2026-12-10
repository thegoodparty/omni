import {
  SMS_REVIEW_RULE_COPY,
  type SmsReviewFinding,
} from '@goodparty_org/contracts'
import { User } from '../../generated/prisma'
import { WEBAPP_ROOT } from 'src/shared/util/appEnvironment.util'

// engagement_prompt is advisory: it never holds a text, so it is never a
// reason to tell anyone one was held.
export const blockingFindings = (
  findings: readonly SmsReviewFinding[],
): SmsReviewFinding[] =>
  findings.filter(
    (finding) =>
      finding.verdict !== 'pass' && finding.rule !== 'engagement_prompt',
  )

export const reviewFlaggedEmailBody = (
  user: Pick<User, 'firstName'>,
  scheduledSend: string | undefined,
  findings: readonly SmsReviewFinding[],
) => {
  const greeting = user.firstName ? `Hi ${user.firstName},` : 'Hi,'
  const when = scheduledSend ? ` for ${scheduledSend}` : ''
  return [
    greeting,
    '',
    `We are holding your text${when} until a few things are fixed.`,
    '',
    'What to fix:',
    ...blockingFindings(findings).map(
      (finding) => `- ${SMS_REVIEW_RULE_COPY[finding.rule].candidate}`,
    ),
    '',
    `Open it at ${WEBAPP_ROOT}/dashboard/outreach to make the changes.`,
    '',
    'Questions? Email help@goodparty.org.',
  ].join('\n')
}
