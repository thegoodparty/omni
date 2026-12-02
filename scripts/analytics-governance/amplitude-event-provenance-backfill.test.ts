import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CODE_EVIDENCE_COLUMNS,
  PROVENANCE_COLUMNS,
  buildProvenanceRow,
  classifyCodeStatus,
  compileEventPattern,
  computeCallSiteFields,
  countCallSites,
  expireUndeclaredBlankRows,
  findEvents,
  keyPathsInDiffBlock,
  mergeProvenanceEntry,
  parseArgs,
  parseCallSiteRemovals,
  parseEventsMap,
  parseGitLog,
  parsePrNumber,
  parseSyncRepo,
  pickIntroducingPr,
  prUrl,
  presentAtHead,
  readProvenanceRows,
  resolvePrGaps,
  slugifyEvent,
  summarize,
  upsertProvenanceRow,
  writeProvenance,
} from './amplitude-event-provenance-backfill.ts'
import { parseCsv, stringifyCsv } from './amplitude-event-provenance-backfill-csv.ts'

const CSV = 'prov.csv'

const header = (commit: string, date: string, subject: string, ts = '1') =>
  `\u0000${commit}\u001f${commit}\u001f${date}\u001f${ts}\u001fdev@goodparty.org\u001f${subject}`

const row = (overrides: Record<string, string> = {}) =>
  Object.fromEntries(
    PROVENANCE_COLUMNS.map((column) => [column, overrides[column] ?? null]),
  ) as Record<string, string | null>

const provenanceRow = (eventType: string, overrides: Record<string, string> = {}) => ({
  ...row(),
  event_type: eventType,
  ...overrides,
})

describe('pure helpers', () => {
  it('parses PR numbers from both merge conventions and nothing else', () => {
    expect(parsePrNumber('Merge pull request #1892 from x')).toBe('1892')
    expect(parsePrNumber('feat: add events (#1234)')).toBe('1234')
    expect(parsePrNumber('feat: add events')).toBeNull()
    expect(parsePrNumber(null)).toBeNull()
  })

  it('names the predecessor repo of a graft merge', () => {
    expect(parseSyncRepo('sync(gp-webapp): merge develop into develop')).toBe(
      'gp-webapp',
    )
    expect(parseSyncRepo('Merge pull request #1 from x')).toBeNull()
  })

  it('normalizes PR references to a full link under the named repo', () => {
    expect(prUrl('1234')).toBe('https://github.com/thegoodparty/omni/pull/1234')
    expect(prUrl('708', 'gp-webapp')).toBe(
      'https://github.com/thegoodparty/gp-webapp/pull/708',
    )
    // A link stored before the graft was accounted for heals on the next write...
    expect(
      prUrl('https://github.com/thegoodparty/omni/pull/708', 'gp-webapp'),
    ).toBe('https://github.com/thegoodparty/gp-webapp/pull/708')
    // ...but an unknown repo must not reassign an existing link, and a foreign URL is
    // never rewritten.
    expect(prUrl('https://github.com/thegoodparty/gp-webapp/pull/708', null)).toBe(
      'https://github.com/thegoodparty/gp-webapp/pull/708',
    )
    expect(prUrl('https://github.com/other/repo/pull/1', 'gp-webapp')).toBe(
      'https://github.com/other/repo/pull/1',
    )
    expect(prUrl(null)).toBeNull()
    expect(prUrl('')).toBeNull()
  })

  it('derives code status from presence at HEAD and history', () => {
    expect(classifyCodeStatus(true, false)).toBe('present')
    expect(classifyCodeStatus(false, true)).toBe('removed')
    expect(classifyCodeStatus(false, false)).toBe('not_found_in_code')
    expect(classifyCodeStatus(null, true)).toBe('unknown')
  })

  it('collapses apostrophe variants onto one slug', () => {
    expect(slugifyEvent('Polls - Poll Viewed')).toBe('polls_poll_viewed')
    expect(slugifyEvent("Click Can't See Office")).toBe('click_cant_see_office')
    expect(slugifyEvent('Click Cant See Office')).toBe('click_cant_see_office')
    expect(slugifyEvent('pro_upgrade_complete')).toBe('pro_upgrade_complete')
  })
})

