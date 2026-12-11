# Community Issues — Serve dashboard pages

List and detail pages for the agent-generated community issue feed. Only visible to
elected-official (Serve) users; access is gated by `serveAccess()`.

## Pages

| Route                                  | File                 | What it does                                                                                                   |
| -------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `/dashboard/community-issues`          | `page.tsx`           | Fetches both feed lists (`top_community` + `trending`) via `GET /v1/community-issues`; renders `IssueFeedList` |
| `/dashboard/community-issues/all`      | `all/page.tsx`       | Full `top_community` list (the "View all issues" target)                                                       |
| `/dashboard/community-issues/trending` | `trending/page.tsx`  | Full `trending` list (the "View all" target)                                                                   |
| `/dashboard/community-issues/:id`      | `[issueId]/page.tsx` | Fetches issue detail via `GET /v1/community-issues/:id`; renders `IssueDetail`                                 |

## Key components

| Component                       | Purpose                                                                                                                                                                                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IssueFeedList`                 | List view — a compact "Trending now" card on top, then a continuous numbered "Top community issues" card                                                                                                                                                       |
| `IssueCard`                     | One issue row (rank circle, title, summary, priority pill, Dismiss, "See details", and a `SourceInfo` mark when the row's `citations` name the pages its summary came from); exports `priorityVariant` + `issueHref`                                                                                                                                    |
| `IssuesNavHeader`               | The flag + "Community Issues" header bar shared across the list, sub-list, and detail pages                                                                                                                                                                    |
| `IssueDetail`                   | Full detail view — detail sections (overview, history, legislation, research, quotes) with inline source pills and a collapsible sources panel                                                                                                                 |
| `PrioritizeButton`              | Calls `POST /v1/community-issues/:id/prioritize`; on success opens the new priority's conversation (`/dashboard/priorities/:id`) when `serve-priorities` is on, else flips the header to "✓ Added" + "My priority" pill                                                                                                                                 |
| `CommunityIssuesChatDock`       | Footer CoS chat bar; on detail pages also wires text-selection → "Ask AI" so a highlighted passage anchors the conversation                                                                                                                                    |
| `categoryDisplay`               | Maps a `CommunityIssueCategory` to its approved icon + label                                                                                                                                                                                                   |
| `StaffDispatchButtons`          | Staff-only (`@goodparty.org` email) buttons on the list page that manually dispatch the two agent jobs for the caller's own org via `POST /v1/community-issues/self-dispatch`. Renders `null` for everyone else. The endpoint re-checks the email server-side. |
| `CommunityIssuesDispatchBanner` | Non-blocking landing catch-up: calls `POST /v1/community-issues/dispatch-if-needed` on mount and polls `GET /v1/community-issues` (both lists) while either `refresh.status === 'running'`, then clears.                                                       |

## Dismissed issues

An official can dismiss an issue they have already tackled or that is not
theirs: **Dismiss** on each `IssueCard` row, on the detail page (beside Add to
my priorities), or on the Priorities page's seed lane, all through
`POST /v1/community-issues/:id/dismiss`. The list read still returns dismissed
issues with `dismissed: true`, so every list here filters them out itself
(`IssueFeedList`, `all/page.tsx`, `trending/page.tsx`), and the top lists
renumber their ranks so a dismissal leaves no gap.

- **The row's Dismiss sits beside its link, not inside it**, because a button
  cannot nest in a link. That split is why the row is two parts (the linked
  body, then a footer with Dismiss and See details) under one hover.
- **A row hides itself, then `router.refresh()`** re-reads the server page so
  the ranks below close up. That state is why `IssueCard` is a client
  component even under the server pages.
- A row already made a priority offers no Dismiss, as on the detail page.
- `List Viewed` keys on the unfiltered feed lengths, so the refresh after a
  dismissal does not log another view.
- The compact "Trending now" strip on the main page has no row button; its
  rows open the detail page, which has one. The dev preview
  (`app/dev/issues`) shows no Dismiss.

Opened by direct link, a dismissed issue reads **Dismissed** and offers no
second dismiss. Dismissing fires `Community Issues - Issue Dismissed`
(`communityIssueId`, `rank`, `source: issue_list | issue_detail |
priorities`).

## Citation reuse

`IssueDetail` reuses `app/shared/citations/` (`SectionSourcePills`, `SourcesCollapsible`)
— the same components used in meeting briefings. Sources are threaded from the issue's
`detail.sources` array; `source_ids` on each section drive the inline pill display.

## API endpoint

All data reads from `GET /v1/community-issues` (list) and `GET /v1/community-issues/:id` (detail),
backed by `packages/gp-api/src/communityIssues/`.
