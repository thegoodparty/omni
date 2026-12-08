import { BadRequestException, NotFoundException } from '@nestjs/common'
import {
  AnnotationKind,
  AnnotationResourceType,
  ExperimentRunStatus,
  Prisma,
} from '../../../generated/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { BriefingContextService } from './briefingContext.service'

const service = useTestService()

const BRIEFINGS_BUCKET = 'briefings-bucket'
const HAPPY_PATH_KEY = 'happy/path.md'

const ARTIFACT = {
  meeting_name: 'City Council',
  items: [{ id: 'item-1', title: 'Budget review' }],
}

const createOrgAndElectedOffice = async (
  userId: number,
  orgOverrides?: { customPositionName?: string | null },
) => {
  const org = await service.prisma.organization.create({
    data: {
      slug: `org-${Math.random().toString(36).slice(2, 10)}`,
      ownerId: userId,
      ...(orgOverrides?.customPositionName !== undefined && {
        customPositionName: orgOverrides.customPositionName,
      }),
    },
  })
  const electedOffice = await service.prisma.electedOffice.create({
    data: {
      organizationSlug: org.slug,
      userId,
    },
  })
  return { org, electedOffice }
}

const createExperimentRun = async (organizationSlug: string) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug,
      experimentType: 'meeting_briefing',
      status: ExperimentRunStatus.COMPLETED,
    },
  })

const createBriefing = async (params: {
  electedOfficeId: string
  experimentRunId: string | null
  artifactBucket: string | null
  artifactKey: string | null
  artifact?: PrismaJson.MeetingBriefingArtifact | null
  meetingDate?: Date
}) =>
  service.prisma.meetingBriefing.create({
    data: {
      electedOfficeId: params.electedOfficeId,
      experimentRunId: params.experimentRunId,
      artifactBucket: params.artifactBucket,
      artifactKey: params.artifactKey,
      artifact:
        params.artifact === null
          ? Prisma.DbNull
          : (params.artifact ?? ARTIFACT),
      meetingDate: params.meetingDate ?? new Date('2026-06-01T00:00:00Z'),
      meetingTime: '18:00',
      meetingTimezone: 'America/New_York',
    },
  })

const createConversation = async (ownerUserId: number) =>
  service.prisma.chatConversation.create({
    data: { ownerUserId },
  })

const createAnnotation = async (params: {
  authorUserId: number
  kind: AnnotationKind
  resourceId: string
  resourceType?: AnnotationResourceType
  chatConversationId?: string | null
}) =>
  service.prisma.annotation.create({
    data: {
      authorUserId: params.authorUserId,
      kind: params.kind,
      resourceId: params.resourceId,
      resourceType: params.resourceType ?? AnnotationResourceType.briefing,
      chatConversationId: params.chatConversationId ?? null,
    },
  })

