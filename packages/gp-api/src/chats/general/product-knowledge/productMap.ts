// The product map: what GoodParty.org's product does, where each part of it
// lives, and what the assistants can and cannot change from chat.
//
// WHY THIS FILE EXISTS. A quarter of everything candidates ask the Campaign
// Manager is a product question, and until this existed neither assistant had
// any description of the platform in its prompt. They guessed at menu
// locations they could not see, relayed stale web-search results about
// GoodParty back to GoodParty users, recommended two third-party canvassing
// apps to a candidate who already had our door-knocking tool, and named eight
// different support routes across fifteen sessions. (Campaign manager
// conversation audit, September 2026, section 3; the chief of staff audit
// found the same gap in July.)
//
// HOW TO CHANGE IT. This is one source of truth for both assistants, rendered
// into each prompt by productKnowledgePrompt.ts. Every nav tab in
// gp-webapp's DashboardMenu.tsx must have an entry here, and CI fails a PR
// that adds one without it (scripts/product-map-coverage.ts). Read
// docs/product-knowledge.md before editing.
//
// WHAT BELONGS HERE. Only what a user could see and act on: the name of the
// tab as it reads in the left rail, what they do there, and where things sit
// inside it. Not our architecture, not service names, not flag names. If a
// statement would be wrong the day a designer renames a button, it is too
// specific to be worth the staleness.

import { PLAN_PRICING } from '@goodparty_org/contracts'

const usd = (cents: number): string => `$${cents / 100}`

export type ProductMode = 'win' | 'serve'

export interface ProductArea {
  // The nav item id in gp-webapp's DashboardMenu.tsx, which the coverage
  // check matches against. Null for a real surface with no tab of its own
  // (door knocking and the website builder are both reached from elsewhere).
  navId: string | null
  // Exactly what the tab reads in the left rail. The assistant tells users to
  // click this string, so it must match the UI character for character.
  name: string
  path: string
  modes: ProductMode[]
  // One sentence, in the user's terms: what they do here.
  does: string
  // Notable things INSIDE the area, for the "where do I find X" questions
  // that made the assistant guess. Each entry names what it is and where it
  // sits on the page.
  inside?: string[]
  // Access note, when the area is not simply available: Pro, a payment, a
  // prerequisite. Stated as the user experiences it.
  gate?: string
  // A second nav entry pointing at an area already described above (the
  // account menu repeats Profile and Community). It still needs an entry so
  // the coverage check sees the id, but rendering it again would tell the
  // assistant the same thing twice under the same name.
  aliasOf?: string
}

// Areas both products share. Billing lives in Account Settings, which is the
// single most common escalation the assistants get wrong.
const SHARED_AREAS: ProductArea[] = [
  {
    // The rendered one. `campaign-details-dashboard` below carries the label
    // 'My Profile', but that menu item has no v2Category and the nav filters
    // it out, so no user has ever seen those words. What they see is this.
    navId: 'nav-dash-profile',
    name: 'Profile',
    path: '/dashboard/profile',
    modes: ['win', 'serve'],
    does: 'Edit your profile photo, party, bio, occupation, website, and campaign or office details.',
    inside: ['In the account menu, at the bottom of the left-hand menu'],
  },
  {
    navId: 'campaign-details-dashboard',
    name: 'My Profile',
    path: '/dashboard/profile',
    modes: ['win', 'serve'],
    does: 'The same profile page. This menu entry is filtered out of the nav and never renders.',
    aliasOf: 'Profile',
  },
  {
    navId: 'nav-dash-account',
    name: 'Account Settings',
    path: '/dashboard/account',
    modes: ['win', 'serve'],
    does: 'Your name, sign-in details, notifications, billing, subscription, and closing an account. This is where every payment and cancellation question goes.',
    inside: [
      'Edit details, on the first card, changes your first and last name',
      'Manage sign-in, next to it, changes your sign-in email, phone, and password',
      'Account Information, on the last card, shows your plan. On a one-time Pro or Team plan it shows the plan price, One payment and a Good through date that moves if the election moves, and the Outreach credit left, a Billing history button that opens the invoices in Stripe, and for the campaign owner on Pro an Upgrade to Team link. A campaign on the Free plan sees what Free includes, From $299 one payment, the $175 outreach credit and a See plans button. A subscriber who started before plans keeps Manage Subscription',
      'On Pro, a candidate sees a Texting opt-out list card under Texting Compliance. View list opens Texting opt-out list, the people who will not get their texts: anyone who replied STOP and anyone added by hand. Search for a voter by name or phone to add them; adding asks to confirm, and nobody can be taken off the list',
    ],
  },
  {
    navId: 'nav-dash-support',
    name: 'Get help',
    // Not a section: it ends the main nav on desktop and sits in the account
    // group on mobile. See SUPPORT_ROUTE in productKnowledgePrompt.ts.
    path: 'the bottom of the left-hand menu',
    modes: ['win', 'serve'],
    does: 'Opens the support chat, where a person answers billing, account, and anything that needs changing on their behalf.',
    inside: [
      'It opens the chat in place; there is no separate page to navigate to',
    ],
  },
  {
    // Same story as Profile: the rendered label is "Community Forum", in the
    // account menu. The 'community-dashboard' entry's "Community" label is
    // filtered out of the nav and never reaches a screen.
    navId: 'nav-dash-community',
    name: 'Community Forum',
    path: 'the GoodParty.org community on Circle',
    modes: ['win', 'serve'],
    does: 'A separate community site where candidates and elected officials talk to each other. It opens in a new tab and is not part of the dashboard.',
    inside: ['In the account menu, at the bottom of the left-hand menu'],
  },
  {
    navId: 'community-dashboard',
    name: 'Community',
    path: 'the GoodParty.org community on Circle',
    modes: ['win', 'serve'],
    does: 'The same community site. This menu entry is filtered out of the nav and never renders.',
    aliasOf: 'Community Forum',
  },
]

