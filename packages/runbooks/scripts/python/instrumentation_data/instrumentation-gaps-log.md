## 2026-12-21

### Potential instrumentation gaps

Coverage: 72 tracked — 20 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 549 surfaces enumerated, 129 already tracked, 420 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi_step_flow_stage | outreach_flow_completion | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 0 | packages/gp-webapp/app/resident/setup/[officeSlug]/ResidentSetup.tsx#wizard_stage | wizard_stage | multi_step_flow_stage | civic_panel_setup | new event | packages/gp-webapp/app/resident/setup/[officeSlug]/ResidentSetup.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(4 more new gaps — see the state file.)

6 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-12-17

### Potential instrumentation gaps

Coverage: 72 tracked — 20 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 546 surfaces enumerated, 129 already tracked, 417 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage (URL-stable) | Of candidates who start an outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 1 | packages/gp-webapp/app/resident/setup/[officeSlug]/ResidentSetup.tsx#wizard_stage | wizard_stage | multi-step flow stage (URL-stable) | Of officials shown the civic panel invite, how many approve it, how many dismiss it, and how long after onboarding? | new event | packages/gp-webapp/app/resident/setup/[officeSlug]/ResidentSetup.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(4 more new gaps — see the state file.)

6 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-12-14

### Potential instrumentation gaps

Coverage: 72 tracked — 20 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 541 surfaces enumerated, 129 already tracked, 412 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Of candidates who start an outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L88 | form_submit | primary CTA / outcome (form submit) | How many recommended audience lists are named and saved? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(4 more new gaps — see the state file.)

6 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-12-10

### Potential instrumentation gaps

Coverage: 71 tracked — 19 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 525 surfaces enumerated, 128 already tracked, 397 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi_step_flow_url_stable | Of candidates who start an outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L88 | form_submit | primary CTA / outcome (form submit) | How many recommended audience lists are named and saved? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(3 more new gaps — see the state file.)

6 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-12-07

### Potential instrumentation gaps

Coverage: 71 tracked — 19 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 522 surfaces enumerated, 126 already tracked, 396 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi_step_flow_stage | Of candidates who start an outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | ai_chat_engagement | Do the AI-generated Win artifacts get opened and acted on, or just generated? | new event | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(4 more new gaps — see the state file.)

5 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-12-03

### Potential instrumentation gaps

Coverage: 71 tracked — 19 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 517 surfaces enumerated, 126 already tracked, 391 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Of candidates who start an outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | AI chat open-to-send exception | Do the AI-generated Win artifacts get opened and acted on, or just generated? | new event | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(4 more new gaps — see the state file.)

5 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-11-30

### Potential instrumentation gaps

Coverage: 71 tracked — 19 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 516 surfaces enumerated, 126 already tracked, 390 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stages (URL-stable) | Of candidates who start the gather-more poll flow, what share complete each stage (size, when, paid) and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | engagement — chat message sent | How many messages are sent in the Ordinance flow chat? | new event | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(4 more new gaps — see the state file.)

5 low-value gap(s) not listed (no question anyone asked needs them).

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={'$PARAMETER_VALUE': {'re...his submit outcome.'}]}}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-11-26

### Potential instrumentation gaps

Coverage: 71 tracked — 19 new, 0 open, 12 accepted, 9 dismissed, 7 resolved, 24 retired.
Scan: 516 surfaces enumerated, 126 already tracked, 390 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stages (URL-stable) | Of candidates who start the gather-more poll flow, what share complete each stage (size, when, paid) and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx#wizard_stage | wizard_stage | multi-step flow / outcome | Of candidates who start an email outreach flow, what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/email/EmailStatusPage.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | engagement — chat message sent | How many messages are sent in the Ordinance flow chat? | new event | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | form submit CTA / outcome | How many recommended audience lists are named and created via this drawer? | new event | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(4 more new gaps — see the state file.)

5 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-11-19

### Potential instrumentation gaps

Coverage: 71 tracked — 21 new, 0 open, 12 accepted, 10 dismissed, 7 resolved, 21 retired.
Scan: 520 surfaces enumerated, 131 already tracked, 389 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage viewed/completed | Of candidates who start an outreach flow (poll gather more), what share actually send, and where do the rest stop? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L715 | form_submit | payment confirmation outcome/blocker | How many robocall payment setups succeed vs. fail at the card confirmation step? | new event | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-api/src/jobs/jobs.registry.ts#api_job#L464 | api_job | backend async job / server status change | How many candidates schedule voter outreach by channel, and do their emails actually send? | new event | packages/gp-api/src/jobs/jobs.registry.ts |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | engagement — chat message sent | How many messages are sent in the Ordinance flow chat? | new event | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |

(7 more new gaps — see the state file.)

4 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-10-22

### Potential instrumentation gaps

Coverage: 67 tracked — 19 new, 0 open, 12 accepted, 10 dismissed, 7 resolved, 19 retired.
Scan: 482 surfaces enumerated, 122 already tracked, 360 candidates.