describe('BriefingContextService', () => {
  let ctx: BriefingContextService

  beforeEach(() => {
    ctx = service.app.get(BriefingContextService)
  })

  describe('annotation lookup', () => {
    it('throws NotFoundException when annotation id does not exist', async () => {
      await expect(
        ctx.loadContext('nonexistent', service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
    })

    it('throws NotFoundException when authorUserId mismatches (IDOR)', async () => {
      const other = await service.prisma.user.create({
        data: {
          id: 999,
          email: 'other@goodparty.org',
          firstName: 'Other',
          lastName: 'Person',
        },
      })
      const { electedOffice } = await createOrgAndElectedOffice(other.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: 'bucket-a',
        artifactKey: 'key-a',
      })
      const convo = await createConversation(other.id)
      const annotation = await createAnnotation({
        authorUserId: other.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('kind/resource validation', () => {
    it('throws BadRequestException when annotation.kind is note', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: 'bucket-a',
        artifactKey: 'key-a',
      })
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.note,
        resourceId: briefing.id,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(BadRequestException)
    })

    it('throws BadRequestException when annotation.kind is bug_report', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: 'bucket-a',
        artifactKey: 'key-a',
      })
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.bug_report,
        resourceId: briefing.id,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(BadRequestException)
    })

    // The resourceId is a briefing the caller owns, so only the resourceType
    // check stands between this annotation and a fully loaded context.
    it('throws BadRequestException when resourceType is not briefing', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: 'bucket-a',
        artifactKey: 'key-a',
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        resourceType: AnnotationResourceType.ordinance,
        chatConversationId: convo.id,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(BadRequestException)
    })

    it('throws NotFoundException when annotation.chatConversationId is null', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: 'bucket-a',
        artifactKey: 'key-a',
      })
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: null,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('briefing lookup', () => {
    it('throws NotFoundException when resourceId points at a nonexistent briefing', async () => {
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: 'does-not-exist-briefing-id',
        chatConversationId: convo.id,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
    })

    it('throws NotFoundException when briefing belongs to another user', async () => {
      const other = await service.prisma.user.create({
        data: {
          id: 1001,
          email: 'cross-tenant@goodparty.org',
          firstName: 'Cross',
          lastName: 'Tenant',
        },
      })
      const { electedOffice: otherOffice } = await createOrgAndElectedOffice(
        other.id,
      )
      const otherRun = await createExperimentRun(otherOffice.organizationSlug)
      const otherBriefing = await createBriefing({
        electedOfficeId: otherOffice.id,
        experimentRunId: otherRun.runId,
        artifactBucket: BRIEFINGS_BUCKET,
        artifactKey: 'leaked.md',
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: otherBriefing.id,
        chatConversationId: convo.id,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  it.each([
    ['absent', null],
    ['an array', []],
    ['a string', 'not an object'],
  ])(
    'rejects a stored artifact that is %s even with S3 pointers',
    async (_, artifact) => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: BRIEFINGS_BUCKET,
        artifactKey: HAPPY_PATH_KEY,
        artifact: null,
      })
      if (artifact !== null) {
        await service.prisma.$executeRaw`
        UPDATE meeting_briefing SET artifact = ${JSON.stringify(artifact)}::jsonb
        WHERE id = ${briefing.id}
      `
      }
      const convo = await createConversation(service.user.id)
      await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })
      const getFile = vi
        .spyOn(service.app.get(S3Service), 'getFile')
        .mockResolvedValue(JSON.stringify(ARTIFACT))

      await expect(
        ctx.loadContextByConversation(convo.id, service.user.id),
      ).rejects.toThrow(
        new NotFoundException('Meeting briefing artifact missing'),
      )
      expect(getFile).not.toHaveBeenCalled()
    },
  )

  describe('native row', () => {
    const nativeArtifact = {
      briefing_status: 'briefing_ready' as const,
      meeting_date: '2026-06-01',
      executive_summary: { lead_in: 'Native row.', items: [] },
    }

    it('reads the JSONB artifact of a native row whose S3 pointers are null', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: null,
        artifactBucket: null,
        artifactKey: null,
        artifact: nativeArtifact,
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })

      const result = await ctx.loadContext(annotation.id, service.user.id)

      expect(JSON.parse(result.artifactContent)).toEqual(nativeArtifact)
    })

    it('throws NotFoundException for a native row with no artifact and no pointers', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: null,
        artifactBucket: null,
        artifactKey: null,
        artifact: null,
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })

      await expect(
        ctx.loadContext(annotation.id, service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('happy path', () => {
    it('serializes the stored artifact without reading legacy pointers', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: BRIEFINGS_BUCKET,
        artifactKey: HAPPY_PATH_KEY,
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })
      const getFile = vi.spyOn(service.app.get(S3Service), 'getFile')

      const result = await ctx.loadContext(annotation.id, service.user.id)

      expect(result.annotation.id).toBe(annotation.id)
      expect(result.annotation.authorUserId).toBe(service.user.id)
      expect(result.annotation.chatConversationId).toBe(convo.id)
      expect(result.briefing.id).toBe(briefing.id)
      expect(result.briefing.artifactBucket).toBe(BRIEFINGS_BUCKET)
      expect(result.briefing.artifactKey).toBe(HAPPY_PATH_KEY)
      expect(result.artifactContent).toBe(JSON.stringify(briefing.artifact))
      expect(JSON.parse(result.artifactContent)).toEqual(ARTIFACT)
      expect(getFile).not.toHaveBeenCalled()
    })
  })

  // The registry entry keys on a conversation id. It must resolve the same
  // context as the annotation-keyed path, and only for the annotation's author.
  describe('loadContextByConversation', () => {
    const seedOwnedChat = async (userId: number) => {
      const { electedOffice } = await createOrgAndElectedOffice(userId)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: BRIEFINGS_BUCKET,
        artifactKey: HAPPY_PATH_KEY,
      })
      const convo = await createConversation(userId)
      const annotation = await createAnnotation({
        authorUserId: userId,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })
      return { convo, annotation, briefing }
    }

    it('resolves the annotation that points at the conversation', async () => {
      // Two chats for the same user, so a lookup that ignored the
      // conversation id would pick the wrong one.
      await seedOwnedChat(service.user.id)
      const { convo, annotation, briefing } = await seedOwnedChat(
        service.user.id,
      )

      const result = await ctx.loadContextByConversation(
        convo.id,
        service.user.id,
      )

      expect(result.annotation.id).toBe(annotation.id)
      expect(result.briefing.id).toBe(briefing.id)
      expect(result.artifactContent).toBe(JSON.stringify(briefing.artifact))
    })

    it('throws NotFoundException for a conversation no annotation points at', async () => {
      await seedOwnedChat(service.user.id)
      const orphan = await createConversation(service.user.id)
      const loadContext = vi.spyOn(ctx, 'loadContext')

      await expect(
        ctx.loadContextByConversation(orphan.id, service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
      expect(loadContext).not.toHaveBeenCalled()
    })

    it("throws NotFoundException for another user's conversation (IDOR)", async () => {
      const other = await service.prisma.user.create({
        data: {
          email: 'by-conversation-other@goodparty.org',
          firstName: 'Other',
          lastName: 'Person',
        },
      })
      const { convo } = await seedOwnedChat(other.id)
      // Rejected at the conversation lookup itself, not only by the
      // annotation-keyed path's own author check behind it.
      const loadContext = vi.spyOn(ctx, 'loadContext')

      await expect(
        ctx.loadContextByConversation(convo.id, service.user.id),
      ).rejects.toBeInstanceOf(NotFoundException)
      expect(loadContext).not.toHaveBeenCalled()
    })
  })

  describe('user + office extension', () => {
    it('returns user firstName + lastName for the authenticated user', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: BRIEFINGS_BUCKET,
        artifactKey: HAPPY_PATH_KEY,
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })

      const result = await ctx.loadContext(annotation.id, service.user.id)

      expect(result.user).not.toBeNull()
      expect(result.user?.firstName).toBe(service.user.firstName)
      expect(result.user?.lastName).toBe(service.user.lastName)
    })

    it('returns office.title from organization.customPositionName', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(
        service.user.id,
        { customPositionName: 'City Council Member' },
      )
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: BRIEFINGS_BUCKET,
        artifactKey: HAPPY_PATH_KEY,
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })

      const result = await ctx.loadContext(annotation.id, service.user.id)

      expect(result.office).not.toBeNull()
      expect(result.office?.title).toBe('City Council Member')
    })

    it('returns office with null title when no customPositionName is set', async () => {
      const { electedOffice } = await createOrgAndElectedOffice(service.user.id)
      const run = await createExperimentRun(electedOffice.organizationSlug)
      const briefing = await createBriefing({
        electedOfficeId: electedOffice.id,
        experimentRunId: run.runId,
        artifactBucket: BRIEFINGS_BUCKET,
        artifactKey: HAPPY_PATH_KEY,
      })
      const convo = await createConversation(service.user.id)
      const annotation = await createAnnotation({
        authorUserId: service.user.id,
        kind: AnnotationKind.chat,
        resourceId: briefing.id,
        chatConversationId: convo.id,
      })

      const result = await ctx.loadContext(annotation.id, service.user.id)

      expect(result.office).not.toBeNull()
      expect(result.office?.title).toBeNull()
      expect(result.office?.jurisdiction).toBeNull()
    })
  })
})
