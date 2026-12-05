import { ExperimentRunStatus } from '../../generated/prisma'
import { describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { MeetingBriefingsService } from './meetingBriefings.service'

const service = useTestService()

const mockS3 = (responses: Record<string, string | undefined>) => {
  vi.spyOn(service.app.get(S3Service), 'getFile').mockImplementation(
    async (_bucket, key) => responses[key],
  )
}

const seedOrgAndElectedOffice = async (orgSlug: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: orgSlug, userId: service.user.id },
  })
}

const seedBriefingRun = (
  orgSlug: string,
  artifactKey: string,
  electedOfficeId: string,
) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: 'meeting_briefing',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'briefing-bucket',
      artifactKey,
      params: { elected_office_id: electedOfficeId },
    },
  })

const baseArtifact = {
  briefing_status: 'briefing_ready',
  meeting_date: '2026-07-15',
  meeting_time: '19:00',
  meeting_timezone: 'America/Chicago',
  meeting_name: 'City Council',
  location: 'Council Chambers',
  disclosure: 'AI-generated briefing.',
  briefing_type: 'city_council_meeting',
  estimated_read_minutes: 5,
  claims: [],
  items: [],
  sources: [],
  run_metadata: { run_decisions: [] },
}

