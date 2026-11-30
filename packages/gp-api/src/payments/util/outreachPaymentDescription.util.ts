const KINDS = {
  text: { label: 'Text outreach', one: 'text', many: 'texts' },
  poll: { label: 'Poll', one: 'text', many: 'texts' },
  robocall: { label: 'Robocall outreach', one: 'call', many: 'calls' },
  email: { label: 'Email outreach', one: 'email', many: 'emails' },
} as const

export type OutreachPaymentKind = keyof typeof KINDS

// What a payment reads as in Stripe (the product, the payment, the receipt):
// "Text outreach: 1,240 texts".
export const outreachPaymentDescription = (
  kind: OutreachPaymentKind,
  count: number,
): string => {
  const { label, one, many } = KINDS[kind]
  return `${label}: ${count.toLocaleString('en-US')} ${count === 1 ? one : many}`
}