describe('parseEventsMap', () => {
  const source = `
export const EVENTS = {
  CampaignStory: { RewriteRequested: 'Campaign Story - Rewrite Requested' },
  Onboarding: {
    // a comment between entries
    OfficeStep: { ClickCantSeeOffice: "Onboarding - Office Step: Click Can't See Office" },
  },
} as const
`

  it('flattens the const into name -> dotted key-path', () => {
    const events = parseEventsMap(source)
    expect(events.get('Campaign Story - Rewrite Requested')).toBe(
      'EVENTS.CampaignStory.RewriteRequested',
    )
    expect(events.get("Onboarding - Office Step: Click Can't See Office")).toBe(
      'EVENTS.Onboarding.OfficeStep.ClickCantSeeOffice',
    )
  })

  it('returns empty when the const is absent', () => {
    expect(parseEventsMap("const OTHER = { a: 'b' }").size).toBe(0)
  })

  it('does not let an apostrophe in a comment end the const early', () => {
    // DATA-2427: a quote-skipping scan pairs the apostrophe in `wizard's` with the next
    // apostrophe in the file and swallows the braces between them, dropping real events.
    const withProse = `
export const EVENTS = {
  // the wizard's next step, and another's
  A: { B: 'Event B' },
  C: { D: 'Event D' },
} as const
`
    expect([...parseEventsMap(withProse).keys()]).toEqual(['Event B', 'Event D'])
  })
})

describe('event literal matching', () => {
  const pattern = compileEventPattern([
    'Completed',
    'Pledge Completed',
    'Polls - Create Poll Clicked',
    'page',
  ])

  it('matches map-value and call-argument positions', () => {
    expect([...findEvents("  createPollClicked: 'Polls - Create Poll Clicked,',", pattern)]).toEqual(
      [],
    )
    expect([...findEvents("  x: 'Polls - Create Poll Clicked',", pattern)]).toEqual([
      'Polls - Create Poll Clicked',
    ])
    expect([...findEvents("  trackEvent('Completed')", pattern)]).toEqual([
      'Completed',
    ])
  })

  it('prefers the longest literal a shorter one is contained in', () => {
    expect([...findEvents("  pledge: 'Pledge Completed',", pattern)]).toEqual([
      'Pledge Completed',
    ])
  })

  it('ignores token positions that are not instrumentation', () => {
    for (const line of [
      "      page.getByText('Filing Address')",
      "  fireEvent.click(screen.getByTestId('x'))",
      '      aria-current="page"',
      "      path: ['page'],",
    ]) {
      expect([...findEvents(line, pattern)]).toEqual([])
    }
  })

  it('matches a Prettier-wrapped line-leading literal in a multiline dump', () => {
    const dump = [
      '      this.analytics.track(',
      '        userId,',
      "        'Pledge Completed',",
    ].join('\n')
    expect([...findEvents(dump, pattern)]).toEqual(['Pledge Completed'])
  })

  it('tolerates stray whitespace inside the quotes without overmatching', () => {
    expect([
      ...findEvents("  ClickUpload: 'Polls - Create Poll Clicked ',", pattern),
    ]).toEqual(['Polls - Create Poll Clicked'])
    expect([...findEvents("  EVT: 'page extra',", pattern)]).toEqual([])
  })

  it('stays linear per line over a diff-sized volume of key-path lines', () => {
    // The regression this guards: the matcher used to be one alternation over every
    // literal (~800), and `git log -p` is fed one line at a time. Matching an
    // 800-branch alternation costs ~18 us per line however little it finds, so a 1.8 GB
    // stream (46M lines) of ordinary code never finished in a walk-sized time budget —
    // the observed symptom was minutes of pegged CPU with no output. Indexing the
    // literals by first character makes each line ~0.25 us. Measured on the real stream:
    // 37.2 s vs 0.32 s for 2M lines, with identical matches (464).
    const events = Array.from(
      { length: 800 },
      (_, i) => `Governed Area - Event Name Number ${i}`,
    )
    const pattern = compileEventPattern(events)
    const line =
      '  await this.analytics.track(userId, EVENTS.Outreach.CampaignScheduled)'
    const lines = Array.from({ length: 60_000 }, () => line)
    const started = Date.now()
    for (const one of lines) expect(findEvents(one, pattern).size).toBe(0)
    // The old matcher needed ~1.0 s for these 60k lines; new needs ~0.02 s. A 400 ms
    // budget fails the old shape with margin and leaves the indexed scan 20x of room.
    expect(Date.now() - started).toBeLessThan(400)
  })

  it('reports presence for every event asked about', () => {
    const present = presentAtHead(
      ['Pledge Completed', 'Never Shipped'],
      "  x: 'Pledge Completed',",
    )
    expect(present.get('Pledge Completed')).toBe(true)
    expect(present.get('Never Shipped')).toBe(false)
  })
})

