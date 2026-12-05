import {
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
  DashboardCardType,
  ExperimentRunStatus,
} from '../generated/prisma'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { useTestService } from '@/test-service'
// Imported after useTestService: analytics.service sits on a circular import
// chain (analytics -> users -> campaigns -> analytics) and must not be the
// first app-graph module evaluated, or Nest sees an undefined DI token.
import { AnalyticsService } from '@/analytics/analytics.service'
import { CommunityIssueService } from './services/communityIssue.service'

const service = useTestService()

// ── helpers ──────────────────────────────────────────────────────────────────

const ORG = 'test-org-ci'
const BUCKET = 'artifact-bucket'

const seedOrg = async (slug = ORG) => {
  await service.prisma.organization.upsert({
    where: { slug },
    create: { slug, ownerId: service.user.id },
    update: {},
  })
}

const seedRun = async (
  orgSlug: string,
  experimentType: 'top_community_issues' | 'trending_issues',
  artifactKey: string,
) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType,
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: BUCKET,
      artifactKey,
    },
  })

const mockS3 = (responses: Record<string, string | undefined>) => {
  vi.spyOn(service.app.get(S3Service), 'getFile').mockImplementation(
    async (_bucket, key) => responses[key],
  )
}

const makeSource = (id: string) => ({
  id,
  name: 'Test Source',
  retrieved_at: '2026-01-01T00:00:00Z',
  retrieved_text_or_snapshot: 'content',
  source_type: 'news',
})

const makeIssue = (rank: number, overrides: Record<string, unknown> = {}) => ({
  category: 'public_safety',
  rank,
  priority: 'high',
  title: `Issue ${rank}`,
  summary: `Summary for issue ${rank}.`,
  detail: {
    sources: [makeSource('src-1')],
    overview: { source_ids: ['src-1'], summary: 'Overview.' },
  },
  ...overrides,
})

const makeArtifact = (
  orgSlug: string,
  runId: string,
  issues: unknown[] = [makeIssue(1)],
  list: 'top_community' | 'trending' = 'top_community',
) => ({
  schema_version: 1,
  list,
  organization_slug: orgSlug,
  generated_for_run_id: runId,
  data_quality: 'ok',
  issues,
})

// ── setup ─────────────────────────────────────────────────────────────────────

beforeEach(async () => {
  await seedOrg()
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ── tests ─────────────────────────────────────────────────────────────────────

describe('CommunityIssueService.onExperimentRunCompleted', () => {












})


