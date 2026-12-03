import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  Annotation,
  AnnotationKind,
  AnnotationResourceType,
  MeetingBriefing,
  Organization,
  type Prisma,
} from '../../../generated/prisma'
import { isJsonObject } from '@/shared/util/objects.util'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { BriefingArtifactCacheService } from './briefingArtifactCache.service'

export type BriefingArtifactContent = string

export interface BriefingContextUser {
  firstName: string | null
  lastName: string | null
}

export interface BriefingContextOffice {
  title: string | null
  jurisdiction: string | null
}

export interface BriefingContextResult {
  annotation: Annotation
  briefing: MeetingBriefing
  artifactContent: BriefingArtifactContent
  user: BriefingContextUser | null
  office: BriefingContextOffice | null
  // The briefing's own org. Scope anything per-office (the voter-data district)
  // by this, never by the user: a user can hold offices in several orgs.
  organizationSlug: string
  // The org owner decides which people table the district data reads
  // (PeopleDatasetService keys the consumer-data flag on the owner).
  organization: Pick<
    Organization,
    'ownerId' | 'overrideDistrictId' | 'positionId'
  >
}

@Injectable()
export class BriefingContextService extends createPrismaBase(
  MODELS.Annotation,
) {
  constructor(private readonly artifactCache: BriefingArtifactCacheService) {
    super()
  }

  async loadContext(
    annotationId: string,
    userId: number,
  ): Promise<BriefingContextResult> {
    const annotation = await this.findFirst({
      where: { id: annotationId, authorUserId: userId },
    })
    if (!annotation) {
      this.logger.warn(
        { annotationId, userId },
        'briefing context rejected: annotation not found',
      )
      throw new NotFoundException('Annotation not found')
    }

    if (annotation.kind !== AnnotationKind.chat) {
      this.logger.warn(
        { annotationId, userId, kind: annotation.kind },
        'briefing context rejected: annotation kind is not chat',
      )
      throw new BadRequestException('Annotation is not a chat annotation')
    }
    if (annotation.resourceType !== AnnotationResourceType.briefing) {
      this.logger.warn(
        { annotationId, userId, resourceType: annotation.resourceType },
        'briefing context rejected: resource type is not briefing',
      )
      throw new BadRequestException(
        'Annotation does not reference a briefing resource',
      )
    }

    if (annotation.chatConversationId === null) {
      this.logger.warn(
        { annotationId, userId },
        'briefing context rejected: chat conversation id is null',
      )
      throw new NotFoundException('Annotation has no chat conversation')
    }

    const briefing = await this.client.meetingBriefing.findFirst({
      where: {
        id: annotation.resourceId,
        electedOffice: { userId },
      },
      include: {
        electedOffice: { include: { organization: true } },
      },
    })
    if (!briefing) {
      this.logger.warn(
        { annotationId, userId, resourceId: annotation.resourceId },
        'briefing context rejected: briefing not found or not owned by user',
      )
      throw new NotFoundException('Meeting briefing not found')
    }

    const [artifactContent, user] = await Promise.all([
      this.artifactText(briefing),
      this.loadUser(userId),
    ])
    const office = this.officeFromBriefing(briefing)

    return {
      annotation,
      briefing,
      artifactContent,
      user,
      office,
      organizationSlug: briefing.electedOffice.organizationSlug,
      organization: briefing.electedOffice.organization,
    }
  }

  // The artifact as JSON text, from the row's cache when it has one and from
  // its object when it does not. A native briefing (a gp-api run) keeps its
  // artifact in the row and has no object at all, so a row with neither is the
  // not-found case rather than an S3 read of a null key.
  private async artifactText(briefing: {
    artifact: Prisma.JsonValue | null
    artifactBucket: string | null
    artifactKey: string | null
  }): Promise<string> {
    if (isJsonObject(briefing.artifact))
      return JSON.stringify(briefing.artifact)
    if (briefing.artifactBucket === null || briefing.artifactKey === null) {
      throw new NotFoundException('Meeting briefing artifact missing')
    }
    return this.artifactCache.get(briefing.artifactBucket, briefing.artifactKey)
  }

  // The scope-handler entry. `Annotation.chatConversationId` is @unique, so a
  // conversation resolves to at most one annotation; the annotation-keyed
  // create and delete still go through `loadContext` below.
  async loadContextByConversation(
    conversationId: string,
    userId: number,
  ): Promise<BriefingContextResult> {
    const annotation = await this.findFirst({
      where: { chatConversationId: conversationId, authorUserId: userId },
    })
    if (!annotation) {
      this.logger.warn(
        { conversationId, userId },
        'briefing context rejected: no annotation for conversation',
      )
      throw new NotFoundException('Annotation not found')
    }
    return this.loadContext(annotation.id, userId)
  }

  private async loadUser(userId: number): Promise<BriefingContextUser | null> {
    const u = await this.client.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true },
    })
    if (!u) return null
    return { firstName: u.firstName, lastName: u.lastName }
  }

  private officeFromBriefing(briefing: {
    electedOffice: { organization: { customPositionName: string | null } }
  }): BriefingContextOffice {
    const customPositionName =
      briefing.electedOffice.organization.customPositionName
    return {
      title: customPositionName,
      jurisdiction: null,
    }
  }
}
