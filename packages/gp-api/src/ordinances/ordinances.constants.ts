export const FIND_EXISTING_ORDINANCES = 'find_existing_ordinances'
export const MUNICIPAL_CODE_TOC_MARKER = 'municipal-code-toc-v1'

export const MAX_QUALITY_LOOP_REVISIONS = 3
// The loop pins its judge: model fallback mid-loop would silently swap the
// grader and void iteration-to-iteration comparability, so no opus fallback.
export const QUALITY_LOOP_MODELS = ['claude-sonnet-4-6']
export const QUALITY_LOOP_LLM_RETRIES = 1
export const QUALITY_LOOP_STEP_TIMEOUT_MS = 240_000
export const QUALITY_LOOP_STALL_MINUTES = 30
// Shared by both quality machines: a manual-run 'running' claim older than
// this is an interrupted run (the background writer died), not a live one.
export const MANUAL_RUN_STALE_MINUTES = 10
export const SERVE_ORDINANCE_QUALITY_LOOP_FLAG = 'serve-ordinance-quality-loop'
export const ORDINANCE_QUALITY_LOOP_ENABLED_ENV =
  'ORDINANCE_QUALITY_LOOP_ENABLED'