describe('parseGitLog', () => {
  const stream = [
    header('cccc', '2025-04-01', 'refactor: reindent (#333)', '4'),
    '--- a/x.ts',
    '+++ b/x.ts',
    "-  a: 'Event A',",
    "+    a: 'Event A',",
    header('bbbb', '2025-03-01', 'feat: tweak (#222)', '2'),
    '--- a/x.ts',
    "-  b: 'Event B',",
    "+  c: 'Event C',",
    header('aaaa', '2025-02-01', 'WEB-1: add events', '1'),
    "+++ b/x.ts",
    "+  a: 'Event A',",
    "+  b: 'Event B',",
  ]

  const parsed = async () =>
    parseGitLog(stream, compileEventPattern(['Event A', 'Event B', 'Event C']))

  it('attributes instrumented to the earliest net-add', async () => {
    const acc = await parsed()
    expect(acc['Event A'].instrumented?.commit).toBe('aaaa')
    expect(acc['Event A'].instrumented?.date).toBe('2025-02-01')
    expect(acc['Event A'].instrumented?.pr).toBeNull()
    expect(acc['Event C'].instrumented?.commit).toBe('bbbb')
  })

  it('attributes retired to the latest net-removal', async () => {
    const acc = await parsed()
    expect(acc['Event B'].instrumented?.commit).toBe('aaaa')
    expect(acc['Event B'].retired?.commit).toBe('bbbb')
    expect(acc['Event B'].retired?.pr).toBe('222')
    expect(acc['Event C'].retired).toBeNull()
  })

  it('does not read a reindent as a change', async () => {
    const acc = await parsed()
    expect(acc['Event A'].retired).toBeNull()
    expect(acc['Event A'].last_change?.commit).toBe('aaaa')
  })

  it('omits literals never seen in the stream', async () => {
    const acc = await parseGitLog(
      stream,
      compileEventPattern(['Event A', 'Nonexistent Event']),
    )
    expect(acc['Nonexistent Event']).toBeUndefined()
  })

  it('breaks a same-day tie by commit epoch, not stream order', async () => {
    // git emits newest-first, so the evening re-add is seen first; the morning add is the
    // true instrumentation point and date-only comparison would keep the wrong one.
    const sameDay = [
      header('evening', '2025-05-01', 'feat: re-add (#2)', '1714588200'),
      "+++ b/x.ts",
      "+  x: 'Event X',",
      header('morning', '2025-05-01', 'feat: add (#1)', '1714554600'),
      "+++ b/x.ts",
      "+  x: 'Event X',",
    ]
    const acc = await parseGitLog(sameDay, compileEventPattern(['Event X']))
    expect(acc['Event X'].instrumented?.commit).toBe('morning')
  })
})