| rank | surface | type | rubric rule | dashboard question | fix | location |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | new event | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stages need Viewed/Completed | Of candidates who start the gather-more-contacts flow, what share complete each stage and where do they drop off? | new event | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L715 | form_submit | payment confirmation outcome/blocker | How many robocall payment setups succeed vs. fail at the card confirmation step? | new event | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | new event | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | new event | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | new event | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | new event | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | new event | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/CivicPanelPlanStart.tsx#form_submit | form_submit | primary CTA / outcome | How many candidates create a civic panel outreach plan, and how often is it blocked or fails? | new event | packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/CivicPanelPlanStart.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | engagement — chat message sent | How many messages are sent in the Ordinance flow chat? | new event | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |

(6 more new gaps — see the state file.)

3 low-value gap(s) not listed (no question anyone asked needs them).

## 2026-10-19

### Potential instrumentation gaps

Coverage: 67 tracked — 19 new, 0 open, 12 accepted, 10 dismissed, 7 resolved, 19 retired.
Scan: 481 surfaces enumerated, 123 already tracked, 358 candidates.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/CivicPanelPlanStart.tsx#form_submit | form_submit | outcome-and-blocker | How many users start a civic panel plan, and how often is it blocked by a conflicting plan or failure? | packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/CivicPanelPlanStart.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off in the Gather More poll expansion flow (size vs when steps)? | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L715 | form_submit | payment confirmation outcome/blocker | How many robocall payment setups succeed vs. fail at the card confirmation step? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off in the poll creation wizard, by step? | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary-cta-or-outcome | How many users successfully update their personal information (name) and how often does it fail? | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#ReportErrorSheet | form_submit | blocker-or-outcome | How many bug reports are submitted on briefings, and how often does submission fail? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |

(9 more new gaps — see the state file.)

## 2026-10-19

### Potential instrumentation gaps

Coverage: 66 tracked — 18 new, 0 open, 12 accepted, 10 dismissed, 7 resolved, 19 retired.
Scan: 481 surfaces enumerated, 125 already tracked, 356 candidates.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off in the Gather More poll expansion flow (size vs when steps)? | packages/gp-webapp/app/dashboard/outreach/v2/poll/gather/GatherMoreFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L715 | form_submit | payment confirmation outcome/blocker | How many robocall payment setups succeed vs. fail at the card confirmation step? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the poll creation step sequence? | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary CTA / form submit outcome | How often do users successfully update their personal information (name)? | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#ReportErrorSheet | form_submit | form_submit / error blocker | How many users submit or fail to submit a briefing error report, and how often do they delete one? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit#AddNotesDialog | form_submit | form_submit outcome | How often do users successfully submit notes (and how often does submission fail)? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |

(8 more new gaps — see the state file.)

## 2026-10-16

### Potential instrumentation gaps

Coverage: 65 tracked — 17 new, 0 open, 12 accepted, 10 dismissed, 7 resolved, 19 retired.
Scan: 481 surfaces enumerated, 125 already tracked, 356 candidates.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L715 | form_submit | payment confirmation outcome/blocker | How many robocall payment setups succeed vs. fail at the card confirmation step? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Create Poll wizard do users abandon the flow? | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow viewed/completed | At which step of the Pro Upgrade wizard do users drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx#form_submit | form_submit | primary CTA / outcome | How often do users successfully update their personal information (name)? | packages/gp-webapp/app/dashboard/account/components/PersonalInformationCard.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / blocker-error | How many briefing error reports are submitted vs. abandoned? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#ReportErrorSheet | form_submit | primary CTA / outcome | How many users successfully submit a briefing error report vs. hit an error? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit#AddNotesDialog | form_submit | primary CTA / outcome | How many users successfully submit notes intake vs. fail? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |
| 2 | packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/CivicPanelPlanStart.tsx#form_submit | form_submit | outcome | How many citizen panel plans are started/created? | packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/CivicPanelPlanStart.tsx |

(7 more new gaps — see the state file.)

## 2026-10-12

### Potential instrumentation gaps

Coverage: 62 tracked — 14 new, 0 open, 12 accepted, 10 dismissed, 7 resolved, 19 retired.
Scan: 460 surfaces enumerated, 123 already tracked, 337 candidates.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of poll creation do users drop off? | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of the Pro upgrade wizard do users drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L715 | form_submit | payment confirmation outcome/blocker | How many robocall payment setups succeed vs. fail at the card confirmation step? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx#wizard_stage | wizard_stage | multi-step flow Viewed/Completed | At which step of this full-screen wizard flow do users drop off? | packages/gp-webapp/app/dashboard/shared/FullScreenStepChrome.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / form submit | How many users submit a bug report via the annotation sheet, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#ReportErrorSheet | form_submit | outcome / blocker | How many bug reports are successfully submitted vs. erroring out? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit#AddNotesDialog | form_submit | outcome / blocker | How many notes submissions succeed vs. fail in the Add Notes flow? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |
| 2 | packages/gp-webapp/app/dashboard/campaign-details/components/RunningAgainstForm.tsx#form_submit#L77 | form_submit | form submit CTA | How many users save their 'running against' opponent details? | packages/gp-webapp/app/dashboard/campaign-details/components/RunningAgainstForm.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx#form_submit | form_submit | outcome | How many ordinance bug reports are submitted from the draft detail view? | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx |

