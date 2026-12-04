import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common'
import { ZodValidationPipe } from 'nestjs-zod'
import { z } from 'zod'
import {
  OrganizationRoleSchema,
  OrganizationStatus,
  OrganizationStatusSchema,
} from '@goodparty_org/contracts'
import {
  OrganizationsService,
  FriendlyOrganization,
} from './services/organizations.service'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { User } from '../generated/prisma'
import {
  AdminListOrganizationsDto,
  AdminPatchOrganizationDto,
  PatchOrganizationDto,
} from './schemas/organization.schema'
import { AdminOrM2MGuard } from '@/authentication/guards/AdminOrM2M.guard'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { organizationStatus } from '@/campaigns/util/eligibility.util'
import { pick } from 'es-toolkit'

// The decorated org-list shape returned by this controller is not the persisted
// Organization row, so it isn't OrganizationSchema from contracts; only the
// derived `status` enum is shared. Validated at runtime via @ResponseSchema.
//
// Everything except `slug` and the derived `status` is a best-effort display
// enrichment sourced from election-api, which is NOT runtime-validated here and
// legitimately returns null/absent leaves (a position with no L2 district, a
// missing brPositionId, etc.). Before these endpoints were response-validated
// those values shipped to the webapp untouched and nothing broke; the schema
// must tolerate the same shape or one bad leaf 500s the WHOLE org list — which
// makes the webapp (getCurrentUserOrganizations maps any non-ok to []) see zero
// orgs and bounce the dashboard back into onboarding. So the display leaves are
// nullable and only slug/status are guaranteed.
// Everything is `.nullish()` (null OR absent) except slug + the derived status:
// election-api omits these leaves entirely for some positions/districts (the
// key is undefined, not null), and z.string().nullable() rejects undefined with
// "Required" — which 500s the whole list. nullish accepts string | null |
// undefined, matching the untyped shape that shipped before this endpoint was
// response-validated.
const APIOrganizationSchema = z.object({
  slug: z.string(),
  name: z.string().nullish(),
  positionName: z.string().nullish(),
  customPositionName: z.string().nullish(),
  position: z
    .object({
      id: z.string().nullish(),
      name: z.string().nullish(),
      state: z.string().nullish(),
      brPositionId: z.string().nullish(),
    })
    .nullish(),
  district: z
    .object({
      id: z.string().nullish(),
      state: z.string().nullish(),
      l2Type: z.string().nullish(),
      l2Name: z.string().nullish(),
    })
    .nullish(),
  electedOfficeId: z.string().nullish(),
  campaignId: z.number().nullish(),
  status: OrganizationStatusSchema,
})

type APIOrganization = z.infer<typeof APIOrganizationSchema>

// List-only: role is the viewer's own role in this org (owner via ownerId
// match, else their membership row's role) — a per-viewer fact, not a
// property of the org itself, so it stays off the shared APIOrganizationSchema
// that the singular get/patch and admin routes also validate against.
// ownerName rides along for the same reason: it's display enrichment for the
// multi-org picker (ENG-11041), not a property the singular get/patch/admin
// routes need to answer. getUserFullName always returns a string (possibly
// empty, coerced to null) — never absent — so nullable, not nullish.
const APIOrganizationWithRoleSchema = APIOrganizationSchema.extend({
  role: OrganizationRoleSchema,
  ownerName: z.string().nullable(),
})

type APIOrganizationWithRole = z.infer<typeof APIOrganizationWithRoleSchema>

const ListOrganizationsResponseSchema = z.object({
  organizations: z.array(APIOrganizationWithRoleSchema),
})

// /admin/list returns each org plus an `extra` block. `campaign.details` is a
// free-form JSON blob, so it's typed `unknown` to pass through unvalidated
// rather than being stripped by the response interceptor.
const AdminListOrganizationSchema = APIOrganizationSchema.extend({
  extra: z.object({
    positionName: z.string().nullable(),
    hasDistrictOverride: z.boolean(),
    owner: z.object({
      id: z.number(),
      email: z.string(),
      firstName: z.string().nullable(),
      lastName: z.string().nullable(),
      phone: z.string().nullable(),
    }),
    campaign: z
      .object({ id: z.number(), slug: z.string(), details: z.unknown() })
      .nullable(),
  }),
})

