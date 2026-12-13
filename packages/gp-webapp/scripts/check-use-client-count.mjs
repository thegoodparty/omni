#!/usr/bin/env node
// 'use client' ratchet.
//
// Counts the source files under this package whose first non-empty line is a
// `'use client'` directive and fails (exit 1) if that count exceeds the
// committed baseline below. The goal is to stop the number of client
// components from silently creeping up: every `'use client'` ships its module
// (and its imports) to the browser, so each one is a bundle-size and
// hydration cost.
//
// RATCHET POLICY:
//   - When you REMOVE a client component (delete the file or drop its
//     `'use client'` so it renders on the server), lower BASELINE to the new
//     count this script prints. That locks in the win.
//   - Do NOT raise BASELINE to make a red build green. A new client component
//     is a deliberate trade-off; if it's truly justified, raise the baseline
//     in the SAME PR with a one-line note in the PR description explaining why
//     the work could not be a server component.
//
// Run: `npm run check:use-client -w packages/gp-webapp`

import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'

// Lower this when you remove client components; never raise it without a
// justified reason (see RATCHET POLICY above).
// 2026-07-07: re-synced 504 -> 524, the count the script itself measures on
// develop. The original baseline was below develop's actual count when the
// ratchet merged, so every PR failed regardless of its changes. No new client
// components were added by this change; the ratchet holds the line from the
// real number.
// 2026-07-08: 524 -> 527 for the profile/account consolidation. The new
// profile/account cards and dialogs (office details, your details, personal &
// account info, term-date editor, etc.) are interactive — they use React state,
// event handlers, and hooks — so they can't be server components. Net +3 after
// deleting the retired inline-edit sections.
// 2026-07-08: 527 -> 528 for useOutreachComposeFlow — the in-place outreach
// launcher (tracker/manager task cards) must be a client component: it holds
// the open-flow modal state and mounts the interactive TaskFlow wizard.
// 2026-07-09: 528 -> 533 for the Serve Ordinances flow UI (slice 3): the
// per-step chat surface, the interactive clarify-question widget, the intake
// form, the stepper, and the shared agent-chat presentation are all stateful
// (hooks, event handlers, streaming) and can't be server components.
// 2026-07-10: 533 -> 534 for useCampaignStoryComplete — a React Query hook
// (useQuery + useCampaignStory) that gates the campaign-plan router on story
// completeness, so it must run on the client.
// 2026-07-13: 534 -> 536 for the Ordinances list page's two sections
// (MyOrdinancesSection, MyPriorityIssuesSection): both are interactive —
// client-side status filtering, and the "Work on this" seed action with
// useRouter — so they can't be server components. The page.tsx shell stays a
// server component.
// 2026-07-10: 536 -> 538 for BriefingDispatchBanner and
// CommunityIssuesDispatchBanner — both poll gp-api client-side after mount
// (useState + useEffect + a react-query refetchInterval) to show a
// "generating..." banner once the user lands back in the product; that
// polling loop cannot run on the server.
// 2026-07-15: the draft-detail screen supersedes develop's OrdinanceDraftDocument
// (removed) with DraftDetail (contentEditable inline editor with autosave +
// selection toolbar) and DraftChat (streaming chat in a drawer). Both are
// stateful client components; the page.tsx shell stays server.
// 2026-07-16: 540 -> 541 for useCrmEnabled — a hook composing
// useWinVoterContext (React Query) with two feature-flag reads, so it must
// run on the client, like the sibling useWinVoterContext.
// 2026-07-16: 541 -> 542 for ContactTypeahead — the CRM contacts search
// dropdown holds input/debounce state and a React Query fetch, so it cannot
// be a server component (same as the ContactSearch it flag-replaces).
// 2026-07-16: 542 -> 543 for app/dashboard/error.tsx — error boundaries must
// be client components (the Next.js error-file contract requires it), so the
// new dashboard-segment boundary adds exactly one.
// 2026-07-16: 543 -> 540 for removing the legacy impersonation path:
// ImpersonateUserProvider, useImpersonateUser, and the orphaned
// ImpersonateAction (gp-admin owns admin impersonation now).
// 2026-07-16: 540 -> 542 for the whole-page CRM gate (ENG-10683):
// ContactsPageGate branches on the client-resolved CRM flag, and
// CrmContactsPage hosts the interactive typeahead + Pro-modal state, so
// neither can be a server component. The crm/ moves themselves are
// count-neutral.
// ENG-10697: NotesSection.tsx is a new client component (useState +
// react-query mutations for the person-record notes CRUD) — genuinely
// interactive, can't render on the server.
// ENG-10698: LogInteraction.tsx is genuinely stateful (form state, a
// mutation, per-field validation) and can't be a server component.
// 2026-07-16: +1 for QualityReport — the ordinance draft quality-report section
// generates/re-runs and manages loading/error state, so it must be a client
// component.
// ENG-10711: -1 — LogInteraction.tsx removed (manual logging cut to match the
// lovable person-record design).
// 2026-07-17: 545 -> 550 for the ENG-10708 list creation wizard
// (crm/wizard/): CreateListWizard (dialog/step state + create mutation),
// BranchStep (controlled RadioGroup), VoterFileStep (checkbox filter state),
// ActivityStep (stacked condition rows + a react-query outreach fetch), and
// NameStep (name input) are all genuinely interactive and can't render on
// the server.
// 2026-07-17: 550 -> 555 for the ENG-10707 lists index + list-detail surface
// (crm/lists/): ListsTable (per-row react-query fetch + row-click
// navigation), ListDetailPage (multiple react-query reads, a rename/
// duplicate/delete flow, and the download poll), ListDetailPageGate
// (client-side CRM-flag redirect), RenameListDialog, and DeleteListDialog
// (dialog state + mutations) are all genuinely interactive and can't render
// on the server.
// 2026-07-17: 555 -> 557 for the ENG-10721 locked-prototype presentation
// refactor (no behavior change). ListsTable.tsx (a client component) was
// deleted and replaced by two new ones: ListsIndex.tsx (reads the
// useContactsTable() context hook) and ListCard.tsx (per-card useState for
// the rename/delete dialogs + a react-query row fetch) — net +1. Plus a new
// DistrictStatCard.tsx (a react-query read of the stats endpoint) — net +1.
// All three are genuinely interactive/data-fetching and can't render on the
// server; CrmContactsPage.tsx and the wizard step files were edited in place
// (no new client files there).
// ENG-10711: -1 — LogInteraction.tsx removed (manual logging cut to match the
// lovable person-record design).
// 2026-07-18: 556 -> 560 for the ENG-10737 contacts assistant bar: the four
// new crm/assistant/ files (CrmAssistant, AssistantBar, AssistantDrawer,
// assistantChat) hold composer/drawer state, stream SSE turns through the
// shared agent-chat client, and invalidate react-query caches — none can be
// server components.
// 2026-07-27: 557 -> 558 for StoryReadyCard — the campaign-manager completion
// card (localStorage-dismissed, reads useCampaignStoryComplete, routes on CTA),
// so it must run on the client.
// 2026-07-27: 558 -> 559 for CampaignManagerChatProvider — the always-present
// campaign-manager chat dock lifted out of CampaignManagerHome so it mounts once
// in DashboardLayout (footer chat on every page). It owns the drawer/kickoff
// state, streams SSE, and reads localStorage/useUser, so it can't be a server
// component. Net +1: it renders the footer + surface the home used to render
// inline (no new files there), and CampaignManagerHome stays a client component.
// 2026-07-27: 559 -> 546 for removing the legacy AI Assistant (campaign-assistant)
// dashboard feature — its route + ~15 client components (Chat, ChatProvider,
// ChatInput, history, feedback, etc.) were deleted. Campaign Manager supersedes
// it; the gp-api endpoints are left orphaned (removed from the frontend only).
// 2026-07-27: 546 -> 549 for the Serve/Win public-profile editor
// (app/dashboard/public-profile/): PublicProfileEditor (form + publish toggle +
// image-upload + save mutation), ListEditors (add/remove/controlled Recent
// Experience & Accomplishments rows), and PrioritiesPublicationEditor
// (per-priority visibility/status toggles + mutation) are all genuinely
// interactive and can't be server components. The page.tsx shell stays a server
// component (it fetches data and gates access). Net +3 over develop's 546.
// 2026-07-28: 549 -> 552 for the three native door-knocking client files
// (page gate, map page, map canvas — the canvas is behind next/dynamic
// ssr:false so the heavy libs stay out of shared bundles).
// 2026-07-28: 552 -> 554 for the door-knocking turf save flow:
// SaveTurfDialog (dialog form state + create mutation) and TurfList
// (react-query turfs read + delete mutation) are both interactive and live
// inside the client-only map page.
// 2026-07-28: 554 -> 557 for the door-knocking walk flow: KnockTurfDialog
// (mode/loop form + knock mutation), WalkView (route query + per-stop
// expand/record state), RecordKnockForm (answer state + interaction
// mutation) — all interactive, all inside the client-only map page.
// ENG-10836: +1 for crm/person/StatusRow.tsx — the person-record status row
// needs client hooks (useMutation/useQueryClient for the PATCH + optimistic
// update, useCrmEnabled for self-gating, Radix Select interactivity), so it
// can't render as a server component.
// ENG-10858: +1 for campaignManager/TextingSetupBanner.tsx — self-gates on
// useCampaign and fires a view event in an effect, like its sibling
// ProUpgradeBanner.
// +1 for ordinances/components/OrdinanceBugReportSheet.tsx — the draft's
// "Flag a bug" sheet manages description/submit state and opens a Vaul drawer,
// so it must be a client component.
// +1 for ordinances/components/redline/RedlineEditor.tsx — the amendment
// tracked-changes editor is a TipTap/ProseMirror instance, which is inherently
// client-only, so it can't render on the server.
// 2026-07-28: 561 -> 563 for the demo-parity pass: PersonSheet (household
// switcher + record flow state), TurfDetailsSheet (route/list queries), and
// createFlow/CreateListFlow (filter/draw/confirm step state) replace inline
// expansions; all are interactive surfaces inside the client-only map page.
// Net +2 after deleting SaveTurfDialog.
// 2026-08-13: 563 -> 564 for native/EditTurfDialog.tsx — the rename/recolor
// dialog holds draft name and color state and runs the PUT mutation, and it is
// opened from TurfDetailsSheet, itself a client component inside the client-only
// map page. Nothing here can render on the server.
// 2026-08-13: 564 -> 565 for door-knocking/native/DoorScript.tsx. The door
// script collapses on tap so it doesn't push the answer pills off a phone
// screen, and it renders inside PersonSheet, which is already client-only.
// 2026-08-13: 565 -> 566 for door-knocking/native/DoNotKnockControl.tsx — a
// mutating button pair (flag / undo) rendered inside the client-only
// PersonSheet, peer to RecordKnockForm.tsx, so it can't render on the server.
// 2026-08-17: 566 -> 567 for door-knocking/native/NotAVoterControl.tsx — the
// not-a-voter follow-up and its marker, same shape and same reason as
// DoNotKnockControl above: it POSTs on tap and renders from the response,
// inside the client-only PersonSheet. The paper surfaces read the same reason
// through statusPresentation.ts, which stays directive-free so print/ keeps its
// zero.
// 2026-08-11: 567 -> 580 for Voter Outreach 2.0 phase 1: the flag-gated hub
// (gate, hub page, tile grid, history table, details drawer), the sheet/flow
// shell, the four social-flow steps + flow + thinking stream, and the shared
// asset cards / detail-fetch hook are all interactive drawer/wizard surfaces
// (flag reads, mutations, flow state) that can't be server components. Net
// +13 after deleting P2pUxEnabledProvider + useTcrComplianceCheck.
// 2026-08-20: 580 -> 581 for useCvPinGate — the shared CampaignVerify PIN gate.
// It owns a react-query subscription and returns a state the three PIN surfaces
// branch on, so it has to run in the browser; it replaces per-surface inline
// logic rather than adding a new client boundary.
// 2026-08-20: 581 -> 582 for door-knocking/native/DeleteTurfControl.tsx — the
// shared delete affordance owns the DELETE mutation, the confirm dialog's open
// state and the 409 path, so it cannot render on the server. It is the only one
// of its change's three new modules that needs the directive: TurfRoster.tsx
// binds no handler and holds no state, and audienceMix.ts is pure functions, so
// both stay directive-free and inherit the boundary from TurfDetailsSheet —
// same reason statusPresentation.ts does. (Written as 567 -> 568 before this
// branch was rebased onto Voter Outreach 2.0 and the PIN gate; the +1 is what
// this change is responsible for, and the entries above are the rest.)
// 2026-08-20: 582 -> 584 for Voter Outreach 2.0 phase 3 (robocall) slice 0/1:
// RobocallFlow (flow state) and RobocallPurposeStep (onClick selection) are
// interactive drawer surfaces mirroring the social flow, so both are client
// components.
// 2026-08-20: 584 -> 585 for the robocall audience step (phase 3, slice 2):
// OutreachAudienceStep — the shared, reusable saved-list picker + in-flow
// builder — owns the popover open state and click handlers, so it's a client
// component. Its data hook useOutreachAudience.ts stays directive-free (no JSX,
// pulled into the client graph by its importers).
// 2026-08-20: 584 -> 590 for the phone-banking create flow (ENG-10919):
// PhoneBankingFlow (flow state) and its five step components (PurposeStep,
// WhoStep, ScriptStep, SheetCountStep, DownloadStep) are all interactive
// drawer-step surfaces mirroring SocialFlow's shape, so all six are client
// components.
// 2026-08-21: 590 -> 594 for ENG-10921, the phone banking in-app caller page.
// PhoneBankingCallerPage (progress/entries + delete + query wiring),
// PhoneBankingEntryPanel (sheet/drawer switcher), PhoneBankingOutcomeForm
// (the outcome cascade + save mutation), and PhoneBankingNotes (notes CRUD)
// all hold client state, mutations, or event handlers, so all four must be
// client components; the route's page.tsx stays a server component.
// 2026-08-21: merge reconciliation — main's 594 (phone banking) plus this
// branch's OutreachAudienceStep (+1) = 595.
// 2026-08-21: 595 -> 599 for the four door-knocking surface seams
// (DoorKnockingManageView, CreateListSurface, TurfDetailsDrawer, WalkSurface).
// This is the one entry here that costs the browser nothing: it is a pure
// decomposition of NativeDoorKnockingPage, already a client component behind
// next/dynamic, into four files it is the sole importer of — the same modules
// in the same graph, split so four agents can rebuild four surfaces without
// editing one orchestrator. Each holds state, a query or handlers (rail sheet
// state, the address-preview query, polygonStats over a react-query read, the
// walk's open-stop request), so none could render on the server even in
// isolation. Directive-free was the alternative, since a module imported only
// from a client module inherits the boundary — rejected because these are the
// files four agents are about to build interactive surfaces in, and a
// directive-free stateful component reads as an oversight to copy. The
// genuinely inert new module, savedListFilters.ts, does stay directive-free,
// same rule as statusPresentation.ts.
// 2026-08-21: 599 -> 600 for the robocall schedule step (phase 3): the
// RobocallScheduleStep drawer surface owns the name/date/time inputs and their
// selection handlers, so it's a client component. Its scheduleTimeZone.ts
// helper is directive-free (pure date/tz functions, no JSX).
// 2026-08-24: 600 -> 601 for app/dashboard/shared/ListCard.tsx — the saved-list
// card the door-knocking rail is rebuilt on, and which voter data and campaign
// manager reuse. It binds a click handler on its title, so a server-component
// caller would fail at render; the directive is what makes it safe to import
// from a surface that hasn't got a boundary yet. Its two door-knocking siblings
// stay directive-free and inherit the boundary from their importers, the
// savedListFilters.ts rule: turfLifecycle.ts is a hooks module with no JSX, and
// TurfLegend.tsx holds no state and binds only handlers it is handed.
// 2026-08-24: 601 -> 603 for the robocall compose step (phase 3):
// RobocallComposeStep owns the tone pills, AI-draft display, and record-bar
// interaction, and its useRobocallRecorder hook drives MediaRecorder state and
// object-URL lifecycle — both hold browser-only state, so both are client.
// 2026-08-24: 603 -> 604 for useRobocallAudioUpload — the hook that presigns
// and POSTs the recording to S3 holds upload/error/key state and calls
// clientRequest, so it can't run on the server.
// 2026-08-24: merge reconciliation — main's 604 minus this branch's WhoStep.tsx
// deletion (phone banking's inline audience builder, replaced by the shared
// v2/audience/ step) = 603.
// 2026-08-24: 603 -> 604 for door-knocking/native/DoorNotesCard.tsx.
// The door's Notes section owns a compose draft, an in-place editor, three
// mutations and a dictation session, so it cannot render on the server — the
// same shape and the same reason as DoNotKnockControl and NotAVoterControl
// above it, inside the client-only PersonSheet. Its state module,
// native/doorNotes.ts, stays directive-free and inherits the boundary from its
// importers: it is a hooks-and-pure-functions module with no JSX, the
// turfLifecycle.ts rule.
// 2026-08-25: 604 -> 605 for
// dashboard/contacts/crm/lists/DuplicateListDialog.tsx (ENG-10943). It owns
// the confirm-then-mutate flow (useDuplicateList's mutation + its pending
// state) for the duplicate-list AlertDialog — same shape as its siblings
// RenameListDialog/DeleteListDialog, both already client components.
// 2026-08-25: 605 -> 606 for campaign-manager/GetOnBallotCard.tsx — the
// ballot-access prompt card reads the campaign from context and persists its
// own skip in localStorage, so it can't render on the server.
// 2026-08-24: 600 -> 606 for Voter Outreach 2.0 phase 2 (rebased onto main):
// the SMS drawer flow (flow + five step components) — interactive wizard
// surfaces (mutations, flow state, Stripe payment mount) that can't be server
// components. Same +6 previously recorded against the pre-merge phase 1
// baseline (580 -> 586).
// 2026-08-24: 606 -> 605 — SmsAudienceStep deleted in favor of the shared
// OutreachAudienceStep (v2/audience/), which robocall already counts.
// 2026-08-26: merge reconciliation — main's 606 plus this branch's SMS
// flow surfaces (+6 client files) minus its SmsAudienceStep deletion (-1)
// = 611.
// 2026-08-26: 606 -> 607 for outreach/v2/robocall/RobocallReviewStep.tsx — the
// pre-send review step owns the saved-recording playback (audio play/pause
// state), so it can't render on the server; matches its sibling robocall steps.
// 2026-08-27: merge reconciliation — 611 (this branch's SMS surfaces) plus
// main's RobocallReviewStep (+1) = 612.
// 2026-08-28: 612 -> 613 for outreach/v2/robocall/RobocallPayStep.tsx — the
// robocall pay step mounts a Stripe SetupIntent Payment Element and owns the
// draft-create/authorize mutation state, so it can't render on the server;
// matches its sibling robocall steps.
// 2026-08-28: 613 -> 614 for sign-in-link/SignInLinkContent.tsx — the one-time
// sign-in link page redeems a Clerk ticket in the browser on click (Clerk
// hooks, click handler, session state), so it can't render on the server;
// matches the /serve/welcome and /win/welcome redemption pages.
// 2026-08-31: 615 -> 616 for outreach/v2/sms/SmsEditFlow.tsx — the
// edit-before-send sheet (flow state, image object URLs, save mutation);
// client-only like its sibling SmsFlow.
// 2026-09-01: 616 -> 609 (ENG-11007) — deleted the legacy outreach page and
// its client-only support components (OutreachPage, OutreachHeader,
// FreeTextsBanner, OutreachTable, OutreachCreateCards/Card, OutreachImpact,
// OutreachActions/*ActionOption, OutreachActionWrapper) now that the v2 hub
// is the unconditional outreach surface.
// 2026-09-02: 609 -> 594 for door knocking 3.0. Only a handful of that is door
// knocking's own — six client components deleted against one added — and the
// rest is slack that had accumulated in the baseline, measured and locked in
// here rather than left as headroom nobody meant to grant. Of the deletions:
// KnockTurfDialog goes because buying the route moved into list creation,
// so the dialog that used to buy it for an already-saved turf has nothing left
// to ask, and its mode/loop form is now createFlow/RouteStep.tsx — no
// directive, since it holds no state and inherits the boundary from
// CreateListFlow (the turfLifecycle.ts rule). TurfDetailsDrawer goes too: its
// whole job was deriving pre-route counts from the voter pack for a turf that
// had been drawn but not bought, a state that no longer exists, so the page
// renders TurfDetailsSheet directly. DoorKnockingManageView, TurfList and
// TurfLegend go with the saved-lists rail the design cut, and NameStep with
// the naming step that the single five-step flow no longer has. The addition
// is native/doorKnockingSurface.tsx, which owns the Win/Serve context and the
// turf query hook — a context provider cannot render on the server.
// Raised for app/team-invite/page.tsx (ENG-10828): reads Clerk's client-side
// useUser() publicMetadata for display and drives an accept button, matching
// every sibling post-auth screen in this family (post-auth-redirect,
// serve/welcome, win/welcome, sign-in-link) — all client components for the
// same reason.
// 2026-09-03: 595 -> 597 for the team accounts page (ENG-10816/10827).
// TeamPage.tsx and InviteMemberDialog.tsx both hold interactive state
// (mutations, dialog open/close, form fields) and can't be server components;
// the route itself (app/dashboard/team/page.tsx) stays a server component and
// renders no directive.
// 2026-09-04: 597 -> 598 for the volunteer shell's top bar (ENG-11052,
// VolunteerTopBar.tsx). It holds the profile-dropdown open/close state and
// reads useUser()/the org-picker context, same reason app/volunteer/layout.tsx
// stays a server component and this is its one client leaf.
// 2026-09-05: 598 -> 599 for the volunteer assignments page (ENG-11053,
// AssignmentsPage.tsx). It runs a React Query fetch, reads useOrganization(),
// and handles retry — the route itself (app/volunteer/page.tsx) stays a
// server component and renders no directive. AssignmentCard.tsx is a plain
// presentational child with no hooks of its own, so it carries none.
// 2026-09-05: 599 -> 600 for the volunteer door-knocking walk (ENG-11055,
// VolunteerWalkPage.tsx). It runs several React Query fetches, a live-location
// watch and the walk session/completion mutations — the route itself
// (app/volunteer/door-knocking/[turfId]/page.tsx) stays a server component,
// validating the id param and rendering no directive of its own.
// 2026-09-05: 600 -> 601 for the outreach drawer's Assignees section
// (ENG-11056, OutreachAssigneesSection.tsx). It holds picker/dialog open
// state and drives assign/remove/invite mutations against a query cache, so
// it can't be a server component — same reasoning as TeamPage.tsx above.
// ENG-11059: OutreachAssignModal.tsx is a new client component — it owns
// interactive dialog state (search/role-filter, assign/unassign clicks) that
// can't run on the server.
// 2026-09-05: 602 -> 603 for the team page's two-step invite drawer
// (ENG-11058, InviteMemberDrawer.tsx). It owns the step/form/role state and
// drives the invite mutation, same reasoning as InviteMemberDialog.tsx —
// which it replaces on the team page (the outreach entry point keeps using
// the dialog unchanged, so both files still exist).
// 2026-09-05: 603 -> 605 for two Radix-based dialog components that
// landed with the door-knocking design pass:
//   - DoorKnockingDailyLimitDialog: AlertDialog wrapping the quota-spent
//     refusal, mounted by both NativeDoorKnockingPage and the outreach
//     tile (server-side redirect isn't an option — the click that
//     surfaces it also fires an intent event and starts the pack warm).
//     Deleted 2026-09-25 with the allowance it refused on.
//   - RecommendedListNameDrawer: vaul Drawer for naming a saved list on
//     recommendation accept, used by OutreachAudienceStep. Vaul is
//     client-only.
// 2026-09-08: 589 -> 579. The rebuilt CRM contacts experience became the
// only one, which deleted the whole pre-CRM contacts page and the flag
// plumbing that chose between the two. Ten client components went with it:
// the page shell and its search box, stats section, member table and its
// server-data-table wrapper, download button, filters sheet and segment
// section, plus the client-side gate component and the flag hook it read.
// Nothing was converted to a server component here — the win is entirely
// deletion, which is why it is this large in one step.
// 2026-09-10: 565 -> 566 for TalkingPointsStep, the door-knocking wizard's
// talking-points step. It cannot render on the server: it drafts from an LLM
// endpoint on arrival, streams while that call is in flight, and keeps five
// editable fields whose edits have to be distinguishable from generated text
// so a re-draft never discards what the candidate typed. All of that is
// client state on a step that only exists inside an already-client wizard.
// 2026-09-11: 566 -> 567 for SignUpPhoneForm, the Google signup's phone
// step. OAuth can't carry a phone number, so this step collects one after
// the handshake — it reads the Clerk session through `useUser`, holds the
// field's state, and redirects on success, none of which a server component
// can do. Its page shell stays a server component.
// 2026-09-18: 567 -> 568 for useMembershipState, the shared membership hook.
// It reads React Query and the campaign/elected-office/TCR contexts, so it
// can only run client-side; every surface consuming it is already a client
// component.
// 2026-09-18: 568 -> 570 for the shared Pro wizard context
// (proUpgradeWizardContext) and ProUpgradeFlow, the state-driven twin of the
// route-based wizard. One holds a React context, the other holds the step
// state and provides it, so neither can be a server component.
// 2026-09-18: 570 -> 571 for EinHowToCollapsible, which holds the open/closed
// state of the purchase-only how-to-get-an-EIN disclosure.
// 2026-09-18: 571 -> 574 for the campaign verification flow:
// ElectionFilingForm (the extracted filing form — already client code, just
// moved out of ElectionFiling), CampaignVerificationFlow (holds the step
// state) and VerificationIntro (fires its viewed event on mount).
// 2026-09-18: 574 -> 575 for PinDialog, the membership banner's PIN entry.
// It holds the typed-PIN state and reads useCvPinGate/useSubmitCvPin, both
// client-only hooks.
// 2026-09-18: 575 -> 576 for ProPitchDialog, the Pro pitch the membership
// surfaces open. It is a Radix dialog that fires its viewed event on open and
// routes into the wizard, so it cannot render on the server.
// 2026-09-18: 576 -> 578 for the membership banner and chip. Both read the
// membership hook and the flag, own dialog open state, and route on click.
// 2026-09-18: 578 -> 580 for InterstitialStep (reads the wizard context and
// routes on click) and CampaignVerificationSteps (the state machine
// extracted from CampaignVerificationFlow so it can be mounted elsewhere;
// CampaignVerificationFlow keeps its own 'use client' as the page wrapper).
// 2026-09-18: 580 -> 584 for the outreach gate: useOutreachGate (reads the
// flag and membership hooks), GateBanner and GateExplainerModal (both own
// click/dialog interaction), and OutreachGate (mounts the interactive
// upgrade/verification/PIN screens). None can be a server component.
// 2026-09-19: 584 -> 585 for useDraftGate, the saved-draft/gate state the
// texting and robocall flows both run on. It owns React state and effects,
// so it can only run in the browser.
// 2026-09-21: 585 -> 586 for ProPitchPanel, the Pro pitch the gate explainer
// and the wizard's interstitial now share. Its verification card is a
// collapsible the candidate opens and closes, so it holds React state.
// 2026-09-18: 567 -> 569 for the Serve list-boundary surfaces. BoundaryStep
// owns the wizard's drawn ring and reads the polygon-preview count, and
// ListBoundaryOverlay owns the in-progress ring for the full-bleed drawing
// surface a saved list's map opens into — both hold state and neither can
// render on the server. Their sibling BoundaryDrawPanel stays directive-free
// and inherits the boundary from its importers, the same rule ListMapSection
// beside it already follows: it holds no state and only binds handlers it is
// handed.
// 2026-09-18: 567 -> 568 for FollowUpRow, the Serve contact card's follow-up
// toggle. It owns a React Query mutation with an optimistic write, rollback
// and a snackbar on failure, and reads the org from context — all client
// state, and all of it inside an already-client overlay.
// 2026-09-18: 568 -> 569 for FollowUpOutstandingSection, the closed-campaign
// follow-up results block. It fetches its own outstanding count, saves the
// audience as a list on click, and reports failure through the snackbar —
// all client state, inside an already-client drawer.
// 568 + 2 (the boundary surfaces above) + 1 (FollowUpOutstandingSection):
// both sides of this merge raised the ratchet from the same base, so the
// count is the sum of the two, not either one of them.
// 2026-09-21: 571 -> 572 for outreach/v2/sms/ServeSmsScheduleStep.tsx, the
// Serve SMS schedule step. It is an interactive date picker and cannot render
// on the server for three independent reasons: it freezes `now` in useState
// so a re-render cannot shift the 2-business-day floor under a date already
// chosen, it reads the VIEWER's timezone through
// Intl.DateTimeFormat().resolvedOptions() — the server's would be the wrong
// answer for a step whose whole promise is "11am local" — and it renders
// DateInputCalendar, itself client-only. Its Win sibling SmsScheduleStep.tsx
// carries the directive for the same reasons. Inheriting the boundary from
// SmsFlow.tsx (its only importer, already a client component) would have been
// count-neutral, and is the rule RouteStep.tsx and TurfLegend.tsx follow — but
// that rule is for modules holding no state, and the door-knocking entry above
// already rejected directive-free for stateful ones, since they read as an
// oversight to copy. The other four files added with it — serveSmsPurposes.ts
// and three test files — are directive-free and stay that way.
// 2026-09-21: 572 -> 574 for the Serve SMS results surface (slice 3).
// SmsRepliesSection.tsx (then ServeSmsRepliesSection.tsx) holds the per-reply expanded/collapsed state and
// the "Show all {n} responses" page size, and useOutreachResults.ts is a
// React Query hook module (useQuery over the results and replies reads) — a
// server component can do neither. The Statistics card itself added nothing:
// it already existed inside OutreachDetailsDrawer.tsx, which is already a
// client component, and this change only swapped which endpoint it reads.
// 2026-09-21: 566 -> 564. SurveyAnimation and QuestionAnimation deleted with
// the two door-knocking empty states that rendered them.
// 2026-09-22: 567 on merging main into serve-sms. Neither side's number
// survives: this branch counted up from a base main has since moved off, and
// main's 564 predates the three Serve SMS client components above. Measured
// rather than derived — the script was run against the merged tree.
// 2026-09-21: main's removals took this to 564 (SurveyAnimation and
// QuestionAnimation, deleted with the two door-knocking empty states that
// rendered them) while this branch sat at 567. The merge is main's number
// plus this branch's own net addition, not either side. The turf-panel work
// is net-neutral: it added TurfPanel, TurfCard, removeTurfDialog,
// draftCounts, useDrawExpand and useTeamOptions while deleting DrawToolbar,
// DrawFullScreen and TurfDraftCard, and none of the new files carry the
// directive.
// 2026-09-22: 568 on the second merge of main into serve-sms, then 567 on
// the third. Measured against the merged tree each time, not derived — both
// sides keep moving the ratchet from bases the other no longer shares, so
// neither number is reachable by arithmetic. Tightened rather than left
// slack: a ratchet a point above the real count silently permits one.
// 2026-09-24: 578 on merging main into feat/pro-upgrade-v2. Measured against
// the merged tree, not derived: this branch counted up to 586 from a base
// main has since moved off (main sits at 567 after its own removals), and
// neither number is reachable by arithmetic from the other.
// 2026-09-24: 586 on merging feat/pro-upgrade-v2 (itself just merged with main)
// into feat/pro-upgrade-drafts. Measured against the merged tree: this branch
// counted up to 586 from a base main has since moved off, and main sits at
// 567 after its own removals, so neither number is reachable by arithmetic.
// 2026-09-25: 586 -> 585. The daily door-knocking campaign allowance was
// removed, and DoorKnockingDailyLimitDialog went with it — the only thing it
// ever rendered was that refusal.
// 2026-09-28: 585 -> 593 for the Serve Priorities chat. The priority detail
// view is a live agent conversation, so its orchestrator, status rail, inline
// turn blocks and status marker all hold streaming state (SSE segments, a
// status that moves mid-turn, an open step) and cannot render on the server.
// The list hub owns lane filtering and optimistic insert/remove; the add form
// is controlled. The three `*-api.ts` files are not components — the directive
// marks them browser-only because they call `clientRequest`, which reads the
// org-slug cookie, and that is what stops a server component importing them by
// accident (same pattern as `ordinances/data/ordinances-api.ts`). The chat
// cards under `[priorityId]/cards/` deliberately carry NO directive: they
// inherit the boundary from the chat that mounts them.
// 2026-09-29: 592 -> 591. The Priorities chat's own turnBlocks.tsx, a copy of
// the shared splicer, was deleted when every chat moved onto the shared widget
// registry. Locked in per the policy above.
// 2026-10-14: 591 -> 593 for the SMS compliance cutoff. SmsCutoffNotice fires
// its viewed event from an effect and tracks the channel a candidate picks,
// and useSmsCompliance reads the campaign through the client campaign
// context, so neither can render on the server. SmsCutoffNoticeDialog and
// SmsCutoffPage carry no directive.
// 2026-10-14: 593 -> 594 for the Serve poll create flow. PollFlow owns the
// step, draft, audience and checkout state of a multi-step flow; its topic and
// question steps carry no directive and inherit the boundary from it.
// 2026-10-15: 594 -> 595 for the Serve poll results page. PollResultsPage is
// the client boundary for the live results read (a 15s refetch while a poll
// runs), the favorite and read marks, and the Gather more feedback flow; the
// theme list, theme detail, comment list and CRM panel carry no directive and
// inherit it, and the server page above it only validates the route.
// 2026-10-28: 595 -> 596 for PaymentHoldCard (email B3, #3316). It mounts
// Stripe Elements and confirms a SetupIntent in the browser, with React state
// for the decline and retry states, so it cannot render on the server.
// 2026-10-28: 596 -> 599 for the email public pages and status page (email
// D3). The unsubscribe and forward-confirm pages are opened from email by
// people with no session and act on a button press, and the status page reads
// the router, so all three are client components under server page files.
// 2026-10-29: 599 -> 601 for Import contacts' Upload history and upload detail
// pages (UploadHistory, UploadDetail). Both poll an upload while it matches
// and hold review answers in state, so each is the client boundary under its
// server page; everything they render inherits it.
// 2026-11-13: 601 -> 602 for SmsTestSendForm (Win test text). It holds the
// phone numbers and per-number results in state and posts the test, so it
// is a client component under the server-free outreach drawer and flow.
// 2026-11-14: 602 -> 603 for SmsCropStep (Win SMS image crop). The crop box,
// the image element and the async canvas render all live in browser state
// and refs, so it cannot be a server component.
// 2026-11-19: 603 -> 600 removing the outreach-pro-gating-v2 flag. The legacy
// door-knocking page gate, the value prop step and the candidate profile step
// were client components that only rendered with the flag off.
// 2026-11-19: 600 -> 601 for the plans comparison page (PlansPage). It reads
// the campaign plan and the pricing flag from client hooks, so it is the client
// boundary under its server page.
// 2026-11-19: 601 -> 602 for AppServiceWorker. It now registers the service
// worker itself (an effect, so a browser refusal is reported as a log line
// rather than surfacing as an unhandled rejection, ENG-11671); the effect is
// why it cannot stay a server component. Everything it imports — Serwist's
// provider and Faro — is already in the client graph, so nothing new ships.
// 2026-12-08: 602 -> 603 for IssueCard. Each community issue row now carries
// a Dismiss button with its own pending and error state, and the rows also
// render under the server pages /all and /trending, so the row itself is the
// client boundary. It was already in the client graph under IssueFeedList.
// 2026-12-10: 603 -> 607. 604 is TextOptOutListPage, the texting opt-out list
// page's boundary under its server page: it reads the elected office and the
// router to send an official away and to go back. The list it renders is
// shared with the text flow and carries no directive of its own. The other
// three are the resident sign-up's Clerk components and hooks in a custom flow
// (`JoinForm`'s useSignUp, `JoinDonePage`'s useUser, `SignOutLink`'s
// useClerk), which only exist in a client boundary, and the sign-up form has
// to own its own form state.
// 2026-12-12: 607 -> 609 for the resident's "Is this you?" step and the
// stepper that owns it. ResidentMatchStep makes the match request when it
// mounts and holds the candidate the resident answers, so it has to fetch and
// hold the answer in the browser; a server render would run the warehouse read
// before the page paints and then have nowhere to put the answer. ResidentSetup
// was a server component with one step and is the client boundary now that it
// holds which step is showing: the match is a step on the same page, not a
// route, because `/resident/setup/<officeSlug>` already owns the consent gate
// and the step model (`SETUP_STEPS`).
const BASELINE = 609

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const IGNORED_DIRS = new Set(['node_modules', '.next', 'dist'])
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.git')) continue
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      yield* walk(fullPath)
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      yield fullPath
    }
  }
}

// Count a file when its first non-empty line is the `'use client'` directive.
function startsWithUseClient(contents) {
  for (const rawLine of contents.split('\n')) {
    const line = rawLine.trim()
    if (line === '') continue
    return /^['"]use client['"];?$/.test(line)
  }
  return false
}

const clientFiles = []
for await (const file of walk(PACKAGE_ROOT)) {
  const contents = await readFile(file, 'utf8')
  if (startsWithUseClient(contents)) {
    clientFiles.push(relative(PACKAGE_ROOT, file))
  }
}

const count = clientFiles.length
console.log(`'use client' files: ${count} (baseline ${BASELINE})`)

if (count > BASELINE) {
  console.error(
    `\nERROR: 'use client' count ${count} exceeds baseline ${BASELINE}.`,
  )
  console.error(
    'Prefer keeping new components as server components. If a new client ' +
      'component is truly necessary, raise BASELINE in ' +
      'scripts/check-use-client-count.mjs in this PR and note why.',
  )
  process.exit(1)
}

if (count < BASELINE) {
  console.log(
    `Nice — ${BASELINE - count} below baseline. Consider lowering BASELINE to ` +
      `${count} in scripts/check-use-client-count.mjs to lock in the win.`,
  )
}