(4 more new gaps — see the state file.)

## 2026-10-08

### Potential instrumentation gaps

Coverage: 60 tracked — 13 new, 0 open, 13 accepted, 10 dismissed, 7 resolved, 17 retired.
Scan: 458 surfaces enumerated, 125 already tracked, 333 candidates.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where in the poll-creation wizard do users drop off, by step? | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off in the Pro upgrade wizard, by stage? | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L710 | form_submit | payment confirmation / outcome | How often do users successfully save a payment method and authorize a robocall payment, and where do they fail? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / form submit | How often do users submit a bug report via the briefing annotation sheet? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#ReportErrorSheet | form_submit | form submit / outcome | How often do bug-report submissions succeed vs fail in the annotation sheet? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit#AddNotesDialog | form_submit | form submit / outcome | How often do users successfully submit notes via the Add Notes dialog, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |
| 2 | packages/gp-webapp/app/dashboard/campaign-details/components/RunningAgainstForm.tsx#form_submit#L77 | form_submit | primary CTA / form submit | How often do users save their 'running against' opponent details? | packages/gp-webapp/app/dashboard/campaign-details/components/RunningAgainstForm.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx#form_submit | form_submit | form submit / outcome | How often do users submit a bug report on an ordinance draft? | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | chat message sent (explicit exception to chrome skip) | How often do users send messages in the ordinance flow chat? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |

(3 more new gaps — see the state file.)

## 2026-10-05

### Potential instrumentation gaps

Coverage: 60 tracked — 13 new, 0 open, 13 accepted, 10 dismissed, 7 resolved, 17 retired.
Scan: 447 surfaces enumerated, 119 already tracked, 328 candidates.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off in the poll creation wizard, by stage? | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off across the priorities setup steps? | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow: URL-stable stage Viewed/Completed | Where do users drop off in the Pro upgrade wizard, by stage? | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / outcome (form submit) | How often do users submit a bug/error report from the briefing annotation sheet? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#ReportErrorSheet | form_submit | primary CTA / outcome (form submit) + blocker/error | How many bug report submissions succeed vs error out? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit#AddNotesDialog | form_submit | primary CTA / outcome (form submit) + blocker/error | How many notes-intake submissions succeed vs fail? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L710 | form_submit | payment confirmation - outcome/blocker | How many robocall payment authorizations succeed vs fail at card confirmation? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 2 | packages/gp-webapp/app/dashboard/campaign-details/components/RunningAgainstForm.tsx#form_submit#L77 | form_submit | primary CTA / outcome (form submit) | How often do users save/update their 'running against' opponent details? | packages/gp-webapp/app/dashboard/campaign-details/components/RunningAgainstForm.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx#form_submit | form_submit | primary CTA / outcome (form submit) | How many ordinance bug reports are submitted? | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | AI chat message sent (exception to chrome skip) | How many messages are sent in the ordinance flow chat, and what is the open-to-send drop-off? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |

(3 more new gaps — see the state file.)

## 2026-10-01

### Potential instrumentation gaps

Coverage: 58 tracked — 11 new, 0 open, 17 accepted, 6 dismissed, 7 resolved, 17 retired.
Scan: 448 surfaces enumerated, 118 already tracked, 330 candidates.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where in the poll-creation wizard do users drop off, per step? | packages/gp-webapp/app/dashboard/polls/create/CreatePoll.tsx |
| 0 | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where do users drop off in the priorities plan wizard, per step? | packages/gp-webapp/app/dashboard/priorities/components/PrioritiesHub.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where do users drop off in the pro-upgrade wizard, per step/channel? | packages/gp-webapp/app/dashboard/pro-upgrade/components/proUpgradeWizardContext.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit#L710 | form_submit | payment outcome - backend server truth | How often does robocall payment setup/authorization succeed or fail? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#L215 | form_submit | primary CTA / form submit | How many users submit (or delete) a briefing error report? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit#ReportErrorSheet | form_submit | primary CTA / form submit | How often do users successfully submit a bug/error report on a briefing, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 2 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit#AddNotesDialog | form_submit | primary CTA / outcome | How many users successfully submit notes via the Add Notes dialog, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx#form_submit | form_submit | outcome / blocker reporting | How often do users submit a bug report on an ordinance draft? | packages/gp-webapp/app/dashboard/ordinances/components/DraftDetail.tsx |
| 2 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx#form_submit | form_submit | AI chat message sent (explicit exception to chrome skip) | How many messages do users send in the ordinance flow chat? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceFlowChat.tsx |
| 2 | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx#form_submit#L112 | form_submit | primary CTA / outcome | How many users successfully name and save a recommended audience list? | packages/gp-webapp/app/dashboard/outreach/v2/audience/RecommendedListNameDrawer.tsx |

(1 more new gaps — see the state file.)

## 2026-09-28

### Potential instrumentation gaps

