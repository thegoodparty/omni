# Design refactor: Chief of Staff and Campaign Manager

Scope: `packages/gp-webapp/app/dashboard/chief-of-staff/` (Serve home, chat, archive) and
`packages/gp-webapp/app/dashboard/campaign-manager/` (Win home, current and legacy).
28 UI files, 6,219 lines. The chief-of-staff chat (`ChiefOfStaffChatSurface`, `ChiefOfStaffChatBody`,
`FooterChatBar`, `ChatHistoryPopover`, `ChatListMap`, `ChatListProposal`) is also the Win Campaign Manager
chat (`CampaignManagerChatProvider.tsx:386`), so chat groups reach both products.

Paths below are relative to `packages/gp-webapp/app/dashboard/`. Line numbers are as of 2026-12-04.
CI floor (`check:design-system --list-restyled`, filtered): 20 restyled components, all included below.

Not in scope: `SupportHero.tsx` is not mounted (commented out in `chief-of-staff/components/DashboardContent.tsx:158`);
its findings (bold overline :26, 30px bold number :52, restyled Progress :61, hand-rolled card :24 and tooltip trigger :32)
are left until it is mounted again.

Ranked by places fixed per PR. Decision: **fix** (proposal or other), **new**, or **keep** (exception with end date).

| # | Job | Places | Proposal | Look change | Who | Decision |
|---|-----|--------|----------|-------------|-----|----------|
| 1 | Column width as raw px | 15 | `max-w-152` (608) and `max-w-180` (720) | None | Win + Serve | |
| 2 | Loading line | 7 | `Spinner` (small, centered) | Text becomes a spinner | Win + Serve | |
| 3 | Error and empty lines | 11 | `Alert variant="destructive"` for errors, `EmptyState` as it ships for empty | Muted text becomes a panel | Win + Serve | |
| 4 | Phone-only button shrink and `sm:`/`md:` breakpoints on home cards | 14 | `lg:` only; quiet buttons `size="small"` at every width | Buttons switch at 1024 not 640 | Win + Serve | |
| 5 | Home task card surface | 8 (+3 wrappers) | `ContentCard` as it ships (TaskCard, ManagerPromptCard); `Card` with no radius/border override for the TaskStack deck and ElectionResultHomeCard | Shadow, gradient and gray-300 border go | Win + Serve | |
| 6 | Card title and headline type | 6 | Card titles semibold (600) from the card; headline over the task 16px semibold | Sizes even out | Win + Serve | |
| 7 | Icon-only chat bar buttons resized by class | 4 | `IconButton size="medium"` (already 40px) | None | Win + Serve | |
| 8 | Overline / bold uppercase label | 3 | Drop (rule 19); popover group label `text-xs font-medium` as `AiChatHistoryPopover` | Label goes / softens | Win + Serve | |
| 9 | Suggested next step in chat (chip, card, checkbox card) | 4 | Chips: `FilterPill` look; cards: `RadioCardItem` look; checkbox card: C-08 CheckboxCard | Chips 12px to 14px, selected blue to tertiary | Win + Serve | |
| 10 | Mark done / Skip / Bring back as text links | 3 (+1 no-op class) | `Button variant="ghostMuted" size="small"` | Underline-on-hover link becomes quiet button | Win legacy + Serve archive | |
| 11 | Chat dock pill and fake input | 5 | Shared `ChatPill` + `AiIcon` as `shared/ai-chat/AiChatBar.tsx` | Gradient border and 15px text go | Win + Serve | |
| 12 | Chat drawer header | 3 | `DrawerHeader` and `DrawerTitle` as they ship, `Avatar` around the logo | Title 16px to 20px, border-b goes | Win + Serve (mobile) | |
| 13 | Chat transcript card frame | 2 | `Card` | Radius lg to xl | Win + Serve | |
| 14 | Briefing in progress banner | 1 | `Alert variant="info"` with `Spinner` | Ping dot becomes spinner, panel tinted info | Serve | |
| 15 | Archive filter pills | 1 (4 pills) | `FilterPill` as it ships | 12px bold to 14px, selected blue to tertiary | Serve | |
| 16 | Archive page header | 1 | `DashboardLayout navHeader` with back arrow (§8 step-in page) | Header comes from the shell | Serve | |
| 17 | Fine print at 11px | 2 | `text-xs` (12px) | 1px larger | Win + Serve | |
| 18 | Video crop switches at `md:` | 2 | `lg:` | Square crop until 1024 | Serve | |
| 19 | Drag-and-drop scrim `bg-background/80` | 1 | None fits; keep as a gap | — | Win + Serve | |

## Places

### 1 Column width as raw px
- 608: `chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx:1873, 1874, 1981, 2001, 2032, 2041`,
  `chief-of-staff/components/chat/ChiefOfStaffChatSurface.tsx:213`, `chief-of-staff/components/chat/FooterChatBar.tsx:78`,
  `chief-of-staff/archive/components/ArchiveContent.tsx:110, 127`
- 720: `chief-of-staff/components/DashboardContent.tsx:157`, `campaign-manager/CampaignManagerHome.tsx:57`,
  `campaign-manager/legacy/LegacyCampaignManagerHome.tsx:36`, `campaign-manager/CampaignManagerTasks.tsx:121`
- 360: `chief-of-staff/components/TaskStack.tsx:457` (`md:max-w-[360px]`, breakpoint goes in group 4)

