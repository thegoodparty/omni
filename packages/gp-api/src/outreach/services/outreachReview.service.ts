import { Injectable } from '@nestjs/common'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { OutreachReview } from '../../generated/prisma'

@Injectable()
export class OutreachReviewService extends createPrismaBase(
  MODELS.OutreachReview,
) {
  latestFor(outreachId: number): Promise<OutreachReview | null> {
    return this.model.findFirst({
      where: { outreachId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
  }

  latestForMany(outreachIds: number[]): Promise<OutreachReview[]> {
    return this.model.findMany({
      where: { outreachId: { in: outreachIds } },
      distinct: ['outreachId'],
      orderBy: [{ outreachId: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
    })
  }
}