describe('row assembly', () => {
  const commit = {
    commit: 'aaaa',
    date: '2025-02-01',
    email: 'dev@goodparty.org',
    pr: null,
  }

  it('keeps a present event with instrumentation and no retirement', () => {
    const built = buildProvenanceRow(
      'Event A',
      { instrumented: commit, retired: null, last_change: commit },
      true,
      'ts',
    ) as Record<string, string | null>
    expect(built).toMatchObject({
      event_type: 'Event A',
      event_type_slug: 'event_a',
      instrumented_commit: 'aaaa',
      instrumented_date: '2025-02-01',
      instrumented_author_email: 'dev@goodparty.org',
      retired_commit: null,
      call_site_count: null,
    })
  })

  it('stamps retirement only when the name is gone at HEAD', () => {
    const entry = { instrumented: commit, retired: commit, last_change: commit }
    expect(buildProvenanceRow('Event A', entry, true, 'ts').retired_date).toBeNull()
    expect(buildProvenanceRow('Event A', entry, false, 'ts').retired_date).toBe(
      '2025-02-01',
    )
  })

  it('never guesses provenance for an event with no history', () => {
    const built = buildProvenanceRow('Event A', undefined, false, 'ts')
    expect(built.instrumented_commit).toBeNull()
    expect(built.instrumented_date).toBeNull()
    expect(built.retired_date).toBeNull()
    expect(built.last_code_change_date).toBeNull()
  })

  it('drops the derivable status columns from the schema', () => {
    expect(PROVENANCE_COLUMNS).not.toContain('code_status')
    expect(PROVENANCE_COLUMNS).not.toContain('still_in_code')
    expect(CODE_EVIDENCE_COLUMNS).not.toContain('product')
  })
})

describe('incremental merge', () => {
  const existing = provenanceRow('E', {
    instrumented_commit: 'aaaa',
    instrumented_date: '2025-02-01',
    retired_commit: 'bbbb',
    retired_date: '2025-03-01',
  })
  const removal = {
    instrumented: null,
    retired: { commit: 'cccc', date: '2025-04-01', pr: '4' },
    last_change: { commit: 'cccc', date: '2025-04-01', pr: '4' },
  }

  it('keeps existing instrumentation when the window only removes', () => {
    const merged = mergeProvenanceEntry(existing, removal, false)
    expect(merged.instrumented?.commit).toBe('aaaa')
    expect(merged.retired?.commit).toBe('cccc')
  })

  it('takes the window add for a genuinely new event', () => {
    const add = {
      instrumented: { commit: 'dddd', date: '2025-05-01', pr: '5' },
      retired: null,
      last_change: { commit: 'dddd', date: '2025-05-01', pr: '5' },
    }
    expect(mergeProvenanceEntry(undefined, add, false).instrumented?.commit).toBe(
      'dddd',
    )
  })

  it('does not stamp a false recent instrumentation on an event that predates the window', () => {
    const add = {
      instrumented: { commit: 'dddd', date: '2025-05-01', pr: '5' },
      retired: null,
      last_change: { commit: 'dddd', date: '2025-05-01', pr: '5' },
    }
    const merged = mergeProvenanceEntry(undefined, add, true)
    expect(merged.instrumented).toBeNull()
  })
})

