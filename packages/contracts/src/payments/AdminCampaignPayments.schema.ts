import { z } from 'zod'

// Stripe's PaymentIntent statuses, as gp-api reads them back unchanged.
export const AdminCampaignPaymentStatusSchema = z.enum([
  'canceled',
  'processing',
  'requires_action',
  'requires_capture',
  'requires_confirmation',
  'requires_payment_method',
  'succeeded',
])
export type AdminCampaignPaymentStatus = z.infer<
  typeof AdminCampaignPaymentStatusSchema
>

// One Stripe PaymentIntent stamped with the campaign's id. `amountCents` is
// what was charged or held, `amountReceivedCents` what Stripe collected.
// `payerUserId` is null on a payment that never carried a userId (an email
// hold), and `livemode` says which Stripe dashboard holds it.
export const AdminCampaignPaymentSchema = z.object({
  id: z.string(),
  createdAt: z.string().datetime(),
  description: z.string().nullable(),
  amountCents: z.number().int(),
  amountReceivedCents: z.number().int(),
  currency: z.string(),
  status: AdminCampaignPaymentStatusSchema,
  payerUserId: z.number().int().nullable(),
  customerId: z.string().nullable(),
  livemode: z.boolean(),
})
export type AdminCampaignPayment = z.infer<typeof AdminCampaignPaymentSchema>

// `hasMore` is true when the campaign has more payments than gp-api reads in
// one request; the list holds the newest.
export const AdminCampaignPaymentsSchema = z.object({
  payments: z.array(AdminCampaignPaymentSchema),
  hasMore: z.boolean(),
})
export type AdminCampaignPayments = z.infer<typeof AdminCampaignPaymentsSchema>