### 2 Loading line
`chief-of-staff/components/TaskStack.tsx:327`, `campaign-manager/CampaignManagerTasks.tsx:150`,
`chief-of-staff/components/chat/ChatHistoryPopover.tsx:116`, `chief-of-staff/components/chat/ChatListMap.tsx:19, 88`,
`chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx:1725`, `chief-of-staff/archive/components/ArchiveContent.tsx:54`.
Already on the system for the same job: `CompactCardLoading` in `ReachTheRestOffer.tsx:54`, `managedPanelWidgets.tsx:246`.

### 3 Error and empty lines
- Errors: `chief-of-staff/components/TaskStack.tsx:337`, `campaign-manager/CampaignManagerTasks.tsx:152`,
  `chief-of-staff/archive/components/ArchiveContent.tsx:58`, `chief-of-staff/components/chat/ChatListMap.tsx:90`,
  `chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx:1850` (hand-tinted `destructive/10` panel with Retry)
- Empty: `campaign-manager/CampaignManagerTasks.tsx:156, 161`, `chief-of-staff/archive/components/ArchiveContent.tsx:65`,
  `chief-of-staff/components/chat/ChatListMap.tsx:92`, `chief-of-staff/components/chat/ChatHistoryPopover.tsx:118`
- Restyled EmptyState: `chief-of-staff/components/TaskStack.tsx:354` (`rounded-2xl border-components-input-border`)

### 4 Phone-only button shrink and off-`lg:` breakpoints
`chief-of-staff/components/TaskStack.tsx:71, 76 (QUIET_ON_PHONE, used at 554, 582, 612, 631), 78, 398, 457, 471, 596 (max-[399px])`,
`campaign-manager/ElectionResultHomeCard.tsx:18, 73, 77, 83, 99`

### 5 Home task card surface
- `chief-of-staff/components/TaskCard.tsx:72-73` `rounded-2xl border-grayscale-300 shadow-sm` + `from-primary/5` gradient (Win legacy home, Serve archive)
- `campaign-manager/ManagerPromptCard.tsx:46` same minus gradient, `p-5` (wrapped by `GetOnBallotCard`, `PersonalizeStoryCard`, `StoryReadyCard`)
- `chief-of-staff/components/TaskStack.tsx:422, 429, 440` `rounded-2xl border-components-input-border` (Serve deck)
- `campaign-manager/ElectionResultHomeCard.tsx:59` same as TaskStack (Win)
- `campaign-manager/LikelyVotersMeter.tsx` uses `Card` as it ships (reference)

### 6 Card title and headline type
`chief-of-staff/components/TaskCard.tsx:80` (18px 600), `campaign-manager/ManagerPromptCard.tsx:65` (20px 600),
`chief-of-staff/components/TaskStack.tsx:461` and `campaign-manager/ElectionResultHomeCard.tsx:65` (18px 500),
`chief-of-staff/components/TaskStack.tsx:403` (24px centered headline, Serve), `campaign-manager/CampaignManagerTasks.tsx:146` (14px muted headline, Win legacy)

### 7 Icon-only chat bar buttons
`chief-of-staff/components/chat/ChatHistoryPopover.tsx:70`, `chief-of-staff/components/chat/FooterChatBar.tsx:102, 126, 135`
(`size="small" className="size-10"`; 135 also repeats the default variant's colors)

### 8 Overline / bold uppercase label
`chief-of-staff/components/TaskCard.tsx:77` (`Overline`), `campaign-manager/ManagerPromptCard.tsx:48` (bold uppercase primary + sparkles),
`chief-of-staff/components/chat/ChatHistoryPopover.tsx:79` (bold uppercase group label)

### 9 Suggested next step in chat
`chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx:1952, 1988` (Badge restyled as a clickable chip, `bg-grayscale-50`),
`:1935` (raw button as option card, `hover:bg-grayscale-50`), `:1883-1884` (Label restyled as checkbox card, `bg-primary/5`).
Related Part 4: C-08 CheckboxCard (proposed).

### 10 Text-link card actions
`chief-of-staff/components/TaskCard.tsx:132, 142, 152`; no-op `rounded-full` at `campaign-manager/ManagerPromptCard.tsx:71`

### 11 Chat dock pill and fake input
`chief-of-staff/components/chat/FooterChatBar.tsx:76` (`bg-sidebar/95`), `:79` (`from-red-500 to-blue-500`), `:91-92` (`text-[15px]`, `sm:`),
`:86` (raw button, no focus ring), sparkles icon instead of `AiIcon`. Reference: `shared/ai-chat/AiChatBar.tsx`, `ChatPill.tsx`.

### 12 Chat drawer header
`chief-of-staff/components/chat/ChiefOfStaffChatSurface.tsx:142, 144, 148`

### 13 Chat transcript card frame
`chief-of-staff/components/chat/ChatListMap.tsx:77`, `chief-of-staff/components/chat/ChatListProposal.tsx:52`

### 14 Briefing banner
`chief-of-staff/components/BriefingDispatchBanner.tsx:16-19`

### 15 Archive filter pills
`chief-of-staff/archive/components/ArchiveContent.tsx:140`

### 16 Archive page header
`chief-of-staff/archive/components/ArchiveContent.tsx:109-124`, `chief-of-staff/archive/page.tsx` (no `navHeader`)

### 17 Fine print
`chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx:2032, 2041`

### 18 Video crop breakpoint
`chief-of-staff/components/chat/managedPanelWidgets.tsx:282, 283`

### 19 Drag scrim
`chief-of-staff/components/chat/ChiefOfStaffChatBody.tsx:1709`