describe('call-site counting', () => {
  const paths = [
    'EVENTS.Dashboard.Viewed',
    'EVENTS.Dashboard.ViewedTwice',
    'EVENTS.Dashboard.Viewed.foo',
  ]

  it('counts each leaf reference exactly once', () => {
    const text = [
      'trackEvent(EVENTS.Dashboard.Viewed)',
      'trackEvent(EVENTS.Dashboard.Viewed, { a: 1 })',
      'x = EVENTS.Dashboard.Viewed.foo',
    ].join('\n')
    const counts = countCallSites([text], paths)
    expect(counts.get('EVENTS.Dashboard.Viewed')).toBe(2)
    expect(counts.get('EVENTS.Dashboard.ViewedTwice')).toBe(0)
    // The deeper path is its own leaf; it must not be counted against the prefix either
    // (parity with the python counter, which reports 1 here).
    expect(counts.get('EVENTS.Dashboard.Viewed.foo')).toBe(1)
  })

  it('matches a Prettier-wrapped key-path and a wrapped deeper access is not a leaf', () => {
    const wrapped = [
      '    inputRequest:',
      '      EVENTS.Dashboard.VoterContact.Texting.ScheduleCampaign.Audience',
      '        .EnterRequest,',
    ].join('\n')
    const path =
      'EVENTS.Dashboard.VoterContact.Texting.ScheduleCampaign.Audience.EnterRequest'
    expect(countCallSites([wrapped], [path]).get(path)).toBe(1)

    const deeper = 'x =\n  EVENTS.Dashboard.Viewed\n    .foo\n'
    expect(countCallSites([deeper], paths).get('EVENTS.Dashboard.Viewed')).toBe(0)
  })

  it('resolves a namespace alias inside its defining file only', () => {
    const defining = [
      'const planEvents = EVENTS.Dashboard.CampaignPlan',
      'fireOnce(planEvents.MediaRequested, { campaignId })',
      'trackEvent(planEvents.PlanDownloaded)',
    ].join('\n')
    const path = 'EVENTS.Dashboard.CampaignPlan.MediaRequested'
    expect(countCallSites([defining], [path]).get(path)).toBe(1)

    const scoped = [
      'const planEvents = EVENTS.Dashboard.CampaignPlan',
      'trackEvent(planEvents.MediaRequested)',
    ]
    // Split across two "files": the alias must not resolve into the second one.
    expect(
      countCallSites(scoped, [path]).get(path),
    ).toBe(0)
  })

  it('does not count an alias assignment that names a prefix', () => {
    const text = 'const planEvents = EVENTS.Dashboard.CampaignPlan\n'
    const path = 'EVENTS.Dashboard.CampaignPlan.MediaRequested'
    expect(countCallSites([text], [path]).get(path)).toBe(0)
  })

  it('resolves a wrapped alias reference', () => {
    const text = [
      'const audienceEvents =',
      '  EVENTS.Dashboard.VoterContact.Texting.ScheduleCampaign.Audience',
      'trackEvent(',
      '  audienceEvents',
      '    .CheckPoliticalParty,',
      ')',
    ].join('\n')
    const path =
      'EVENTS.Dashboard.VoterContact.Texting.ScheduleCampaign.Audience.CheckPoliticalParty'
    expect(countCallSites([text], [path]).get(path)).toBe(1)
  })

  it('sums a twin declaration across registries and resolves the first retirement', async () => {
    const eventsMap = new Map([
      ['Shared', ['EVENTS.Web.X', 'EVENTS.Api.X']],
      ['Dead', ['EVENTS.Web.Y']],
    ])
    const removal = async (path: string) =>
      path === 'EVENTS.Web.Y'
        ? { commit: 'c1', date: '2026-06-13', pr: '13' }
        : null
    const fields = await computeCallSiteFields(
      eventsMap,
      ['fire(EVENTS.Web.X)', 'fire(EVENTS.Api.X)'],
      removal,
    )
    expect(fields.get('Shared')).toMatchObject({
      call_site_count: 2,
      call_site_retired_date: null,
    })
    expect(fields.get('Dead')).toMatchObject({
      call_site_count: 0,
      call_site_retired_date: '2026-06-13',
      call_site_retired_commit: 'c1',
      call_site_retired_pr: '13',
    })
  })
})

describe('call-site removals from a diff', () => {
  it('finds a wrapped key-path removed across lines', () => {
    expect([
      ...keyPathsInDiffBlock(
        'x = EVENTS.Dashboard.VoterContact\n  .Audience\n    .EnterRequest',
      ),
    ]).toEqual([
      'EVENTS.Dashboard.VoterContact.Audience.EnterRequest',
    ])
  })

  it('ignores a key-path that is only named in a comment', () => {
    expect([...keyPathsInDiffBlock('// drop EVENTS.X.Y from here')]).toEqual([])
    expect([...keyPathsInDiffBlock(' * see EVENTS.X.Y')]).toEqual([])
  })

  it('ignores a re-wrap and keeps the latest removal', async () => {
    const stream = [
      header('a1', '2026-01-01', 'feat: move (#1)', '10'),
      "-  x: EVENTS.A.B,",
      '+  y:\n    EVENTS.A.B,',
      "+++ b/x.ts",
      header('b2', '2026-02-01', 'feat: drop (#2)', '20'),
      "+++ b/x.ts",
      '-  x: EVENTS.A.B,',
      '+  x: 1,',
    ]
    const removals = await parseCallSiteRemovals(stream)
    expect(removals.get('EVENTS.A.B')?.commit).toBe('b2')
    expect(removals.get('EVENTS.A.B')?.pr).toBe('2')
  })
})

