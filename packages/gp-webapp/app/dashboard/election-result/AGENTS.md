# Election result

`/dashboard/election-result`: what a candidate sees once their election date
has passed and `details.wonGeneral` is not saved. `DashboardLayout` sends them
here from any dashboard route except the campaign manager home
(`/dashboard`), where the manager's chat asks instead, at most once per
browser session: the redirect, and the page opening, mark the campaign shown
(`markElectionResultShown` in `dismissal.ts`, sessionStorage key
`gp:electionResultShownThisSession` holding the campaign id), and no route
sends them back until the browser closes. Test mode's Apply clears it.

Every screen here has the same header bar, `components/ElectionResultHeader.tsx`:
the `GoodPartyOrgLogoWordmark` over a rule, no menu or navigation. The ask
screen, the never-Pro congratulations and `loss/` add a ghost `IconButton` X
(`aria-label="Close"`) on its right, which goes to Home, where the card and
the chat keep asking; it saves and snoozes nothing. The ever-Pro win's two steps
show the logo alone. `loss/` copies the never-Pro congratulations' layout
(section padding, the 28px gap above a left-aligned heading, `gap-7` between
blocks), so the two endings look the same on a phone and a desktop.

## Two places ask, the first answer wins

`electionResultQuestion.ts` (`isElectionResultPending`) is the one rule: from
the day after election day until `wonGeneral` is a boolean. Both the page (A1)
and the campaign manager chat (C1, `campaign-manager/useElectionResultChat.ts`)
ask while it holds; answering either saves `wonGeneral`, which closes both.

- The page asks "Did you win your race for {office}?" with I won, I didn't
  win this time, and Results aren't final yet.
- The chat opens itself on Home, once per visit, on a new chat whose opener
  is the question and whose starter chips are the answers. "I won" opens
  `/dashboard/election-result?result=won`, which skips the question
  (`startWithWin`). "I didn't win" saves the loss and swaps the opener for
  the thank you (C4), which asks for their feedback, with the loss survey
  (`LOST_COPY.survey.url`, in a new tab) as its one card. The candidate's
  answer is not echoed as a bubble: the opener is display-only.
- Home also leads its card deck with `campaign-manager/ElectionResultHomeCard.tsx`
  while the question is open, so it survives closing the chat: the question,
  "Your election was on {day}. Tell me how it went so I can help with what's
  next." (`HOME_CARD_COPY`), and I won, I didn't win, No results (the
  same snooze, shortened so the two fit one row on a phone) in place of the
  task buttons. On the next-task Home, `NextTaskCard`
  (`surface="manager"`) draws it in front of the tasks with the task layers
  behind and the `electionResult` headline, "You ran a great campaign"; the plan
  never shows it. The legacy Home puts it first in `CampaignManagerTasks`. It reads the chat
  hook's state through the chat context, so it only appears where that chat
  mounts, and its three answers are the chat's handlers, except "I didn't
  win" routes to `loss/` as the page does.
- Results aren't final yet snoozes both for 3 days (`snoozeElectionResult`
  in `dismissal.ts`): localStorage, keyed to the campaign, the meet card's
  pattern. Test mode's Apply clears it with the impersonation dismissal.

| Answer | Ever Pro                                                                                       | Never Pro                                                          |
| ------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Won    | Congratulations (A2); its button creates the office unfinished, then Serve onboarding          | `wonGeneral: true`, then congratulations with the survey card (N1) |
| Lost   | `wonGeneral: false`, then `loss/`: thank you, the survey card, and the subscription alert (A4) | Same, without the alert (N2)                                       |

