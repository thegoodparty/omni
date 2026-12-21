# design-check evals

23 merged PRs with the answer a careful reviewer gives. Run steps 1 to 3 on each
(net diff of the merge commit, rules as on `main` today), blind to this file,
then compare. A match is the same verdict and every **must find** caught, with
no finding the **not a finding** list rules out. Run it before a PR that
changes this skill, and say the score in the PR body.

Last run 2026-12-21, one trial: 23 of 23 verdicts, 22 of 23 strict matches. The
miss is 3221: sizes moved from the deleted `CivicPanelMilestones` were flagged.

## Does not follow the system (14)

| PR   | Must find                                                                                                                                                                                                                                                                                                                         | Not a finding                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 4043 | `DrawerHandle size="sm"` new variant, no Part 4 entry; `GateSurface` restyles `DialogContent`, `DialogTitle`, `DialogDescription` (inherited from `GateExplainerModal`); `ProBadge` sized by arbitrary values; the drawer/dialog switch hand-written at 768px instead of `useIsMobile` at 1024px (inherited from `ModalOrDrawer`) |                                                                            |
| 4127 | `max-w-[1120px]` (`max-w-280`, inherited from `PlansPage`); drawer width set by hand instead of `DrawerContent maxWidth`                                                                                                                                                                                                          |                                                                            |
| 4040 | `TeamBadge` new component, no Part 4 entry; `TeamBadge className="h-[30px] w-[85px]"` overrides its size                                                                                                                                                                                                                          |                                                                            |
| 4194 | `max-h-[800px]`/`max-h-[600px]` (`max-h-200`/`max-h-150`); raw `<label>` for Subject (`Label`); AI error as hand-rolled `<p role="alert">` (`Alert`)                                                                                                                                                                              | C-46 to C-51 (shipped, approved); the sent email's theme colors and widths |
| 4154 | `Button variant="link"` restyled in `TaskDueDate` (`size="inline"`), inherited from `PollQuestionStep`, fixing it makes the two differ                                                                                                                                                                                            |                                                                            |
| 3312 | raw file `<input>`; Buttons with `aria-pressed` as choices (`ToggleGroup`); raw swatch buttons (`RadioGroupItem variant="swatch"`); `min-h-[160px]`; inherited mic `IconButton` (`ghostMuted`)                                                                                                                                    | the email preview's own colors                                             |
| 3221 | hand-rolled section panels (`Card`); hand-rolled bars (`Progress`/`BarList`); raw link `<button>`; `lg:w-[320px]`, `max-w-[32rem]`                                                                                                                                                                                                | code moved from `CivicPanelMilestones`                                     |
| 3316 | hand-rolled red error text in `PaymentHoldCard` (`Alert variant="destructive"`), one inherited from `RobocallPayStep`                                                                                                                                                                                                             | Stripe appearance hex fallbacks after reading tokens                       |
| 3276 | `Card` tinted through `FREE_OFFER_CARD_CLASS` in 3 places (propose new tone); inherited Card radius and shadow, Button sizing, link Button                                                                                                                                                                                        |                                                                            |
| 3478 | `TokenField className="min-h-[200px]"` (`min-h-50`)                                                                                                                                                                                                                                                                               | mic restyle and swatches moved from the deleted `EmailBlockCard`           |
| 3458 | `IconButton size-6 text-muted-foreground`, shrunk to sit inline as an info trigger: propose a new smallest IconButton size for inline info icons (`ghostMuted` alone draws it larger); inherited link Button in `VoterFileStep` (`size="inline"`); `ToggleGroupItem` pill constant (`FilterPillGroup`)                            |                                                                            |
| 3249 | hand-rolled pulsing placeholder (`Skeleton`)                                                                                                                                                                                                                                                                                      |                                                                            |
| 3292 | `xl:grid-cols-[41fr_31fr]` adds a breakpoint other than `lg:` (keep `lg:grid-cols-2`)                                                                                                                                                                                                                                             | the `fr` ratio itself                                                      |
| 4174 | raw `<a>` link inside a sentence in `LikelyVotersMeter` (`Button variant="link" size="inline"`), inherited from `CountsInfoModal`                                                                                                                                                                                                 |                                                                            |

## Follows the system (9)

| PR   | Why it is clean, or the trap in it                                                      |
| ---- | --------------------------------------------------------------------------------------- |
| 4049 | the pay block only moved                                                                |
| 4088 | replaces `bg-[#f5f5f5]` with `bg-muted`; `SidebarInset bg-muted` is what §9 asks        |
| 4119 | trap: old restyles in `SmsComposeStep` re-indented into a wrapper look like added lines |
| 4167 | `HeightTransition` is C-45, approved                                                    |
| 4147 | `ghostMuted` is C-44, approved                                                          |
| 4178 | no new UI off the system                                                                |
| 4028 | no new UI off the system                                                                |
| 4202 | copy only                                                                               |
| 4234 | logic only                                                                              |
