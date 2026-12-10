# MCP tools

Project-scoped MCP servers are checked into `.mcp.json` so every agent working in
omni gets the same toolset. Claude Code will ask you to approve them the first time.
Secrets are referenced via environment variables — **no tokens are committed**.

## Configured servers

| Server       | Transport | What it's for                                                                                                                                                                                        |
| ------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grafana`    | stdio     | Logs (Loki), metrics (Prometheus), traces (Tempo). The priority server for debugging. See `docs/observability.md`.                                                                                   |
| `playwright` | stdio     | Drive a real browser for UI verification / e2e exploration.                                                                                                                                          |
| `clickup`    | http      | ClickUp tasks and design docs. Hosted server at `mcp.clickup.com`; authorize your ClickUp workspace via OAuth on first use (`/mcp`).                                                                 |
| `amplitude`  | http      | Amplitude event taxonomy: tags and display names, which the `amp` CLI can't write yet. Hosted at `mcp.amplitude.com`; authorize via OAuth on first use (`/mcp`). Used by the `event-metadata` skill. |

## Required environment variables

Only Grafana needs a secret, and `npm run setup` vends it: the GitHub device flow
writes a Viewer-role token to the gitignored `.env.mcp.local` at the repo root
(`docs/development.md`). Restart Claude Code after setup writes it. Already set up?
`npm run setup -- --secrets-only --refresh` fetches it.

| Variable                        | Used by | Notes                                          |
| ------------------------------- | ------- | ---------------------------------------------- |
| `GRAFANA_SERVICE_ACCOUNT_TOKEN` | grafana | Required. Grafana Cloud service-account token. |

- `.mcp.json` starts `grafana` through `scripts/mcp/grafana.sh`. A token exported in
  your shell wins; otherwise it reads `.env.mcp.local` from the current checkout,
  then from the main checkout, so worktrees need no copy.
- Keep the token out of the `env` block in `.mcp.json`. The server inherits it from
  your shell, and pi does not expand `${VAR:-}`, so a placeholder there reaches
  Grafana as a literal string and every call fails with `Invalid API key`.
- `grafana` needs `uvx` (from `uv`) on your PATH; its URL is hardcoded to
  `https://goodparty.grafana.net` in `.mcp.json`.
- `playwright` runs via `npx` and needs no env vars. It is configured `--headless
--isolated` so it never opens a visible browser window — agents snapshot pages
  silently. Don't override it to headed.
- `clickup` and `amplitude` are remote HTTP servers and use OAuth, so they
  need no token in env — authorize them on first use via `/mcp`.
- In cloud and claude.ai sessions the org's ClickUp and Amplitude connectors
  are always connected, as `mcp__ClickUp__*` and `mcp__Amplitude__*` (capital
  letters). The session may still warn that `clickup` or `amplitude` needs
  authentication: that is the `.mcp.json` copy, not the connector. Use the
  connector tools; they are deferred, so load them with ToolSearch first.

## Amplitude: prefer the `amp` CLI

Use Amplitude's `amp` CLI for flags and anything else it covers. Install it once with
`npm install -g @amplitude/developer-cli` and run `amp auth login`; the login refreshes
itself. `amp <command> --help --json` lists a command's flags. On a laptop the `amplitude-flag`
skill needs only amp. Keep the `amplitude` MCP server only for event taxonomy
tags and display names until amp supports them.

Delegate can't hold an amp login, so it manages flags through the Experiment
Management API with `AMPLITUDE_MANAGEMENT_API_KEY`, and the `amplitude-flag` skill
detects which path a session has. That key never goes on a laptop. Delegate has no
other Amplitude access: analytics queries and event metadata writes are developer-run.

To answer a usage, funnel, or retention question from Amplitude, a developer runs the
`query-analytics-data` skill.

## Plugins

Some tooling arrives as a Claude Code **plugin** rather than a raw MCP server entry.
Plugins are enabled project-wide in `.claude/settings.json` under `enabledPlugins`,
so anyone opening omni gets them without installing anything by hand.

| Plugin                          | What it adds                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `slack@claude-plugins-official` | Slack MCP tools (search, read channels/threads, post, canvases) plus Slack-authoring skills and digest/standup commands. |

`claude-plugins-official` is a built-in marketplace, so no `extraKnownMarketplaces`
entry is needed. The Slack server is OAuth-based — authorize the GoodParty workspace
on first use via `/mcp`; nothing is committed.

## Reading a Claude Design file

`DesignSync.get_file` caps every read at **256 KiB** and reports success while
truncating — the only signal is a `truncated` field at the end of the payload, so
a large design comes back as roughly its first third, syntactically valid, and
gets used. Do not use it to read a design.

The cap is per-read, not per-file: the underlying `read_file` takes `offset` and
`limit`. The **`claude-design-read`** skill pages around it and verifies the
result against the server's own line count. `list_files` is unaffected, and note
`list_projects` returns only design _systems_ — address a regular design project
by id.

## Design docs in ClickUp

Our engineering design docs live in ClickUp, and the ClickUp MCP can read them.
Entry point:

https://goodparty.clickup.com/90132012119/v/dc/2ky4jq2q-20493/2ky4jq2q-81493

That link is the "Technical Design Docs" page, one top-level section of a larger
"Eng Docs" doc, which is now organized into sections (Technical Design Docs, How We
Build, Incident Docs, Serve Docs, Win Docs, Misc Docs). Most design docs are subpages
under one of those sections, so you may need to open the parent to find a linked one.
The "Eng Docs" _folder_ also holds a few standalone docs alongside the Eng Docs doc,
so a linked doc can be a sibling of that doc rather than a subpage of it.

**ClickUp is read-only by default.** Don't run a mutating ClickUp tool (create/update/
delete) without explicit user permission.