**With `serve-warm-welcome` on, a winner the warm welcome will open for skips
A2** (Olly Farshi, Dec 8: they were congratulated twice). That is an ever-Pro
winner whose campaign party is not a major one and not empty, the welcome's
own rule (`isWarmWelcomeOffice`) read on the party the office is created
with. "I won", on the page or arriving from the chat or the Home card, does
what "Start preparing to serve" does (creates the office unfinished, saves
`wonGeneral`, switches to the office's organization) and goes to
`/serve/onboarding`, where the welcome opens on You won. It waits for the
flag before acting.

**Only the welcome's background shows between "I won" and the welcome**
(Olly Farshi, Dec 9: "a flash of some other wireframe loading in", then "do
we even need the spinner? Can we just go straight to it?"). On the press,
here, in the chat or on the Home card, `showWelcomeBackdrop` fades the
welcome's background in over the whole screen, header and sidebar included,
and it stays up across the page change until the welcome's frame mounts
(`app/serve/onboarding/AGENTS.md`, "The wait before the welcome").
`winGoesToWelcome.ts` is the one rule for who gets it, shared with the
chat. The pressed answer shows no spinner (`quiet`). Arriving from the chat
or the Home card (`startWithWin`), this page draws that same background and
nothing else while it creates the office: no header, no card, and not the
question's grey loading skeleton, which belongs to a question they have
already answered. A winner the welcome does not open for sees none of this.
The switch to the office's organization runs in a transition with the
navigation (`startTransition`, the organization picker's pattern), so this
page stays as it is until onboarding is ready. Switched outright, it
remounts on the office's organization, where there is no campaign, and
draws that skeleton. `warm-welcome.spec.ts` records what shows from the
press to the welcome, on both paths, and fails on a spinner, the skeleton
or another screen's heading. An ever-Pro
candidate's answers stay behind the loading state until the flag has loaded,
so a press cannot land before the page knows which way "I won" goes. A failed create
takes the background down and leaves them on the question with the usual error. Flag off, a major party,
no party or never Pro: the table above, unchanged. One edge: gp-api links a
lead's existing term-less office and keeps that office's own party, so if
that party is a major one the winner lands on the stepper without A2.

The survey card (`components/SurveyCard.tsx`) links to a HubSpot feedback
survey in a new tab: one for losers (`LOST_COPY.survey`), another for
never-Pro winners (`WON_COPY.withoutPro.survey`). Every result endpoint
leads to one of the two, the chat's thank you (C4) included.

"Ever Pro" is `campaignWasEverPro` from `@goodparty_org/contracts`, the rule
gp-api's `GET /v1/elected-office/mine` uses for the dashboard redirect:
Pro now, or a cancelled campaign that left `isProUpdatedAt`,
`subscriptionId` or `subscriptionCanceledAt` behind. A winner who cancelled
Pro gets Get ready to serve, and `ActiveProSubscriptionAlert` still reads
Pro now, since it is about a subscription left to cancel.

The ever-Pro win creates the office before saving `wonGeneral`, pinned to the
`campaign-<id>` org header so gp-api links `campaignId` and copies the
campaign's position. It sends the campaign's party (mapped to Serve's values)
and `onboardingStep: 'confirm'`, and no term dates or `onboardingCompletedAt`:
Serve onboarding asks for the term and its pledge finishes the office. A
winner who already holds another office still gets a new one for this seat;
asking again returns the office linked to this campaign. See
`app/serve/onboarding/AGENTS.md` ("Ever-Pro winners") for how the dashboard
brings an unfinished ever-Pro winner back; a never-Pro winner is never sent
there.

Saving `wonGeneral` also reaches gp-api's `WinOfficeService`
(`gp-api/src/electedOffice/AGENTS.md`): a never-Pro win gets the same
office, created dormant on the server, and a later loss deletes it while it
is unfinished. Dormant means no Serve jobs and no redirect; staff let people
in a few at a time.

Copy lives in `electionResultCopy.ts`. The ever-Pro win (`PrepareToServe.tsx`)
is two steps. First a full-screen celebration: "Congratulations, you won!",
the office name, confetti, a progress bar and Continue; it moves on by itself
after 3 seconds (reduced motion stills the bar and hides the confetti, but
still moves on). Then the A2 card: "Get ready to serve {place}"
(`useServePlace`) and "Serving starts with staying connected to {place}.",
then two columns from `md` up (stacked below): the "Who gets the mic" video
on the left; on the right three points, each an icon, a bold title and one
muted line, and a footnote about the chief of staff's meeting briefings. The
first point names the district population (rounded, dropped when unknown);
the third names the campaign's first issue (`issueInSentence`: the
lowest-`order` campaign position's `topIssue.name` from
`GET /v1/campaigns/:id/positions`, title-case words lowercased, generic
without one). Custom issue titles are not used: they are free text that
does not read cleanly mid-sentence. The one button sits right-aligned under
a border, pinned to the bottom on a phone. Focus moves to the heading. It
never says "civic panel".

The video is served from `public/videos/`: the landscape cut from `md` up and
the square one below, as two native `<video>`s toggled by responsive classes,
each with controls, no autoplay, `preload="metadata"` and a textless poster
of the podium (a crop of the 0:02 frame). A visually hidden paragraph carries
the video's own lines as its description; those lines name the civic panel,
the page's copy does not. The never-Pro winner (`CongratulationsStep.tsx`)
gets no video. Confetti is the Pro upgrade's `ConfettiField`, hidden under
reduced motion. Its one-shot burst waits for the frame that paints the
message and for the page to be showing, so it falls over the words rather
than before them.

`dismissal.ts` lets an impersonating admin leave the question, and the Serve
handoff, without answering (sessionStorage, cleared at every impersonation
boundary). `ActiveProSubscriptionAlert` is the only route to the billing
portal while this gate blocks the dashboard.