describe('PR gap resolution', () => {
  it('fills a null PR from the resolver and never overwrites one', async () => {
    const rows = [
      provenanceRow('A', { instrumented_commit: 'sha1' }),
      provenanceRow('B', {
        instrumented_commit: 'sha2',
        instrumented_pr: 'https://github.com/thegoodparty/omni/pull/99',
      }),
      provenanceRow('C', { retired_commit: 'sha3' }),
    ]
    const seen: string[] = []
    const { filled } = await resolvePrGaps(rows, async (sha) => {
      seen.push(sha)
      return `https://github.com/thegoodparty/omni/pull/${sha.length}`
    })
    expect(filled).toBe(2)
    expect(rows[0].instrumented_pr).toBe('https://github.com/thegoodparty/omni/pull/4')
    expect(rows[1].instrumented_pr).toBe(
      'https://github.com/thegoodparty/omni/pull/99',
    )
    expect(rows[2].retired_pr).toBe('https://github.com/thegoodparty/omni/pull/4')
    expect(seen.sort()).toEqual(['sha1', 'sha3'])
  })

  it('resolves each distinct SHA once and is a no-op without a resolver', async () => {
    const rows = [
      provenanceRow('A', { instrumented_commit: 'sha1' }),
      provenanceRow('B', { instrumented_commit: 'sha1' }),
    ]
    let calls = 0
    await resolvePrGaps(rows, async () => {
      calls += 1
      return '1'
    })
    expect(calls).toBe(1)
    expect(await resolvePrGaps(rows, null)).toEqual({ rows, filled: 0 })
  })

  it('picks the oldest merge that names a PR, and only the oldest for grafted history', () => {
    // Newest-first, as `git log` emits. A branch that pulled main in puts its own PR-less
    // merge first, so the oldest merge naming a PR is the real PR merge.
    const subjects = [
      "Merge remote-tracking branch 'origin/main' into feat",
      'Merge pull request #1636 from thegoodparty/feat',
    ].join('\n')
    expect(pickIntroducingPr(subjects)).toBe('1636')
    expect(pickIntroducingPr(subjects, true)).toBe('1636')
    // The strict rule refuses a guessed PR: here the OLDEST merge names no PR at all.
    const guessed = [
      'Merge pull request #1636 from thegoodparty/feat',
      "Merge remote-tracking branch 'origin/main' into feat",
    ].join('\n')
    expect(pickIntroducingPr(guessed)).toBe('1636')
    expect(pickIntroducingPr(guessed, true)).toBeNull()
    expect(pickIntroducingPr('')).toBeNull()
  })
})

describe('CSV contract', () => {
  const tmp = () => `${process.env.TMPDIR ?? '/tmp'}/prov-${Math.random().toString(36).slice(2)}`

  it('round-trips quoting, embedded commas and apostrophes', () => {
    const text = stringifyCsv([
      ['event_type', 'note'],
      ['Click Can\'t See Office', 'a, b'],
      ['Say "hi"', null],
    ])
    expect(parseCsv(text)).toEqual([
      ['event_type', 'note'],
      ["Click Can't See Office", 'a, b'],
      ['Say "hi"', ''],
    ])
  })

  it('writes LF, a header, sorted rows and empty fields for nulls', () => {
    const csv = tmp()
    writeProvenance(
      [
        provenanceRow('Event B'),
        provenanceRow('Event A', { event_type_slug: 'event_a', instrumented_pr: '7' }),
      ],
      csv,
    )
    const raw = readFileSync(csv, 'utf8')
    expect(raw).not.toContain('\r\n')
    const [headerLine, ...data] = raw.trimEnd().split('\n')
    expect(headerLine).toBe(PROVENANCE_COLUMNS.join(','))
    expect(data[0].startsWith('Event A,event_a,')).toBe(true)
    expect(data[1].startsWith('Event B,,')).toBe(true)
    // An event with no instrumentation renders every remaining field empty, not omitted.
    expect(data[1]).toBe(['Event B', '', ...Array(PROVENANCE_COLUMNS.length - 2).fill('')].join(','))

    const rows = readProvenanceRows(csv)
    expect(rows.get('Event A')?.instrumented_pr).toBe(
      'https://github.com/thegoodparty/omni/pull/7',
    )
    expect(rows.get('Event A')?.retired_commit).toBeNull()
  })

  it('returns no rows when the file is absent', () => {
    expect(readProvenanceRows(tmp()).size).toBe(0)
  })

  it('renders each PR under its own repo when an origin map is given', () => {
    const csv = tmp()
    writeProvenance(
      [
        provenanceRow('Grafted', {
          instrumented_commit: 'sha1',
          instrumented_pr: 'https://github.com/thegoodparty/omni/pull/708',
        }),
        provenanceRow('Native', {
          instrumented_commit: 'sha2',
          instrumented_pr: '2110',
        }),
      ],
      csv,
      new Map([['sha1', 'gp-webapp']]),
    )
    const rows = readProvenanceRows(csv)
    expect(rows.get('Grafted')?.instrumented_pr).toBe(
      'https://github.com/thegoodparty/gp-webapp/pull/708',
    )
    expect(rows.get('Native')?.instrumented_pr).toBe(
      'https://github.com/thegoodparty/omni/pull/2110',
    )
  })
})

