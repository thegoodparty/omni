// The thank-you email a resident gets once setup is done, in the official's
// voice. Every name in it was typed by a person (the official, the resident),
// so all of it is escaped before it reaches a mail client.

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

// A display name inside `"..." <address>`: quotes, angle brackets and line
// breaks would end the name or inject a header.
const displayName = (value: string): string =>
  value.replace(/["<>\r\n\\]/g, '').trim()

export type ResidentWelcomeEmailInput = {
  residentFirstName: string | null
  officialName: string
  officialFirstName: string
  officeName: string | null
  officialAvatarUrl: string | null
  shareUrl: string
}

const THANKS_LINE =
  'Thanks for joining. About once a month, I’ll ask for your input on what matters to you, so your views shape what I work on.'

const SHARE_HEADING = 'Help me hear from more voices in our community'

const SHARE_LINE =
  'Know a neighbor who cares about our community? Send them this link so they can join too.'

const SHARE_LABEL = 'Share with a neighbor'

export const residentWelcomeEmailFrom = (officialName: string): string =>
  `"${displayName(officialName)} via GoodParty.org" <noreply@goodparty.org>`

export const residentWelcomeEmailSubject = (
  residentFirstName: string | null,
): string =>
  residentFirstName
    ? `Thanks for joining, ${residentFirstName}`
    : 'Thanks for joining'

const paragraph = (text: string): string =>
  `<p style="margin: 0 0 16px; font-size: 16px; line-height: 24px; font-family: Arial, sans-serif; color: #0a0a0a;">${text}</p>`

export const residentWelcomeEmailHtml = (
  input: ResidentWelcomeEmailInput,
): string => {
  const official = escapeHtml(input.officialName)
  const greeting = input.residentFirstName
    ? `Hi ${escapeHtml(input.residentFirstName)},`
    : 'Hi,'
  const avatar = input.officialAvatarUrl
    ? `<img src="${escapeHtml(input.officialAvatarUrl)}" alt="${official}" width="48" height="48" style="width: 48px; height: 48px; border-radius: 24px; display: block;" />`
    : ''
  const office = input.officeName
    ? `<div style="font-size: 14px; line-height: 20px; font-family: Arial, sans-serif; color: #70757a;">${escapeHtml(input.officeName)}</div>`
    : ''
  return `<table border="0" cellpadding="0" cellspacing="0" width="100%">
  <tbody>
    <tr>
      <td style="padding-bottom: 16px;">
        <table border="0" cellpadding="0" cellspacing="0">
          <tr>
            ${avatar ? `<td style="padding-right: 12px;">${avatar}</td>` : ''}
            <td>
              <div style="font-size: 14px; line-height: 20px; font-family: Arial, sans-serif; font-weight: bold; color: #0a0a0a;">${official}</div>
              ${office}
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td>
        ${paragraph(greeting)}
        ${paragraph(THANKS_LINE)}
        ${paragraph('To leave, reply STOP to any text.')}
        ${paragraph(escapeHtml(input.officialFirstName))}
      </td>
    </tr>
    <tr>
      <td style="padding: 8px 0 24px; border-top: 1px solid #d1d8df;">
        <div style="padding-top: 16px; font-size: 16px; line-height: 24px; font-family: Arial, sans-serif; font-weight: bold; color: #0a0a0a;">${SHARE_HEADING}</div>
        <div style="margin-bottom: 16px; font-size: 14px; line-height: 20px; font-family: Arial, sans-serif; color: #70757a;">${SHARE_LINE}</div>
        <a href="${escapeHtml(input.shareUrl)}" style="display: inline-block; padding: 12px 24px; background: #1e63ec; color: #ffffff; font-size: 16px; font-family: Arial, sans-serif; border-radius: 999px; text-decoration: none;">${SHARE_LABEL}</a>
      </td>
    </tr>
    <tr>
      <td style="font-size: 12px; line-height: 16px; font-family: Arial, sans-serif; color: #70757a;">
        Sent by GoodParty.org for ${official}. You got this because you joined ${official}’s updates.
      </td>
    </tr>
  </tbody>
</table>`
}

export const residentWelcomeEmailText = (
  input: ResidentWelcomeEmailInput,
): string =>
  [
    input.residentFirstName ? `Hi ${input.residentFirstName},` : 'Hi,',
    THANKS_LINE,
    'To leave, reply STOP to any text.',
    input.officialFirstName,
    SHARE_HEADING,
    `${SHARE_LINE} ${input.shareUrl}`,
    `Sent by GoodParty.org for ${input.officialName}. You got this because you joined ${input.officialName}’s updates.`,
  ].join('\n\n')
