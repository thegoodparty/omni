# Grader output labeling page

A one-page, client-only artifact for collecting human pairwise labels on the grader
corpus. A reviewer types their name, sees two outputs per task side by side (A = base,
B = candidate), picks A, B or Tie, and must write a one-sentence reason before Next
unlocks. At the end the page assembles
`{ labeler, labels: [{ id, agent, task, expectedVerdict, reasoning }] }` and offers
Copy JSON and Download JSON. State persists in `localStorage`, so a reviewer can close
the tab and resume.

The page is stateless and has no server. The corpus never enters this repo: `build.mjs`
inlines a supplied corpus into a copy of `template.html` in an output folder outside
the repo, and that folder is published with the artifacts skill. `sample.jsonl` holds
two fake pairs for local checks only.

## Build the page from a corpus

```bash
node packages/judge/labeling/build.mjs \
  --corpus /tmp/grader-corpus/grader-corpus-2026-12-14/corpus.jsonl \
  --corpus /tmp/grader-corpus/grader-corpus-2026-12-17/corpus.jsonl \
  --out /tmp/grader-labeling-page
```

`--corpus` may be passed several times; each line is one corpus row and must carry a
unique non-empty `id`, `agent`, `task`, and string `baseArtifact` / `candidateArtifact`.
The builder refuses to write inside the repo, since the built page embeds the private
corpus. To check the page locally with the fake pairs:

```bash
node packages/judge/labeling/build.mjs --corpus packages/judge/labeling/sample.jsonl --out /tmp/grader-labeling-page
open /tmp/grader-labeling-page/index.html
```

## Publish

```bash
.claude/skills/artifacts/scripts/publish.sh /tmp/grader-labeling-page grader-output-labeling
```

Republishing later versions passes `--update`. Viewing needs a Good Party Vercel
sign-in; labelers send back the copied or downloaded JSON.

## Files

| File            | What                                                                    |
| --------------- | ----------------------------------------------------------------------- |
| `template.html` | The page. `__PAIRS_JSON__` is the single placeholder `build.mjs` fills. |
| `build.mjs`     | Validates corpus rows, inlines them, refuses in-repo output.            |
| `sample.jsonl`  | Two fake pairs for local verification. Never real corpus data.          |