// Win: the candidate product. Home is the home tab.
const WIN_AREAS: ProductArea[] = [
  {
    navId: 'campaign-tracker-dashboard',
    name: 'Home',
    path: '/dashboard',
    modes: ['win'],
    does: 'The home tab, and where this chat lives, leading with the plan’s next task. While it rolls out, some candidates still see this tab named Campaign Manager, with the week’s top tasks listed under their progress.',
    inside: [
      'Opening the chat resumes their most recent conversation; New chat in the chat header starts a fresh one',
      'The clock icon in the chat box lists previous conversations, and each one can be reopened or deleted there',
      'Each reply carries a copy button and a thumbs up / thumbs down',
      'Rating a reply opens a bubble for an optional note; tapping the same thumb again takes the rating back',
      'The paperclip in the message box attaches a PDF, Word document, image, or text file to the message; dragging a file onto the chat does the same',
      'Pasting a link attaches it as a source the assistant can read',
      'A citation in a reply opens the document it points to, to the cited page when there is one',
      'Asking to turn a reply into a social post opens Voter Outreach’s social flow with the draft already written in, to review before you post it',
      'Asking the chat to reach voters gets an outreach card for one channel: a text, phone banking, door knocking or a social post. The card’s button opens that channel’s Voter Outreach flow with the audience and message filled in, to review before it goes out; a text or phone banking card opens on the message or script, its list already saved and picked, and Back goes to the list and the purpose; a text is paid for there, and is saved as a draft as it is written, so pressing the card again reopens it where it was left',
      'A text card can go to a random sample of voters instead of everyone, sized the way polls are, with the cost of each',
      'Once the deadline to get verified for texting has passed for a campaign that did not file and pay for Pro in time, the chat offers no text cards and suggests door knocking, robocalls, phone banking or social media instead',
      'Asking the chat to build a list of voters gets a list card with a Create list button; once pressed, the card turns into the list on a map',
      'A list shown on a map here has Draw shapes / Edit shapes beside Open list, which narrows that list to the shapes without leaving the conversation',
      'Asking how an earlier send did gets its numbers in the reply, and can leave cards for those sends that open each one in Voter Outreach',
      'Where What we heard is on, asking what voters said at the doors or on calls gets the notes from the campaign’s recent door knocking and phone banking in the reply, with the themes found in them',
      'Once election day has passed and the candidate has not said how it went, this chat opens on Home with How did it go? and three answers: I won opens the election result page on its congratulations, I didn’t win saves the result and replies with a thank you, a request for their feedback and a Take the 5-minute survey card that opens the feedback survey for candidates who did not win in a new tab, and Results aren’t final yet asks again in 3 days',
      'Until they answer, the first card on Home asks Did you win your race for <their office>? with I won, I didn’t win, and No results (it asks again in 3 days), in front of their tasks, and it stays there after the chat is closed',
      'Where it is on, a Potential votes card sits above the next task: potential votes out of the votes needed to win, counting 1 potential vote for every 5 voter contacts. Texts and robocalls sent, emails delivered, doors knocked, calls made and contacts recorded with a task all count; social post views do not. The question mark beside Potential votes explains how the votes needed to win is worked out and the 1-in-5 rule of thumb behind potential votes',
    ],
  },
  {
    navId: 'campaign-story-dashboard',
    name: 'Your Story',
    path: '/dashboard/campaign-story',
    modes: ['win'],
    does: 'The three Campaign Story questions (why you are running, your background, your positions), which the campaign and outreach plan is generated from.',
    inside: [
      'One Save in the page title bar commits every field at once; nothing saves until they press it',
      'Start over at the bottom clears the fields on screen but deletes nothing until they Save',
    ],
  },
  {
    navId: 'campaign-plan-dashboard',
    name: 'Campaign Plan',
    path: '/dashboard/campaign-plan',
    modes: ['win'],
    does: 'The campaign as a timeline of tasks in three phases (Launch, Active campaign, Get out the vote), with the full written plan under the Campaign strategy card at the top. Every candidate gets one; finishing the Campaign Story personalizes it. A task started from its own button (a text, a robocall, a call list, a social post, door knocking) is marked done on its own once that outreach is scheduled; outreach tasks have no Mark done, and outreach sent from Voter Outreach instead marks no task done, so that task stays open until skipped. Skip on the next task offers Show in 3 days (never past its due date) or, for anything but ballot access, Not for me; either can be brought back with Bring it back in the task menu. Tapping a task’s due date, on the plan or on Home’s card, opens When do you want to schedule it?, a calendar to move the task to another day (Move to the new day); a text or robocall can only move to 2 days out or later, nothing moves past Election Day, and dates set by the election (Election Day, registration and voting deadlines) stay put. A moved task stays on the plan even after the next weekly set of suggestions arrives. While it rolls out, some candidates still see the earlier page: the plan with their tasks grouped by phase below it.',
    inside: [
      'In the written plan, one info button beside the Press & Media Outlets heading opens the source links for every outlet listed, each page once. The PDF lists those links under Sources.',
    ],
    gate: 'No gate. A candidate with no Campaign Story still gets a campaign and outreach plan, just a generic one, and completing the story regenerates it from their own answers.',
  },
  {
    navId: 'outreach-dashboard',
    name: 'Voter Outreach',
    path: '/dashboard/outreach',
    modes: ['win'],
    does: 'Build and send outreach to a voter audience, and see the history of what has gone out.',
    inside: [
      'Five channels: SMS, Robocall, Social media, Phone banking, and Door knocking',
      'Door knocking opens its own page rather than a flow here',
      'Each channel tile shows its price: $0.035/text, $0.045/call, $0.01/email, and Free for social media, phone banking and door knocking. Where per-campaign pricing is on, the email tile reads 1¢ each, 50¢ minimum',
      'Where per-campaign pricing is on, the top of Voter Outreach is headed Send outreach, with Outreach credit and the balance beside the title, or under it on a phone, and no texts estimate; the history below is titled Your outreach, and an empty value in it shows a dash. Review for a text, robocall or email is headed Review and pay and shows Cost, the outreach credit taken off it (the row names the credit left after the send) and the Total. A send the credit covers has nothing to pay; a bigger one pays the rest by card. On a text, Schedule outreach or Complete purchase is in the footer beside Back, and the payment details sit above Preview message. There is no Add credit button. The screen after booking shows the credit used and Charged today',
      'To add turfs to a door knocking outreach, open it in the outreach history and press Add turf beside Turfs in this outreach. The new turfs use its list and talking points',
      'Each channel starts by asking who to reach, which reads from your saved lists',
      'On a text, who to reach shows the list, Message and the voter count with its price, Each message costs, and a Texting opt-out list button that opens the opt-out list right there. The count leaves out people on the opt-out list and counts a phone number shared by several voters once. Back returns to who to reach with your choices kept',
      'A text asks for the message before the date it goes out: purpose, who to reach, message, date, then review and pay. Where the text preview is on for a candidate, an image attached on the message step shows there with Crop and Remove image under it: press Crop to drag the corners and choose what voters see, then Done (a GIF is used whole), then a Does this look right? step shows the message and image as they appear on a phone, between the message and the date; Back goes to the message and Continue goes on to the date. Review and pay shows the same phone',
      'On a new text, the bar under the message has Bold and Italic, which style the words you select, and an emoji button. Texts have no real formatting, so styled words are sent as lookalike letters, which count as 2 characters each. Your name, a link, the Paid for by line and the opt-out line cannot be styled. An emoji goes in where the cursor is',
      'Where texts are reviewed automatically, a text that is not cleared goes to our team instead of sending. The details drawer shows what to fix above Edit message, and an email says the same with the send date. Fix it with Edit message and the new wording is checked again. Once our team approves the text, the note goes away. If it is still not cleared when its send window closes, it does not send: it is canceled, your payment is returned, and an email asks you to pick a new date. A text that is cleared needs nothing from you',
      'Where automated text review is on, pressing Continue on a text’s message, and Continue in Edit message, checks the text first. If something is not allowed, a red notice reads Fix this before you continue, says what to change, and keeps you on the message until you change it. If the check is unsure, a blue notice reads Take another look and says what to double-check; press Continue again to go on. If the check cannot run, you go on without a notice',
      'Where the text preview is on for a candidate, a scheduled text’s details drawer shows its message as the phone preview, with the image and the first name filled in, and has an Edit message button above Cancel text. It opens What do you want to change? with the message and Cancel to go back to the drawer, then its preview, with the image shown but not changeable, and Save changes updates the text. Once the text is queued for sending the button goes away and the drawer says so',
      'Where the text preview is on for a candidate, a scheduled text can be tried out before it sends. The screen after booking and the text’s details panel in the outreach history both have a Send a test box: your own number is filled in, Add a number allows up to five, each added number has a remove button, empty added boxes are ignored, each number shows whether it was sent or is not a cell number, and a line above says how many numbers the test reached. A text still being set up asks you to try again in a minute',
      'Picking an event invite for a text, phone banking or door knocking asks for the event date, start time and place first, and the draft writes them in',
      'A text or robocall can be written and saved before upgrading to Pro: build it, save it, and finish it once you can send',
      'On Pro, a text or robocall saves as a draft while you build it, from the message on. Exit keeps it and says Draft saved. You can keep several drafts per channel, so the SMS and Robocall tiles always start a new one; open a draft from its row in the outreach history to finish it',
      'Where text results are on for a candidate, opening a sent text in the outreach history lists what voters replied under Responses, with how many replies there are. Where What we heard is also on, a Download beside the count saves a spreadsheet of the replies: when each came in and what it said, with no names or phone numbers. Download is also on What we heard for a text. Only an owner or campaign manager can download it',
      'A saved one waits in the outreach history, labeled with what it still needs: Pro needed, Verification needed, Verification in review or PIN needed. Once nothing is in the way it reads Draft, dated for the day you planned to send it. A saved text reads Texting closed once the deadline to get verified for texting has passed',
      'Texting needs campaign verification filed and Pro paid for by 19 days before the general election. After that deadline, a campaign that missed it sees the SMS tile marked Not available for this campaign, and Robocall, Social media, Phone banking and Door knocking stay open',
      'Click that row to reopen the flow and pick up where you left off, or delete it from there. On Pro, a reopened text can go back to change its message, image or list; a reopened robocall can change its list and send date, and a new recording means starting a new robocall',
      "Each row in the outreach history (Your outreach) has a More actions menu, and the details panel has a menu beside its close button with Duplicate. Duplicate opens a new outreach of the same kind with its list, name (Duplicate - and the original name) and message or script filled in, so you can change who it goes to or what it says; the send date is never copied, and a copy is a new outreach, so a text goes through review again. Duplicate works on texts, robocalls, phone banking lists, emails, social posts and door knocking (a door knocking copy keeps its voter list and talking points, and you draw new areas on the map); a robocall copy keeps its script and callback number but needs a new recording, and an email copy keeps its subject as it was. The row menu also has Move to archive on a finished or canceled outreach, Restore from archive in the archived view, and the same actions as the bottom of that outreach's details panel, such as finishing or deleting a draft, Edit message, Cancel text, Continue calling and Mark outreach done",
      'On Pro, a robocall you take to the payment step and leave without paying goes back to your drafts, so it stays in your outreach history to finish later',
      'On Pro, a social post saves as a draft once you leave the message, and phone banking once you leave the script. Exit keeps it and says Draft saved. Open it from its row in the outreach history and press Finish post or Finish outreach to pick up on the step you left. On the Free plan, leaving these asks to discard your changes',
      'On Pro, door knocking saves as a draft once you pick a goal, with the turfs you have drawn. Exit keeps it and says Draft saved. Open it from its row in the outreach history and press Finish outreach to pick up on the step you left; nothing is bought until you press Create outreach. On the Free plan, leaving asks to discard your changes',
      'A robocall whose payment did not go through reads Payment failed in your outreach history; open it to update your card and resend, reusing the same recording and audience, and pick a new send date',
      'On the Free plan, one saved text and one saved robocall at a time; on Pro, as many as you like. A draft nobody edits for 90 days is removed, unless it is planned for a day still to come',
      'SMS and Robocall take a promo code on their payment step, in a Promo Code box above the card details. A code that covers the whole cost schedules the send with no card',
      'Some campaigns with a November 3, 2026 election are offered a free election-eve robocall, shown as a Free offer label on the Robocall tile and as the first task card on Home. It calls the landline voters in precincts chosen for the campaign, up to about 8,800 calls, on November 2. Under the purpose Encourage voters to vote on election day, the Free offer list sits above Recommended for you and can’t be edited; the date comes filled in and the payment step shows $0 with no card needed. It can be used once, it ends once the campaign books any robocall, and it ends after Election Day',
      'Phone banking and Door knocking offer Hear from voters as a goal. The flow asks what question to put to people, and the call script or door card is written to ask it',
      'Email, where it is turned on for your campaign, is a sixth channel. It sends one message by email to voters who opted in to hear from you, with the same steps as a text',
      'Email asks for the goal, then who to reach, what to say, how it should look, when to send, and review and pay',
      'An email is written in a layout: Short (an optional photo, a headline, a few lines and an optional button), Long update (a headline, then several paragraphs broken up with subheadings, an optional photo under the headline and an optional button) or Personal letter (paragraphs signed off in the last one, and an optional button outlined in the link color). In every layout the photo can go at the top or the bottom. Any layout works with any of the colors',
      'The email is written in two steps. What do you want to say? has Subject, an optional Headline (the big heading at the top of the email) and Message, with Write and Preview tabs on the message. A photo is added in the message box, where it can be replaced, removed or moved to the top or the bottom of the email. How should it look? has the layout, the colors and an optional Button (text and link), with the preview of the real email under them. In the message a blank line starts a new paragraph, and a line starting with ## becomes a subheading. Anything you write works in every layout, and switching layouts keeps everything you wrote',
      'Where the new email editor is turned on for your campaign, a new email is written on the email itself instead: a top photo, a headline, your message, a second photo, a second message, a button and your signature, always in that order. Everything but the subject and the first message is optional. Click or tap any part to fill it in; a photo opens to crop it to 3:2 or keep it whole, and the button opens a box for its words and link. Color above the email picks one of eight colors for the button and the profile link. Draft it with AI and Regenerate write the subject, headline and both messages, never the button. The signature is your name, what you are running for and an optional signature image, with a link to your public profile that GoodParty adds. There is no separate How should it look? step, and Send a test to myself is at the top of the email on the review step',
      'The AI draft fills the form when you open the What do you want to say? step, never over what you typed. Picking a tone rewrites it in that tone right away, Regenerate writes a new draft, and Improve with AI polishes the text in place; Undo brings back what you had. A drafted button needs its link filled in before you go on. With Write my own message as the goal there is no AI draft: you start blank, and a tone or Improve with AI polishes only what you wrote',
      'Who to reach starts on Everyone with an email, all the people you can email, with how many there are. You can pick or build a saved voter list instead, the same way as for a text or robocall; each saved list in the picker shows how many people in it have an email address. Only people you imported with an email address can get email. That they agreed to get email is confirmed once, when you import them, not on each send',
      'Where Import contacts is on and the campaign has Pro, Import contacts on the who to reach step imports a CSV file without leaving the email: the same steps as Import contacts (the file, which column holds each detail, then a name and that these people agreed to hear from you, including by email). Once the file is up the email goes straight on to what to say, to the list you picked or to Everyone with an email, while your contacts are added. The email is saved as a draft as soon as the file is up, so you can leave and pick it up from the outreach history. Until your contacts are added, a line under every step says Adding your contacts with how many so far, and you can’t pay yet, so the count and price are exact; review counts again once they are added. An import started from the Contacts page holds payment the same way, except one that didn’t finish, which shows as Failed in Import history with Try again. Rows that need your review don’t hold the email: the line says how many need your review and aren’t in this email yet, and links to that import’s page in Import history, where you settle them. If the import doesn’t finish, the line says so and links to that import’s page, where Try again is',
      'The voter file has no email addresses, so a list with no one you imported with an email address says no one in the list has an email address yet and can’t go on to payment',
      'People who unsubscribed and addresses that can’t take mail are left out. When a list has more people than the send can reach, the step shows it as, for example, 1,000 of 4,800, and the people your campaign has emailed least recently come first',
      'The first email send reaches up to 1,000 people. Each send that stays clean raises the limit for the next one, and the review step shows how many your next send can reach',
      'An email costs 1 cent for each email sent, with a 50 cent minimum. Your card is held when you confirm, and you are charged for the emails that went out. A send that sends nothing is not charged',
      'An email scheduled more than 3 days out holds your card 3 days before it sends. If that card is declined, the email’s page says We need a card and takes a new one there; once it goes through, the email still goes out at its time. With no new card by then, it does not go out and you are not charged',
      'A very large or long-paused email send that cannot finish before your card hold runs out, at least 30 hours after its send time, stops there. It shows as Sent with how many of your voters it reached, and you are charged only for those',
      'Once an email starts going out, its page shows Results: how many were sent, delivered, opened, clicked, bounced and marked as spam, each with its share of the emails sent. The numbers lag the send and keep growing for a while after the emails go out, since opens and clicks come in as people read them. Opened shows as approximate because some email apps, Apple Mail among them, open every email on their own, so it can count people who never read it. Results are counts only; the page does not list who opened or clicked',
      'Sending an email needs Pro',
      'For everyone with an email, or the list picked, the who to reach step shows the most the email can cost and the price of each email',
      'In the outreach history an email reads Scheduled, Sending or Done, and its row shows how many people clicked and the click-through rate. Opening a sent email shows its Statistics (delivered, not delivered, clicked, opted out, opened and marked as spam) and the email itself. The channel filter has Email once you have one',
      'An email left before paying is saved as a draft in the outreach history. Open its row and press Schedule email to pick up where you left off, on the first step still to finish, with everything you wrote, the list and the send time kept. If the list was deleted it asks who to reach again, and a send time that has passed becomes As soon as it’s paid',
      'Replies to an email go to the address shown on the review step. To change it, use the change link there; the new address is confirmed from an email sent to it',
      'Every email has an unsubscribe link, and people who unsubscribe are left off later sends from your campaign. A send that many emails bounce or that people mark as spam pauses while we review it',
    ],
  },
  {
    navId: 'win-contacts-dashboard',
    name: 'Voter Data',
    path: '/dashboard/contacts',
    modes: ['win'],
    does: 'Browse the district’s voter file, filter it, and save lists to use for outreach.',
    inside: [
      'Saved lists live HERE, on the lists index below the district stat card. This is the answer to "where are my lists" and it is not under Contacts',
      'Create new list is in the top bar of the page',
      'Filters cover voter likelihood, party, age, phone on file, prior contacts made, support status, and precinct, among others',
      'Voted in election is a filter: Yes is anyone who told your campaign they already voted or who voted early or by mail, and No/Unknown leaves them out. Early and mail votes update daily, and some states do not report them, so No/Unknown can still include voters who have voted. Recommended lists already leave out voters who have voted, and a voter’s card says Already voted from the same sources. Door knocking offers the same filter when building a list',
      'The district stat card carries projected turnout and voters needed to win',
      'Recommended voter lists sit above the saved lists: ready-made audiences (voters who have not heard from you, persuadable independent-leaning voters, your supporters to invite or turn out) with a Details view and a Send outreach button, no saving needed',
      'Send outreach on any list, saved or recommended, opens Choose a channel, then that channel’s outreach flow with the list already picked',
      'A campaign offered the free election-eve robocall sees a Free election-eve robocall section above Recommended voter lists. Its list goes straight to the robocall flow, and once saved it is named Promotional robocall: landline voters in selected precincts and can’t be edited; Duplicate to edit makes an ordinary list, which is not free',
      'Opening a list shows its filter summary and outreach history, never a table of individual voters',
      'Opening a list also shows a map of where its voters are',
      'Draw shapes on that map to narrow the list to one or more parts of the district',
      'The create-list flow asks for those shapes too, between the filters and the name, and it can be skipped',
      'Shapes can be added, renamed, recoloured, redrawn or deleted until the list has been used for outreach',
      'A voter’s record can carry What they told us: what they said at the door or on the phone, the issues they raised, where they stand on each and what they want, and any accepted tags. It is being rolled out account by account',
      'Where Import contacts is on (it is being rolled out campaign by campaign) and the campaign has Pro, Import contacts in the top bar of this page brings in a CSV file of people, such as supporters, volunteers or event sign-ins, up to 25 MB: choose the file, pick which column holds first name, last name, email, cell phone, landline, address, city and ZIP (first and last name are required, anything else can be left out), then name the upload and check that these people agreed to hear from you, including by email',
      'An imported person found in your voter file is matched to that voter, and anyone not found is added as a new contact. Rows we are not sure about wait for you to answer and are not added until you do. An upload does not create a list',
      'New contacts an upload added are counted next to your voters, never inside them: the district stat card shows Voters in your district (voters only) and New contacts added, the All voters list becomes All voters and contacts with both counts, and search results and their record say Not in your voter file. Filters on voter data, like party or voter likelihood, leave them out. Create new list has a Source filter, Voter file or Imported, to pick either',
      'Where Import contacts is on and the campaign has Pro, Create new list, in Voter Data and when picking an audience for outreach other than door knocking, has an Imported in filter: each of your imports by the name you gave it. Picking one or more keeps the people any of them brought in, together with the other filters. In an email, Who do you want to reach? also lists your imports by name with how many of their people have an email; picking one uses a list of that import, saved under its name the first time, and Upload contacts there picks the new import and goes on to writing',
      'Send outreach counts new contacts with a phone or address too, and names them apart, as in Message 8,912 voters and 198 new contacts added',
      'Where Import contacts is on and the campaign has Pro, Import history, opened from the Import history row in the Your imports section below the universe card once there is an import, lists every file you have imported with its status: Processing, Needs input, Complete or Failed. When an import needs your input, or the latest import failed, the page with Import contacts opens with an alert that links to it. A Failed upload says what went wrong and offers Try again. Opening one shows how many rows were already in your voter file, how many were added and are not in your voter file, rows that need your input, skipped, and missing a first or last name. Skipped and Missing a first or last name, when there are any, open those rows with each one’s row number in the file, and Download these rows saves them as a CSV to fix and import again. Rows that need your input each offer Same as a person we found, Someone else (search by name, phone or email for the right person when none we found is them), New person or Skip this row, with Accept all likely matches, then Save my answers or Decide later. Below them, Processed rows can be searched by name or email and filtered to All, In your voter file or Not in your voter file (the people the upload added because no voter was a close enough match), and opening one shows the person in a sheet over the page, where Change match acts on that row',
      'Where Import contacts is on and the campaign has Pro, an import that is not still processing can be undone from its page with Undo import. It removes the new contacts only that import added and the details it gave everyone else, and takes the import off Import history. Notes and activity logged on the contacts it removes no longer show, which it says before you confirm. To confirm, type UNDO in the box and press Confirm undo',
      'Where Import contacts is on and the campaign has Pro, a voter’s record shows their email, and under the address, email, cell phone and landline says where each came from: an upload by name, which opens that upload with this person’s row open, or the voter file. Change match is on an import’s page, not the record: opening a processed row there, or following that link, shows the record with Change match, which points that row at someone else, a new person or nobody; notes and activity stay with the record they were logged on. The record’s activity feed lists each upload that added or changed their details',
    ],
    gate: 'Filtering the voter file needs the Pro upgrade, and so does seeing which precincts it covers. Without Pro the page still shows district aggregates and a blurred preview. Import contacts and Import history are Pro only.',
  },
  {
    navId: 'race-opponent-dashboard',
    name: 'Know Your Opponent',
    path: '/dashboard/race-opponent',
    modes: ['win'],
    does: 'Opposition research on the other candidates in the race, starting with a pass on the candidate’s own public record.',
    inside: [
      'Without Pro the tab lists the other candidates who filed for the seat, with party and whether they are the incumbent, each with a lock that opens the Pro upgrade. When no one else has filed, or the race has no filing data yet, it says so. Either way a locked card below lists what Pro adds: a brief on every opponent, even before they file, a threat level for each and ways to stand out, with Unlock with Pro',
    ],
    gate: 'The research is Pro only. Without Pro the tab shows who filed for the seat, and each candidate’s lock and Unlock with Pro open the Pro upgrade.',
  },
  {
    navId: 'public-profile-campaign',
    name: 'Public Profile',
    path: '/dashboard/public-profile',
    modes: ['win'],
    does: 'Edit the public page voters see, including its own "Why I’m running" and priorities.',
  },
  {
    navId: null,
    name: 'Candidate website',
    path: '/dashboard/website',
    modes: ['win'],
    does: 'The build-your-own campaign website, which is being discontinued. It is no longer in the left rail and nothing on the dashboard links to it.',
    inside: [
      'Do not suggest starting a new site here. If they ask, say the feature is being discontinued',
      'A candidate who bought a domain through us is asked to transfer it to another provider, from the notice on their dashboard and the Transfer button on Profile',
      'An existing site can still be edited at app.goodparty.org/dashboard/website',
      'Custom domain setup and its DNS instructions are under the site’s Domain settings',
    ],
  },
  {
    // The nav id belongs to a placeholder that holds the Voter Data slot
    // for the moment before we know whether the org is a campaign.
    // Describing it as a second "Voter Data" tab would be wrong: what a
    // candidate can actually reach here is the upgrade flow.
    navId: 'upgrade-pro-dashboard',
    name: 'Pro upgrade',
    path: '/dashboard/pro-upgrade',
    modes: ['win'],
    does: 'Upgrade to Pro, which is what unlocks filtering the voter file and Know Your Opponent.',
    inside: [
      'One flow: the candidate answers whether they have filed, gives their campaign EIN and their campaign filing details (plus a candidate profile if they have not written one), then pays',
      'Under the list on the first screen, Missing any of these? Talk to our team opens our contact page on goodparty.org in a new tab. On the filing details step, Have questions? Talk to our team opens the same page. On the EIN step, No EIN yet? Talk to our team opens our contact page on goodparty.org in a new tab. A candidate who has not filed yet sees Have questions while you wait? Talk to our team, which opens the same page',
      'Candidates who were already Pro without filing details on record add them under Campaign verification',
      'The same flow can open inside a text or robocall you are building, so upgrading does not lose the work',
      'The Welcome to Pro screen shows the receipt, with the card used and a download. With the new plans it is the one-time plan payment, and the invoice also appears under Billing history in Account Settings. A subscriber who started before plans sees the $10 monthly charge',
    ],
  },
  {
    // No tab: reached from the sidebar banner, the phone top bar's Upgrade
    // chip, the Account page, and "See all plans" in the Pro and Team pitches.
    // Only exists while the per-campaign pricing flag is on.
    navId: null,
    name: 'Plans',
    path: '/dashboard/plans',
    modes: ['win'],
    does: 'Compare the Free, Pro and Team plans and see which one the campaign is on.',
    inside: [
      'A table compares what each plan includes (stacked cards on a phone). Each plan is one payment for the campaign',
      `Free costs nothing. Pro is ${usd(PLAN_PRICING.proCents)} and Team is ${usd(PLAN_PRICING.teamCents)}, each paid once for the whole campaign`,
      `Pro and Team include ${usd(PLAN_PRICING.includedCreditCents)} in outreach credit for texts and robocalls. Team adds logins for teammates`,
      `Joining Team from Pro costs the ${usd(PLAN_PRICING.teamCents - PLAN_PRICING.proCents)} difference, and the outreach credit comes along`,
      'When the campaign agent drafts a text or call on the Free plan, the card shows the draft message, who it goes to and the send date when the agent suggests one. It has two buttons. Edit (or the message itself) opens the outreach flow with the draft, and the Pro pitch comes up when they try to send. On a text, Join Pro to send opens the flow with the Pro pitch over it; on a call, it opens the Pro pitch on its own. Both pitch Pro, whatever the race size',
      'The current plan is marked, and its button is off',
      'Pro and Team each have a button that starts the upgrade. A Pro campaign pays only the difference to join Team',
      'Under the plans, Have questions? Talk to our team opens our contact page on goodparty.org in a new tab',
    ],
    gate: 'No tab. Reached from the Upgrade banner in the left rail, the Upgrade chip in the phone top bar, the Account page, and See all plans in a Pro or Team pitch. Only for campaigns on per-campaign pricing.',
  },
  {
    // No tab: candidates reach this from the membership status shown at the
    // bottom of the left rail (or, on a phone, in the top bar), and from the
    // end of the Pro upgrade flow.
    navId: null,
    name: 'Campaign verification',
    path: '/dashboard/campaign-verification',
    modes: ['win'],
    does: 'Register a Pro campaign with the phone carriers, which is what makes texting possible.',
    inside: [
      'Campaign filing details: the committee name, the filing link, and where to send the PIN',
      'Carrier review takes about 1 to 2 weeks, then a PIN arrives to finish it',
      'Once verified, the membership status at the bottom of the left rail (on a phone, in the top bar) reads Schedule your text. It opens the text the candidate saved, or starts a new one',
      'The deadline to get verified for texting is 19 days before the general election. A candidate who has not filed and paid for Pro by then cannot get verified for this campaign. They can still save their filing details. Door knocking, robocalls, phone banking and social media stay open',
    ],
    gate: 'No tab, and not every candidate is offered it. Filing details can be submitted before paying, but carrier registration only starts once Pro is paid for.',
  },
  {
    // No tab: the dashboard sends a candidate here once their election date
    // has passed and they have not said how it went.
    navId: null,
    name: 'Election result',
    path: '/dashboard/election-result',
    modes: ['win'],
    does: 'Where a candidate says whether they won, once their election day has passed.',
    inside: [
      'From the day after election day, the first page they open other than Home brings the candidate here, once each time they open the browser, to answer Did you win your race for <their office>? with I won, I didn’t win this time, or Results aren’t final yet. Home asks the same question in this chat instead, and whichever they answer first counts. Home also keeps the question as its first card, in front of their tasks, until they answer',
      'The X at the top right closes the page without answering and goes to Home, where the question is still waiting',
      'Results aren’t final yet, on this page or in the chat, stops both asking for 3 days, then they ask again',
      'A candidate who has Pro, or had it at any point in the campaign, who won sees Congratulations, you won! with their office for a few seconds (Continue skips it), then Get ready to serve <their place>, with a short video (Who gets the mic) on who speaks at public comment and why hearing from the whole district matters, three points (You’ll represent all of <their place>, Hear from more than the loudest voices, Ask about what you ran on, naming their campaign’s first issue), a note that once sworn in their chief of staff adds a briefing before every meeting, and one button, Start preparing to serve. It sets up their office and opens the setup for it, starting with Does this look right? on their office, party and term; leaving partway, the dashboard brings them back to it until they take the pledge at the end',
      'Some winners get a shorter welcome in place of that setup, and the dashboard brings them back to it until they press Done at its end. For them I won opens the welcome right away, without Congratulations, you won! or Get ready to serve. It has up to six steps, shown in a bar along the top (You won, First meeting, Meeting Briefing, Priorities, Residents, Recap); a step with nothing to show is left out. You won opens on Well done, <first name>. You won! and counts the People who voted for you, then the People you now serve (only the second when no vote count is on file). First meeting says It looks like your first <body> meeting is <day and time>, with Does that sound right?, Yes, that’s it and That’s not right. Yes shows the meeting with six ways to add it to a calendar (Google, Apple, Outlook, Microsoft 365, Yahoo, or an .ics file); That’s not right lets them change the month, day and time, which is saved so their Meeting Briefing follows it, or say I don’t know yet. Meeting Briefing says their first one should be ready around 2 days before the meeting and asks Want a reminder via text when it’s ready?, with That’s okay and Remind me',
      'Priorities, usually the fourth step of that welcome, opens on Let’s get another win under your belt and shows a few issues (what they ran on, or issues important to their community), each with Resident interest (High, Medium or Low) and Time to first win (Weeks, Months, or A year or more); they pick one and press Start with this, and it becomes their first priority, listed first on Priorities. Residents, usually the fifth step, shows a map that moves between places where residents have said something, one short comment at a time (left out where the district has none). While the comment on screen is not a real resident’s own words, a line under the map says *Comment synthesized from real data in similar locations. Then it offers a civic panel: Most officials only hear from the loudest voices, with Skip for now and Yes. Where it can, that offer says their first question could be about the priority they picked. When the issues are still being found as they get to Priorities, Residents comes first and Priorities follows it once the issues are there; if they still are not, the welcome goes on to the Recap without it, and they can pick priorities later on Priorities. Whichever of the two comes last opens on One last thing. Yes shows Here’s the text we’ll send, the same invite the Civic Panel page sends, as a text message with Edit message and Pick a day (the first name in it is a small pill that cycles through sample names; pressing it says Each resident sees their own first name), then When should the first invites go out? with Tomorrow (or Monday), the next Tuesday or Thursday, After I’m sworn in, or Another day, which shows one date with an Earlier day and a Later day arrow (weekdays only, up to 30 days ahead), and Set it up. That starts the same civic panel as Build my civic panel on the Serve home. When After I’m sworn in is more than 30 days away, nothing is sent yet: the choice is saved, and once that day is within 30 days the dashboard asks Ready to invite residents to your civic panel?, with Not now and Send the invites, which is what sets the civic panel up. Recap ends on You’re all set with what happens next and Done, which finishes setup and opens the Chief of Staff home. The welcome has no pledge step and does not ask for their term: from the next day the dashboard asks them to add their term dates, or to confirm the ones found in public election records (Confirm your term dates). Back, or the bar along the top, returns to an earlier step',
      'That welcome is opening to winners a group at a time, and never to a winner whose party is Democratic or Republican or who has no party on record; every other winner gets the setup that starts with Does this look right? and ends on the pledge',
      'A candidate who never had Pro who won sees Congratulations, you won! with One ask before you take office, a Take the 5-minute survey button that opens a GoodParty.org feedback survey about their campaign in a new tab, and Back to dashboard. Their result is saved and nothing else changes',
      'A candidate who did not win sees Thank you for running, with We need your feedback, a Take the 5-minute survey button that opens a GoodParty.org feedback survey in a new tab, and Back to dashboard. A Pro candidate whose subscription is still active also sees Manage subscription there, since it keeps renewing until they cancel it',
    ],
  },
  {
    navId: 'nav-dash-team',
    name: 'Team',
    path: '/dashboard/team',
    modes: ['win'],
    does: 'Invite campaign staff and manage who has access. In the account menu, and candidate campaigns only.',
    inside: [
      'Only the owner can remove members or change roles',
      'A member can also leave on their own: Leave campaign in the sidebar of their volunteer view',
      `On campaigns created after plans launched, inviting people needs the Team plan. Invite opens the Team pitch (${usd(PLAN_PRICING.teamCents)} from Free, ${usd(PLAN_PRICING.teamCents - PLAN_PRICING.proCents)} from Pro), and after paying the invite drawer opens. Only the owner can buy the plan. Older campaigns invite on any plan`,
    ],
  },
]

