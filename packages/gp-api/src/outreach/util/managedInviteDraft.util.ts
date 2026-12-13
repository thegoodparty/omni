import { ManagedInviteDraftStateSchema } from '@goodparty_org/contracts'
import { OutreachStatus, OutreachType, Prisma } from '../../generated/prisma'

export const MANAGED_INVITE_DRAFT_STATE = { channel: 'managed_invite' } as const

export const isManagedInviteDraftState = (state: unknown): boolean =>
  ManagedInviteDraftStateSchema.safeParse(state).success

// Where an office's saved civic panel invite lives. The managed panel's
// approve clears it with the same filter.
export const managedInviteDraftWhere = (
  organizationSlug: string,
): Prisma.OutreachWhereInput => ({
  organizationSlug,
  campaignId: null,
  outreachType: OutreachType.text,
  status: OutreachStatus.draft,
  draftState: { path: ['channel'], equals: 'managed_invite' },
})
