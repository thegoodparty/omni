import { User } from '../../generated/prisma'
import { WEBAPP_ROOT } from 'src/shared/util/appEnvironment.util'

export const reviewExpiredEmailBody = (
  user: Pick<User, 'firstName'>,
  paid: boolean,
  scheduledSend: string | undefined,
) => {
  const greeting = user.firstName ? `Hi ${user.firstName},` : 'Hi,'
  const when = scheduledSend ? ` for ${scheduledSend}` : ''
  return [
    greeting,
    '',
    `Your text${when} was not cleared before its send window closed, so it did not send. ${paid ? 'We canceled it and returned your payment.' : 'We canceled it.'}`,
    '',
    `Pick a new date and send it again at ${WEBAPP_ROOT}/dashboard/outreach.`,
    '',
    'Questions? Email help@goodparty.org.',
  ].join('\n')
}