// Serve: the elected-official product. Chief of Staff is the home tab.
const SERVE_AREAS: ProductArea[] = [
  {
    navId: 'chief-of-staff-dashboard',
    name: 'Chief of Staff',
    path: '/dashboard/chief-of-staff',
    modes: ['serve'],
    does: 'The home tab, and where this chat lives, leading with one task at a time: the get-started cards first (with the civic panel card between them where the civic panel is on), then the week’s meeting, agenda and community issue tasks by due date.',
    inside: [
      'Where the civic panel is on, setting up a new office walks through a short story on a street map of the district before landing here: how many people you represent (each dot stands for a group of residents), that most of what officials hear comes from the loudest voices, that you hear from every part of your community (the info button beside it says we aim to hear from every age group, neighborhood, race and gender in your district), and the loop of Ask residents, See what matters most, Vote with what you learned and Tell them what you did. Then you pick your priorities and take the pledge, whose Meet your Chief of Staff button opens this tab. The dots near the middle and the ones that fill in are an illustration, not real residents or real outreach',
      'The task in front has its main button, Mark done, Ask about this and Skip; finishing or skipping it brings the next task forward',
      'Ask about this opens a new chat with your Chief of Staff about that task. The civic panel cards do not have it, since their own button already opens a conversation, except Hear from all of <your place>, not just the loudest voices',
      "Two get-started cards: Get the staff most local offices don't have, which opens this chat to meet your Chief of Staff, and Get help focused on what you care about, which opens it to share your priorities. A new official always sees Get the staff most local offices don't have first, until they open it or skip it; chatting from anywhere else does not count. They have no Mark done or Ask about this; they leave on their own once you have opened the first one, or shared your priorities",
      'Meeting your Chief of Staff, from that card or on your first chat, it says what it does and asks what you want to start with, with four cards: See what matters in your community, Build my civic panel (Hear from your constituents once your civic panel is set up, or where the civic panel is off), Get ready for your next meeting, and Something else, which opens a box to write your own. All four are checkboxes: pick one or more and press Start (with Something else picked, Start waits until you type something). One pick works on its own: Build my civic panel starts setting up your civic panel in this chat, each other step starts that conversation, and Something else sends what you wrote. Picking more than one sends them as one message, and your Chief of Staff starts on the first, says it will come back to the rest, and moves to the next one once you are done with it: the steps in the order shown, then what you wrote last. None of them finishes the get-started card. A new chat from the chat bar shows the same cards',
      "Where the civic panel is on, the card right after Get the staff most local offices don't have (the first card once that one is done or skipped), under Your civic panel, is Hear from all of <your place>, not just the loudest voices: residents from every part of your district, matched by age, gender and race, free in early access, with an illustration above it of residents filling in a civic panel (the same for everyone, not your civic panel). GoodParty builds your civic panel for you. Build my civic panel on the card (or the same card under your Chief of Staff’s introduction) opens this chat, which explains it: a group of <your place> residents from every age group, neighborhood, gender and race who said yes to hearing from you, that you can turn to whenever you want to hear from the whole city: before a big vote, while shaping a policy, or to understand an issue more deeply; your part is approving one invite, we send it by SMS to residents across <your place> in your name and gather everyone who says yes, and it is free in early access. It then offers Review the invite, How does it work? and Not now. How does it work? opens with Who gets the mic, a 1 minute video in the chat (you press play; it never plays on its own) on why public comment speakers don’t reflect the whole community and how a civic panel does, then says we send an SMS invite to residents from every part of <your place> in your name and anyone who replies JOIN takes a seat, the civic panel has <goal> seats split to match <your place> by age, neighborhood, gender and race, results wait until every group has answered and are balanced to reflect all of <your place>, and members hear from you about once a month and can text STOP to leave. It then offers Review the invite and Not now. Review the invite opens the text flow on just the message right away, and leaves a card in the chat, Your civic panel invite (Text to <your place> residents), whose Review the invite opens it again. The card does not show the message; the text flow does: Does this invite sound like you? The invite is from you by your full name and office, says you want to hear from people across <your place>, not just those who come to meetings, that you will text about once a month to ask what they think, and that replies only come to you; it never says civic panel. You can edit the words (Improve with AI and the mic work as usual); the last two lines, Reply JOIN to share your perspectives. and Reply STOP to opt out., stay as they are. Pick a start date then asks When should your invites start going out? (Taking office later? Pick a day after you're sworn in.): a calendar from tomorrow to 30 days out, weekends closed, opening on the earliest day, with the week your civic panel should be ready under it. There is no checkbox: pressing Set up my civic panel there is your approval, and the line right above the button says that by continuing you agree to GoodParty texting this invite to <your place> residents in your name. There is no list to pick and nothing to pay. Once you set it up, your Chief of Staff says when the first invites go out (the day you picked) and the week your civic panel should be ready, and shows Your civic panel (Building, 0 of <goal> members), which opens your civic panel page. Then it says people are more likely to answer a text they've heard is coming, and offers a post to share on your most active social channels before the first invites go out: a social card (Your followers, Social media) whose Start the post opens the social media flow on the post, in your words, saying you are partnering with GoodParty.org to hear from more of <your place> and that anyone who gets the text can reply JOIN. You can change it, pick platforms and copy a version for each. If you close the invite without setting it up, nothing is sent, your words are saved as a draft (Draft saved) that Review the invite on the card or the draft under Your outreach opens again, and the card stays on your home. The card has Ask about this and Skip (Show in 3 days, or Not for me, undone by Bring it back under Archive, Skipped), no Mark done, and is done once you set up your civic panel",
      'Where the civic panel is on, once you set up your civic panel its card on the home, under Your civic panel, says where it stands. While it builds: Your civic panel is filling up, with how many <your place> residents are ready to share their views and the day the next invites go out (before anyone has joined: Your civic panel starts here, with how many residents have joined of the goal). While it is paused: Your civic panel is paused, with how many have joined and Resume invites to keep filling it. Past the goal, the count reads just how many have joined, like 234 residents have joined. Once it reaches its goal: Your civic panel is ready, with how many said yes, for two weeks. Both open your civic panel page with See your civic panel. If everyone we can text has had an invite and your civic panel is still short: Every resident we can text has an invite, with how many residents have joined of the goal and that door knocking and calls can reach the rest; from 30 members it reads Your civic panel can weigh in now, with how many have joined of the goal and What you hear may not reflect all of <your place>. Its Reach the rest another way opens this chat, which says texting has reached everyone it can, says the parts of <your place> still short mostly have homes with no cell phone on file only when that is so, and offers the groups still short (the first ones the civic panel page lists), each as Knock doors in <place> or Call <group> with how many seats short it is and how many homes there have no cell phone on file or a landline, plus Or write your own. Picking one opens door knocking or phone banking on a list of that group, leaving out your civic panel’s members. It opens as a civic panel invite, with no goal or list to pick: door knocking lands on the talking points, already written as an invite (that it is you, by name and office, that you want to hear from people across <your place>, not just those who come to meetings, and that you will check in about once a month; it never says civic panel), then on the map to draw where to knock, and the outreach takes the list’s name. Phone banking lands on the call script, written the same way, then Create call list, with the call sheets sized to the list. Both end with a note to mark them as joining if they say yes, and the knock or call form asks Do they want to join your civic panel? once you answer whether they need follow-up. Anyone who says yes at the door or on the call joins your civic panel. The cards have Ask about this and Skip, and no Mark done. Until the first invites go out, a card before it, Let <your place> know your invites are coming, with the day they go out, asks you to post a heads-up on your most active social channels so residents know the text is from you. Its Start the post opens the social media flow on the same post the chat offers; it has Skip and no Ask about this or Mark done, and it leaves once the first invites go out or you save a social post',
      'Where the civic panel is on, Next steps on your priorities sit under the civic panel card, whether it is open, put off, set aside or done: a card for each open priority with its next step, the same line as Next under Where this stands (or, with none, the step the Priorities page shows), and an Open priority button. It has no Mark done; it stays until the priority is archived or its plan is ready, and comes back if the priority is unarchived or a step opens up again. Skip offers Show in 3 days or Not for me, and Bring it back under Archive, Skipped. Meeting, agenda and community issue tasks show throughout, behind the civic panel card while it leads',
      "Where the civic panel is on, a priority gets one Show people their voice counted on <priority> card once a text on it has its replies in and someone has answered, due two weeks later. It says where the read stands (for example A few groups need more answers) and what to do: tell everyone who answered what you heard. A new card shows each time the read changes, and only the one for where it stands now stays open. Report back opens that priority’s conversation, which walks through what came back and drafts a text to everyone who answered on any channel (texts, calls and door knocks), each counted once, telling them what you heard and what you will do next. Once the read is good (Every group heard, or Enough people have answered) it comes first on the home while it is open, ahead of the civic panel card under People first (only Get the staff most local offices don't have comes before it). Before that it waits behind the civic panel and get-started cards. It is done once that text is paid for, or with Mark done. Skip offers Show in 3 days or Not for me, and Bring it back under Archive, Skipped",
      'Once the last replies to a text you sent are in, a Results are in: <send name> card says how many people replied, with See what we heard, which opens that text’s What we heard. A text sent for a priority gets a Your results are in: <priority> card instead, saying how many people answered the question and opening that priority’s conversation, where it says what people said and asks what you want to do next, and only once someone answered. Opening a priority after new answers came in does the same, once for each text, call list or walk. It comes first on the home, and that priority’s Show people their voice counted card waits until it is done. It stays two weeks, alongside the email and text we send when results are in. It has Mark done and Ask about this, and no Skip',
      'Archive, in the page’s title bar, lists this week’s tasks, the ones marked done, the ones skipped and the ones missed',
      'Each reply carries a copy button and a thumbs up / thumbs down',
      'Rating a reply opens a bubble for an optional note; tapping the same thumb again takes the rating back',
      'When the chat offers a list, it appears as a card with the list name, its size and a Create list button; pressing it saves the list and the card turns into the list on a map',
      'A list shown on a map here has Draw shapes / Edit shapes beside Open list, which narrows that list to the shapes without leaving the conversation',
      'A list already used for outreach is locked, so its map offers no draw button',
      'The chat can leave cards in the conversation: a finished piece of outreach, past sends and how they did, and someone outside your records to call, with a script',
      'A phone banking outreach card is sent from its Send button without leaving the chat; a text or social one opens its outreach flow to finish there',
      'A text or phone banking card opens its outreach flow over the chat on the message or script, with the purpose already picked and the list already saved and picked. Back goes to the list, then the purpose, to change either; Continue goes on to the date (or call sheets) and payment. A card with no list to save opens on choosing who to reach instead',
      'A text outreach card can go to a random sample of its audience instead of everyone, sized the way polls are, and reads like "Text 2,767 of 58,520". Asking for everyone instead gets a card for the whole audience',
      'When there is a choice to make, the chat asks it as a multiple-choice question, with room to write your own answer',
      'The paperclip in the message box attaches a PDF, Word document, image, or text file to the message; dragging a file onto the chat does the same',
      'Pasting a link attaches it as a source the assistant can read',
      'A citation in a reply opens the document it points to, to the cited page when there is one',
      'Asking to turn a reply into a social post opens Outreach’s social flow with the draft already written in, to review before you post it',
    ],
  },
  {
    navId: 'briefings-dashboard',
    name: 'Briefing Assistant',
    path: '/dashboard/briefings',
    modes: ['serve'],
    does: 'Prepared briefings for upcoming meetings: what is on the agenda and what is worth knowing before the room.',
    inside: [
      'Ask AI on a briefing opens a chat about that briefing',
      'Highlighting text in a briefing starts a question anchored to that passage',
      'Notes taken on a briefing stay with it',
      'A meeting whose agenda could not be found stays marked Awaiting agenda, with a place to paste the agenda link or upload the file',
      'A pasted agenda that turns out to be for another meeting is called out on that meeting, and the link can be tried again',
    ],
  },
  {
    navId: 'community-issues-dashboard',
    name: 'Community Issues',
    path: '/dashboard/community-issues',
    modes: ['serve'],
    does: 'A researched feed of what the district is talking about, split into the top ongoing issues and what is trending now.',
    inside: [
      'View all issues and View all open the full lists',
      'An issue’s detail page shows its category, rank, sources, and the briefings it touches',
      'An info button on a sourced starter issue opens its source links during sign-up and on Community Issues',
      'Dismiss on an issue in the lists or on its detail page takes it off these lists and Priorities for good, for an issue already handled or not yours',
    ],
  },
  {
    navId: 'priorities-dashboard',
    name: 'Priorities',
    path: '/dashboard/priorities',
    modes: ['serve'],
    does: 'Hold the things you are trying to get done this term, and work one of them forward with help.',
    inside: [
      'Add a priority writes down what you want to get done and why it matters, then opens that priority’s conversation',
      'An issue from Community Issues can be pulled in as a priority with Make this a priority here, or Add to my priorities on the issue. Either one opens that priority’s conversation',
      'Dismiss on an issue under What your community is raising takes it off this page and Community Issues for good, so the next issue moves up',
      'Issues picked during sign-up, from the campaign or the community, start here as priorities. The sign-up step that asks for them is being rolled out account by account',
      'During sign-up, a sourced focus card shows an info button at its top right, and the card keeps its two ratings below the title. Selecting one shows the recommendation verdict below the cards',
      'Each row shows the step it is on and the next thing to do about it. Where the civic panel is on, once people have answered a priority’s outreach and before its path is picked, the row says Results in in place of the step, and so does that step under Where this stands when you open it',
      'Opening a priority works it forward one step at a time',
      'Before a step is done, it offers to check it with the constituents it affects most and least, with the lists and the question ready',
      'Where the civic panel is on, the conversation recommends hearing from people when a step turns on what they think, always on your options, and starts it rather than asking whether you want to. Your civic panel is how it hears from them. With no civic panel yet, it says let’s get you one and sets it up right there, the same way your Chief of Staff does: what a civic panel is, How does it work?, and the invite to review and approve; once you approve it, it says when the first invites go out and the week it should be ready, and comes back to the check then',
      'Where the civic panel is on, a text to residents across the district is sized so every sizable group of residents is expected to give at least 3 answers. The conversation builds it when you ask for it, or when everyone a text can reach has an invite to your civic panel and it has fewer than 30 members',
      "Where the civic panel is on, an open priority shows where its read stands, at the top on a phone, above Where this stands on a computer. Until a check is out with residents it says No one asked yet, with no button. Once one is out it leads with the signal, the same colored label and info button as the themes on What we heard: Strong signal, Solid signal or Low signal. With too few answers in all for a signal it shows where the read stands instead (Waiting to hear back, A few groups need more answers, Need a few more answers overall). Then what it is still short of: Still need to hear from a group with no answers yet (Still need to hear from men) and Need a few more answers from a group with only a few (Need a few more answers from women and people 65 and over), both in one sentence when it names one of each, or You've heard from every group. With every group at three but the total short, it says Need a few more answers overall. Neighborhoods read as \"people in some parts of your district\". Under that, See what we heard opens the results whatever the read, and while the read is short a Get answers button sits beside it. While a follow-up text is scheduled, Get answers gives way to Follow-up text to N people on its date. The groups are by age, neighborhood, gender, and race where enough of the people who answered have one on file, and a group is large at 3% of the district or more; heard means at least three answers. Strong signal is every large group heard from, Solid signal at least half of them, Low signal fewer than half; there is no signal until there are enough answers in all for the district. Get answers is a detour in the priority's conversation: it proposes the outreach aimed at those groups, a text, calls and door knocking together when more than a text is needed, as cards you send yourself, then goes back to the step you were on in one line. It never starts the civic panel, and once the follow-up text is scheduled or has gone out it proposes only calls and doors, never a third text; for parts of the district not reached yet, the list it saves carries those parts as a shape on its map, named Not reached yet, which you can see and change like one you drew. If the district's census could not be checked, enough answers say Enough people have answered instead",
      'Where the civic panel is on and GoodParty is building your civic panel, an open priority shows where it stands under the read, until the read is good: above Where this stands on a computer, and at the top of Where this stands on a phone. It reads Your civic panel is filling up (or Your civic panel is paused, or Your civic panel is ready) with how many residents have joined of the goal, and opens your civic panel page. Once everyone we can text has an invite and it is still short, it reads Your civic panel is short of its goal, with how many have joined of the goal, so what you hear may not reflect all of <your place>. From 30 members, the conversation then recommends asking it, as it does a ready one, and says once that it is short of its goal, so what you hear may not reflect all of <your place>; under 30, a text to residents across the district comes first and your civic panel only if you ask. While it fills or is paused, the priority conversation recommends waiting until it is ready and asking it then, with how many have joined of the goal and the week it should be ready (paused: that it fills again once you press Resume invites); a text to residents comes only if you ask for one. Once it is ready, the conversation recommends asking your civic panel and proposes one text to its members; a text to residents across the district, calls or door knocking come only if you ask for them. Neither text asks anyone to join your civic panel: only the invites GoodParty sends for it do. Each ends with the question, then a line saying how to reply, like Reply YES or NO., with the opt-out under it',
      "Where the civic panel is on, the text a priority's first round of outreach proposes is one purchase sent in two rounds, and its card says so (for example Text 2,000 of 58,520: 1,000 now, 1,000 two weeks later). Half go out on the date you pick, to residents across the district. The rest are held and go out about two weeks later, to the groups you have heard from least once replies are in, never to anyone the first half reached; there is nothing more to do or pay. It is sized to at most 90% of the people left after the first half, so a few opt-outs by then still leave it full. The review step shows a Follow-up row with how many and when. Until it goes out, the priority shows Follow-up text to N people on its date. In Outreach history the follow-up reads Draft until its recipients are picked and Scheduled after, with Recipients picked on its date, from the groups you've heard least from; its list stays out of Constituents lists and can't be edited or deleted. If nobody is left to text when it is picked, it reads Canceled with Nobody left to text, so this was canceled. We'll refund it. A text too small to split goes out whole",
      'Where the civic panel is on, What we heard, opened with See what we heard on an open priority or from What we heard on a text sent for it in Outreach, pools every text, call and door knock sent for it. Under the title it shows the question people were asked, in plain words, with Download all responses at the top right for a spreadsheet of every response and its theme, words only. Then a Summary card: how many residents were asked and answered, and in a sentence or two what they said, once it has been written. Then how many people were asked, how many responded and, when a text went out, how many opted out, each with its share of those asked. Then what the answers came to: the answer most people gave as a sentence with its share (for example 71% want to keep the current waste provider), People are split, or Not enough answers yet to call it, with the same Strong signal, Solid signal or Low signal label and info button as the themes beside it (none while there are not enough answers). For a question with set answers, each answer follows with its share and count as a bar, like 71% (87), except while there are not enough answers. Under it, one line on what to do with it: with Strong signal, that you heard from your whole community and can act on it with confidence; with Solid signal, that it is enough to act on and which groups and neighborhoods to hear from to be more sure; with Low signal or not enough answers, that it is real feedback from that many residents, worth weighing, and to grow your civic panel to hear from all of <your place>, with a Grow your civic panel button. At the bottom of the page, under Who you’re hearing from, a Grow your civic panel card is always there (A bigger civic panel means a stronger signal next time.). Both buttons open the civic panel page for that priority. Results from before this page top showed how many have answered so far by channel, what the read is still short of, that what people said so far may not reflect all of <your place>, and a Get answers button. Then the themes in what they said, numbered #1, #2 and on with the one most people raised first, each with a colored label of Strong signal (green), Solid signal (amber) or Low signal (red) and an info button beside it (hover, or tap on a phone, for what it means: Strong signal is every group in <your place> had enough people weigh in on it, at least 3, Solid signal at least half the groups did, Low signal fewer than half; the groups are the ones in Who you’re hearing from, and the label is left off when the district’s census could not be checked) (We’re reading what people said. Themes show up here soon. while the first summary is still running), each a card you tap (it has an arrow at the right) to open what people said under that theme, words only with no names (a door or phone note reads Notes from a conversation, since it is the canvasser’s summary), with Back to Top themes and a Download responses button for a spreadsheet of each response and its theme, Where answers came from: a map of bubbles, one for each spot about a tenth of a mile across where someone answered, so a bubble can stand for one person, and nearby bubbles grouped into one with a count that splits apart as you zoom in or tap it, bigger where more people answered, blue (Heard from more) when the spot has a bigger share of the answers than of the residents, orange (Heard from less) when smaller, gray (About right) when close, tapping or hovering one shows how many answered and both shares (for example 12% of residents, 21% of answers), never homes or addresses, and the map stops zooming in before a bubble could point at one, with a list of each part of the district under the map (a census tract, named for its neighborhood or main street, with which way it lies, like to the north, when two share a name; one with no name yet reads A part of <your place>, never a number), each with its share of the residents and of the answers on the line under its name (for example 12% of residents, 21% of answers), the ones heard from least first; the idea is that your answers should look like your district; the map can take a few minutes to show up after new answers come in, and Who you’re hearing from: petals, one per group by age, gender and race where it can be named, each sized by that group’s share of the answers against its share of the district, red (Heard from much less), yellow (Heard from a bit less) or green (About right or more), with a ring for Your district and a count in the center like 5 of 12 about right; the list under the petals gives each group both shares, for example 65 and over: 49% of residents, 72% of answers. The page shows all of this whatever the read, and the priority’s conversation and your Chief of Staff lead with it too: the top themes, where people split, and last the signal, like Solid signal: we’ve heard from most groups. On those older results, when everything sent on a priority went to a civic panel short of its goal (everyone we can text has an invite and it has at least 30 members), What we heard shows a blue info box in place of the read line that says Your civic panel is short of its goal. What you hear may not reflect all of <your place>. with a Get answers button in it, and the conversation says the same',
      'Where the district’s census figures are not available yet, Who you’re hearing from says so instead of showing petals',
      'Where the civic panel is on, once a text’s replies are in, the priority offers to report back: it shows who it goes to (everyone who answered on any channel, each once), how many answered and the main themes, asks what you will do next, and drafts a short text to those who have not opted out since. It never quotes anyone, never asks them to join the civic panel, and goes out from the card’s Start the text button like any other text',
    ],
    gate: 'Priorities is being rolled out, so it is not on every account yet.',
  },
  {
    navId: 'ordinances-dashboard',
    name: 'Ordinances',
    path: '/dashboard/ordinances',
    modes: ['serve'],
    does: 'Work a policy idea up into a drafted ordinance, one step at a time.',
    inside: [
      'The steps run in order: whether the body has the authority, what the current law says, what comparable places did, then a draft',
      'Each step has its own chat, so a question asked on one step stays there',
    ],
  },
  {
    navId: null,
    name: 'Polls',
    path: '/dashboard/polls',
    modes: ['serve'],
    does: 'Commission a poll of the district and read the results. It is no longer in the left rail. New polls are created and opened from Outreach; past polls open from a constituent’s record.',
    inside: [
      'Each poll in the list opens its own results page. Until a poll goes out it shows its message and send date; after that it shows how many were texted, then how many responded, did not respond and opted out, each with its share of the texts sent, and refreshes by itself',
      'Under 20 responses it says Not enough responses yet and shows no themes. From 20 up it shows up to 5 top themes with their mentions and an "N new" tag for responses since the last read, plus an Other responses card for replies that fit no theme. Poll confidence, high or low, is worked out by GoodParty.org',
      'Opening a theme lists its responses. Filter them by All, Unread or Favorited, tap the heart to keep one, and open one to see when it arrived and, if the person is in your constituents, their status with a link to their record. A response counts as read once you open it',
      'Gather more feedback is on the results page for a poll that has gone out, and in the low-confidence and Not enough responses alerts. It asks how many more constituents to text: the minimum for a reliable sample, everyone you have not messaged yet, or a dollar amount. It never texts anyone the poll already reached',
      'Gather more feedback is paid at checkout, then held for review within 2 business days before it sends. Until then the results page lists it as In review, and only one request can be open at a time',
    ],
    gate: 'Polls are paid for individually, and a poll’s reach can be extended by paying more. Self-serve polls and Gather more feedback are being rolled out office by office.',
  },
  {
    navId: 'constituent-outreach-dashboard',
    name: 'Outreach',
    path: '/dashboard/constituent-outreach',
    modes: ['serve'],
    does: 'Build and send outreach to constituents, and see what has gone out.',
    inside: [
      'Four channels: Social media, SMS, Phone banking, and Door knocking. Where self-serve polls are on, a fifth, Poll / Survey, sits beside them',
      'Poll / Survey walks topic, who, question, date, then review and pay. Picking a topic drafts the question; the tone (Neutral, Warm, Direct, Friendly) and Regenerate rewrite it, the question is checked for bias once the official stops typing, and a question flagged as leading people toward an answer cannot continue until it is reworded, by hand or with Improve with AI. It goes to a random sample of constituents, sized for a reliable read, or to a saved list. The greeting and the opt-out line are fixed. It is paid per text at checkout and then held for review, within 2 business days, before it sends at 11am local on the date chosen',
      'Door knocking opens its own page rather than a flow here',
      'Each channel card shows its price: $0.035/text for SMS and Poll / Survey, $0.01/email, and Free for social media, phone banking and door knocking',
      'To add turfs to a door knocking outreach, open it in the outreach history and press Add turf beside Turfs in this outreach. The new turfs use its list and talking points',
      'A social post saves as a draft once you leave the message, and phone banking once you leave the script. Exit keeps it and says Draft saved. Open it from its row under Your outreach and press Finish post or Finish outreach to pick up on the step you left, or delete it from there',
      'Door knocking saves as a draft once you pick a goal, with the turfs you have drawn. Exit keeps it and says Draft saved. Open it from its row under Your outreach and press Finish outreach to pick up on the step you left, or delete it from there',
      'Your outreach dates a text by the day it goes out (Sent Dec 15), the same day its record on a constituent and the chats give, not the day it was paid for',
      'A text saves as a draft once you leave the message. Exit keeps it and says Draft saved. Open it from its row under Your outreach and press Schedule text to pick up on the date step with your message, image and list kept, or delete it from there. The draft is removed once the text is paid for; leaving checkout keeps it. A text started from a priority card is not saved as a draft. Where the civic panel is on, your civic panel invite is saved as a draft named Civic panel invite under Your outreach as you write it; Review the invite on its row opens it again, and it is removed once you set up your civic panel',
      'Where the civic panel is on, once you set up your civic panel it shows under Your outreach as one row, Civic panel invite, for every round of invites it sends. It reads Scheduled until the first invites go out, then In progress, Paused or Done, with how many residents were texted, replied and joined across every round. Until the day before the first invites go out, Edit invite on its row (or in its details) opens the invite to change the words, with Save changes and no start date to pick; under the button it says the last day you can change it. From then on the invite can no longer change',
      'What has gone out is listed under Your outreach, most recent first. A finished text shows its responses and unsubscribes, and a phone banking row shows how many people need a follow-up',
      "Each row under Your outreach has a More actions menu, and the details panel has a menu beside its close button with Duplicate. Duplicate opens a new outreach of the same kind with its list, name (Duplicate - and the original name) and message or script filled in; the send date is never copied, and a copied text is a new send. Duplicate works on social posts, phone banking lists, door knocking (a copy keeps its constituent list and talking points, and you draw new areas on the map), on texts where SMS is on for your office, on emails where email is on, and on polls where polls are on; an email copy keeps its subject as it was, and a poll copy keeps its question, image and list. The menu also has Move to archive on a finished or canceled outreach, Restore from archive in the archived view, and the same actions as the bottom of that outreach's details panel, such as Finish post or Delete on a draft, Continue calling and Mark outreach done",
      'SMS drafts a text, picks a saved constituent list, and is paid for before it sends',
      'A text asks for the message before the date it goes out: purpose, who to reach, message, date, then review and pay',
      'Where the civic panel is on and it has at least one member, the who to reach step of a text, phone banking and a poll shows Your civic panel first, with how many people are on it. Picking it reaches only the people on your civic panel now, the same people as the Civic panel list on the Constituents page. Door knocking does not offer it',
      'Picking an event invite for a text, phone banking or door knocking asks for the event date, start time and place first, filled in from your next public meeting when there is one',
      'A text send goes out at 11am local on the date chosen, which must be at least 2 business days ahead and no more than 30 days out',
      'Once a text send’s replies are in, its row in outreach history lists them under Responses and links to What we heard, where the replies are grouped into themes',
      'Email is a further channel where it is turned on for your office, beyond the four above. It sends one message by email to constituents who opted in to hear from you, and walks the same steps as a text',
      'An email is written in a layout: Short (an optional photo, a headline, a few lines and an optional button), Long update (a headline, then several paragraphs broken up with subheadings, an optional photo under the headline and an optional button) or Personal letter (paragraphs signed off in the last one, and an optional button outlined in the link color). In every layout the photo can go at the top or the bottom. The flow asks for the goal, then who to reach, then what to say (Subject, an optional Headline and Message, with Write and Preview tabs; a photo is added in the message box, where it can be replaced, removed or moved to the top or the bottom), then how it should look (the layout, the colors and an optional button, added with Add a button and taken out with Remove, with the preview under them). A blank line starts a new paragraph, and a line starting with ## becomes a subheading. Anything you write works in every layout, and switching layouts keeps what you wrote. The AI draft fills the form when you open the What do you want to say? step, and a drafted button needs its link filled in on the look step',
      'Where the new email editor is turned on for your office, a new email is written on the email itself instead: a top photo, a headline, your message, a second photo, a second message, a button and your signature, always in that order. Everything but the subject and the first message is optional. Click or tap any part to fill it in; a photo opens to crop it to 3:2 or keep it whole, and the button opens a box for its words and link. Color above the email picks one of eight colors for the button and the profile link. Draft it with AI and Regenerate write the subject, headline and both messages, never the button. The signature is your name, your office and an optional signature image, with a link to your public profile that GoodParty adds. There is no separate How should it look? step, and Send a test to myself is at the top of the email on the review step',
      'Who to reach on an email starts on Everyone with an email, all the people you can email, with how many there are. You can pick or build a saved constituent list instead, the same way as for a text; each saved list in the picker shows how many people in it have an email address. Only people you imported with an email address can get email. Where Import contacts is on, Import contacts on that step imports a CSV file without leaving the email, with the same steps as Import contacts, then goes straight on to what to say while your contacts are added, with the email saved as a draft. Until they are, a line under every step says Adding your contacts with how many so far, and you can’t pay yet, so the count and price are exact; review counts again once they are added. Rows that need your review don’t hold the email: the line says how many need your review and aren’t in this email yet, and links to that import’s page. That they agreed to get email is confirmed once, when you import them, not on each send. A list with none of them says no one in the list has an email address yet and can’t go on to payment',
      'Email replies are forwarded to the office’s email address, which you can change on the review step',
      'An email costs 1 cent for each email sent, with a 50 cent minimum. Your card is held when you confirm, and you are charged for the emails that went out. A first send reaches up to 1,000 people, and each clean send raises the limit for the next',
      'A very large or long-paused email send that cannot finish before your card hold runs out, at least 30 hours after its send time, stops there. It shows as Sent with how many constituents it reached, and you are charged only for those',
      'Once an email starts going out, its page shows Results: how many were sent, delivered, opened, clicked, bounced and marked as spam, each with its share of the emails sent. The numbers lag the send and keep growing for a while after the emails go out, since opens and clicks come in as people read them. Opened shows as approximate because some email apps, Apple Mail among them, open every email on their own, so it can count people who never read it. Results are counts only; the page does not list who opened or clicked',
      'In the outreach history, opening a sent email shows its Statistics and the email itself. An email left before paying is saved as a draft there: open its row and press Schedule email to pick up where you left off, or Delete to discard it',
    ],
    gate: 'Texting and self-serve polls are being rolled out office by office, so the SMS and Poll / Survey channels are not on every account yet. Both are paid for per message at checkout, with no subscription. Email is rolling out the same way, so its card shows only where it is turned on.',
  },
  {
    navId: 'contacts-dashboard',
    name: 'Constituents',
    path: '/dashboard/contacts',
    modes: ['serve'],
    does: 'Browse the district’s people, filter them, and save lists to use for outreach.',
    inside: [
      'Saved lists live HERE, on the lists index below the district stat card',
      'Create new list is in the top bar of the page',
      'Opening a list shows its filter summary and outreach history, never a table of individual people',
      'Opening a list also shows a map of where its people are',
      'Draw shapes on that map to narrow the list to one or more parts of the district',
      'Each shape has a name and a colour, set on the full-screen map where it is drawn, and the names show under the list’s map',
      'The create-list flow asks for those shapes too, between the filters and the name, and it can be skipped',
      'Shapes can be added, renamed, recoloured, redrawn or deleted until the list has been used for outreach',
      'Where the civic panel is on, a constituent’s record has a Their answers section once they have answered a priority by text, call or door. It lists each priority with their answer (For it, Against it, Mixed or No clear answer) and how they answered, and the activity history says which priority a reply was to. The answers are read from what they said by an AI, so they are a first reading, not something they confirmed',
      'A constituent’s record carries an "Asked for follow-up" toggle, and the record’s activity history shows who set it and when',
      'The civic panel, being rolled out so not on every account yet, is the group of residents who said yes to being asked for their views',
      'Where the civic panel is on, a constituent’s record also carries an "On your civic panel" toggle, with the same history. Under it one line says how and when they last joined or left (for example "Joined by text on Oct 2" or "Removed by you on Oct 9") and when your office last asked them, by any text, call or door knock',
      'Where the civic panel is on, Create new list has a Civic panel filter (On your civic panel, or Left), How they joined (By text, At the door, On a call, Added by you), When they joined (a From and To date), and Last asked (Not in the last 30 days, or a From and To date for the last time your office reached them). The joined filters only match current members. So the civic panel, or any part of it, can be saved as a list and sent outreach like any other',
      'Where the civic panel is on, a "Your civic panel" section on this page leads with how many residents have joined of the goal (once past the goal, just how many have joined), the same count as the civic panel’s own page, then shows where its members live (Where your civic panel members live) and See your civic panel. The members, how many were reached in the last 30 days and how many are ready to ask are on the civic panel’s own page. With nobody on it yet, it says Nobody has joined your civic panel yet.',
      'Where the civic panel is on, "See your civic panel" in that section opens the civic panel’s own page, whose "See members" button opens the built-in Civic panel list, led by its members by name, each opening that resident’s record',
      'Where the civic panel is on and GoodParty is building your civic panel, the civic panel’s own page has an Invites card beside it (below it on a phone): Your first invites go out on the day you picked (for example Your first invites go out Wednesday, January 6.) until the first ones have gone, then We’re sending invites in your name, Invites are paused. Nobody new gets one until you resume., or We’ve invited everyone we can reach by text. While it builds it lists Next invites (the day the next ones go out) and Ready around (the week it should be ready). While it builds, Pause invites holds the next invites; while paused, Resume invites lets them go again; everyone who joined stays on. Pausing is the only way to stop new invites: there is no button to stop or end the civic panel. Once the civic panel is full the Invites card goes away, since nobody else is being invited. One that has invited everyone we can reach by text has no button. Without a civic panel GoodParty builds, the page shows the same civic panel without the Invites card',
      'Where the civic panel is on and GoodParty is building your civic panel, residents join by replying JOIN to your invite. A neighbor someone forwards it to joins too when their number is in the constituent file. Everyone who joins counts toward your goal',
      'Where the civic panel is on, the civic panel’s own page opens with where it stands: Your civic panel starts here (Every resident who says yes joins your civic panel.), Your civic panel is filling up (for example 40 Asheville residents are ready to share their views, on the way to 240.), Your civic panel is paused (40 of 240 residents have joined. Resume invites to keep filling it. Past the goal it says just how many have joined.), Your civic panel is ready (240 Asheville residents are on your civic panel. Ask them what they think whenever you want to hear from all of Asheville., always the number of residents on it), or Every resident we can text has an invite. On a computer the goal is drawn under it as 100 seats, filled as a share of the goal; on a phone or tablet it is a bar under that line, with how many residents have joined of the goal above it only before anyone has joined. Then come four steps, First yes, 30 members, Halfway and Full civic panel. Halfway and full follow the civic panel’s own goal. When it is full, GoodParty texts its members one thank-you in your name, by name and office, saying they joined the group of residents you are inviting to share their views, that you will text about once a month and that replies only come to you; it never says civic panel, and there is nothing for you to send',
      'Where the civic panel is on and nobody has joined yet, the civic panel’s own page shows Who joins first: the day your first invites go out, and that as residents reply they take their seats there, with which parts of your district we still need to hear from',
      'Where the civic panel is on and it has members but is not full, its own page shows Who we’re inviting next (Groups still short once everyone we can text has been invited): the four groups furthest below their share of your district, by age, gender, race and neighborhood, each with how many seats it has of its share (for example 1 of 20 seats) and a bar. See every group lists the rest. Each neighborhood is named for its area (for example Oakdale, around Pine St, or Around Pine St where only the street is known), or A part of <your place> until a name is found. The next invites GoodParty sends lean toward these groups; there is nothing for you to send',
      'Where the civic panel is on and it is full, its own page shows Your members by age, gender and race (Out of every 100 seats on your civic panel.) in place of Who we’re inviting next: every age group, men and women, and race groups where they can be named, each as its seats of 100, for example People 65 and over, 18 of 100 seats. It does not compare them with the district. Neighborhoods are not listed there; they are on the map of Who’s on your civic panel, in the Constituents page section',
      'Where the civic panel is on and it has members, the civic panel’s own page shows how they joined: on a phone the bar under where it stands splits into by text (blue), at the door (dark navy) and by phone (orange), with a key under it, for example 90 by text, 30 at the door; on a computer each seat is colored the same way, with Empty seat in the key while any seat is still empty. Members you added yourself count with at the door. A way nobody joined by is left out of the key',
      'Where the civic panel is on and everyone we can text has been invited, Groups still short on the civic panel’s own page says Everyone we can text has been invited. Reach these groups at the door or by phone., and each group has Knock doors and Call. Each saves a list of the people in that group a text cannot reach (no cell phone on file, and for Call a landline), leaving out your civic panel’s members and anyone who left it, named for example Knock doors: Around Pine St, and opens door knocking on it (Knock doors) or phone banking on it (Call). It opens as a civic panel invite, with no goal or list to pick: door knocking lands on the talking points, already written as an invite (that it is you, by name and office, that you want to hear from people across <your place>, not just those who come to meetings, and that you will check in about once a month; it never says civic panel), then on the map to draw where to knock, and the outreach takes the list’s name. Phone banking lands on the call script, written the same way, then Create call list, with the call sheets sized to the list. Both end with a note to mark them as joining if they say yes, and the knock or call form asks Do they want to join your civic panel? once you answer whether they need follow-up. If nobody there is left to reach that way it says so. Anyone who says yes at the door or on the call joins your civic panel. The chat bar there asks Ask what your civic panel should weigh in on, or how to reach the rest. Under where it stands, a blue info box says Your civic panel is short of its goal. What you hear may not reflect all of <your place>. Its members can still be asked: from 30 members, a priority recommends asking it, and keeping on filling it at the door or on calls is up to you. The Constituents page section shows the same info box under how many have joined',
      'Where the civic panel is on, the civic panel’s own page can open on a priority, from that priority’s What we heard. Its back arrow goes to What we heard, and in place of Who we’re inviting next it shows Who we haven’t heard from on <the priority> (Reach these groups at the door or by phone.): each neighborhood, then each group, the priority has not heard enough from, with its seats on the civic panel and Knock doors and Call under each, the same lists as Groups still short, whether or not everyone we can text has been invited. A neighborhood with no name yet is listed as people in some parts of your district, and one Knock doors and Call cannot reach is listed with no buttons. When the priority has heard from every group, or it is not one of yours, the page shows as usual',
      'Where the civic panel is on, Where your civic panel members live, in the Constituents page section, shows a map of bubbles, one for each spot about a tenth of a mile across where a member lives, so a bubble can stand for one member, and nearby bubbles grouped into one with a count that splits apart as you zoom in or tap it, bigger where more members live, blue (Joined more) when the spot has a bigger share of the members than of the residents, orange (Joined less) when smaller, gray (About right) when close, never homes or addresses, and the map stops zooming in before a bubble could point at one. Under it, each census tract holding at least 3% of the district is listed, by its neighborhood or main street name, else A part of <your place>, never a number, with its share of the residents and of the members under its name (for example 12% of residents, 21% of members), the ones that joined least first. Where tract data is missing it lists each precinct the same way. The map can take a few minutes to show up after new members join. Which parts of the district are behind, and how to reach them, is on the civic panel’s own page, under Who we’re inviting next',
      'Where the civic panel is on, GoodParty builds it for you once you approve its invite in your Chief of Staff: there is no way to build one yourself on the civic panel’s own page. The goal is the members it takes, at about 4 in 10 answering, for every group making up 3% or more of the district (by age, gender, neighborhood and, where the data allows, race) to be expected to answer at least 3 times: 250 members at most, fewer where every group is larger. A group is covered once it has about 8 members. Beside it (below it on a phone), the page shows the members, how many were reached in the last 30 days, how many are ready to ask (not contacted in the last 30 days) and See members. The Chief of Staff chat bar sits at the bottom of the page, as on the home, and there it reads Ask who still needs to join your civic panel, or Ask what your civic panel should weigh in on once it is full; tapping it opens the chat',
      'Where the civic panel is on and it has at least one member, Constituent lists has a built-in "Civic panel" row under All constituents with the live member count and when the civic panel was last reached. Its Details opens the same detail as any other list, plus its members by name, each opening that resident’s record: a map of where members live (no drawing shapes), their demographics, how they can be reached and outreach history, with a Download. Its outreach history is every text, call or door knock the office sent that reached someone on the civic panel now, such as the invite, priority asks and report backs. It is always the current members, is never a saved list, and cannot be edited or deleted. It is the civic panel’s one list: the lists saved for a civic panel invite (a managed civic panel wave’s residents, the first civic panel text’s draw) stay with the outreach that used them and do not show among Constituent lists',
      'Where the civic panel is on, a constituent’s record can carry What they told us once they have replied by text to a priority: their reply, the issue it raises, where they stand on it and what they want, marked By text, beside what they said at the door or on the phone. The issue is read from their words by an AI, so it is a first reading. What they told us is being rolled out account by account',
      'Where the civic panel is on, only the invite GoodParty texts to build your civic panel asks people to reply JOIN; no other text asks them to join. Door knocking and phone banking end with an optional Do they want to join your civic panel?, on screen and on the printed sheets, so a resident who says they want in during a knock or a call about anything can be marked yes and joins. It never holds up saving the door or the call',
      'Where the civic panel is on, residents leave it in four ways: replying LEAVE to any text from your office, saying no at the door or on a call when asked whether they want to stay on it, you switching it off on their record, or replying STOP. LEAVE only takes them off the civic panel and they still get your other texts; STOP also ends every text from your office',
      'Where the civic panel is on, outreach to a list of civic panel members only never asks them to join. A text to them ends like any other text, with the reply line and then the opt-out, and a member can still reply LEAVE to leave. Door knocking and phone banking ask "Do they want to stay on your civic panel?", where No takes them off',
      'A finished call list’s results show how many constituents are still owed a follow-up, and can turn them into a call list or a saved list',
      'Where Import contacts is on (it is being rolled out office by office), Import contacts in the top bar of this page brings in a CSV file of people, such as newsletter subscribers or meeting sign-ins, up to 25 MB: choose the file, pick which column holds first name, last name, email, cell phone, landline, address, city and ZIP (first and last name are required, anything else can be left out), then name the upload and check that these people agreed to hear from you, including by email',
      'An imported person found in your constituents is matched to them, and anyone not found is added as a new person. Rows we are not sure about wait for you to answer and are not added until you do. An upload does not create a list',
      'Where Import contacts is on, Import history, opened from the Import history row in the Your imports section below the universe card once there is an import, lists every file you have imported with its status: Processing, Needs input, Complete or Failed. When an import needs your input, or the latest import failed, the page with Import contacts opens with an alert that links to it. A Failed upload says what went wrong, such as a file over 100,000 people or missing a column picked for it, and offers Try again. Opening one shows how many rows were already in your constituents, new people added, rows that need your input, skipped, and missing a first or last name. Skipped and Missing a first or last name, when there are any, open those rows with each one’s row number in the file, and Download these rows saves them as a CSV to fix and import again. Rows that need your input each offer Same as a person we found, Someone else (search by name, phone or email for the right person when none we found is them), New person or Skip this row, with Accept all likely matches when we found one likely person for several rows, then Save my answers or Decide later. Below them, Processed rows can be searched by name or email and filtered to All, In your constituent file or Not in your constituent file (the people the upload added because no constituent was a close enough match), and opening one shows the person in a sheet over the page, where Change match acts on that row',
      'Where Import contacts is on, Create new list, on the Constituents page and when picking an audience for outreach other than door knocking, has an Imported in filter: each of your imports by the name you gave it. Picking one or more keeps the people any of them brought in, together with the other filters. In an email, Who do you want to reach? also lists your imports by name with how many of their people have an email; picking one uses a list of that import, saved under its name the first time, and Upload contacts there picks the new import and goes on to writing',
      'Where Import contacts is on, an import that is not still processing can be undone from its page with Undo import. It removes the new people only that import added and the details it gave everyone else, and takes the import off Import history. Notes and activity logged on the people it removes no longer show, which it says before you confirm. To confirm, type UNDO in the box and press Confirm undo',
      'Where Import contacts is on, a constituent’s record shows their email, and under the address, email, cell phone and landline says where each came from: an upload by name, which opens that upload with this person’s row open, or the constituent file. Change match is on an import’s page, not the record: opening a processed row there, or following that link, shows the record with Change match, which points that row at someone else, a new person or nobody; notes and activity stay with the record they were logged on, which it says first when there are any',
      'Where Import contacts is on, the search at the top of this page also finds people by email',
      'Party is not a filter in this product',
    ],
  },
  {
    navId: 'public-profile-dashboard',
    name: 'Public Profile',
    path: '/dashboard/public-profile',
    modes: ['serve'],
    does: 'Edit the public page constituents see, including its own "What I’m working on" and priorities.',
  },
  {
    // No tab: a resident reaches this from a link the official shares, never
    // from the left rail, and it is not a surface the official works in.
    navId: null,
    name: 'Resident sign-up',
    path: '/join/[officeSlug]',
    modes: ['serve'],
    does: 'The page a resident lands on from your link to sign up to hear from you, then their own small page naming you and your office.',
    inside: [
      'Every step shows your photo (or your initials) with a small GoodParty heart, your name and your office at the top, so the page reads as yours. The link opens straight on the sign-up: Will you help me make <your place> better?, saying you will ask for their input about once a month. A How it works link under that opens a short panel: what they need to join (name, email, mobile number and street address, to confirm they live in the district) and what happens after (about once a month, one short text question; reply STOP to any text to stop). Opening the link joins nobody: the resident joins only by finishing the sign-up',
      'The resident gives their first and last name and email and ticks one box agreeing to the GoodParty.org Terms of service and Privacy policy, to share their address with your office, and to get texts and emails from it, then enters the 6-digit code we email them (the code checks itself once the sixth digit is in). There is no password, and no sign-in: residents hear from you by text and leave by replying STOP. They can continue with Google instead, and then tick the same box on the next step. An email already signed up is told so',
      'A bar counts four steps: the email code, then three on /resident/setup. What’s your mobile number?: they add a mobile number and enter the code we text them. A number already signed up is refused with a note to try a different one. Where do you live?: a street address is required, a P.O. box is refused, and picking a suggested address fills in the city and ZIP, with Change city or ZIP to fix them. An address in a different state from your office, or in a ZIP where nobody in your district lives, is stopped with a note under the ZIP that your updates are for <your place> residents. Then we look for them in the voter file. When we find someone, we ask Is this you?, showing the name and the address they typed, never the age or the voter file’s address; they answer Yes, that’s me or That’s not me. A yes links them to that person only when the phone they verified is the one we hold for them; otherwise nothing is recorded',
      'Then they see Thanks for joining, <first name> under your photo, with confetti: thank you for caring about <your place>, and that you will ask for their input about once a month. Under it, Help me hear from more voices in our community with Share with a neighbor, which shares or copies your sign-up link. Sign-ups from a shared link are recorded as shared. They also get a thank-you email from you (sent by GoodParty.org in your name, with your photo): it thanks them, says you will ask for their input about once a month so their views shape what you work on, says to reply STOP to any text to leave, and has a Share with a neighbor button. It goes once per office, after they give their address. Opening your link again later takes them to their own page naming you and your office, with a sign-out. They have no dashboard and no outreach tools. A resident who already joined another office sees their address already filled in and answers only the consent, which is asked separately for each office; their voter-file answer is one identity across every office, so it is asked only once',
      'Someone already signed in who has an account keeps whatever access they already had; one with no seat on your office sees a Join button',
      'It only works for an office whose civic panel you approved and have not stopped. A paused civic panel still takes sign-ups, since pausing holds the invite texts',
    ],
    gate: 'Being rolled out office by office, so not every office has a link yet.',
  },
]

