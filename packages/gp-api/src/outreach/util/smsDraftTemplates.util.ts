import type { SmsPurpose } from '@goodparty_org/contracts'

// Other shapes a fresh Win draft can take besides the Candidate Success
// structure for its purpose (`standard`, in the generation service). With one
// structure per purpose every candidate's text read nearly the same, so each
// draft picks one of these at random. Each describes the BODY only, like the
// standard ones, and draws every specific from the campaign materials.
export const SMS_DRAFT_TEMPLATES: Record<
  SmsPurpose,
  { id: string; structure: string }[]
> = {
  introduce_myself: [
    {
      id: 'story',
      structure:
        'Structure: open with one short, concrete moment from the ' +
        "candidate's own life or work in this community, drawn from the " +
        'materials; connect it in one sentence to why they are running; ' +
        'name the one priority it leads to and how they would act on it; ' +
        'close with a line inviting a reply. No bullet list.',
    },
    {
      id: 'question',
      structure:
        'Structure: open with a direct question to the voter about a local ' +
        'problem the materials name; answer it in two or three sentences ' +
        'with what the candidate would do about it and why they are the ' +
        'one to do it; close by asking what matters most to them. No ' +
        'bullet list.',
    },
    {
      id: 'one_priority',
      structure:
        'Structure: one line of who the candidate is; then go deep on a ' +
        'single stated priority from the materials: the problem, the ' +
        'concrete plan, and what changes for this voter if it works; close ' +
        'with a line inviting a reply. No bullet list.',
    },
  ],
  persuade_voters: [
    {
      id: 'contrast',
      structure:
        'Structure: name a frustration this audience likely shares, only ' +
        'as the materials support it; say in one or two sentences how the ' +
        'candidate would handle it differently and why being independent ' +
        'matters for that; close by inviting them to reply with questions. ' +
        'No bullet list.',
    },
    {
      id: 'story',
      structure:
        'Structure: a short, specific example from the materials of the ' +
        'candidate getting something done or standing up for the community; ' +
        'what that says about how they would serve; a direct ask for the ' +
        "voter's support and an invitation to reply. No bullet list.",
    },
    {
      id: 'question',
      structure:
        'Structure: open with a question about what the voter wants from ' +
        'this office; answer with the one or two stated priorities from ' +
        'the materials that speak to it, each with its concrete how; close ' +
        'by asking for their vote. No bullet list.',
    },
  ],
  event_invite: [
    {
      id: 'personal',
      structure:
        'Structure: a personal, one-to-one invitation in the first person ' +
        '("I would love to meet you"), saying what the candidate wants to ' +
        'hear from people there; then the details line formatted as ' +
        '"📅 <date> | 🕐 <time> | 📍 <location>" from the event details ' +
        'below, left out if none are given; then a reply-to-RSVP ask. ' +
        'Never invent event specifics.',
    },
    {
      id: 'what_to_expect',
      structure:
        'Structure: one line on what will happen at the event and why it is ' +
        'worth their time; then the details line formatted as ' +
        '"📅 <date> | 🕐 <time> | 📍 <location>" from the event details ' +
        'below, left out if none are given; then an invitation to bring a ' +
        'neighbor and reply to RSVP. Never invent event specifics.',
    },
  ],
  early_voting: [
    {
      id: 'plan',
      structure:
        'Structure: say early voting is open and offer a quick plan: when ' +
        'and where, only as the materials give them; one sentence on the ' +
        "candidate's top stated priority and why this race decides it; a " +
        'direct ask for their vote; close by inviting a reply if they have ' +
        'questions about voting. No "My focus" line.',
    },
    {
      id: 'personal',
      structure:
        'Structure: a short personal note from the candidate thanking the ' +
        'voter for considering them and asking for their vote early; one ' +
        'sentence of what they will work on first, from the materials; the ' +
        'early-voting end date and hours only as the materials give them. ' +
        'No "My focus" line.',
    },
  ],
  election_day_turnout: [
    {
      id: 'urgent',
      structure:
        'Structure: short and urgent: polls are open today; one sentence on ' +
        'why this local race matters to this voter, from the materials; a ' +
        'direct ask for their vote; the poll closing time only if the ' +
        'materials give it. No "My focus" line.',
    },
    {
      id: 'personal',
      structure:
        'Structure: a personal thank-you for the conversations of the ' +
        'campaign; a direct ask to vote today; one line of what the ' +
        'candidate will do first in office, from the materials; the poll ' +
        'closing time only if the materials give it. No "My focus" line.',
    },
  ],
  custom: [],
}
