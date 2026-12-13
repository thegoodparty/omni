import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { format } from 'date-fns'
import { z } from 'zod'
import { AGENTS } from '@/agents/agents.registry'
import { AgentsService } from '@/agents/agents.service'
import type { AgentDefinition } from '@/agents/defineAgent'
import {
  AgentRunStatus,
  type Organization,
  type Prisma,
  type User,
} from '@/generated/prisma'
import {
  OrganizationMembershipService,
  type ResolvedOrganizationRole,
} from '@/organizations/services/organizationMembership.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { isManagerOrAbove } from '@/organizations/util/organizationRole.util'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isJsonObject, snakeToCamelKeys } from '@/shared/util/objects.util'
import { isTestUser } from '@/users/util/users.util'
import {
  type AgentRunInput,
  AgentRunInputSchema,
  type AgentRunRouteStatus,
} from './agentRunRoutes.schema'

const organizationSlugOf = (input: AgentRunInput) => {
  const slug = input['organization_slug']
  if (typeof slug !== 'string' || slug.length === 0) {
    throw new BadRequestException(
      'input must name its organization as organization_slug',
    )
  }
  return slug
}

const requiresToday = (definition: AgentDefinition) =>
  definition.input instanceof z.ZodObject && 'today' in definition.input.shape

// A suite writes its input once, in the legacy snake_case shape. The agents name the same fields
// in camelCase, and some take the run's date.
const toAgentInput = (definition: AgentDefinition, input: AgentRunInput) => {
  const converted = snakeToCamelKeys(input)
  if (!isJsonObject(converted)) return converted
  return 'today' in converted || !requiresToday(definition)
    ? converted
    : { ...converted, today: format(new Date(), 'yyyy-MM-dd') }
}

// The artifact is a Json column, which Prisma types as an opaque value. The
// route promises JSON, so narrow it here rather than promising a shape the
// agents themselves do not share.
const jsonOrNull = (value: unknown): Prisma.JsonValue =>
  value === null ? null : z.json().parse(value)

const AGENT_RUN_STATUS: Record<AgentRunStatus, AgentRunRouteStatus> = {
  [AgentRunStatus.queued]: 'queued',
  [AgentRunStatus.running]: 'running',
  [AgentRunStatus.completed]: 'completed',
  [AgentRunStatus.failed]: 'failed',
  [AgentRunStatus.superseded]: 'superseded',
}

export type AgentRunProgress = {
  status: AgentRunRouteStatus
  artifact: Prisma.JsonValue
  error: string | null
}

// The judge's one door into a background agent: start a run, and read the
// artifact back. The judge holds a base URL and a signed-in user, never AWS or
// database access
// (docs/adr/2026-11-19-the-judge-reaches-agents-only-through-a-base-url.md).
@Injectable()
export class AgentRunRoutesService extends createPrismaBase(MODELS.AgentRun) {
  constructor(
    private readonly agents: AgentsService,
    private readonly membership: OrganizationMembershipService,
    private readonly organizations: OrganizationsService,
  ) {
    super()
  }

  async start(
    name: string,
    input: unknown,
    user: User,
  ): Promise<{ runId: string }> {
    const parsed = AgentRunInputSchema.parse(input)
    const organizationSlug = organizationSlugOf(parsed)
    const { organization } = await this.requireMembership(
      organizationSlug,
      user,
    )
    if (name === 'compliance_setup') {
      if (
        organization.ownerId !== user.id ||
        !isTestUser({ email: user.email ?? '' })
      ) {
        throw new ForbiddenException(
          'Compliance evals are for test owners only',
        )
      }
      const campaignId = parsed['campaign_id']
      if (typeof campaignId !== 'number' || !Number.isSafeInteger(campaignId)) {
        throw new BadRequestException(
          'input must name its campaign as campaign_id',
        )
      }
      const campaign = await this.client.campaign.findFirst({
        where: { id: campaignId, organizationSlug },
        select: { id: true },
      })
      if (!campaign) throw new NotFoundException('Campaign not found')
    }

    const definition = AGENTS[name]
    if (!definition) throw new NotFoundException(`no agent named ${name}`)
    return name === 'top_community_issues'
      ? this.startTopCommunityIssues(parsed, organization, user)
      : this.agents.run(name, toAgentInput(definition, parsed))
  }

  private async startTopCommunityIssues(
    input: AgentRunInput,
    organization: Organization,
    user: User,
  ): Promise<{ runId: string }> {
    if (
      !organization.slug.startsWith('eo-') ||
      organization.ownerId !== user.id
    ) {
      throw new ForbiddenException('Top issues runs require a Serve owner')
    }
    const serve = await this.organizations.resolveServeContext(organization)
    const descriptor = serve
      ? `${serve.l2DistrictName || serve.positionName}, ${serve.state}`
      : null
    const hintsMatch =
      (input.l2_district_type === undefined &&
        input.l2_district_name === undefined) ||
      (input.l2_district_type === serve?.l2DistrictType &&
        input.l2_district_name === serve?.l2DistrictName)
    const matches =
      serve &&
      input.state === serve.state &&
      input.district_descriptor === descriptor &&
      hintsMatch
    if (!matches && !isTestUser({ email: user.email ?? '' })) {
      throw new ForbiddenException('Run target does not match the office')
    }
    return this.agents.run('top_community_issues', {
      organizationSlug: organization.slug,
      state: input.state,
      office: matches ? serve.positionName : input.office,
      districtDescriptor: input.district_descriptor,
      l2DistrictType: input.l2_district_type,
      l2DistrictName: input.l2_district_name,
      today: input.today ?? format(new Date(), 'yyyy-MM-dd'),
      districtBinding: matches
        ? {
            districtId: serve.districtId ?? null,
            positionId: organization.positionId,
          }
        : null,
    })
  }

  async read(runId: string, user: User): Promise<AgentRunProgress> {
    const run = await this.model.findUnique({
      where: { id: runId },
      select: {
        status: true,
        agentName: true,
        artifact: true,
        error: true,
        organizationSlug: true,
      },
    })
    if (!run) throw new NotFoundException(`no run ${runId}`)

    await this.requireMembership(run.organizationSlug, user)
    return {
      status: AGENT_RUN_STATUS[run.status],
      artifact:
        run.agentName === 'top_community_issues' &&
        run.status !== AgentRunStatus.completed
          ? null
          : jsonOrNull(run.artifact),
      error: run.error,
    }
  }

  // Owner or a staff membership, resolved the way the org guards resolve it —
  // these routes carry no @UseOrganization() chain of their own, so this is the
  // only role line they have. A caller who is not staff gets the same 404 the
  // guards give, which includes a resident: a civic panel membership opens no
  // agent, and production would not answer these at all.
  private async requireMembership(
    organizationSlug: string,
    user: User,
  ): Promise<ResolvedOrganizationRole> {
    const resolved = await this.membership.resolveRole(
      organizationSlug,
      user.id,
    )
    if (!resolved || !isManagerOrAbove(resolved.role)) {
      throw new NotFoundException('Organization not found')
    }
    return resolved
  }
}