Coverage: 47 tracked — 15 new, 0 open, 23 accepted, 9 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/campaign-verification/components/CampaignVerificationFlow.tsx#wizard_stage | wizard_stage | multi-step flow: Viewed/Completed per stage | Where do users drop off in the campaign verification flow (intro vs form vs submitted)? | packages/gp-webapp/app/dashboard/campaign-verification/components/CampaignVerificationFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow: Viewed/Completed per stage | Where do users drop off across the five-step door-knocking create flow (purpose/draw/points/name/success)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/gate/OutreachGate.tsx#wizard_stage | wizard_stage | multi-step flow: Viewed/Completed per stage | Where do users drop off within the outreach gate screens (Pro interstitial, verification, PIN, in-review)? | packages/gp-webapp/app/dashboard/outreach/v2/gate/OutreachGate.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/ProUpgradeFlow.tsx#wizard_stage | wizard_stage | multi-step flow: Viewed/Completed per stage | Where do users drop off across the Pro upgrade wizard steps when embedded in the outreach sheet? | packages/gp-webapp/app/dashboard/pro-upgrade/components/ProUpgradeFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | AI chat message sent exception | How many users send a message (or use a suggested prompt) in the Chief of Staff chat, and what is the chat-opened-to-message-sent drop-off? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/audience/OutreachAudienceStep.tsx#form_submit | form_submit | outcome / primary CTA - list creation submit | How many users create a recommended audience list via this drawer, and at what rate? | packages/gp-webapp/app/dashboard/outreach/v2/audience/OutreachAudienceStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | primary CTA / payment outcome | How many users successfully authorize payment for a robocall campaign, and where do card-confirm/authorize failures occur? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/submit-pin/components/TextingComplianceSubmitPinForm.tsx#form_submit | form_submit | primary CTA / blocker | How many users submit the texting-compliance PIN and what's the error/blocker rate? | packages/gp-webapp/app/dashboard/profile/texting-compliance/submit-pin/components/TextingComplianceSubmitPinForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx#form_submit | form_submit | outcome - payment confirmation | How many checkout submissions succeed vs error, and what is the purchase completion rate? | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/race-opponent/components/SelfResearch.tsx#form_submit | form_submit | async job start/outcome + blocker | How many users start self-research, and how often does it fail vs complete? | packages/gp-webapp/app/dashboard/race-opponent/components/SelfResearch.tsx |

(5 more new gaps — see the state file.)

## 2026-09-24

### Potential instrumentation gaps

Coverage: 38 tracked — 19 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the 6-step door-knocking create flow (purpose, who, points, draw, name, route)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which step of an outreach channel flow (robocall/sms/social) do users drop off, and do they re-enter a stage via Back? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-viewed-completed | At which stage of the Robocall outreach wizard (purpose, audience, review, pay) do users drop off, including on Back re-entry? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-viewed-completed | At which stage of the SMS outreach wizard (purpose, audience, review, pay/schedule) do users drop off, including on Back re-entry? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-viewed-completed | At which stage of the Social outreach wizard (purpose, compose, share) do users drop off, including on Back re-entry? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step-flow-viewed-completed | How many users complete the Candidate Profile step of the pro-upgrade flow and advance to the next step? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | AI chat message sent exception | How many users send a message (or use a suggested prompt) in the Chief of Staff chat, and what is the chat-opened-to-message-sent drop-off? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx#form_submit | form_submit | ai-chat-engagement | How many users who open the ordinance draft chat actually send a message (open-to-send drop-off)? | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx#form_submit | form_submit | primary-cta-outcome | How many users submit the New Ordinance form to create a new ordinance draft? | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | payment-outcome | How many robocall payment submissions succeed vs. fail (card authorization errors)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |

(9 more new gaps — see the state file.)

## 2026-09-24

### Potential instrumentation gaps

Coverage: 38 tracked — 19 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the 6-step door-knocking create flow (purpose, who, points, draw, name, route)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which step of an outreach channel flow (robocall/sms/social) do users drop off, and do they re-enter a stage via Back? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-viewed-completed | Where do users drop off within the Robocall outreach wizard (purpose, audience, review, pay, success)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | payment-backend-outcome | How many robocall payment authorizations succeed vs. fail (and why)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-viewed-completed | Where do users drop off within the SMS/text outreach wizard stages (purpose, audience, review, pay/schedule)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-viewed-completed | Where do users drop off within the Social outreach wizard stages (purpose, compose, share)? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step-flow-viewed-completed | How many users complete the Candidate Profile step of the Pro-upgrade flow versus going back? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx#form_submit | form_submit | payment-backend-outcome | How many checkout/payment submissions succeed vs. fail, and what is the completed purchase outcome? | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | AI chat message sent exception | How many users send a message (or use a suggested prompt) in the Chief of Staff chat, and what is the chat-opened-to-message-sent drop-off? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx#form_submit | form_submit | ai-chat-engagement | How many users who open the ordinance draft chat actually send a message (open-to-send drop-off)? | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx |

(9 more new gaps — see the state file.)

## 2026-09-23

### Potential instrumentation gaps