// Reached from inside another area rather than from a tab, and shared by both
// products. Declared last so neither product's map opens on it.
const CROSS_PRODUCT_AREAS: ProductArea[] = [
  {
    navId: null,
    name: 'Door knocking',
    path: '/dashboard/door-knocking',
    modes: ['win', 'serve'],
    does: 'GoodParty.org’s own canvassing tool: build a walk list, get turf on a map, and log what happened at each door.',
    inside: [
      'Reached from the Door knocking card on the outreach hub, not from a tab of its own',
      'An outreach can hold several turfs. Mark the whole outreach done, or one turf at a time, from its row in outreach history. Done does not require every door to have been knocked',
      'Creating an outreach ends at drawing the turfs. The walking route is planned the first time somebody starts knocking a turf, which is also when they are asked whether they are walking or driving',
      'Each turf can be handed to a different person, from its card in the door knocking row in outreach history',
    ],
  },
  {
    navId: null,
    name: 'What we heard',
    path: '/dashboard/issue-capture/[outreachId]',
    modes: ['win', 'serve'],
    does: 'Read what people said on one door knocking turf, phone banking list or, for an elected official, text send, grouped into themes ranked by how many conversations raised them.',
    inside: [
      'Reached from What we heard in outreach history: open a phone banking row, or a door knocking outreach with one turf, at any status. Outreach with several turfs carries it on each turf’s card once somebody there has answered. An elected official’s finished text send leads with a What we heard button once constituents have replied; a text sent for a priority opens that priority’s What we heard instead',
      'On a text send the notes are the replies themselves, listed as each person’s own words with no review step. Themes appear after enough replies, and a theme made of replies shows no Where people stand split',
      'Two counts under the title: how many people answered and how many left a note. A text send says how many replies came from how many people instead',
      'A note is confirmed at the door or on the call: Looks right saves the issues it found, and Skip saves the note with no issues. Either way its words go into the summary',
      'Themes appear once there are enough confirmed notes, and the page says how many that is. Finishing a turf, a call list or a text send groups the notes into themes on its own; it takes a few minutes, and the page fills in when it is done',
      'Every note is listed. On a text send with themes, the replies are read through the themes and Download rather than listed',
      'Each theme opens to its details, where people stand, what people want (the most asked first), and the notes behind it',
      'A note is checked and saved where it is taken, at the door or on the call. The page only lists notes: they cannot be edited or deleted there',
      'All notes shows the newest ten, with Show more for the rest. A theme’s own page lists its notes the same way',
      'Each note links to the record of the person it is about, which opens in a side panel without leaving the page',
      'Download, at the top right of the page and of each theme, saves every note on the effort as a spreadsheet file, not just the ones listed on the page. On a text send it is each reply’s words and when it came in, with no names or phone numbers',
    ],
    gate: 'Being rolled out account by account, so not every account has it yet.',
  },
]

