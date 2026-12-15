import { z } from 'zod'
import { ORGANIZATION_ROLE_VALUES } from '../generated/enums'

// The rollout flag for the public resident sign-up page. Flags follow the
// organization: the page resolves the office's owner and reads the flag for
// them, so a resident (or a logged-out visitor) is never bucketed on their own.
export const SERVE_CIVIC_PANEL_SIGN_UP_FLAG = 'serve-civic-panel-sign-up'

// What a resident sees before signing up: the office they are signing up with,
// named the way the official's own copy names it. Nothing about the panel's
// members, districts or owner's account crosses to a logged-out visitor.
export const ResidentJoinOfficeSchema = z.object({
  officeSlug: z.string(),
  // The office as the official entered it ("City Council", "Mayor"), or null
  // when they never set a custom name.
  officeName: z.string().nullable(),
  // The official's full name, as they sign their own posts.
  officialName: z.string().nullable(),
})
export type ResidentJoinOffice = z.infer<typeof ResidentJoinOfficeSchema>

export const ResidentJoinRequestSchema = z.object({
  officeSlug: z.string().min(1).max(100),
})
export type ResidentJoinRequest = z.infer<typeof ResidentJoinRequestSchema>

// The public lookup. `office` is null when the office is not open to sign-up
// (unknown, not a Serve office, no approved panel, panel stopped, or the flag
// is off), and the page then shows its closed state. Nothing about any caller
// is in it: the page decides the signed-in paths from Clerk's own session and
// the viewer's own org list, never from this response.
export const ResidentJoinLookupResponseSchema = z.object({
  office: ResidentJoinOfficeSchema.nullable(),
})
export type ResidentJoinLookupResponse = z.infer<
  typeof ResidentJoinLookupResponseSchema
>

// A resident's seat lives on the office's civic panel, not on the org's team
// enum, so the join response reports it as its own literal beside a real org
// role.
export const RESIDENT_JOIN_ROLE = 'resident' as const
export const RESIDENT_JOIN_ROLE_VALUES = [
  ...ORGANIZATION_ROLE_VALUES,
  RESIDENT_JOIN_ROLE,
] as const
export type ResidentJoinRole = (typeof RESIDENT_JOIN_ROLE_VALUES)[number]
export const ResidentJoinRoleSchema = z.enum(RESIDENT_JOIN_ROLE_VALUES)

// The join is idempotent: an existing membership of ANY role comes back as it
// is, and only a caller with no membership at all gets a new panel seat.
// `alreadyMember` is true in both of those first cases.
export const ResidentJoinResponseSchema = z.object({
  office: ResidentJoinOfficeSchema,
  role: ResidentJoinRoleSchema,
  alreadyMember: z.boolean(),
})
export type ResidentJoinResponse = z.infer<typeof ResidentJoinResponseSchema>

// One civic panel the caller holds a seat on. A resident has no organization
// membership row, so this list is the one signal that tells the webapp "this
// zero-org account is a resident" apart from a brand-new signup. `officeName`
// is the office's own chosen name when it set one, and `officialName` is the
// officeholder's full name.
export const ResidentPanelSchema = z.object({
  officeSlug: z.string(),
  officeName: z.string().nullable(),
  officialName: z.string().nullable(),
})
export type ResidentPanel = z.infer<typeof ResidentPanelSchema>

export const ResidentPanelsResponseSchema = z.object({
  panels: z.array(ResidentPanelSchema),
})
export type ResidentPanelsResponse = z.infer<
  typeof ResidentPanelsResponseSchema
>