Coverage: 36 tracked — 17 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the 6-step door-knocking create flow (purpose, who, points, draw, name, route)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which step of an outreach channel flow (robocall/sms/social) do users drop off, and do they re-enter a stage via Back? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the robocall flow stages (purpose, audience, review, pay)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | payment / outcome | How many users complete (or fail) payment authorization for a robocall campaign, and what errors block them? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the SMS campaign flow stages, and how many reach the scheduled/success screen? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the social outreach flow stages (purpose, compose, share) and how many complete/save? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step flow stage completion | How many users complete the candidate-profile step of the pro-upgrade flow, and where do they drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx#form_submit | form_submit | payment outcome | How many users complete checkout/payment, and where do they fail or abandon? | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | AI chat message sent exception | How many users send a message (or use a suggested prompt) in the Chief of Staff chat, and what is the chat-opened-to-message-sent drop-off? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx#form_submit | form_submit | AI chat message sent exception | How many users send a message in the ordinance draft chat, enabling chat-opened-to-send drop-off analysis? | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx |

(7 more new gaps — see the state file.)

## 2026-09-21

### Potential instrumentation gaps

Coverage: 36 tracked — 17 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step-flow-URL-stable | At which step of the outreach flow (robocall/sms/social) do users drop off, and does the Viewed/Completed pattern fire per stage? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off across the Robocall outreach wizard (purpose, audience, review, pay) stages? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | payment-outcome | How many robocall campaign payments succeed vs. fail at the authorize step? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off across the SMS/text outreach wizard stages (audience, review, schedule)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | Where do users drop off across the Social outreach wizard stages (purpose, compose, share) and how often is the outcome (assets saved) produced? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step-flow-stage-completion | How many users complete the Candidate Profile step of the Pro upgrade flow, and where do they drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx#form_submit | form_submit | payment-confirmation-backend | How many checkout submissions result in successful payment/subscription confirmation vs failure? | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | ai-chat-engagement | How many users who open the Chief of Staff chat actually send a message (open-to-send drop-off)? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off in the door-knocking create flow (purpose/who/draw/confirm/route)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx#form_submit | form_submit | ai-chat-engagement | How many users send a message in the ordinance draft chat, and what is the open-to-send drop-off? | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx |

(7 more new gaps — see the state file.)

## 2026-09-17

### Potential instrumentation gaps

Coverage: 36 tracked — 17 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step-flow-URL-stable | At which step of the outreach flow (robocall/sms/social) do users drop off, and does the Viewed/Completed pattern fire per stage? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-URL-stable | What is the per-stage drop-off (purpose, audience, review, pay) for the robocall outreach flow? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | payment-outcome | How many robocall campaign payments succeed vs. fail at the authorize step? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-URL-stable | What is the per-stage drop-off across the SMS outreach wizard (audience, review, pay/schedule)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-URL-stable | What is the per-stage drop-off across the social outreach flow (purpose, compose, share) and how many complete the flow vs. reach the success screen? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx#form_submit | form_submit | payment-confirmation-backend | How many checkout submissions result in successful payment/subscription confirmation vs failure? | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | ai-chat-engagement | How many users who open the Chief of Staff chat actually send a message (open-to-send drop-off)? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off in the door-knocking create flow (purpose/who/draw/confirm/route)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx#form_submit | form_submit | ai-chat-engagement | How many users who open the ordinance draft chat send a message, and what is the open-to-send drop-off? | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx#form_submit | form_submit | primary-cta | How many users submit the new-ordinance form (the primary action this screen exists to drive)? | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx |

(7 more new gaps — see the state file.)

## 2026-09-14

### Potential instrumentation gaps

Coverage: 36 tracked — 17 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the generalized outreach channel flow's steps? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | At which step of the Robocall outreach flow do users drop off (purpose, audience, review, pay)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | payment-confirmation-backend | How many robocall payment authorizations succeed vs fail? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | At which step of the SMS outreach flow do users drop off (audience, review, schedule/send)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step-flow-stage | At which step of the Social outreach flow do users drop off (purpose, compose, share)? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step-flow-stage | How many users complete the Candidate Profile step of the Pro upgrade flow? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx#form_submit | form_submit | payment-confirmation-backend | How many checkout submissions result in successful payment/subscription confirmation vs failure? | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | ai-chat-message-sent | How many chat sessions result in a message being sent (open-to-send drop-off)? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off in the door-knocking create flow (purpose/who/draw/confirm/route)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx#form_submit | form_submit | ai-chat-message-sent | How many ordinance draft chat sessions result in a message being sent? | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx |

(7 more new gaps — see the state file.)

## 2026-09-10

### Potential instrumentation gaps

Coverage: 33 tracked — 14 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the generalized outreach channel flow's steps? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which step (purpose, audience, review, pay) do users abandon the robocall outreach flow? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx#form_submit | form_submit | outcome/payment | How many robocall payment authorizations succeed vs fail, and where do users encounter payment errors? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallPayStep.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which step of the SMS outreach wizard do users drop off, and how many complete vs schedule? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage / outcome | At which step of the social outreach flow do users drop off, and how many complete (save) a social campaign? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx#form_submit | form_submit | outcome/payment | How many checkout submissions succeed vs error, and at what step does payment fail? | packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx#form_submit | form_submit | AI chat engagement exception | How many users send a message in the Chief of Staff chat, and what is the open-to-send drop-off? | packages/gp-webapp/app/dashboard/chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off in the door-knocking create flow (purpose/who/draw/confirm/route)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx#form_submit | form_submit | AI chat engagement exception | How many users send a message in the ordinance draft chat, and what is the open-to-send drop-off? | packages/gp-webapp/app/dashboard/ordinances/components/DraftChat.tsx |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx#form_submit | form_submit | primary CTA / form submit | How many users submit the New Ordinance form to start drafting an ordinance? | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx |

