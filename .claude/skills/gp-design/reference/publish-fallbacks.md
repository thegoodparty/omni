# Publish fallbacks

The rare paths around publishing. The main path is Vercel, step 10 of
`reference/options-workflow.md`. Paths are relative to
`.claude/skills/gp-design/`.

## Where to publish (step 0)

`../SKILL.md` step 0 sends you here before anything else in two cases.

**The person said where** (publish as Claude artifacts, don't use Vercel,
don't publish). Do that, whatever login this machine has: a cloud or
headless session can find an old `vercel login` that isn't theirs to use.
Skip the Vercel check, and say in the first lines of the hand-back where it
published and that the person asked for it.

**Publishing doesn't work.** Neither `VERCEL_TOKEN` nor
`npx -y vercel@latest whoami --scope good-party` works. A cloud session has
neither unless the person added `VERCEL_TOKEN` to the cloud environment's
variables. Ask the person right away, and wait for the answer:

1. Connect Vercel: add `VERCEL_TOKEN` to this environment, as
   `docs/development.md` "Cloud sessions" says, and start again.
2. Continue without Vercel: the prototype and the canvas are published only
   as Claude artifacts, private at first; they share the links from
   claude.ai, and reviewers comment there, not on Vercel.

With no one to ask, take 2. When the session has no Claude Artifact tool,
say so in the question; 2 then means nothing is published, and the hand-back
gives the local paths.

## Publish as one Claude artifact (step 10)

A Claude artifact drops `?view=`, so the prototype, the canvas and the views
go in one artifact. With no Artifact tool, hand back the local `index.html`
instead.

1. Copy `screens/canvas.html` and `screens/canvas/` into `<work>/page/`.
2. Set `<main data-publish="artifact" data-canvas="canvas.html">` in
   `src.html` and rerun `build.py`.
3. Publish `index.html`, `canvas.html` and `canvas/*.jpg` together with the
   Artifact tool's publish-from-files.

Desktop preview, Canvas and Show how it's built then open in place as
`#desktop`, `#canvas` and `#build`, each with Back to the design. Open the
published page and its views at 1280 and 375, as step 10 says. The hand-back
gives the one link to the prototype, which holds the rest.

## Comments

On a Claude artifact, a comment sent to Claude (Send to Claude or @claude)
reaches the session at once; plain ones are read with `ArtifactComments`.
Reply on the ones sent to Claude, and leave resolving to the person; report the plain ones in chat,
since only sent ones take a reply. A Claude Design canvas, when one was made,
works the same way. Read them every round, with the card's, as "Comments" in
`reference/options-workflow.md` says.

## Claude Design canvas

Only when the person asks for one (a canvas they move and comment on in
Claude), as well as the Vercel canvas: only the session that made it can
read its comments, so it is never the only canvas. It needs the Claude
artifact tools and step 7's `shoot.mjs` run, whose
`<work>/screens/canvas-frames.json` and `<work>/screens/canvas/*.jpg` it lays
out: Summary and Questions on the left, then per option its steps at desktop
with the phone under each, its states and its affected screens.

1. Create the canvas from the Design type (`guide` with intent design gives
   it), for its link.
2. Run `node scripts/flow/design-canvas.mjs <work>` (add `--prototype <url>`
   for the prototype's links on the Summary frame). Upload the files it lists
   in `<work>/screens/design-canvas/upload.json` to the canvas with
   `upload_asset` (10 a call), save the replies as they came back in one file
   (`<work>/screens/design-canvas/uploads.json`, one after another), and run
   `node scripts/flow/design-canvas.mjs <work> --urls <work>/screens/design-canvas/uploads.json`:
   it matches each reply to its image by sha256.
3. `publish_files` every file in `<work>/screens/design-canvas/project/` as
   `project/<name>`, mode patch, with the paths in
   `<work>/screens/design-canvas/remove.json` (frames gone since the last run)
   as `remove`.

After a revision, rerun step 7 and `design-canvas.mjs`: it lists only the
images that changed for upload.
