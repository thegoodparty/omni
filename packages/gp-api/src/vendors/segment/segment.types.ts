/**
 * ⚠️  HUBSPOT INTEGRATION WARNING - USE CAUTION WHEN EDITING EVENT NAMES ⚠️
 *
 * Many of these event names are used by HubSpot workflows to track user status
 * and trigger email sequences. Changing event names will break the integration.
 *
 * Critical events for 10DLC Compliance flow:
 *   - 'Voter Outreach - 10DLC Compliance Completed' → Sets status to "Compliant"
 *
 * If you need to change an event name:
 * 1. Update the corresponding HubSpot workflow trigger to match
 * 2. Test the full flow: App → Segment → HubSpot → Workflow triggers
 * 3. Verify the affected HubSpot fields update correctly
 *
 */
export const EVENTS = {
  Account: {
    ProSubscriptionConfirmed: 'Account - Pro Subscription Confirmed',
    ProSubscriptionPastDue: 'Account - Pro Subscription Past Due',
    ProSubscriptionEnded: 'Account - Pro Subscription Ended',
    ProUpgradeComplete: 'pro_upgrade_complete',
    // A one-time plan ended, was extended, or was refunded. Fired by the
    // expiry sweep (change 'ended') and the admin plan endpoints ('extended',
    // 'refunded'). `creditExpiredCents` is present when credit was zeroed.
    PaidPlanUpdated: 'Account - Paid Plan Updated',
    UserDeleted: 'Account - User Deleted',
  },
  Onboarding: {
    // Top of the magic-link funnel. Emitted when sales generates an onboarding
    // magic link for a lead, keyed to the provisioned user id + email. A single
    // funnel event for both flows — the `type` property ('serve' | 'win')
    // distinguishes the elected-official (serve) link from the candidate (win)
    // link. The downstream record (EO or campaign) may not exist yet at send
    // time. Paired client-side with 'Onboarding - Magic Link Clicked'
    // (gp-webapp). Renamed from 'Serve Onboarding -'/'Win Onboarding - Magic
    // Link Sent'.
    MagicLinkSent: 'Onboarding - Magic Link Sent',
  },
  //  ⚠️  DO NOT MODIFY - Used by HubSpot workflows for 10DLC compliance tracking
  // Used in: https://app.hubspot.com/workflows/21589597/platform/flow/1739287110/edit
  CandidateWebsite: {
    Published: 'Candidate Website - Published',
    PurchasedDomain: 'Candidate Website - Purchased domain',
  },
  Outreach: {
    //  ⚠️  DO NOT MODIFY - Used by HubSpot workflows for 10DLC compliance tracking
    ComplianceCompleted: 'Voter Outreach - 10DLC Compliance Completed',
    //  ⚠️  DO NOT MODIFY - Used by HubSpot workflows for 10DLC compliance tracking
    ComplianceFormSubmitted: 'Voter Outreach - 10DLC Compliance Form Submitted',
    //  ⚠️  DO NOT MODIFY - Used by HubSpot workflows for 10DLC compliance tracking
    CompliancePinSubmitted: 'Voter Outreach - 10DLC Compliance PIN Submitted',
    //  ⚠️  DO NOT MODIFY - Used by HubSpot to stamp PIN delivery channel +
    //  destination on the company and trigger the "check your texts/email"
    //  nudge. Fired once by the PIN-delivery detection sweep.
    CompliancePinSent: 'Voter Outreach - 10DLC Compliance PIN Sent',
    // Fired when GoodParty staff trigger a CV PIN resend from the admin
    // console (ENG-10689) so HubSpot can show resend activity on the
    // contact/company. Requires a matching HubSpot custom-event definition
    // (exact event string + property internal names) to be visible there.
    CompliancePinResent: 'Voter Outreach - 10DLC Compliance PIN Resent',
    // Server-side twin of gp-webapp's 'Pro Upgrade - Candidate Profile
    // Submitted' (10DLC events must fire from gp-api for delivery
    // reliability). Fired when a website content save transitions the
    // compliance candidate profile from incomplete to complete.
    ComplianceCandidateProfileSubmitted:
      'Voter Outreach - 10DLC Compliance Candidate Profile Submitted',
    // Fired once when Campaign Verify rejects the candidate's identity
    // verification — either synchronously at submit (bad filing data,
    // rejection_source 'cv_submit', carries rejection_reason) or when the
    // PIN-delivery sweep finds the CV flipped to REJECTED after submission
    // (rejection_source 'cv_status_check'). Drives Campaign Success
    // fix-your-filing outreach from HubSpot.
    ComplianceRejected: 'Voter Outreach - 10DLC Compliance Rejected',
    // Fired when gp-api refuses to start texting compliance because the
    // campaign is past the SMS compliance cutoff (19 days before the general
    // election). `path` is agentic | legacy | kickoff (the Pro payment) |
    // submit_to_peerly.
    ComplianceSubmissionBlocked: '10DLC - Compliance Submission Blocked',
    FreeTextsOfferRedeemed: 'Voter Outreach - Free Texts Offer Redeemed',
    CampaignVerifyTokenStatusUpdate: 'Campaign Verify Token Status Update',
    // Carries peerlyIdentityId so Segment can stamp it onto the campaign's
    // HubSpot company record. Peerly's 10DLC Slack notifications reference
    // only this id, so it's the shared key Campaign Success matches on.
    PeerlyIdentityIdCreated: 'Peerly Identity ID Created',
    // The candidate's Peerly agent login was made, the first time they sent
    // a text. Its password is random and known to no one, so HubSpot uses
    // this to email the candidate to reset it and where to log in.
    // `peerly_agent_id` matches the company property CAS reads.
    PeerlyAgentCreated: 'Voter Outreach - Peerly Agent Created',
    // Fired when GoodParty staff approve a queued outreach campaign from the
    // admin console. Carries `channel` so SMS and robocall approvals share one
    // event.
    CampaignApproved: 'Voter Outreach - Campaign Approved',
    // The candidate committed a campaign to send. One event across channels,
    // keyed by `channel` (sms | robocall | social) — the same shape as
    // CampaignApproved above, and the reason this is not three events.
    //
    // Emitted from the point on each channel where the commit is already
    // once per committed payment, so a webhook or pay-step replay cannot
    // double-count: the pending_payment -> pending claim in
    // `finalizeOutreachPurchase` (sms), the placement/covered-run CAS in
    // `authorizeHold` and `scheduleCoveredRun` (robocall — NOT the spine
    // transition, which the deferred card-save path performs before any hold
    // exists), and the save transaction in `saveSocialOutreach` (social,
    // which takes no payment).
    //
    // Not exactly-once per OUTREACH, and consumers must not assume it is. A
    // robocall whose hold lapses before dial is reset to hold_failed and can
    // be re-authorized with a new card, committing — and emitting — a second
    // time under the same messageId, days apart and so outside Segment's
    // ~24h dedup window. One send commitment, retried. `outreachId` is on
    // every emit so downstream counts distinct outreach rather than rows.
    //
    // Distinct from 'Robocall - Scheduled', which fires earlier, at
    // draft-create on an UNPAID row — a robocall draft that is never paid for
    // fires that one and not this one. Win only: the `Voter Outreach -` prefix
    // classifies to the win_voter_outreach family downstream, so the Serve
    // social route deliberately does not emit it.
    CampaignScheduled: 'Voter Outreach - Campaign Scheduled',
    // An automated SMS review finished. `stage` is 'compose' (stateless,
    // advisory) or 'submitted' (the review job, which adds `shadow`);
    // `reason` is the rule id of the first non-passing finding.
    CampaignReviewCompleted: 'Voter Outreach - Campaign Review Completed',
  },
  Polls: {
    // Fires when the official reaches review, which writes an unpaid row, and
    // again on each re-entry after Back. It counts drafts, not sends: the
    // send is Poll Submitted For Review here and `Outreach - Campaign
    // Completed` with `outreachType: 'poll'` in the webapp.
    PollCreated: 'Polls - Poll Created',
    PollSubmitted: 'Polls - Poll Submitted For Review',
    GatherMoreStarted: 'Polls - Gather More Started',
    ResultsSynthesisCompleted: 'Poll - Results Synthesis Complete',
  },
  // Meeting Briefings (Serve). Fires when the daily cron skips an
  // otherwise-eligible office because its user has been inactive beyond the
  // activity-gate threshold — feeds a HubSpot re-engagement email. The
  // on-demand landing check skips this gate (see meetingBriefings.service).
  BriefingAssistant: {
    DispatchSkipped: 'Briefing Assistant - Dispatch Skipped',
    // Terminal outcome of a briefing run, one or the other, never both.
    AgendaCreated: 'Briefing Assistant - Agenda Created',
    AgendaNotCreated: 'Briefing Assistant - Agenda Not Created',
  },
  Campaigns: {
    FollowOnCreated: 'Campaign - Follow-On Created',
    FollowOnBlocked: 'Campaign - Follow-On Blocked',
  },
  CampaignPlan: {
    //  ⚠️  DO NOT MODIFY - Used by HubSpot workflows for weekly task digest emails
    WeeklyTasksDigest: 'Campaign Plan - Weekly Tasks Digest',
    // The candidate picked a new date for a plan task. Carries the task id
    // and both dates so HubSpot nudges can follow the new date.
    TaskRescheduled: 'Campaign Plan - Task Rescheduled',
    // A text or robocall plan send is coming up (or just passed) and nothing
    // has been scheduled for it. One per send per stage (`threeDaysBefore`,
    // `dayOf`, `dayAfter`), at most one per campaign a day; HubSpot sends
    // the nudge email off it. Replaces the ClickUp reminder automation.
    SendReminderTriggered: 'Campaign Plan - Send Reminder Triggered',
  },
  // Server-side generation for the V2 onboarding campaign plan. The strategic
  // landscape (CAP/PMF engine) fans out into two independent agent jobs, so it
  // gets four events. The webapp's view of these is tracked separately under
  // `Dashboard - Campaign Plan:` in gp-webapp.
  CampaignPlanV2: {
    MediaGenerationStarted: 'Campaign Plan V2 - Media Generation Started',
    MediaGenerationCompleted: 'Campaign Plan V2 - Media Generation Completed',
    OppositionResearchGenerationStarted:
      'Campaign Plan V2 - Opposition Research Generation Started',
    OppositionResearchGenerationCompleted:
      'Campaign Plan V2 - Opposition Research Generation Completed',
    OpportunitiesChallengesGenerationStarted:
      'Campaign Plan V2 - Opportunities & Challenges Generation Started',
    OpportunitiesChallengesGenerationCompleted:
      'Campaign Plan V2 - Opportunities & Challenges Generation Completed',
    StrategyRaceChanged: 'Campaign Plan V2 - Strategy Race Changed',
  },
  // Know Your Opponent (Win). SelfResearchCompleted is server-truth: it fires
  // when the self-research agent job lands its findings and the pass reaches
  // completed (the browser only sees the job start). ContrastUsed fires when a
  // candidate routes an approved contrast into their Campaign Story or a draft
  // texting Outreach — a DRAFT only, marking intent to use a contrast, not a
  // send. ContrastEdited fires when the candidate edits a cleared or approved
  // contrast's text before routing it.
  RaceOpponent: {
    SelfResearchCompleted: 'Win - Self Research Completed',
    ContrastUsed: 'Win - Contrast Used',
    ContrastEdited: 'Win - Contrast Edited',
  },
  // Community issues (Serve). The agent jobs generate the feed server-side; the
  // browser only sees a job *start*. These fire on job completion and carry the
  // issue headline + summary so a downstream email (HubSpot) can render them.
  CommunityIssues: {
    InitialIssuesGenerated: 'Community Issues - Initial Issues Generated',
    // Fire on every refresh after the first generation — a snapshot of the
    // list's current state, not a diff against what changed.
    TopIssuesRefreshed: 'Community Issues - Top Issues Refreshed',
    TrendingIssuesRefreshed: 'Community Issues - Trending Issues Refreshed',
    // Fires when the daily cron skips an otherwise-eligible org because its
    // user has been inactive beyond the activity-gate threshold — feeds a
    // HubSpot re-engagement email. The on-demand landing check skips this
    // gate (see communityIssueDispatch.service).
    TopIssuesDispatchSkipped: 'Community Issues - Top Issues Dispatch Skipped',
    TrendingIssuesDispatchSkipped:
      'Community Issues - Trending Issues Dispatch Skipped',
  },
  // Ordinance quality loop (Serve). Fires from the queue handler when a
  // background quality-improvement loop reaches any terminal status — the
  // browser only observes polling; completion is server truth.
  Ordinances: {
    QualityLoopCompleted: 'Ordinances - Quality Loop Completed',
  },
  // Team accounts (ENG-10816). Membership rows are only ever created by the
  // invite/accept endpoints, so these are the only place these events fire.
  Team: {
    MemberInvited: 'Team - Member Invited',
    InviteAccepted: 'Team - Invite Accepted',
    RoleChanged: 'Team - Role Changed',
    MemberRemoved: 'Team - Member Removed',
    // Outreach assignment (ENG-11048). Fires from the two mutating
    // OutreachAssignment endpoints only.
    OutreachAssigned: 'Team - Outreach Assigned',
    OutreachAssignmentRemoved: 'Team - Outreach Assignment Removed',
  },
  // Robocall payment milestones (Win, VO 2.0). Server-truth outcomes of the
  // pay-time authorization hold the browser cannot observe. Each is emitted
  // only from the winning DB transition with a deterministic Segment messageId
  // (`<outreachId>:hold_placed` / `<outreachId>:hold_failed`) so a replay
  // dedups to a single milestone email. Reminder (daily "fix your card" while
  // the send is still ahead, messageId `<outreachId>:reminder:<yyyy-mm-dd>` so
  // it dedups to one per day) and Canceled (the send deadline passed with the
  // card never fixed, so the run is cancelled unsent, messageId
  // `<outreachId>:canceled`) cover the failed-hold follow-up path.
  Robocall: {
    // The candidate scheduled a robocall (the pending_payment draft was created),
    // emitted once from the fresh-create path with messageId
    // `<outreachId>:scheduled` so a replay dedups to one email.
    Scheduled: 'Robocall - Scheduled',
    HoldPlaced: 'Robocall - Hold Placed',
    HoldFailed: 'Robocall - Hold Failed',
    Reminder: 'Robocall - Reminder',
    Canceled: 'Robocall - Canceled',
    // The send chain could not deliver the robocall (a permanent CallHub
    // failure): the hold was voided and no charge was made. Emitted once from
    // the winning send_failed transition, messageId `<outreachId>:send_failed`.
    SendFailed: 'Robocall - Send Failed',
    // The capture receipt: emitted once from the winning capturing → captured
    // transition after the actual completed-call count is charged off the hold,
    // messageId `<outreachId>:receipt` so a replay dedups to one email.
    Receipt: 'Robocall - Receipt',
  },
  // Shared outreach payment holds (src/paymentHolds/AGENTS.md); email is the
  // first channel. HubSpot workflows key on these exact strings to send the
  // card-declined, reminder, unpaid-cancel and receipt emails, so renaming
  // one breaks an email. Each carries `channel` and `mode` (win or serve) and
  // a deterministic messageId, as the Robocall group does:
  // `<outreachId>:hold_failed`, `<outreachId>:reminder:<yyyy-mm-dd>`,
  // `<outreachId>:canceled`, `<outreachId>:receipt`.
  OutreachPayment: {
    HoldFailed: 'Outreach Payment - Hold Failed',
    Reminder: 'Outreach Payment - Reminder',
    Canceled: 'Outreach Payment - Canceled',
    Receipt: 'Outreach Payment - Receipt',
  },
  // Email outreach (src/emailOutreach/AGENTS.md). Each carries `mode` (win
  // or serve).
  Email: {
    DraftCompleted: 'Email - Draft Completed',
    // Fires when a send is confirmed (held or scheduled), per the brief.
    SendCompleted: 'Email - Send Completed',
  },
  // Native door knocking (Win). One rollup event carrying the org's running
  // canvassing totals, not one event per knock: HubSpot workflows can copy a
  // value onto a property but cannot sum across events, so the running total
  // has to arrive already summed. Same shape as CampaignPlan.WeeklyTasksDigest
  // above. Fired on turf create, turf complete, and a daily sweep — see
  // `doorKnockingStats.service.ts` for the nine metric definitions and
  // HUBSPOT_INTEGRATION.md for the property list CS keys the workflow on.
  //
  //  ⚠️  DO NOT MODIFY - A HubSpot workflow triggers on this exact string to
  //  copy the nine canvassing totals onto the contact and its company
  DoorKnocking: {
    CanvassingTotalsUpdated: 'Door Knocking - Canvassing Totals Updated',
  },
  // Issue capture (Win and Serve). Fires from the synthesis ingest when a run
  // completes, whichever engine produced it: completion is server truth, the
  // report page only polls for it. Counts and ids only, never what anyone
  // said.
  IssueCapture: {
    SynthesisCompleted: 'Issue Capture - Synthesis Completed',
    // A memo confirmed with nobody at the confirm step: an offline memo once
    // its transcript is in, or a live one the 2-hour sweep found abandoned.
    // The webapp's Confirmed and Skipped never see these.
    MemoAutoConfirmed: 'Issue Capture - Memo Auto Confirmed',
    // An offline memo no transcription job could read, once retries are
    // spent. It stays unconfirmed and never reaches a summary.
    MemoTranscriptionFailed: 'Issue Capture - Memo Transcription Failed',
  },
  // A visitor on a public /people page asking an unclaimed person to complete
  // their profile. Distinct from gp-marketing's browser-side 'Person Profile
  // Notify Submitted', which counts the same submission for product analytics:
  // this is the CRM signal, and it is server-side precisely so it can carry the
  // subject's email address without publishing it to the page.
  PersonProfiles: {
    //  ⚠️  DO NOT MODIFY - Resolves the HubSpot contact that the
    //  "complete your profile" nudge email is sent to
    CompletionRequested: 'Person Profile - Completion Requested',
  },
  ChiefOfStaff: {
    AttachedDocumentQueried: 'Chief Of Staff - Attached Document Queried',
  },
  // Serve Priorities. A priority is created and archived from the Priorities
  // page, Community Issues and the Chief of Staff, and its steps and checks
  // are moved by the agent's tool calls and by real sends, so the browser
  // never sees the whole picture. Attributed to the office's user.
  Priorities: {
    PriorityCreated: 'Priorities - Priority Created',
    PriorityArchived: 'Priorities - Priority Archived',
    StepStateChanged: 'Priorities - Step State Changed',
    CheckStateChanged: 'Priorities - Check State Changed',
    PlanCompleted: 'Priorities - Plan Completed',
    // A report back text claimed after checkout and handed off to send:
    // { answeredCount, themesShared, channel }.
    ReportBackSent: 'Priorities - Report Back Sent',
  },
  // A Serve text send's last results file is in (staff marked the upload
  // final). HubSpot sends the official the "your answers are in" email and
  // text off it: { outreachId, priorityId, path, replyCount, peopleCount }.
  ServeOutreach: {
    ResultsReady: 'Serve Outreach - Results Ready',
  },
  // Serve's civic panel, in the Contacts area. People join and leave by
  // replying, at a door or on a call, so all of it is server truth.
  // Attributed to the office's user; counts, ids and enums only, never who
  // joined.
  Contacts: {
    CivicPanelMembershipChanged: 'Contacts - Civic Panel Membership Changed',
    // The civic panel GoodParty builds (the managed panel): the approval, its
    // status moves, each wave out and closed, the goal reached, and each step
    // the panel page shows (Milestone Reached, once per panel per step).
    CivicPanelInviteApproved: 'Contacts - Civic Panel Invite Approved',
    CivicPanelStatusChanged: 'Contacts - Civic Panel Status Changed',
    CivicPanelWaveSent: 'Contacts - Civic Panel Wave Sent',
    CivicPanelWaveClosed: 'Contacts - Civic Panel Wave Closed',
    // An api-handled send the Scale to Win sweep stopped for a person:
    // { wave, handoff: 'api', step, errorCode }.
    CivicPanelWaveErrored: 'Contacts - Civic Panel Wave Errored',
    CivicPanelReady: 'Contacts - Civic Panel Ready',
    CivicPanelMilestoneReached: 'Contacts - Civic Panel Milestone Reached',
    // Import contacts (src/contactUploads). Completed fires when the match
    // job finishes and Failed when an upload goes failed; Resolved and
    // Changed when a user picks in review or repoints a row (Change match);
    // Undone when a user undoes an import. Counts and enums only, never who.
    ImportCompleted: 'Contacts - Import Completed',
    ImportFailed: 'Contacts - Import Failed',
    AmbiguousRowResolved: 'Contacts - Ambiguous Row Resolved',
    MatchChanged: 'Contacts - Match Changed',
    ImportUndone: 'Contacts - Import Undone',
  },
}

export type UserContext = {
  email?: string
  hubspotId?: string
}

// TODO: Define event properties w/ a generic type. No reason this has to be a
//  Record<string, unknown>
//  https://goodparty.atlassian.net/browse/WEB-4530
export type SegmentTrackEventProperties = Record<string, unknown>

// TODO: same here, we should define the traits for the identity profile. No need
//  for a generic type here and should need Record<string, unknown>
//  https://goodparty.atlassian.net/browse/WEB-4530
export type SegmentIdentityTraits = Record<string, unknown>

// Campaign-scoped facts carried on a Segment group() keyed on the org slug.
// These are per-campaign, not person-level, so they must never be written to
// the user identify (that overwrites a prior campaign's values on a user who
// runs again).
export type SegmentGroupTraits = {
  officeMunicipality?: string
  officeElectionDate?: string
  affiliation?: string
}
