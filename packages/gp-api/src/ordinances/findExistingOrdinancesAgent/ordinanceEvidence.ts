// The tool results a submit check may read, declared once.
//
// `lookupMunicodeCode` and `webSearch` can carry a county; `readCodePdf` can
// carry a body-verified edition date. `boundObserved` gives each its own window,
// so a run's page reads can never spend the searches' evidence budget, and the
// agent's `validateOutputTools` and the persist backstop both import this list
// rather than keeping a copy that could drift.
//
// It lives in its own module because the agent imports the persist service for
// `onArtifact`: a constant declared on the agent and imported back would close
// that loop.
export const ORDINANCE_EVIDENCE_TOOLS = [
  'lookupMunicodeCode',
  'webSearch',
  'readCodePdf',
] as const
