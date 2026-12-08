import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  RaceOpponentSourceType,
} from '@/generated/prisma'
import { useTestService } from '@/test-service'

const service = useTestService()

it('backfills only bound compatibility PMF runs with their organizations', async () => {
  const { prisma, user } = service
  const firstOrg = 'cutover-first'
  const secondOrg = 'cutover-second'
  for (const fixture of [
    {
      organizationSlug: firstOrg,
      opposition: 'compat-opposition',
      opportunities: 'legacy-opportunities',
      opponent: 'compat-opponent',
      summary: 'legacy-summary',
      fieldAnalysis: 'compat-field-analysis',
      standoutAction: 'legacy-standout-action',
    },
    {
      organizationSlug: secondOrg,
      opposition: 'legacy-opposition',
      opportunities: 'compat-opportunities',
      opponent: 'legacy-opponent',
      summary: 'compat-summary',
      fieldAnalysis: 'legacy-field-analysis',
      standoutAction: 'compat-standout-action',
    },
  ]) {
    const { organizationSlug } = fixture
    await prisma.organization.create({
      data: { slug: organizationSlug, ownerId: user.id },
    })
    const { id: campaignId } = await prisma.campaign.create({
      data: { slug: organizationSlug, organizationSlug, userId: user.id },
    })
    await prisma.experimentRun.createMany({
      data: Object.entries({
        [fixture.opposition]: 'opposition_research',
        [fixture.opportunities]: 'opportunities_and_challenges',
        [fixture.opponent]: 'race_opponent_collection',
        [fixture.summary]: 'race_opponent_summary',
        [fixture.fieldAnalysis]: 'race_opponent_summary',
        [fixture.standoutAction]: 'race_opponent_actions',
        [`compat-unbound-${organizationSlug}`]: 'opposition_research',
      }).map(([runId, experimentType]) => ({
        runId,
        experimentType,
        organizationSlug,
        status: ExperimentRunStatus.COMPLETED,
        dispatchGeneration: runId.startsWith('compat-') ? 'compat' : 'legacy',
      })),
    })
    await prisma.campaignStrategy.create({
      data: {
        campaignId,
        oppositionRunId: fixture.opposition,
        opportunitiesRunId: fixture.opportunities,
      },
    })
    await prisma.raceOpponent.create({
      data: {
        campaignId,
        opponentName: 'Opponent',
        sourceType: RaceOpponentSourceType.campaign_plan_db,
        content: {},
        runId: fixture.opponent,
      },
    })
    const nativeId = `native-only-${organizationSlug}`
    await prisma.agentRun.create({
      data: {
        id: nativeId,
        organizationSlug,
        agentName: 'race_opponent_summary',
        status: AgentRunStatus.completed,
        dispatchGeneration: 'compat',
        manifest: {},
        shapeHash: '',
        input: {},
      },
    })
    await prisma.raceOpponentSummary.createMany({
      data: [
        {
          campaignId,
          opponentName: 'PMF',
          sections: {},
          runId: fixture.summary,
        },
        { campaignId, opponentName: 'Native', sections: {}, runId: nativeId },
      ],
    })
    await prisma.raceOpponentFieldAnalysis.create({
      data: { campaignId, sections: {}, runId: fixture.fieldAnalysis },
    })
    await prisma.raceOpponentStandoutAction.create({
      data: {
        campaignId,
        order: 1,
        title: '',
        body: '',
        smsMessage: '',
        issue: '',
        runId: fixture.standoutAction,
      },
    })
  }

  const migration = await readFile(
    join(
      __dirname,
      '../../prisma/schema/migrations',
      '20261207235000_detach_legacy_run_guards/migration.sql',
    ),
    'utf8',
  )
  const insert = migration.match(
    /^INSERT INTO legacy_run_guard\.protected_owner\b[^;]+;/m,
  )?.[0]
  if (!insert) throw new Error('Missing protected_owner backfill in migration')
  await prisma.$executeRawUnsafe(insert)

  const projected = await prisma.$queryRaw`
    SELECT run_id, organization_slug
    FROM legacy_run_guard.protected_owner
    ORDER BY run_id
  `
  expect(projected).toEqual([
    { run_id: 'compat-field-analysis', organization_slug: firstOrg },
    { run_id: 'compat-opponent', organization_slug: firstOrg },
    { run_id: 'compat-opportunities', organization_slug: secondOrg },
    { run_id: 'compat-opposition', organization_slug: firstOrg },
    { run_id: 'compat-standout-action', organization_slug: secondOrg },
    { run_id: 'compat-summary', organization_slug: secondOrg },
  ])
})
