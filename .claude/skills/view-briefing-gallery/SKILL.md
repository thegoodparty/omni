---
name: view-briefing-gallery
description: Render dev meeting briefing artifacts in the local webapp gallery for visual QA.
---

# Review dev briefings in the local gallery

1. In the **dev** gp-admin **Agent Run** page, open a completed `meeting_briefing` run. Copy only the JSON in its **Artifact** panel, not the whole run.
2. Save it as `<runId>.json` under the gitignored `.local-briefings/` at the repository root. One file per run. Do not use production data.
3. Run `npm run dev -w packages/gp-webapp`, sign in locally, and open http://localhost:4000/dev/briefings. Use Previous / Next to page through the files.

Use the same gp-admin run detail for its transcript. The local gallery only needs artifact JSON. The gallery renders `briefing_ready` and `agenda_provided_by_user` with full agenda items and sources. Other outcomes use the awaiting-briefing view.
