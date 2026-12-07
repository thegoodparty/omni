import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { usePlan } from './deriveMembershipState'

const { mockUseCampaign } = vi.hoisted(() => ({ mockUseCampaign: vi.fn() }))
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => mockUseCampaign(),
}))

const planFor = (campaign: object | null) => {
  mockUseCampaign.mockReturnValue([campaign])
  return renderHook(() => usePlan()).result.current
}

describe('usePlan', () => {
  it('reads a free campaign with no credit', () => {
    expect(planFor({ plan: 'free', isPro: false })).toEqual({
      plan: 'free',
      heldPlan: 'free',
      isPaid: false,
      onSubscription: false,
      onOneTimePlan: false,
      planEndsAt: null,
      creditCents: 0,
    })
  })

  it('reads the plan columns for a paid campaign', () => {
    const state = planFor({
      plan: 'team',
      isPro: true,
      planEndsAt: '2026-12-01T00:00:00.000Z',
      outreachCreditCents: 17500,
    })
    expect(state.plan).toBe('team')
    expect(state.isPaid).toBe(true)
    expect(state.planEndsAt).toEqual(new Date('2026-12-01T00:00:00.000Z'))
    expect(state.creditCents).toBe(17500)
  })

  it('treats a legacy Pro campaign whose plan column still reads free as pro', () => {
    expect(planFor({ plan: 'free', isPro: true })).toMatchObject({
      plan: 'pro',
      isPaid: true,
    })
  })

  it('reads a legacy subscriber as pro, and as a subscriber once stamped', () => {
    expect(
      planFor({ plan: 'free', isPro: true, planPricingModel: null }),
    ).toMatchObject({ plan: 'pro', isPaid: true, onSubscription: false })
    expect(
      planFor({ plan: 'pro', isPro: true, planPricingModel: 'subscription' }),
    ).toMatchObject({ plan: 'pro', isPaid: true, onSubscription: true })
    expect(
      planFor({
        plan: 'free',
        isPro: false,
        planPricingModel: 'subscription',
        planEndedAt: '2026-11-01T00:00:00.000Z',
      }).onSubscription,
    ).toBe(false)
    expect(
      planFor({ plan: 'pro', isPro: true, planPricingModel: 'one_time' })
        .onSubscription,
    ).toBe(false)
  })

  it('reads onSubscription the way gp-api reads onLiveSubscription', () => {
    const subscriptionId = { subscriptionId: 'sub_1' }
    // A legacy subscriber is seen through isPro and the subscription id.
    expect(
      planFor({ plan: 'free', isPro: true, details: subscriptionId })
        .onSubscription,
    ).toBe(true)
    expect(
      planFor({ plan: 'free', isPro: true, details: {} }).onSubscription,
    ).toBe(false)
    expect(
      planFor({ plan: 'free', isPro: false, details: subscriptionId })
        .onSubscription,
    ).toBe(false)
    // A one-time plan outranks a stray subscription on the same campaign.
    expect(
      planFor({
        plan: 'pro',
        isPro: true,
        planPricingModel: 'one_time',
        details: subscriptionId,
      }).onSubscription,
    ).toBe(false)
    // Once the one-time plan has ended, the subscription is live again.
    expect(
      planFor({
        plan: 'pro',
        isPro: true,
        planPricingModel: 'one_time',
        planEndedAt: '2026-11-01T00:00:00.000Z',
        details: subscriptionId,
      }).onSubscription,
    ).toBe(true)
  })

  it('reads onOneTimePlan the way gp-api reads holdsOneTimePlan', () => {
    expect(
      planFor({ plan: 'pro', isPro: true, planPricingModel: 'one_time' })
        .onOneTimePlan,
    ).toBe(true)
    // An ended plan is not held any more.
    expect(
      planFor({
        plan: 'pro',
        isPro: true,
        planPricingModel: 'one_time',
        planEndedAt: '2026-11-01T00:00:00.000Z',
      }).onOneTimePlan,
    ).toBe(false)
    expect(
      planFor({ plan: 'pro', isPro: true, planPricingModel: 'subscription' })
        .onOneTimePlan,
    ).toBe(false)
    expect(planFor({ plan: 'free', isPro: false }).onOneTimePlan).toBe(false)
  })

  it('reads heldPlan from the plan columns the way gp-api prices a purchase', () => {
    expect(planFor({ plan: 'pro', isPro: true }).heldPlan).toBe('pro')
    expect(planFor({ plan: 'team', isPro: true }).heldPlan).toBe('team')
    // A legacy subscriber is pro for access, but holds no plan.
    expect(planFor({ plan: 'free', isPro: true })).toMatchObject({
      plan: 'pro',
      heldPlan: 'free',
    })
    // An ended plan no longer counts as held.
    expect(
      planFor({
        plan: 'pro',
        isPro: true,
        planEndedAt: '2026-11-01T00:00:00.000Z',
      }).heldPlan,
    ).toBe('free')
  })

  it('has no plan state without a campaign', () => {
    expect(planFor(null)).toMatchObject({ plan: 'free', isPaid: false })
  })
})