describe('provisional upsert', () => {
  const tmp = () => `${process.env.TMPDIR ?? '/tmp'}/prov-${Math.random().toString(36).slice(2)}`

  it('writes only what is knowable before the merge', () => {
    const csv = tmp()
    const written = upsertProvenanceRow({
      eventType: 'Polls - Poll Viewed',
      direction: 'add',
      pr: '1234',
      date: '2026-06-25',
      updatedAt: '2026-06-25T10:00:00',
      csvPath: csv,
    })
    expect(written).toMatchObject({
      event_type_slug: 'polls_poll_viewed',
      instrumented_pr: 'https://github.com/thegoodparty/omni/pull/1234',
      instrumented_date: '2026-06-25',
      instrumented_commit: null,
      retired_date: null,
      last_code_change_date: '2026-06-25',
      updated_at: '2026-06-25T10:00:00',
    })
  })

  it('fills a previously empty PR without moving the first-seen date', () => {
    const csv = tmp()
    upsertProvenanceRow({
      eventType: 'E',
      direction: 'add',
      date: '2026-06-01',
      updatedAt: 't',
      csvPath: csv,
    })
    upsertProvenanceRow({
      eventType: 'E',
      direction: 'add',
      pr: '2115',
      date: '2026-06-25',
      updatedAt: 't',
      csvPath: csv,
    })
    const row = readProvenanceRows(csv).get('E')
    expect(row?.instrumented_pr).toBe(
      'https://github.com/thegoodparty/omni/pull/2115',
    )
    expect(row?.instrumented_date).toBe('2026-06-01')
  })

  it('clears a stale call-site count on re-add so the monitor emits no false flag', () => {
    const csv = tmp()
    writeProvenance(
      [
        provenanceRow('E', {
          call_site_count: '0',
          call_site_retired_date: '2026-06-01',
          retired_date: '2026-06-01',
          retired_pr: '5',
        }),
      ],
      csv,
    )
    upsertProvenanceRow({
      eventType: 'E',
      direction: 'add',
      pr: '9',
      date: '2026-06-25',
      updatedAt: 't',
      csvPath: csv,
    })
    const row = readProvenanceRows(csv).get('E')
    expect(row?.call_site_count).toBeNull()
    expect(row?.retired_date).toBeNull()
    expect(row?.call_site_retired_date).toBeNull()
  })

  it('does not clobber a recorded retirement, but fills an empty PR', () => {
    const csv = tmp()
    upsertProvenanceRow({
      eventType: 'E',
      direction: 'retire',
      pr: '10',
      date: '2026-06-01',
      updatedAt: 't',
      csvPath: csv,
    })
    upsertProvenanceRow({
      eventType: 'E',
      direction: 'retire',
      pr: '20',
      date: '2026-06-25',
      updatedAt: 't',
      csvPath: csv,
    })
    const row = readProvenanceRows(csv).get('E')
    expect(row?.retired_pr).toBe('https://github.com/thegoodparty/omni/pull/10')
    expect(row?.retired_date).toBe('2026-06-01')
  })

  it('keeps a recorded product when a later upsert omits it, and rejects an unknown one', () => {
    const csv = tmp()
    upsertProvenanceRow({
      eventType: 'E',
      direction: 'add',
      date: '2026-06-25',
      updatedAt: 't',
      csvPath: csv,
      product: 'serve',
    })
    upsertProvenanceRow({
      eventType: 'E',
      direction: 'add',
      date: '2026-06-26',
      updatedAt: 't',
      csvPath: csv,
    })
    expect(readProvenanceRows(csv).get('E')?.product).toBe('serve')
    expect(() =>
      upsertProvenanceRow({
        eventType: 'E',
        direction: 'add',
        date: '2026-06-26',
        updatedAt: 't',
        csvPath: csv,
        product: 'both' as 'win',
      }),
    ).toThrow(/product must be one of/)
  })
})

