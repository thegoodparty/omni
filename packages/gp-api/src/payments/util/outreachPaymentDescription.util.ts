const UNITS = {
  text: { one: 'text message', many: 'text messages' },
  call: { one: 'call', many: 'calls' },
  email: { one: 'email', many: 'emails' },
} as const

export type OutreachPaymentUnit = keyof typeof UNITS

// What an outreach payment reads as in Stripe (the product, the payment, the
// receipt): the messages it paid for, "1,240 text messages".
export const outreachPaymentDescription = (
  unit: OutreachPaymentUnit,
  count: number,
): string => {
  const { one, many } = UNITS[unit]
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`
}