(4 more new gaps — see the state file.)

## 2026-09-09

### Potential instrumentation gaps

Coverage: 28 tracked — 9 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the robocall flow steps (purpose, audience, review, pay)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the SMS outreach flow steps (compose, review, schedule)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the social outreach flow steps (purpose, compose, share)? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the create-list flow stages (purpose/who/draw/confirm)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx#form_submit | form_submit | primary CTA / outcome | How many users submit a new ordinance draft request and does it succeed? | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the generalized outreach channel flow steps? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step flow stage completion | How many users complete the candidate profile step of the pro-upgrade flow, and where do they drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx#form_submit | form_submit | primary CTA / outcome | How many candidates successfully submit their candidate profile for texting compliance? | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx#form_submit | form_submit | primary CTA / blocker | How many users successfully submit their PIN verification and how many fail? | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx |

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-09-07

### Potential instrumentation gaps

Coverage: 28 tracked — 9 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the robocall flow steps (purpose, audience, review, pay)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the SMS outreach flow steps (compose, review, schedule)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the social outreach flow steps (purpose, compose, share)? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the create-list flow stages (purpose/who/draw/confirm)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx#form_submit | form_submit | primary CTA / outcome | How many users submit a new ordinance draft request and does it succeed? | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the generalized outreach channel flow steps? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step flow stage completion | How many users complete the candidate profile step of the pro-upgrade flow, and where do they drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx#form_submit | form_submit | primary CTA / outcome | How many candidates successfully submit their candidate profile for texting compliance? | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx#form_submit | form_submit | primary CTA / blocker | How many users successfully submit their PIN verification and how many fail? | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx |

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-09-03

### Potential instrumentation gaps

Coverage: 28 tracked — 9 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the robocall flow steps (purpose, audience, review, pay)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the SMS outreach flow steps (compose, review, schedule)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the social outreach flow steps (purpose, compose, share)? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the create-list flow stages (purpose/who/draw/confirm)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx#form_submit | form_submit | primary CTA / outcome | How many users submit a new ordinance draft request and does it succeed? | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the generalized outreach channel flow steps? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step flow stage completion | How many users complete the candidate profile step of the pro-upgrade flow, and where do they drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx#form_submit | form_submit | primary CTA / outcome | How many candidates successfully submit their candidate profile for texting compliance? | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx#form_submit | form_submit | primary CTA / blocker | How many users successfully submit their PIN verification and how many fail? | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx |

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-31

### Potential instrumentation gaps

Coverage: 28 tracked — 9 new, 0 open, 12 accepted, 7 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the robocall flow steps (purpose, audience, review, pay)? | packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the SMS outreach flow steps (compose, review, schedule)? | packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the social outreach flow steps (purpose, compose, share)? | packages/gp-webapp/app/dashboard/outreach/v2/social/SocialFlow.tsx |
| 1 | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the create-list flow stages (purpose/who/draw/confirm)? | packages/gp-webapp/app/dashboard/door-knocking/native/createFlow/createFlowSteps.ts |
| 1 | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx#form_submit | form_submit | primary CTA / outcome | How many users submit a new ordinance draft request and does it succeed? | packages/gp-webapp/app/dashboard/ordinances/components/NewOrdinanceForm.tsx |
| 1 | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx#wizard_stage | wizard_stage | multi-step flow staircase | Where do users drop off across the generalized outreach channel flow steps? | packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx |
| 1 | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx#form_submit | form_submit | multi-step flow stage completion | How many users complete the candidate profile step of the pro-upgrade flow, and where do they drop off? | packages/gp-webapp/app/dashboard/pro-upgrade/components/CandidateProfileStep.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx#form_submit | form_submit | primary CTA / outcome | How many candidates successfully submit their candidate profile for texting compliance? | packages/gp-webapp/app/dashboard/profile/texting-compliance/candidate-profile/components/CandidateProfile.tsx |
| 1 | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx#form_submit | form_submit | primary CTA / blocker | How many users successfully submit their PIN verification and how many fail? | packages/gp-webapp/app/dashboard/profile/texting-compliance/shared/PinForm.tsx |

## 2026-08-27

### Potential instrumentation gaps

Coverage: 19 tracked — 0 new, 0 open, 12 accepted, 7 dismissed.

No new gaps.

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-24

### Potential instrumentation gaps

Coverage: 19 tracked — 0 new, 0 open, 12 accepted, 7 dismissed.

No new gaps.

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-20

### Potential instrumentation gaps

Coverage: 19 tracked — 0 new, 0 open, 12 accepted, 7 dismissed.

No new gaps.

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-17

### Potential instrumentation gaps

Coverage: 19 tracked — 0 new, 0 open, 12 accepted, 7 dismissed.

