-- Sales tax Stripe added on top of the plan price (CA SB 122 from 2027).
-- amount_cents stays the total charged, tax included.
ALTER TABLE "campaign_plan_purchase" ADD COLUMN "tax_cents" INTEGER NOT NULL DEFAULT 0;
