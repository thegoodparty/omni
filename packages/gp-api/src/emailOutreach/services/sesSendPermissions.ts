interface SesSendShape {
  /** The call this shape is made with, as `ses.service.ts` names it. */
  call: string
  /** Every IAM action SES authorises that call under. */
  actions: readonly string[]
}

/**
 * The IAM action(s) SES authorises for each send shape the outreach path
 * calls. IAM does not give one action name per SES API call: a bulk send that
 * names a template is authorised against the legacy `ses:SendBulkTemplatedEmail`
 * action as well as the v2 `ses:SendBulkEmail`, and a single templated send
 * likewise needs `ses:SendTemplatedEmail` beside `ses:SendEmail`.
 *
 * The gp-api task role's grant (`deploy/components/email-outreach.ts`) is
 * checked against this table by `deploy/components/email-outreach.test.ts`, so
 * a send shape belongs here in the same change that adds its call to
 * `ses.service.ts`. A name missing from
 * the grant is invisible until production: dev and preview send through the SES
 * mock, and only prod calls real SES (ENG-11894).
 */
export const sesSendShapes: readonly SesSendShape[] = [
  {
    // SendEmailCommand with `Content.Simple`: single sends and reply forwards.
    call: 'SendEmailCommand (inline content)',
    actions: ['ses:SendEmail'],
  },
  {
    // SendBulkEmailCommand with `DefaultContent.Template`: the send sweep.
    call: 'SendBulkEmailCommand (template)',
    actions: ['ses:SendBulkEmail', 'ses:SendBulkTemplatedEmail'],
  },
]
