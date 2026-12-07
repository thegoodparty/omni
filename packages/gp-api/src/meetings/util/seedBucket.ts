// gp-api already writes to the meeting pipeline bucket for briefing speech
// audio (`speech/services/textToSpeech.service.ts`), so it is the bucket we are
// guaranteed to hold write access to in every non-prod deploy. Every deployed
// task definition sets MEETING_PIPELINE_BUCKET (`deploy/index.ts`), so the
// fallback only ever applies to local dev and vitest.
export const SEED_BUCKET =
  process.env.MEETING_PIPELINE_BUCKET ?? 'meeting-pipeline-dev'