export const PRODUCT_AREAS: ProductArea[] = [
  ...WIN_AREAS,
  ...SERVE_AREAS,
  ...CROSS_PRODUCT_AREAS,
  ...SHARED_AREAS,
]

export const areasForMode = (mode: ProductMode): ProductArea[] =>
  PRODUCT_AREAS.filter((a) => a.modes.includes(mode))

// The area a dashboard URL is on, by the most specific path that holds it.
// Only real routes take part, never an alias (its label never renders), a
// bracketed segment matches any one segment, and the home tab matches only
// exactly, since every page sits under it.
export const areaForPath = (
  mode: ProductMode,
  pathname: string,
): ProductArea | null => {
  const matches = (path: string): boolean => {
    const pattern = new RegExp(
      `^${path.replace(/\[[^/\]]+\]/g, '[^/]+')}${
        path === '/dashboard' ? '' : '(/.*)?'
      }$`,
    )
    return pattern.test(pathname)
  }
  return (
    areasForMode(mode)
      .filter(
        (area) =>
          !area.aliasOf && area.path.startsWith('/') && matches(area.path),
      )
      .sort((a, b) => b.path.length - a.path.length)[0] ?? null
  )
}

// What chat cannot reach. Every line here is something a user has assumed the
// chat does. Stating them is what keeps the assistant from inventing a reason
// a save "did not go through" and sending someone to check a setting that had
// nothing to do with it.
export const CHAT_LINKAGE: Record<ProductMode, string[]> = {
  win: [
    'The Campaign Story you write with me is saved to Your Story. A campaign and outreach plan does not wait on it: every candidate gets one, and finishing the story is what personalizes it with your own answers.',
    'Your Public Profile is separate. It has its own "Why I’m running" on the Public Profile page, and writing your story here does not change it. If someone wants their story on their public page, say plainly that it has to be entered there and point them at the tab.',
    'Saved lists I create are real, and appear under Voter Data.',
    'I cannot edit the campaign and outreach plan, your public page, your website, your account, or your billing. I also cannot export a list, a script, or a draft to a file.',
  ],
  serve: [
    'Priorities I record are real and appear in the product.',
    'Saved lists I create are real, and appear under Constituents.',
    'I cannot edit your public page, your account, or your billing, and I cannot export anything to a file.',
  ],
}

// The other product, named in one line so an assistant asked about it can
// answer instead of guessing. The office/campaign boundary itself is a
// guardrail, and lives in each prompt.
export const OTHER_PRODUCT: Record<ProductMode, string> = {
  win: 'GoodParty.org has a separate product for people already in office, with a Chief of Staff, meeting briefings, and community issues. A candidate does not have it.',
  serve:
    'GoodParty.org has a separate product for people running for office, with a campaign and outreach plan and voter outreach tools. It is a different account from this one.',
}