No new gaps.

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={'verdicts': {'results': ...Completed tracking.'}]}}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-13

### Potential instrumentation gaps

Coverage: 19 tracked — 0 new, 0 open, 12 accepted, 7 dismissed.

No new gaps.

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-11

### Potential instrumentation gaps

Coverage: 19 tracked — 0 new, 0 open, 12 accepted, 7 dismissed.

No new gaps.

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-06

### Potential instrumentation gaps

Coverage: 19 tracked — 19 new, 0 open, 0 accepted, 0 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where do users drop off in the ordinance wizard, by stage? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx |
| 0 | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where do users drop off in the expand poll wizard, by stage? | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where do users drop off across the website creation steps? | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Which website editor step do users abandon at? | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx |
| 0 | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where do users drop off in the follow-on onboarding flow, by stage? | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx |
| 0 | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Which onboarding step number do users reach and abandon at? | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx |
| 0 | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage Viewed/Completed | Where do users drop off in the Serve onboarding flow, by stage? | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx |
| 1 | packages/gp-api/src/annotations/services/annotationAttachment.service.ts#api_job | api_job | async/backend job completion | How often does OCR processing on annotation attachments succeed vs fail, and how long does it take? | packages/gp-api/src/annotations/services/annotationAttachment.service.ts |
| 1 | packages/gp-webapp/app/dashboard/contacts/crm/assistant/AssistantBar.tsx#form_submit | form_submit | AI chat message sent exception | How many messages are sent to the CRM assistant from the persistent bar? | packages/gp-webapp/app/dashboard/contacts/crm/assistant/AssistantBar.tsx |
| 1 | packages/gp-webapp/app/dashboard/contacts/crm/assistant/AssistantDrawer.tsx#form_submit | form_submit | AI chat message sent exception | How many follow-up messages are sent within the CRM assistant conversation drawer? | packages/gp-webapp/app/dashboard/contacts/crm/assistant/AssistantDrawer.tsx |

(9 more new gaps — see the state file.)

## 2026-08-05

### Potential instrumentation gaps

Coverage: 19 tracked — 19 new, 0 open, 0 accepted, 0 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users enter and drop off across the ordinance wizard's numbered steps? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx |
| 0 | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which of the 3 expand-poll steps do users drop off? | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website creation flow's steps (About, Complete, etc.)? | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which website editor step do users advance or abandon before publishing? | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx |
| 0 | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the follow-on onboarding steps (office selection, pledge, etc.)? | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx |
| 0 | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across onboarding steps shown in this progress bar? | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx |
| 0 | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the Serve onboarding steps (office, party, dates, confirm)? | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx |
| 1 | packages/gp-api/src/annotations/services/annotationAttachment.service.ts#api_job | api_job | async job completion (server truth) | How often does OCR processing for note attachments complete successfully vs. error, and how long does it take? | packages/gp-api/src/annotations/services/annotationAttachment.service.ts |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit | form_submit | primary CTA / outcome (form submit) | How many users successfully submit a bug report on a briefing annotation, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit | form_submit | primary CTA / outcome (form submit) | How many users successfully submit staged notes (typed/camera/upload) to a briefing, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |

(9 more new gaps — see the state file.)

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-08-05

### Potential instrumentation gaps

Coverage: 19 tracked — 19 new, 0 open, 0 accepted, 0 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users enter and drop off across the ordinance wizard's numbered steps? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx |
| 0 | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which of the 3 expand-poll steps do users drop off? | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website creation flow's steps (About, Complete, etc.)? | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | At which website editor step do users advance or abandon before publishing? | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx |
| 0 | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the follow-on onboarding steps (office selection, pledge, etc.)? | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx |
| 0 | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across onboarding steps shown in this progress bar? | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx |
| 0 | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the Serve onboarding steps (office, party, dates, confirm)? | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx |
| 1 | packages/gp-api/src/annotations/services/annotationAttachment.service.ts#api_job | api_job | async job completion (server truth) | How often does OCR processing for note attachments complete successfully vs. error, and how long does it take? | packages/gp-api/src/annotations/services/annotationAttachment.service.ts |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit | form_submit | primary CTA / outcome (form submit) | How many users successfully submit a bug report on a briefing annotation, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit | form_submit | primary CTA / outcome (form submit) | How many users successfully submit staged notes (typed/camera/upload) to a briefing, and how often does it fail? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |

(9 more new gaps — see the state file.)

## 2026-08-03

### Potential instrumentation gaps

Coverage: 19 tracked — 19 new, 0 open, 0 accepted, 0 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the ordinance wizard's numbered steps? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx |
| 0 | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the 3-step expand poll flow? | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website creation wizard's steps? | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website editor's steps? | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx |
| 0 | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the follow-on onboarding steps (office selection, pledge, launch)? | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx |
| 0 | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across onboarding steps shown in this progress bar? | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx |
| 0 | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the Serve onboarding steps (office, confirm, dates)? | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx |
| 1 | packages/gp-api/src/annotations/services/annotationAttachment.service.ts#api_job | api_job | async job completion / server truth | How often does OCR processing for annotation attachments complete successfully vs error, and how long does it take? | packages/gp-api/src/annotations/services/annotationAttachment.service.ts |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit | form_submit | primary CTA / form submit outcome | How many bug reports are submitted (or deleted) from the briefing annotation error sheet? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit | form_submit | outcome / primary CTA | How many users successfully submit notes (typed/camera/upload) via the notes intake dialog? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |

(9 more new gaps — see the state file.)

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={'verdicts': {'results': ...and lacks tracking.'}]}}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-07-30

### Potential instrumentation gaps

Coverage: 19 tracked — 19 new, 0 open, 0 accepted, 0 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the ordinance wizard's numbered steps? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx |
| 0 | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the 3-step expand poll flow? | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website creation wizard's steps? | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website editor's steps? | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx |
| 0 | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the follow-on onboarding steps (office selection, pledge, launch)? | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx |
| 0 | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across onboarding steps shown in this progress bar? | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx |
| 0 | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the Serve onboarding steps (office, confirm, dates)? | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx |
| 1 | packages/gp-api/src/annotations/services/annotationAttachment.service.ts#api_job | api_job | async job completion / server truth | How often does OCR processing for annotation attachments complete successfully vs error, and how long does it take? | packages/gp-api/src/annotations/services/annotationAttachment.service.ts |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit | form_submit | primary CTA / form submit outcome | How many bug reports are submitted (or deleted) from the briefing annotation error sheet? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit | form_submit | outcome / primary CTA | How many users successfully submit notes (typed/camera/upload) via the notes intake dialog? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |

(9 more new gaps — see the state file.)

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-07-27

### Potential instrumentation gaps

Coverage: 19 tracked — 19 new, 0 open, 0 accepted, 0 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the ordinance wizard's numbered steps? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx |
| 0 | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the 3-step expand poll flow? | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website creation wizard's steps? | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website editor's steps? | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx |
| 0 | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the follow-on onboarding steps (office selection, pledge, launch)? | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx |
| 0 | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across onboarding steps shown in this progress bar? | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx |
| 0 | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the Serve onboarding steps (office, confirm, dates)? | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx |
| 1 | packages/gp-api/src/annotations/services/annotationAttachment.service.ts#api_job | api_job | async job completion / server truth | How often does OCR processing for annotation attachments complete successfully vs error, and how long does it take? | packages/gp-api/src/annotations/services/annotationAttachment.service.ts |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit | form_submit | primary CTA / form submit outcome | How many bug reports are submitted (or deleted) from the briefing annotation error sheet? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit | form_submit | outcome / primary CTA | How many users successfully submit notes (typed/camera/upload) via the notes intake dialog? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |

(9 more new gaps — see the state file.)

Judgment unavailable this run (failed: 1 validation error for JudgeBatch
results
  Field required [type=missing, input_value={}, input_type=dict]
    For further information visit https://errors.pydantic.dev/2.13/v/missing); 25 candidate(s) pending, not yet judged.

## 2026-07-23

### Potential instrumentation gaps

Coverage: 19 tracked — 19 new, 0 open, 0 accepted, 0 dismissed.

| rank | surface | type | rubric rule | dashboard question | location |
| --- | --- | --- | --- | --- | --- |
| 0 | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the ordinance wizard's numbered steps? | packages/gp-webapp/app/dashboard/ordinances/components/OrdinanceStepper.tsx |
| 0 | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the 3-step expand poll flow? | packages/gp-webapp/app/dashboard/polls/[id]/expand/shared/ExpandStepFooter.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website creation wizard's steps? | packages/gp-webapp/app/dashboard/website/create/components/WebsiteCreateFlow.tsx |
| 0 | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the website editor's steps? | packages/gp-webapp/app/dashboard/website/editor/components/WebsiteEditorPageStepper.tsx |
| 0 | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the follow-on onboarding steps (office selection, pledge, launch)? | packages/gp-webapp/app/onboarding/components/FollowOnFlow.tsx |
| 0 | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across onboarding steps shown in this progress bar? | packages/gp-webapp/app/onboarding/shared/OnboardingTopBar.tsx |
| 0 | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx#wizard_stage | wizard_stage | multi-step flow stage | Where do users drop off across the Serve onboarding steps (office, confirm, dates)? | packages/gp-webapp/app/serve/onboarding/ServeOnboardingFlow.tsx |
| 1 | packages/gp-api/src/annotations/services/annotationAttachment.service.ts#api_job | api_job | async job completion / server truth | How often does OCR processing for annotation attachments complete successfully vs error, and how long does it take? | packages/gp-api/src/annotations/services/annotationAttachment.service.ts |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx#form_submit | form_submit | primary CTA / form submit outcome | How many bug reports are submitted (or deleted) from the briefing annotation error sheet? | packages/gp-webapp/app/dashboard/briefings/components/annotations/ReportErrorSheet.tsx |
| 1 | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx#form_submit | form_submit | outcome / primary CTA | How many users successfully submit notes (typed/camera/upload) via the notes intake dialog? | packages/gp-webapp/app/dashboard/briefings/components/notes-intake/AddNotesDialog.tsx |

(9 more new gaps — see the state file.)
