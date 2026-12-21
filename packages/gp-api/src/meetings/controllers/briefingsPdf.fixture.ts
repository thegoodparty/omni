import type { BriefingArtifact } from '../services/briefingPdf.types'

const priorityItems = [
  {
    title: 'Bicycle and pedestrian improvements on the North Market corridor',
    scope: 'raised crossings, protected bike lanes, and accessible bus stops',
    concern: 'delivery access and turning space on commercial blocks',
    amount: '$480,000',
    funding: 'the street safety fund',
  },
  {
    title: 'Conversion of the vacant Cedar School into below-market housing',
    scope: 'affordable apartments, childcare space, and a public courtyard',
    concern: 'tenant eligibility and the length of the affordability term',
    amount: '$725,000',
    funding: 'the housing trust fund',
  },
  {
    title: 'Flood protection and drainage repairs for the East Creek basin',
    scope: 'larger culverts, new rain gardens, and stormwater storage',
    concern: 'street closures during storm season and downstream flood risk',
    amount: '$360,000',
    funding: 'the stormwater reserve',
  },
  {
    title: 'Operating agreement for the South Branch Library evening pilot',
    scope: 'evening hours, weekend tutoring, and study room reservations',
    concern: 'finding enough staff for the hours students can actually use',
    amount: '$92,000',
    funding: 'the library operating budget',
  },
  {
    title: 'Temporary permitting rules for the Riverfront public market',
    scope: 'seasonal stalls, shared utilities, and accessible vendor spaces',
    concern: 'stall fees and whether first-time vendors can afford deposits',
    amount: '$128,000',
    funding: 'the downtown improvement fund',
  },
  {
    title: 'Replacement of city fleet vehicles and depot charging equipment',
    scope: 'replacement vans, shared chargers, and depot electrical upgrades',
    concern: 'winter mileage and coverage when a charger is out of service',
    amount: '$615,000',
    funding: 'the fleet replacement reserve',
  },
]

const consentItems = ['North', 'South', 'East', 'West'].flatMap((area) => [
  `Accept the quarterly inspection report for ${area} District playgrounds`,
  `Renew the agreement for sidewalk snow removal in ${area} District`,
  `Approve the final invoice for ${area} District streetlight repairs`,
  `Authorize replacement signs at ${area} District trail crossings`,
  `Approve the extension of ${area} District community garden permits`,
  `Accept donated equipment for the ${area} District recreation center`,
])

export const productionShapedBriefing = {
  briefing_type: 'city_council_meeting',
  meeting_date: '2026-06-08',
  meeting_time: '19:00',
  meeting_timezone: 'America/Denver',
  meeting_name: 'City Council',
  location: 'Municipal Center, Council Chambers',
  executive_summary: {
    lead_in: [
      'Council will vote on safety upgrades, a school reuse agreement,',
      'and flood repairs. The packet also includes changes to library hours,',
      'market permits, and vehicle purchases. Routine contracts are listed',
      'together on the consent calendar.',
    ].join(' '),
  },
  items: [
    ...[
      'Roll call and approval of the published agenda',
      'Approval of minutes from the May regular council meeting',
      ...consentItems,
    ].map((title, index) => ({
      id: `routine-${index + 1}`,
      item_number: `3.${index + 1}`,
      title,
      tier: 'standard' as const,
      display: { summary: 'Council considers this on the consent calendar.' },
    })),
    ...priorityItems.map(
      ({ title, scope, concern, amount, funding }, index) => ({
        id: `decision-${index + 1}`,
        item_number: `7.${index + 1}`,
        title,
        tier: index < 3 ? ('featured' as const) : ('queued' as const),
        display: {
          summary: [
            `The proposal covers ${scope}. Council is being asked to approve`,
            'the first stage and direct staff to come back with a final delivery',
            'schedule. The vote would reserve funding for the work shown in the',
            'packet. It would leave later phases subject to annual review.',
          ].join(' '),
          budget_impact: {
            summary: [
              `The proposed authorization is ${amount} from ${funding}. The`,
              'estimate covers the first year only. The staff report lists',
              'inspection and contingency costs separately; the draft does',
              'not assign the department an ongoing maintenance allowance.',
            ].join(' '),
          },
          constituent_sentiment:
            index < 3
              ? {
                  summary: [
                    `At the workshop, resident comments focused on ${concern}.`,
                    'Speakers asked council to publish the operating plan',
                    'before the vote so people could plan around the change.',
                  ].join(' '),
                  detail: [
                    'The public meeting record reflects who chose to speak.',
                    'It does not establish how common those views are citywide.',
                  ].join(' '),
                }
              : null,
          recent_news:
            index < 4
              ? [
                  {
                    headline: `${title} draws questions at the public workshop`,
                    publication: 'Municipal Ledger',
                  },
                ]
              : null,
          talking_points: [
            {
              text: `Can staff explain how the final plan addresses ${concern}?`,
              why: 'That concern was raised at the workshop.',
            },
            {
              text: [
                `What work falls outside the ${amount} authorization,`,
                'and who would approve a change in scope?',
              ].join(' '),
              why: 'The vote covers only the first year of the plan.',
            },
            {
              text: [
                'When will council see an updated spending forecast and a list',
                'of adjustments staff can make if the delivery schedule slips?',
              ].join(' '),
              why: 'The staff report does not contain a delivery schedule.',
            },
          ],
        },
      }),
    ),
    {
      id: 'adjournment',
      item_number: '9',
      title: 'Adjournment and announcement of the summer workshop schedule',
      tier: 'standard',
      display: { summary: 'Council announces workshop dates before closing.' },
    },
  ],
} satisfies BriefingArtifact
