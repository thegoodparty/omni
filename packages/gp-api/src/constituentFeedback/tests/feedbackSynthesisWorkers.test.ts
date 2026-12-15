import { randomUUID } from 'node:crypto'
import { formatISO, subDays, subHours, subMinutes } from 'date-fns'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  PrioritySource,
  SynthesisRunStatus,
  SynthesisScope,
  type FeedbackSynthesisRun,
} from '@/generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { JobsService } from '@/jobs/jobs.service'
import { LlmService } from '@/llm/services/llm.service'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { MockSynthesisEngine } from '../services/mockSynthesisEngine'
import { PipelineSynthesisEngine } from '../services/pipelineSynthesisEngine'
import type { SynthesisMemo } from '../services/synthesisEngine'
import {
  createServeOrg,
  seedKnockMemo,
  seedReply,
  seedTextEffort,
  seedTurfEffort,
} from './issueCaptureFixtures'

const service = useTestService({ jobs: true })

describe('feedback synthesis workers', () => {
  let slug: string
  let outreachId: number

  beforeEach(async () => {
    slug = await createServeOrg(service)
    outreachId = (await seedTurfEffort(service, slug, { people: 1 })).outreachId
  })

  const createRun = (createdAt = new Date()) =>
    service.prisma.feedbackSynthesisRun.create({
      data: {
        organizationSlug: slug,
        scope: SynthesisScope.effort,
        outreachId,
        status: SynthesisRunStatus.running,
        activeKey: `${slug}:${outreachId}:${createdAt.toISOString()}`,
        conversations: 5,
        memos: 5,
        confirmed: 5,
        engine: 'v1_pipeline',
        createdAt,
      },
    })

  describe('the pipeline engine', () => {
    let run: FeedbackSynthesisRun
    let memos: SynthesisMemo[]

    beforeEach(async () => {
      vi.stubEnv('SERVE_ANALYSIS_BUCKET_NAME', 'serve-analyze-test')
      onTestFinished(() => {
        vi.unstubAllEnvs()
      })
      run = await createRun()
      const effort = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: outreachId },
        include: {
          doorKnockingTurf: {
            include: { stops: { include: { targets: true } } },
          },
        },
      })
      const personId = effort.doorKnockingTurf!.stops[0]!.targets[0]!.personId
      const { memo } = await seedKnockMemo(service, {
        slug,
        outreachId,
        personId,
        transcript: 'She said "fix the drain", and soon.',
      })
      memos = [
        {
          id: memo.id,
          text: memo.transcript!,
          occurredAt: memo.occurredAt,
          question: 'STAY or SWITCH?',
        },
      ]
    })

    const stubFetch = () => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      onTestFinished(() => {
        vi.unstubAllGlobals()
      })
      return fetchMock
    }

    it("writes the memo CSV where the bucket's trigger watches", async () => {
      const upload = vi
        .spyOn(service.app.get(S3Service), 'uploadFile')
        .mockResolvedValue('https://s3/whatever')
      onTestFinished(() => upload.mockRestore())
      const fetchMock = stubFetch()

      await service.app.get(PipelineSynthesisEngine).start(run, memos)

      const key = `feedback-input/${run.id}.csv`
      expect(upload).toHaveBeenCalledWith(
        'serve-analyze-test',
        [
          'respondent_id,message_text,sent_at,question',
          `"${memos[0]!.id}","She said ""fix the drain"", and soon.",` +
            `"${formatISO(memos[0]!.occurredAt)}","STAY or SWITCH?"`,
          '',
        ].join('\n'),
        key,
        { contentType: 'text/csv' },
      )
      expect(fetchMock).not.toHaveBeenCalled()
      const after = await service.prisma.feedbackSynthesisRun.findUniqueOrThrow(
        { where: { id: run.id } },
      )
      expect(after.status).toBe(SynthesisRunStatus.running)
    })

    it('fails the run when the upload fails', async () => {
      const upload = vi
        .spyOn(service.app.get(S3Service), 'uploadFile')
        .mockRejectedValue(new Error('AccessDenied'))
      onTestFinished(() => upload.mockRestore())

      await service.app.get(PipelineSynthesisEngine).start(run, memos)

      const after = await service.prisma.feedbackSynthesisRun.findUniqueOrThrow(
        { where: { id: run.id } },
      )
      expect(after.status).toBe(SynthesisRunStatus.failed)
      expect(after.activeKey).toBeNull()
    })
  })

  describe('the mock engine’s model grouping', () => {
    it('groups with one model call and a prompt that names no product', async () => {
      vi.stubEnv('FEEDBACK_SYNTHESIS_MOCK_GROUPING', 'llm')
      onTestFinished(() => {
        vi.unstubAllEnvs()
      })
      const run = await createRun()
      const memos = []
      for (const personId of [randomUUID(), randomUUID()]) {
        const { memo } = await seedKnockMemo(service, {
          slug,
          outreachId,
          personId,
        })
        memos.push({
          id: memo.id,
          text: memo.transcript!,
          occurredAt: memo.occurredAt,
          question: null,
        })
      }
      const completion = vi
        .spyOn(service.app.get(LlmService), 'jsonCompletion')
        .mockResolvedValue({
          object: {
            themes: [
              {
                title: 'Street flooding',
                summary: 's',
                analysis: 'a',
                memoIds: [memos[0]!.id],
              },
              {
                title: 'Storm drains',
                summary: 's',
                analysis: 'a',
                memoIds: [memos[1]!.id],
              },
            ],
          },
          tokens: 1,
          inputTokens: 1,
          outputTokens: 1,
          model: 'claude-test',
        })
      onTestFinished(() => completion.mockRestore())

      await service.app.get(MockSynthesisEngine).complete(run.id, memos)

      expect(completion).toHaveBeenCalledTimes(1)
      const prompt = JSON.stringify(completion.mock.calls[0]![0].messages)
      expect(prompt).not.toMatch(/voter|constituent/i)
      const themes = await service.prisma.feedbackTheme.findMany({
        where: { runId: run.id },
      })
      expect(themes.map((theme) => theme.title).sort()).toEqual([
        'Storm drains',
        'Street flooding',
      ])
    })
  })

  describe('the stale-run sweep', () => {
    it('fails runs stuck past thirty minutes and frees their scope', async () => {
      const stale = await createRun(subMinutes(new Date(), 31))
      const fresh = await createRun(subMinutes(new Date(), 5))

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      const swept = await service.prisma.feedbackSynthesisRun.findUniqueOrThrow(
        { where: { id: stale.id } },
      )
      expect(swept).toMatchObject({
        status: SynthesisRunStatus.failed,
        error: 'timeout',
        activeKey: null,
      })
      const untouched =
        await service.prisma.feedbackSynthesisRun.findUniqueOrThrow({
          where: { id: fresh.id },
        })
      expect(untouched.status).toBe(SynthesisRunStatus.running)
    })

    const effortRuns = () =>
      service.prisma.feedbackSynthesisRun.findMany({
        where: { outreachId, scope: SynthesisScope.effort },
        orderBy: { createdAt: 'asc' },
      })

    const confirmFiveNotes = async () => {
      const effort = await seedTurfEffort(service, slug, { people: 5 })
      outreachId = effort.outreachId
      for (const target of effort.targets) {
        await seedKnockMemo(service, {
          slug,
          outreachId,
          personId: target.personId,
        })
      }
      await service.prisma.constituentFeedback.updateMany({
        where: { outreachId },
        data: { confirmedAt: subHours(new Date(), 3) },
      })
    }

    const failedRun = (minutesAgo: number) =>
      service.prisma.feedbackSynthesisRun.create({
        data: {
          organizationSlug: slug,
          scope: SynthesisScope.effort,
          outreachId,
          status: SynthesisRunStatus.failed,
          error: 'engine_failed',
          conversations: 5,
          memos: 5,
          confirmed: 5,
          engine: 'v1_pipeline',
          createdAt: subMinutes(new Date(), minutesAgo),
        },
      })

    it('starts a run for notes confirmed after the effort finished', async () => {
      await confirmFiveNotes()

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(1)
    })

    it('leaves an effort under the floor alone', async () => {
      await seedKnockMemo(service, {
        slug,
        outreachId,
        personId: randomUUID(),
      })

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(0)
    })

    it('runs a failed effort again', async () => {
      await confirmFiveNotes()
      await failedRun(20)

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      const runs = await effortRuns()
      expect(runs).toHaveLength(2)
      expect(runs[1]!.status).not.toBe(SynthesisRunStatus.failed)
    })

    it('stops after three failed runs in a row', async () => {
      await confirmFiveNotes()
      await failedRun(40)
      await failedRun(30)
      await failedRun(20)

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(3)
    })

    it('tries again a day after the third failure', async () => {
      await confirmFiveNotes()
      await failedRun(60 * 26)
      await failedRun(60 * 25)
      await failedRun(60 * 24 + 30)

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(4)
    })

    const settledRun = (createdAt: Date) =>
      service.prisma.feedbackSynthesisRun.create({
        data: {
          organizationSlug: slug,
          scope: SynthesisScope.effort,
          outreachId,
          status: SynthesisRunStatus.completed,
          conversations: 5,
          memos: 5,
          confirmed: 5,
          engine: 'v1_pipeline',
          createdAt,
        },
      })

    it('leaves an effort alone once a run has read all its notes', async () => {
      await confirmFiveNotes()
      await settledRun(new Date())

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(1)
    })

    it('runs again for a note confirmed after the last run', async () => {
      await confirmFiveNotes()
      await settledRun(subHours(new Date(), 4))

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(2)
    })

    it('waits while notes are still being confirmed', async () => {
      await confirmFiveNotes()
      await settledRun(subHours(new Date(), 4))
      await service.prisma.constituentFeedback.updateMany({
        where: { outreachId },
        data: { confirmedAt: subMinutes(new Date(), 30) },
      })

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(1)
    })

    it('sends nothing for an org the flag is off for', async () => {
      await confirmFiveNotes()
      await failedRun(20)
      const flag = vi
        .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
        .mockResolvedValue(false)
      const sendMany = vi.spyOn(service.app.get(JobsService), 'sendMany')
      onTestFinished(() => {
        flag.mockRestore()
        sendMany.mockRestore()
      })

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(sendMany).toHaveBeenCalledWith('feedbackSynthesisEffortRun', [])
      expect(sendMany).toHaveBeenCalledWith('feedbackSynthesisPriorityRun', [])
      expect(await effortRuns()).toHaveLength(1)
    })

    const textSendWithReplies = async (repliedAt: Date) => {
      const send = await seedTextEffort(service, slug)
      outreachId = send.id
      for (let i = 0; i < 6; i++) {
        await seedReply(service, { outreachId, content: `reply ${i}` })
      }
      await service.prisma.pollIndividualMessage.updateMany({
        where: { outreachId },
        data: { createdAt: repliedAt },
      })
    }

    it('runs a text send again for replies that landed after its run', async () => {
      await textSendWithReplies(subHours(new Date(), 3))
      await settledRun(subHours(new Date(), 6))

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(2)
    })

    it('waits while replies to a text send are still landing', async () => {
      await textSendWithReplies(subMinutes(new Date(), 30))
      await settledRun(subHours(new Date(), 6))

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(1)
    })

    it('starts the first run of a text send whose replies came in quietly', async () => {
      await textSendWithReplies(subHours(new Date(), 3))

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(1)
    })

    it('leaves a text send alone once its run has read every reply', async () => {
      await textSendWithReplies(subHours(new Date(), 6))
      await settledRun(subHours(new Date(), 3))

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(1)
    })

    it('leaves an effort alone whose notes and run are past the window', async () => {
      await confirmFiveNotes()
      await service.prisma.constituentFeedback.updateMany({
        where: { outreachId },
        data: { confirmedAt: subDays(new Date(), 40) },
      })
      await settledRun(subDays(new Date(), 45))

      await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

      expect(await effortRuns()).toHaveLength(1)
    })

    describe('on a priority', () => {
      let priorityId: string

      const priorityRuns = () =>
        service.prisma.feedbackSynthesisRun.findMany({
          where: { priorityId, scope: SynthesisScope.priority },
          orderBy: { createdAt: 'asc' },
        })

      const linkPriority = async () => {
        const office = await service.prisma.electedOffice.findFirstOrThrow({
          where: { organizationSlug: slug },
        })
        priorityId = (
          await service.prisma.priority.create({
            data: {
              electedOfficeId: office.id,
              title: 'Oak Street flooding',
              description: 'Oak Street flooding',
              source: PrioritySource.user_stated,
            },
          })
        ).id
        await service.prisma.outreach.update({
          where: { id: outreachId },
          data: { priorityId },
        })
      }

      it("pools the priority again with an effort's late notes", async () => {
        await confirmFiveNotes()
        await linkPriority()

        await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

        expect(await effortRuns()).toHaveLength(1)
        expect(await priorityRuns()).toHaveLength(1)
      })

      const failedPriorityRun = (minutesAgo: number) =>
        service.prisma.feedbackSynthesisRun.create({
          data: {
            organizationSlug: slug,
            scope: SynthesisScope.priority,
            priorityId,
            status: SynthesisRunStatus.failed,
            error: 'engine_failed',
            conversations: 5,
            memos: 5,
            confirmed: 5,
            engine: 'v1_pipeline',
            createdAt: subMinutes(new Date(), minutesAgo),
          },
        })

      it('pools a priority again after its pooled run failed', async () => {
        await confirmFiveNotes()
        await linkPriority()
        await settledRun(new Date())
        await failedPriorityRun(20)

        await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

        const runs = await priorityRuns()
        expect(runs).toHaveLength(2)
        expect(runs[1]!.status).not.toBe(SynthesisRunStatus.failed)
      })

      it('stops pooling after three failed pooled runs in a row', async () => {
        await confirmFiveNotes()
        await linkPriority()
        await settledRun(new Date())
        await failedPriorityRun(40)
        await failedPriorityRun(30)
        await failedPriorityRun(20)

        await service.jobs.runSchedule('feedbackSynthesisStaleRuns')

        expect(await priorityRuns()).toHaveLength(3)
      })
    })
  })
})
