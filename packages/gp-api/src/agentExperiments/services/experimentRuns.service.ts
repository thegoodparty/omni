import { Injectable } from '@nestjs/common'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'

// `experiment_run` is read-only history: the retired engine's runs, kept so
// staff can read what happened before the migration and so the product rows
// that still name a run resolve. Nothing dispatches, resumes or writes here.
@Injectable()
export class ExperimentRunsService extends createPrismaBase(
  MODELS.ExperimentRun,
) {}