describe('expiry and summary', () => {
  it('expires a blank departed row but keeps one with code evidence', () => {
    const rows = new Map([
      ['Blank', provenanceRow('Blank', { product: 'win' })],
      ['History', provenanceRow('History', { instrumented_commit: 'abc' })],
      ['Live', provenanceRow('Live')],
    ])
    expect(expireUndeclaredBlankRows(rows, new Set(['Live']))).toEqual(['Blank'])
    expect([...rows.keys()].sort()).toEqual(['History', 'Live'])
  })

  it('skips expiry entirely when the universe read came back empty', () => {
    const rows = new Map([['Blank', provenanceRow('Blank')]])
    expect(expireUndeclaredBlankRows(rows, new Set())).toEqual([])
    expect(rows.size).toBe(1)
  })

  it('summarizes from the date null-pattern', () => {
    const summary = summarize([
      provenanceRow('Present', { instrumented_date: '2025-02-01' }),
      provenanceRow('Removed', {
        instrumented_date: '2025-02-01',
        retired_date: '2026-01-01',
      }),
      provenanceRow('NotFound'),
    ])
    expect(summary).toBe('3 rows (present=1, removed=1, not_found_in_code=1)')
  })
})

describe('CLI contract', () => {
  it('defaults the walk to the committed dataset and the deploy ref', () => {
    const args = parseArgs(['walk'])
    expect(args).toMatchObject({
      command: 'walk',
      since: '2024-06-01',
      ref: 'origin/main',
      noFetch: false,
      noPrResolve: false,
    })
    if (args.command !== 'walk') throw new Error('expected walk')
    expect(args.csv.endsWith('instrumentation_data/amplitude_event_provenance.csv')).toBe(
      true,
    )
    expect(args.state.endsWith('amplitude_event_provenance_state.json')).toBe(true)
  })

  it('accepts every walk flag the python engine accepts', () => {
    expect(
      parseArgs([
        'walk',
        '--repo',
        '/tmp/omni',
        '--since',
        'all',
        '--csv',
        CSV,
        '--state',
        's.json',
        '--ref',
        'origin/develop',
        '--no-fetch',
        '--no-pr-resolve',
      ]),
    ).toMatchObject({
      repo: '/tmp/omni',
      since: 'all',
      csv: CSV,
      state: 's.json',
      ref: 'origin/develop',
      noFetch: true,
      noPrResolve: true,
    })
  })

  it('parses the upsert subcommand and rejects bad input', () => {
    expect(
      parseArgs([
        'upsert',
        '--event',
        'Polls - Poll Viewed',
        '--direction',
        'retire',
        '--pr',
        '7',
        '--product',
        'win',
      ]),
    ).toMatchObject({
      command: 'upsert',
      event: 'Polls - Poll Viewed',
      direction: 'retire',
      pr: '7',
      product: 'win',
    })
    expect(() => parseArgs(['upsert', '--event', 'E'])).toThrow(/--direction/)
    expect(() =>
      parseArgs(['upsert', '--event', 'E', '--direction', 'sideways']),
    ).toThrow(/add or retire/)
    expect(() =>
      parseArgs(['upsert', '--event', 'E', '--direction', 'add', '--product', 'both']),
    ).toThrow(/--product/)
    expect(() => parseArgs(['walk', '--bogus'])).toThrow(/unknown walk flag/)
    expect(() => parseArgs([])).toThrow(/Usage/)
  })
})