const AdminListOrganizationsResponseSchema = z.object({
  organizations: z.array(AdminListOrganizationSchema),
})

// The single-org admin read, extended the same way the list shape above is:
// the door-knocking campaign override is readable exactly where it is
// writable, and nowhere else. It stays off APIOrganizationSchema because that
// shape is what a candidate gets back about their own organization, and a
// control over vendor spend is not part of the answer to "what is my org?".
const AdminOrganizationDetailSchema = APIOrganizationSchema

type AdminOrganizationDetail = z.infer<typeof AdminOrganizationDetailSchema>

const toAPIOrganization = (
  org: FriendlyOrganization,
  status: OrganizationStatus,
): APIOrganization => {
  const result: APIOrganization = {
    slug: org.slug,
    name: null,
    positionName: org.customPositionName ?? org.position?.name ?? null,
    customPositionName: org.customPositionName ?? null,
    position: null,
    district: null,
    electedOfficeId: null,
    campaignId: null,
    status,
  }

  result.position = org.position
    ? {
        id: org.position.id,
        name: org.position.name,
        state: org.position.state,
        brPositionId: org.position.brPositionId,
      }
    : null
  result.district = org.district
    ? {
        id: org.district.id,
        state: org.district.state,
        l2Type: org.district.l2Type,
        l2Name: org.district.l2Name,
      }
    : null

  if (org.slug.startsWith('eo-')) {
    result.electedOfficeId = org.slug.replace('eo-', '')
    result.name = result.positionName
  } else {
    // A non-`campaign-<int>` slug would parse to NaN; z.number() rejects NaN
    // and would 500 the whole list, so fall back to null.
    const parsedCampaignId = parseInt(org.slug.replace('campaign-', ''))
    result.campaignId = Number.isNaN(parsedCampaignId) ? null : parsedCampaignId
    const electionYear = org.campaign?.details?.electionDate?.split('-').at(0)
    // A test campaign is named after the race it stands for, not the word
    // "Campaign": every test org sharing an election year otherwise reads
    // identically in the org switcher, leaving no way to tell them apart. Real
    // campaigns keep the old label. The `Campaign` fallback is for a test org
    // with no office, so a bare year (or a bare `Test:`) never ships.
    const office = org.testModeCreatedAt ? result.positionName : null
    result.name = (office ? [electionYear, office] : [electionYear, 'Campaign'])
      .filter(Boolean)
      .join(' ')
  }
  if (org.testModeCreatedAt) {
    result.name = `Test: ${result.name ?? ''}`
  }
  return result
}

// `campaign-<int>` slugs carry the campaign id, which is also creation order;
// anything else (`eo-<id>`) falls back to the slug so ordering is still
// deterministic. `FriendlyOrganization` carries no createdAt, so this is the
// closest thing to "oldest first" the list has.
const compareOrgSlugs = (a: string, b: string): number => {
  const aId = /^campaign-(\d+)$/.exec(a)?.[1]
  const bId = /^campaign-(\d+)$/.exec(b)?.[1]
  if (aId && bId) return Number(aId) - Number(bId)
  return a.localeCompare(b)
}

// Test orgs with the same race would still read identically, so number the
// collisions oldest-first (`#2`, `#3`, ...) with the oldest left unsuffixed.
// Only the list has the sibling context a collision needs; the singular get
// and patch routes keep the bare name. Real orgs are never counted.
const numberDuplicateTestOrgs = <T extends APIOrganization>(
  entries: { org: FriendlyOrganization; api: T }[],
): void => {
  const groups = new Map<string, { org: FriendlyOrganization; api: T }[]>()
  for (const entry of entries) {
    const name = entry.api.name
    if (!entry.org.testModeCreatedAt || !name) continue
    const group = groups.get(name) ?? []
    group.push(entry)
    groups.set(name, group)
  }
  for (const [name, group] of groups) {
    if (group.length < 2) continue
    group.sort((a, b) => compareOrgSlugs(a.org.slug, b.org.slug))
    group.forEach((entry, index) => {
      if (index > 0) entry.api.name = `${name} #${index + 1}`
    })
  }
}

