// Managed Amplitude flag, read for the buyer when a plan checkout session is
// created. On, the session collects a full billing address and Stripe Tax
// adds sales tax on top of the plan price wherever GoodParty holds an active
// Stripe Tax registration (California only, under SB 122 from 2027-01-01).
// Stripe refuses automatic_tax until Stripe Tax is activated on the account,
// so the flag stays off in an environment until that is done.
export const WIN_PLAN_SALES_TAX_FLAG = 'win_plan_sales_tax'

// Stripe's "Software as a service (SaaS) - business use" code. Pending CPA
// confirmation.
export const PLAN_TAX_CODE = 'txcd_10103001'
