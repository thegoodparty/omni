import { z } from 'zod'
import {
  CivicPanelJoinSourceSchema,
  OrganizationRoleSchema,
} from '../generated/enums'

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
  // The official's own profile photo, shown beside their name so a resident
  // can see who is asking. Null when they never uploaded one.
  officialAvatarUrl: z.string().nullable(),
  // The town the office serves ("Maplewood"), for copy that names it. Null
  // when the office's district names no town.
  place: z.string().nullable(),
})
export type ResidentJoinOffice = z.infer<typeof ResidentJoinOfficeSchema>

export const ResidentJoinRequestSchema = z.object({
  officeSlug: z.string().min(1).max(100),
})
export type ResidentJoinRequest = z.infer<typeof ResidentJoinRequestSchema>

// How the resident reached the join page. `share` is a link another resident
// shared from their thank-you screen (`/join/<slug>?src=share`); absent is the
// official's own link.
export const ResidentJoinSourceSchema = CivicPanelJoinSourceSchema
export type ResidentJoinSource = z.infer<typeof ResidentJoinSourceSchema>

// The join itself. `consentVersion` is the consent the resident ticked on the
// join form, stamped on their new seat with a server-side time. It is absent
// when they joined without that form (a Google sign-up, or an account that was
// already signed in), and the address step asks for consent instead.
export const ResidentJoinCreateRequestSchema = ResidentJoinRequestSchema.extend(
  {
    consentVersion: z.string().trim().min(1).max(100).optional(),
    source: ResidentJoinSourceSchema.optional(),
  },
)
export type ResidentJoinCreateRequest = z.infer<
  typeof ResidentJoinCreateRequestSchema
>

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

// The join is idempotent: an existing organization membership of ANY role
// comes back as it is, and only a caller with no membership at all gets a new
// civic panel seat, reported as `resident` (the transitional role literal the
// enum still carries — a panel seat is not an organization membership).
// `alreadyMember` is true in both of those first cases.
export const ResidentJoinResponseSchema = z.object({
  office: ResidentJoinOfficeSchema,
  role: OrganizationRoleSchema,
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
  officialAvatarUrl: z.string().nullable(),
})
export type ResidentPanel = z.infer<typeof ResidentPanelSchema>

export const ResidentPanelsResponseSchema = z.object({
  panels: z.array(ResidentPanelSchema),
})
export type ResidentPanelsResponse = z.infer<
  typeof ResidentPanelsResponseSchema
>