@Controller('organizations')
@UsePipes(ZodValidationPipe)
@UseInterceptors(ZodResponseInterceptor)
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Get('/')
  @ResponseSchema(ListOrganizationsResponseSchema)
  async listOrganizations(
    @ReqUser() user: User,
  ): Promise<{ organizations: APIOrganizationWithRole[] }> {
    const organizations = await this.organizationsService.listOrganizations(
      user.id,
    )

    const now = new Date()
    const entries = organizations.map((org) => ({
      org,
      api: {
        ...toAPIOrganization(org, organizationStatus(org, now)),
        role: org.role,
        ownerName: org.ownerName,
      },
    }))
    numberDuplicateTestOrgs(entries)
    return { organizations: entries.map(({ api }) => api) }
  }

  @Get('/:slug')
  @ResponseSchema(APIOrganizationSchema)
  async getOrganization(
    @Param('slug') slug: string,
    @ReqUser() user: User,
  ): Promise<APIOrganization> {
    const org = await this.organizationsService.getOrganization(user.id, slug)
    return toAPIOrganization(org, organizationStatus(org, new Date()))
  }

  @Patch('/:slug')
  @ResponseSchema(APIOrganizationSchema)
  async patchOrganization(
    @Param('slug') slug: string,
    @ReqUser() user: User,
    @Body() updates: PatchOrganizationDto,
  ): Promise<APIOrganization> {
    const org = await this.organizationsService.patchOrganization(
      user.id,
      slug,
      updates,
    )

    return toAPIOrganization(org, organizationStatus(org, new Date()))
  }

  // NOTE: Static admin routes (e.g. `/admin/list`) MUST be declared before
  // parameterized admin routes (`/admin/:slug`). NestJS matches routes in
  // declaration order, so a parameterized route declared first will swallow
  // the static one (e.g. `GET /admin/list` would resolve to `adminGetOrganization`
  // with `slug = 'list'`).
  @Get('/admin/list')
  @UseGuards(AdminOrM2MGuard)
  @ResponseSchema(AdminListOrganizationsResponseSchema)
  async adminListOrganizations(@Query() query: AdminListOrganizationsDto) {
    const organizations =
      await this.organizationsService.adminListOrganizations(query)

    const now = new Date()
    return {
      organizations: organizations.map((org) => {
        const apiShape = toAPIOrganization(org, organizationStatus(org, now))
        return {
          ...apiShape,
          extra: {
            positionName: org.position?.name ?? null,
            hasDistrictOverride: org.hasDistrictOverride,
            owner: pick(org.owner, [
              'id',
              'email',
              'firstName',
              'lastName',
              'phone',
            ]),
            campaign: org.campaign
              ? pick(org.campaign, ['id', 'slug', 'details'])
              : null,
          },
        }
      }),
    }
  }

  @Get('/admin/:slug')
  @UseGuards(AdminOrM2MGuard)
  @ResponseSchema(AdminOrganizationDetailSchema)
  async adminGetOrganization(
    @Param('slug') slug: string,
  ): Promise<AdminOrganizationDetail> {
    const org = await this.organizationsService.adminGetOrganization(slug)
    return toAPIOrganization(org, organizationStatus(org, new Date()))
  }

  @Patch('/admin/:slug')
  @UseGuards(AdminOrM2MGuard)
  @ResponseSchema(AdminOrganizationDetailSchema)
  async adminPatchOrganization(
    @Param('slug') slug: string,
    @Body() updates: AdminPatchOrganizationDto,
  ): Promise<AdminOrganizationDetail> {
    const org = await this.organizationsService.adminPatchOrganization(
      slug,
      updates,
    )

    return toAPIOrganization(org, organizationStatus(org, new Date()))
  }
}
