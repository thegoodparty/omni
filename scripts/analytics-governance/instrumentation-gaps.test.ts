import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadGotchas } from './governance-gotchas'
import * as ig from './instrumentation-gaps'
import type { JudgeClient, JudgeResponse } from './llm-judge'

const scratch = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`))

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

// main() and the sweep helpers default their state files into the committed data dir, so
// without this every sweep-running test would write the repo's real files. The defaults are
// read from the environment so an override is possible at all.
const previousEnv = { ...process.env }
beforeEach(() => {
  const dir = scratch('run-state')
  process.env.GP_GOVERNANCE_DATA_DIR = dir
})

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in previousEnv)) delete process.env[key]
  }
  Object.assign(process.env, previousEnv)
})

const entry = (gid: string, over: Record<string, unknown> = {}) => ({
  id: gid,
  surface_type: 'form_submit',
  location: 'a/B.tsx',
  disposition: 'accepted',
  reason: 'human reason',
  rank: 2,
  first_seen: '2026-08-01',
  last_seen: '2026-08-06',
  ...over,
})

const fakeClient =
  (payload: unknown, finishReason = 'tool-calls') =>
  (): JudgeClient =>
  async () => {
    const response: JudgeResponse = {
      finishReason,
      toolCalls: [{ toolName: 'report_gap_verdicts', input: payload }],
    }
    return response
  }

const verdictPayload = (results: Record<string, unknown>[]) => ({ results })

const gapVerdict = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  is_gap: true,
  rubric_rule: 'route',
  dashboard_question: 'q',
  rank: 3,
  reason: 'r',
  ...over,
})

describe('config and exclusion', () => {
  it('matches package and file globs the way the committed config does', () => {
    const globs = [
      'packages/gp-admin/**',
      'packages/prototypes/**',
      '**/*.test.tsx',
      '**/*.stories.tsx',
      'packages/gp-webapp/app/api/health/**',
    ]
    expect(ig.isExcluded('packages/gp-admin/app/page.tsx', globs)).toBe(true)
    expect(
      ig.isExcluded('packages/gp-webapp/components/Foo.test.tsx', globs),
    ).toBe(true)
    expect(
      ig.isExcluded('packages/gp-webapp/app/api/health/route.ts', globs),
    ).toBe(true)
    expect(
      ig.isExcluded('packages/gp-webapp/app/dashboard/page.tsx', globs),
    ).toBe(false)
  })

  it('treats a `*` as crossing directory boundaries, like the Python fnmatch it replaces', () => {
    // `*` crosses `/` in Python's fnmatch, so this matches the nested file — a path-aware
    // matcher would stop excluding it.
    expect(ig.isExcluded('a/b/c/d.tsx', ['a/*.tsx'])).toBe(true)
    expect(ig.isExcluded('a/b/c/d.tsx', ['a/*/d.tsx'])).toBe(true)
    expect(
      ig.isExcluded('packages/gp-webapp/e2e-tests/x.ts', ['**/e2e-tests/**']),
    ).toBe(true)
  })

  it('falls back to the default roots when the config predates scan_roots', () => {
    const dir = scratch('config')
    const path = join(dir, 'c.yaml')
    writeFileSync(path, 'exclude_globs: []\n')
    const cfg = ig.loadGapConfig(path)
    expect(new Set(cfg.scan_roots.map((r) => r.path))).toEqual(
      new Set(['packages/gp-webapp', 'packages/gp-api/src']),
    )
  })

  it('returns empty excludes and default roots for a missing file', () => {
    const cfg = ig.loadGapConfig(join(scratch('missing'), 'nope.yaml'))
    expect(cfg.exclude_globs).toEqual([])
    expect(cfg.scan_roots).toHaveLength(2)
  })

  it('reads the committed scan roots', () => {
    const cfg = ig.loadGapConfig()
    const paths = new Set(cfg.scan_roots.map((r) => r.path))
    expect(paths.has('packages/gp-api/src')).toBe(true)
    expect(paths.has('packages/gp-admin')).toBe(false)
    expect(
      cfg.scan_roots.every((r) => ['webapp', 'api'].includes(r.detectors)),
    ).toBe(true)
  })
})

describe('route enumeration', () => {
  it('derives URL patterns from page paths', () => {
    const f = ig.routePatternFromPagePath
    expect(f('packages/gp-webapp/app/dashboard/page.tsx')).toBe('/dashboard')
    expect(f('packages/gp-webapp/app/page.tsx')).toBe('/')
    expect(
      f('packages/gp-webapp/app/dashboard/campaign/[slug]/edit/page.tsx'),
    ).toBe('/dashboard/campaign/[slug]/edit')
    // route groups (parenthesized dirs) are not URL segments
    expect(f('packages/gp-webapp/app/(marketing)/about/page.tsx')).toBe(
      '/about',
    )
  })

  it('skips excluded pages', () => {
    const out = ig.enumerateRouteSurfaces(
      [
        'packages/gp-webapp/app/dashboard/page.tsx',
        'packages/gp-webapp/app/api/health/route.ts',
        'packages/gp-webapp/app/logout/page.tsx',
      ],
      ['packages/gp-webapp/app/api/**', 'packages/gp-webapp/app/logout/**'],
    )
    expect(out.map((s) => s.id)).toEqual(['/dashboard'])
    expect(out[0].surface_type).toBe('route')
    expect(out[0].location).toBe('packages/gp-webapp/app/dashboard/page.tsx')
  })
})

describe('detectors', () => {
  it('finds webapp wizard, form and cta surfaces', () => {
    const text =
      'const [currentStep, setCurrentStep] = useState(0)\n' +
      'export function Wizard() {\n' +
      '  return <form onSubmit={handleSubmit}>\n' +
      '    <Button onClick={handlePublish}>Publish</Button>\n' +
      '  </form>\n' +
      '}\n'
    const out = ig.detectSurfacesInFile(
      'packages/gp-webapp/components/Wizard.tsx',
      text,
      'webapp',
    )
    const kinds = new Set(out.map((s) => s.surface_type))
    expect(kinds.has('wizard_stage')).toBe(true)
    expect(kinds.has('form_submit')).toBe(true)
    expect(kinds.has('cta')).toBe(true)
    expect(
      out.every((s) =>
        s.id.startsWith('packages/gp-webapp/components/Wizard.tsx#'),
      ),
    ).toBe(true)
  })

  it('finds api job, webhook and status surfaces', () => {
    const text =
      "@Processor('briefing')\n" +
      'export class BriefingWorker {\n' +
      "  @Post('webhook')\n" +
      '  handleWebhook() {}\n' +
      "  async complete() { this.status = 'COMPLETED' }\n" +
      '}\n'
    const kinds = new Set(
      ig
        .detectSurfacesInFile(
          'packages/gp-api/src/briefing/briefing.worker.ts',
          text,
          'api',
        )
        .map((s) => s.surface_type),
    )
    expect(kinds.has('api_job')).toBe(true)
    expect(kinds.has('api_webhook')).toBe(true)
    expect(kinds.has('api_status')).toBe(true)
  })

  it('returns nothing for a plain file', () => {
    expect(
      ig.detectSurfacesInFile(
        'packages/gp-webapp/helpers/x.ts',
        'export const x = 1\n',
        'webapp',
      ),
    ).toEqual([])
  })

  it('resolves the detector set from the argument, not a path prefix', () => {
    const apiText = "@Processor('queue')\nclass W {}\n"
    expect(
      ig.detectSurfacesInFile('packages/gp-api/src/w.ts', apiText, 'api'),
    ).not.toEqual([])
    // the same text under the webapp detector set matches nothing
    expect(
      ig.detectSurfacesInFile('packages/gp-api/src/w.ts', apiText, 'webapp'),
    ).toEqual([])
  })
})

describe('extractContext', () => {
  const text = Array.from({ length: 100 }, (_, i) => `line${i}`).join('\n')

  it('windows around the match', () => {
    const out = ig.extractContext(text, /line50/, 10)
    expect(out).toContain('line50')
    expect(out.split('\n').length).toBeLessThanOrEqual(10)
    expect(out).not.toContain('line0') // windowed, not from the top
  })

  it('takes the head with no pattern', () => {
    const out = ig.extractContext(text, null, 5)
    expect(out.startsWith('line0')).toBe(true)
    expect(out).not.toContain('line50')
  })

  it('returns a short file whole', () => {
    expect(ig.extractContext('a\nb\nc', null, 40)).toBe('a\nb\nc')
  })
})

describe('tracking and gaps', () => {
  it('detects tracking calls', () => {
    expect(ig.hasTrackingCall('trackEvent(EVENTS.Foo.Bar, {})')).toBe(true)
    expect(ig.hasTrackingCall('this.analytics.track(userId, EVENTS.X.Y)')).toBe(
      true,
    )
    expect(ig.hasTrackingCall('const x = 1')).toBe(false)
  })

  it('filters surfaces in tracked files for the file-level types', () => {
    const surfaces = [
      { id: '/dashboard', surface_type: 'route', location: 'a/page.tsx' },
      { id: '/settings', surface_type: 'route', location: 'b/page.tsx' },
    ]
    const gaps = ig.findGaps(surfaces, new Set(['a/page.tsx']))
    expect(gaps.map((g) => g.id)).toEqual(['/settings'])
  })

  it('ranks wizard before route before cta', () => {
    expect(ig.rankGap({ surface_type: 'wizard_stage' })).toBeLessThan(
      ig.rankGap({ surface_type: 'route' }),
    )
    expect(ig.rankGap({ surface_type: 'route' })).toBeLessThan(
      ig.rankGap({ surface_type: 'cta' }),
    )
    expect(ig.rankGap({ surface_type: 'mystery' })).toBe(5)
  })
})

const TWO_FORMS = `import { trackEvent } from 'helpers/analyticsHelper'

const Tracked = () => {
  const onSave = () => { trackEvent('Saved', {}) }
  return <form onSubmit={onSave} />
}

const Untracked = () => {
  const onSend = () => { void send() }
  return <form onSubmit={onSend} />
}
`

describe('per-surface scoping', () => {
  it('yields exactly one gap in a partly instrumented file', () => {
    const surfaces = ig.detectSurfacesInFile(
      'packages/gp-webapp/app/x/F.tsx',
      TWO_FORMS,
      'webapp',
    )
    const forms = surfaces.filter((s) => s.surface_type === 'form_submit')
    expect(forms).toHaveLength(2)
    const gaps = ig
      .findGaps(surfaces, new Set(['packages/gp-webapp/app/x/F.tsx']))
      .filter((g) => g.surface_type === 'form_submit')
    expect(new Set(gaps.map((g) => g.id))).toEqual(
      new Set(['packages/gp-webapp/app/x/F.tsx#form_submit#Untracked']),
    )
  })

  it('keeps the historic id for a single match', () => {
    // The existing single-match state entries must survive untouched.
    const surfaces = ig.detectSurfacesInFile(
      'a/B.tsx',
      'const Only = () => <form onSubmit={onSend} />\n',
      'webapp',
    )
    expect(surfaces[0].id).toBe('a/B.tsx#form_submit')
  })

  it('keeps cta as one surface per file', () => {
    const text =
      'const P = () => (<div><Button onClick={a}>A</Button><Button onClick={b}>B</Button></div>)\n'
    const ctas = ig
      .detectSurfacesInFile('a/B.tsx', text, 'webapp')
      .filter((s) => s.surface_type === 'cta')
    expect(ctas).toHaveLength(1)
    expect(ctas[0].id).toBe('a/B.tsx#cta')
  })

  it('does not collide two matches inside one symbol', () => {
    const text =
      'const Both = () => {\n  return (<div>\n    <form onSubmit={a} />\n' +
      '    <form onSubmit={b} />\n  </div>)\n}\n'
    const ids = ig
      .detectSurfacesInFile('a/B.tsx', text, 'webapp')
      .filter((s) => s.surface_type === 'form_submit')
      .map((s) => s.id)
    expect(new Set(ids).size).toBe(2)
    expect(ids).toContain('a/B.tsx#form_submit#Both')
    expect(ids.some((id) => id.startsWith('a/B.tsx#form_submit#L'))).toBe(true)
  })

  it('scopes to a handler declared far from the JSX', () => {
    // The regression that decides the ticket. A component that fires unrelated events must not
    // mask an untracked submit whose handler is declared elsewhere in the same component.
    const text =
      "const Body = () => {\n  useEffect(() => { trackEvent('Peripheral', {}) }, [])\n" +
      '  // filler\n'.repeat(30) +
      '  const onSend = useCallback(() => {\n    void send()\n  }, [])\n' +
      '  // filler\n'.repeat(30) +
      '  return <form onSubmit={onSend} />\n}\n'
    const form = ig
      .detectSurfacesInFile('a/Body.tsx', text, 'webapp')
      .find((s) => s.surface_type === 'form_submit')
    expect(form?.scope_kind).toBe('handler')
    expect(form?.has_tracking).toBe(false)
  })

  it('drops a wizard match inside a type declaration', () => {
    const text =
      'interface Props {\n  currentStep?: string\n}\n' +
      'const C = () => { const x = currentStep; return null }\n'
    const wiz = ig
      .detectSurfacesInFile('a/B.tsx', text, 'webapp')
      .filter((s) => s.surface_type === 'wizard_stage')
    expect(wiz).toHaveLength(1)
  })

  it('keeps surface ids safe for the digest table', () => {
    const surfaces = ig.detectSurfacesInFile('a/B.tsx', TWO_FORMS, 'webapp')
    expect(
      surfaces.every((s) => !s.id.includes('|') && !s.id.includes('\n')),
    ).toBe(true)
  })

  it('gives two matches on one line distinct ids', () => {
    const text =
      'const B = () => (<div><form onSubmit={a} /><form onSubmit={b} /></div>)\n'
    const ids = ig
      .detectSurfacesInFile('a/B.tsx', text, 'webapp')
      .filter((s) => s.surface_type === 'form_submit')
      .map((s) => s.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  it('adds an ordinal for a third collision on one line', () => {
    const text =
      'const Both = () => {\n' +
      '  return (<div><form onSubmit={a} /><form onSubmit={b} /><form onSubmit={d} /></div>)\n' +
      '}\n'
    const ids = ig
      .detectSurfacesInFile('a/B.tsx', text, 'webapp')
      .filter((s) => s.surface_type === 'form_submit')
      .map((s) => s.id)
    expect(new Set(ids).size).toBe(3)
    expect(ids.some((id) => id.endsWith('.2'))).toBe(true)
  })

  it('keeps a wizard one surface per file with a scope-level check', () => {
    const text =
      'const Flow = () => {\n  const [currentStep, setCurrentStep] = useState(0)\n' +
      '  const next = () => { setCurrentStep(currentStep + 1) }\n' +
      '  return <div>{currentStep}</div>\n}\n'
    const wiz = ig
      .detectSurfacesInFile('a/F.tsx', text, 'webapp')
      .filter((s) => s.surface_type === 'wizard_stage')
    expect(wiz).toHaveLength(1)
    expect(wiz[0].id).toBe('a/F.tsx#wizard_stage')
    expect(wiz[0].has_tracking).toBe(false)
  })

  it('sees a destructured handler’s own tracking', () => {
    const text =
      'const Comp = () => {\n' +
      "  const onSend = ({ id }: Args) => { trackEvent('Sent', {}) }\n" +
      '  return <form onSubmit={onSend} />\n}\n'
    const surface = ig
      .detectSurfacesInFile('a/C.tsx', text, 'webapp')
      .find((s) => s.surface_type === 'form_submit')
    expect(surface?.scope_kind).toBe('handler')
    expect(surface?.has_tracking).toBe(true)
  })
})

describe('scanRepo', () => {
  it('finds a route gap and ignores a tracked page', () => {
    const root = scratch('scan')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return null}',
    )
    write(
      join(root, 'packages/gp-webapp/app/settings/page.tsx'),
      "import {trackEvent} from 'helpers/analyticsHelper'\n" +
        "export default function S(){ trackEvent('x'); return null }",
    )
    const [surfaces, tracked] = ig.scanRepo(root, [])
    const ids = new Set(surfaces.map((s) => s.id))
    expect(ids.has('/dashboard')).toBe(true)
    expect(ids.has('/settings')).toBe(true)
    expect(tracked.has('packages/gp-webapp/app/settings/page.tsx')).toBe(true)
    const gapIds = new Set(ig.findGaps(surfaces, tracked).map((g) => g.id))
    expect(gapIds.has('/dashboard')).toBe(true)
    expect(gapIds.has('/settings')).toBe(false)
  })

  it('enriches the snippet', () => {
    const root = scratch('snippet')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return <div>hi</div>}',
    )
    const [surfaces] = ig.scanRepo(root, [])
    const route = surfaces.find((s) => s.id === '/dashboard')
    expect(route?.snippet).toBeTruthy()
  })

  it('windows the snippet on the surface’s own match', () => {
    const root = scratch('snip2')
    write(join(root, 'packages/gp-webapp/app/x/F.tsx'), TWO_FORMS)
    const [surfaces] = ig.scanRepo(
      root,
      [],
      [{ path: 'packages/gp-webapp', detectors: 'webapp' }],
    )
    const untracked = surfaces.find((s) =>
      s.id.endsWith('#form_submit#Untracked'),
    )
    expect(untracked?.snippet).toContain('onSend')
  })

  it('walks a configured third root', () => {
    const root = scratch('third')
    write(
      join(root, 'packages/other-api/src/jobs/sender.ts'),
      "@Processor('send')\nclass S { run(){} }\n",
    )
    const [surfaces] = ig.scanRepo(
      root,
      [],
      [{ path: 'packages/other-api/src', detectors: 'api' }],
    )
    expect(
      surfaces.some(
        (s) => s.location === 'packages/other-api/src/jobs/sender.ts',
      ),
    ).toBe(true)
  })
})

describe('hook hint', () => {
  it('follows only hook imports', () => {
    const text =
      "import { useThing } from './useThing'\nimport { Child } from './Child'\n" +
      'const C = () => <form onSubmit={x} />\n'
    const known = new Set(['a/useThing.ts', 'a/Child.tsx'])
    const exists = (rel: string) => known.has(rel)
    expect(
      ig.hookFiresEvents('a/C.tsx', text, new Set(['a/useThing.ts']), exists),
    ).toBe(true)
    // only an ordinary child component fires -> false, because a parent importing a tracked
    // child says nothing about the parent's own surface
    expect(
      ig.hookFiresEvents('a/C.tsx', text, new Set(['a/Child.tsx']), exists),
    ).toBe(false)
  })

  it('rides in the judge payload', () => {
    const messages = ig.buildJudgeMessages([
      {
        id: 'a/B.tsx#form_submit',
        surface_type: 'form_submit',
        location: 'a/B.tsx',
        snippet: 'x',
        tracked_in_hook: true,
      },
    ])
    expect(messages[0].content).toContain('"tracked_in_hook": true')
  })

  it('never removes a candidate', () => {
    const root = scratch('hook')
    write(
      join(root, 'packages/gp-webapp/app/x/useForm.ts'),
      "import { trackEvent } from 'h'\nexport const useForm = () => trackEvent('S', {})\n",
    )
    write(
      join(root, 'packages/gp-webapp/app/x/C.tsx'),
      "import { useForm } from './useForm'\nconst C = () => <form onSubmit={s} />\n",
    )
    const [surfaces, tracked] = ig.scanRepo(
      root,
      [],
      [{ path: 'packages/gp-webapp', detectors: 'webapp' }],
    )
    const hinted = ig
      .findGaps(surfaces, tracked)
      .filter((g) => g.location.endsWith('C.tsx'))
    expect(hinted.length).toBeGreaterThan(0)
    expect(hinted[0].tracked_in_hook).toBe(true)
  })
})

describe('nearbyEventRefs', () => {
  it('reads sibling files and caps', () => {
    const root = scratch('refs')
    const dir = join(root, 'packages/gp-webapp/app/x')
    write(join(dir, 'C.tsx'), 'const C = () => <form />\n')
    write(
      join(dir, 'useThing.ts'),
      'trackEvent(EVENTS.Outreach.CampaignCompleted)\ntrackEvent(EVENTS.Outreach.A)\n',
    )
    expect(ig.nearbyEventRefs(root, 'packages/gp-webapp/app/x/C.tsx')).toEqual([
      'EVENTS.Outreach.A',
      'EVENTS.Outreach.CampaignCompleted',
    ])
    expect(
      ig.nearbyEventRefs(root, 'packages/gp-webapp/app/x/C.tsx', 1),
    ).toEqual(['EVENTS.Outreach.A'])
  })

  it('keeps a nested registry path whole', () => {
    const root = scratch('refs2')
    write(
      join(root, 'packages/gp-webapp/app/x/C.tsx'),
      'trackEvent(EVENTS.Outreach.Flow.StepViewed)\n',
    )
    expect(ig.nearbyEventRefs(root, 'packages/gp-webapp/app/x/C.tsx')).toEqual([
      'EVENTS.Outreach.Flow.StepViewed',
    ])
  })

  it('rides in the judge payload', () => {
    const messages = ig.buildJudgeMessages([
      {
        id: 'a',
        surface_type: 'form_sub mit',
        location: 'a.tsx',
        nearby_events: ['EVENTS.X.Y'],
      } as never,
    ])
    expect(messages[0].content).toContain('"nearby_events": [')
  })
})

describe('selectCandidates', () => {
  it('drops triaged gaps and caps by rank', () => {
    const gaps = [
      { id: '/a', surface_type: 'wizard_stage', location: 'a.tsx' },
      { id: '/b', surface_type: 'cta', location: 'b.tsx' },
      { id: '/c', surface_type: 'route', location: 'c.tsx' },
      { id: '/d', surface_type: 'form_submit', location: 'd.tsx' },
    ]
    const prior = {
      '/c': { disposition: 'dismissed' },
      '/b': { disposition: 'new' },
    }
    expect(ig.selectCandidates(gaps, prior, 2).map((g) => g.id)).toEqual([
      '/a',
      '/d',
    ])
  })

  it('keeps a new disposition eligible', () => {
    const gaps = [{ id: '/x', surface_type: 'route', location: 'x.tsx' }]
    expect(
      ig
        .selectCandidates(gaps, { '/x': { disposition: 'new' } }, 10)
        .map((g) => g.id),
    ).toEqual(['/x'])
  })

  it('returns every gap when the limit is null', () => {
    const gaps = Array.from({ length: 40 }, (_, i) => ({
      id: `/x${i}`,
      surface_type: 'route',
      location: `${i}.tsx`,
    }))
    expect(ig.selectCandidates(gaps, {}, null)).toHaveLength(40)
  })

  it('judges fresh gaps before standing low-value ones', () => {
    // A low gap stays `new` so it can turn needed, but it must not hold the judge window
    // against surfaces that were never judged.
    const gaps = [
      { id: 'a', surface_type: 'wizard_stage', location: 'a.tsx' },
      { id: 'z', surface_type: 'wizard_stage', location: 'z.tsx' },
    ]
    const prior = { a: { disposition: 'new', value: 'low' } }
    expect(ig.selectCandidates(gaps, prior, 1).map((g) => g.id)).toEqual(['z'])
  })
})

describe('judge prompt and response', () => {
  it('builds candidate messages', () => {
    const messages = ig.buildJudgeMessages([
      { id: '/a', surface_type: 'route', location: 'a.tsx', snippet: 'x' },
    ])
    expect(messages[0].role).toBe('user')
    expect(messages[0].content).toContain('/a')
  })

  it('includes the rubric', () => {
    expect(ig.judgeSystemPrompt('RUBRIC-BODY-MARKER')).toContain(
      'RUBRIC-BODY-MARKER',
    )
  })

  it('includes gotchas when given and omits the header when not', () => {
    const withBook = ig.judgeSystemPrompt('RUBRIC-BODY', 'GOTCHAS-BODY-MARKER')
    expect(withBook).toContain('RUBRIC-BODY')
    expect(withBook).toContain('GOTCHAS-BODY-MARKER')
    const withoutBook = ig.judgeSystemPrompt('RUBRIC-BODY', '')
    expect(withoutBook).toContain('RUBRIC-BODY')
    expect(withoutBook).not.toContain('Known gotchas')
  })

  it('puts the questions before the fixed instructions', () => {
    const prompt = ig.judgeSystemPrompt('RUBRIC', '', 'Q-SECTION-MARKER')
    expect(prompt.indexOf('Q-SECTION-MARKER')).toBeLessThan(
      prompt.indexOf('Copy each id verbatim'),
    )
    expect(prompt).toContain('answers_question')
  })

  it('validates and filters unknown ids', () => {
    const response: JudgeResponse = {
      finishReason: 'tool-calls',
      toolCalls: [
        {
          toolName: 'report_gap_verdicts',
          input: verdictPayload([
            gapVerdict('/a', { rubric_rule: 'flow', rank: 0 }),
            gapVerdict('/hallucinated', { rubric_rule: 'x' }),
          ]),
        },
      ],
    }
    const out = ig.parseJudgeResponse(response, ['/a'])
    expect(Object.keys(out)).toEqual(['/a'])
    expect(out['/a'].is_gap).toBe(true)
  })

  it('throws when there is no tool call', () => {
    expect(() =>
      ig.parseJudgeResponse({ finishReason: 'stop', toolCalls: [] }, ['/a']),
    ).toThrow()
  })

  it('names truncation on a max-token stop', () => {
    // Left to the schema this surfaces as a missing field, which points at the schema instead
    // of the budget — the exact misdirection that hid this for a month.
    expect(() =>
      ig.parseJudgeResponse(
        {
          finishReason: 'length',
          toolCalls: [{ toolName: 'report_gap_verdicts', input: {} }],
        },
        ['/a'],
      ),
    ).toThrow(/truncated/)
  })

  it('rejects a malformed verdict carrying a valid id', () => {
    expect(() =>
      ig.parseJudgeResponse(
        {
          finishReason: 'tool-calls',
          toolCalls: [
            {
              toolName: 'report_gap_verdicts',
              input: verdictPayload([{ id: '/a' }]),
            },
          ],
        },
        ['/a'],
      ),
    ).toThrow()
  })

  it('fails the whole batch on a malformed hallucinated verdict', () => {
    // Validation must run before the allowed-id filter, so this fails the whole batch instead
    // of silently dropping /c and returning /a as if the batch were clean.
    expect(() =>
      ig.parseJudgeResponse(
        {
          finishReason: 'tool-calls',
          toolCalls: [
            {
              toolName: 'report_gap_verdicts',
              input: verdictPayload([gapVerdict('/a'), { id: '/c' }]),
            },
          ],
        },
        ['/a', '/b'],
      ),
    ).toThrow()
  })

  it('scales and bounds the output budget', () => {
    expect(ig.judgeMaxTokens(1)).toBeLessThan(ig.judgeMaxTokens(25))
    expect(ig.judgeMaxTokens(25)).toBeGreaterThanOrEqual(10_000)
    expect(ig.judgeMaxTokens(10_000)).toBeLessThanOrEqual(32_000)
  })

  it('keeps old verdicts valid through schema defaults', () => {
    const parsed = ig.JudgeBatchSchema.parse({
      results: [
        {
          id: 'a',
          is_gap: true,
          rubric_rule: 'r',
          dashboard_question: 'q',
          rank: 1,
          reason: 'x',
        },
      ],
    })
    const [verdict] = parsed.results
    expect(verdict.answers_question).toBe('')
    expect(verdict.fix).toBe('new_event')
    expect(verdict.extend_event).toBe('')
    expect(verdict.extend_property).toBe('')
  })

  it('rejects an unknown fix', () => {
    expect(() =>
      ig.JudgeBatchSchema.parse(
        verdictPayload([gapVerdict('a', { fix: 'other' })]),
      ),
    ).toThrow()
  })
})

describe('judgeCandidates / judgeAll', () => {
  it('forces the tool and sends the derived budget', async () => {
    const seen: Record<string, unknown>[] = []
    const client: JudgeClient = async (request) => {
      seen.push(request as unknown as Record<string, unknown>)
      return {
        finishReason: 'tool-calls',
        toolCalls: [
          {
            toolName: 'report_gap_verdicts',
            input: verdictPayload([gapVerdict('/a', { rubric_rule: 'flow' })]),
          },
        ],
      }
    }
    const out = await ig.judgeCandidates(
      [
        {
          id: '/a',
          surface_type: 'wizard_stage',
          location: 'a.tsx',
          snippet: 'x',
        },
      ],
      'RUBRIC',
      { client, model: 'claude-sonnet-5' },
    )
    expect(out['/a'].is_gap).toBe(true)
    expect(seen[0].model).toBe('claude-sonnet-5')
    expect(seen[0].tool).toMatchObject({ name: 'report_gap_verdicts' })
    expect(seen[0].system).toMatch(/^RUBRIC/)
    expect(seen[0].maxOutputTokens).toBe(ig.judgeMaxTokens(1))
  })

  it('threads gotchas into the prompt', async () => {
    const seen: Record<string, unknown>[] = []
    const client: JudgeClient = async (request) => {
      seen.push(request as unknown as Record<string, unknown>)
      throw new Error('stop after prompt assembly')
    }
    await ig
      .judgeCandidates(
        [{ id: '/a', surface_type: 'route', location: 'a.tsx' }],
        'RUBRIC-BODY',
        { client, model: 'm', gotchas: 'GOTCHAS-BODY-MARKER' },
      )
      .catch(() => undefined)
    expect(seen[0].system).toContain('RUBRIC-BODY')
    expect(seen[0].system).toContain('GOTCHAS-BODY-MARKER')
  })

  it('rejects a malformed verdict', async () => {
    await expect(
      ig.judgeCandidates(
        [{ id: '/a', surface_type: 'route', location: 'a.tsx', snippet: '' }],
        'RUBRIC',
        {
          client: async () => ({
            finishReason: 'tool-calls',
            toolCalls: [
              {
                toolName: 'report_gap_verdicts',
                input: verdictPayload([{ id: '/a' }]),
              },
            ],
          }),
          model: 'm',
        },
      ),
    ).rejects.toThrow()
  })

  it('chunks and merges, threading gotchas to every chunk', async () => {
    const systems: string[] = []
    const client: JudgeClient = async (request) => {
      systems.push(request.system)
      const items = JSON.parse(
        request.messages[0].content.split('\n\n').slice(1).join('\n\n'),
      )
      return {
        finishReason: 'tool-calls',
        toolCalls: [
          {
            toolName: 'report_gap_verdicts',
            input: verdictPayload(
              items.map((item: { id: string }) =>
                gapVerdict(item.id, { rubric_rule: 'r', rank: 1, reason: 'x' }),
              ),
            ),
          },
        ],
      }
    }
    const candidates = Array.from({ length: 5 }, (_, i) => ({
      id: `/x${i}`,
      surface_type: 'route',
      location: `${i}.tsx`,
      snippet: '',
    }))
    const out = await ig.judgeAll(candidates, 'RUBRIC-BODY', {
      client,
      model: 'm',
      chunkSize: 2,
      gotchas: 'GOTCHAS-BODY-MARKER',
    })
    expect(new Set(Object.keys(out)).size).toBe(5)
    // 5 candidates at chunkSize 2 is three calls. Asserting the count first is what keeps the
    // "every chunk" assertions below from passing vacuously.
    expect(systems).toHaveLength(3)
    expect(systems.every((s) => s.includes('GOTCHAS-BODY-MARKER'))).toBe(true)
    expect(systems.every((s) => s.includes('RUBRIC-BODY'))).toBe(true)
  })
})

describe('runJudgment', () => {
  it('skips without a key', async () => {
    const [verdicts, status] = await ig.runJudgment(
      [{ id: '/a', surface_type: 'route', location: 'a.tsx', snippet: '' }],
      { apiKey: null, model: 'm', rubricPath: join(scratch('rubric'), 'r.md') },
    )
    expect(verdicts).toEqual({})
    expect(status).toContain('ANTHROPIC_API_KEY')
  })

  it('is a no-op with no candidates', async () => {
    const [verdicts, status] = await ig.runJudgment([], {
      apiKey: 'k',
      model: 'm',
    })
    expect(verdicts).toEqual({})
    expect(status).toBe('no-candidates')
  })

  it('skips when the rubric is unreadable', async () => {
    // A directory at the path raises EISDIR, not ENOENT; runJudgment must still degrade.
    const [verdicts, status] = await ig.runJudgment(
      [{ id: '/a', surface_type: 'route', location: 'a.tsx', snippet: '' }],
      { apiKey: 'k', model: 'm', rubricPath: scratch('rubric-dir') },
    )
    expect(verdicts).toEqual({})
    expect(status).toBe('skipped: rubric unavailable')
  })

  it('swallows a client error', async () => {
    const dir = scratch('rubric-err')
    const rubric = join(dir, 'r.md')
    writeFileSync(rubric, 'RUBRIC')
    const [verdicts, status] = await ig.runJudgment(
      [{ id: '/a', surface_type: 'route', location: 'a.tsx', snippet: '' }],
      {
        apiKey: 'k',
        model: 'm',
        rubricPath: rubric,
        clientFactory: () => async () => {
          throw new Error('429 overloaded')
        },
      },
    )
    expect(verdicts).toEqual({})
    expect(status.startsWith('failed:')).toBe(true)
  })

  it('resolves the ok path and sends the gotchas book', async () => {
    const dir = scratch('rubric-ok')
    const rubric = join(dir, 'r.md')
    writeFileSync(rubric, 'RUBRIC-BODY')
    const book = join(dir, 'book.md')
    writeFileSync(book, 'GOTCHAS-BODY-MARKER')
    const seen: Record<string, unknown>[] = []
    const [verdicts, status] = await ig.runJudgment(
      [
        {
          id: '/a',
          surface_type: 'wizard_stage',
          location: 'a.tsx',
          snippet: 'x',
        },
      ],
      {
        apiKey: 'k',
        model: 'claude-sonnet-5',
        rubricPath: rubric,
        clientFactory: () => async (request) => {
          seen.push(request as unknown as Record<string, unknown>)
          return {
            finishReason: 'tool-calls',
            toolCalls: [
              {
                toolName: 'report_gap_verdicts',
                input: verdictPayload([
                  gapVerdict('/a', { rubric_rule: 'flow' }),
                ]),
              },
            ],
          }
        },
      },
    )
    expect(status).toBe('ok')
    expect(verdicts['/a'].rubric_rule).toBe('flow')
    expect(seen[0].system).toContain('RUBRIC-BODY')
  })

  it('still judges when the gotchas book is unreadable', async () => {
    const previous = process.env.GP_GOVERNANCE_GOTCHAS_PATH
    process.env.GP_GOVERNANCE_GOTCHAS_PATH = join(scratch('nobook'), 'nope.md')
    try {
      const dir = scratch('rubric-nobook')
      const rubric = join(dir, 'r.md')
      writeFileSync(rubric, '# rubric\n')
      const seen: Record<string, unknown>[] = []
      const [verdicts, status] = await ig.runJudgment(
        [{ id: '/a', surface_type: 'route', location: 'a.tsx' }],
        {
          apiKey: 'k',
          model: 'm',
          rubricPath: rubric,
          clientFactory: () => async (request) => {
            seen.push(request as unknown as Record<string, unknown>)
            throw new Error('stop after prompt assembly')
          },
        },
      )
      expect(verdicts).toEqual({})
      expect(status.startsWith('failed:')).toBe(true)
      expect(seen[0].system).toContain('# rubric')
      expect(seen[0].system).not.toContain('Known gotchas')
    } finally {
      if (previous === undefined) delete process.env.GP_GOVERNANCE_GOTCHAS_PATH
      else process.env.GP_GOVERNANCE_GOTCHAS_PATH = previous
    }
  })
})

describe('mergeJudgedState', () => {
  it('adds confirmed gaps and preserves human decisions', () => {
    const prior = {
      '/kept': {
        id: '/kept',
        surface_type: 'route',
        location: 'k.tsx',
        disposition: 'dismissed',
        reason: 'human said chrome',
        rank: 3,
        rubric_rule: 'old',
        dashboard_question: 'oldq',
        judge_reason: 'old',
        first_seen: '2026-07-01',
        last_seen: '2026-07-14',
      },
    }
    const verdicts = {
      '/new': gapVerdict('/new', {
        rubric_rule: 'flow',
        dashboard_question: 'drop-off?',
        rank: 0,
        reason: 'stage',
      }),
      '/kept': gapVerdict('/kept', {
        rubric_rule: 'route-x',
        dashboard_question: 'q2',
        rank: 2,
        reason: 'judge thinks gap',
      }),
      '/notgap': gapVerdict('/notgap', {
        is_gap: false,
        rubric_rule: 'chrome',
        reason: 'toggle',
      }),
    }
    const candidates = {
      '/new': { id: '/new', surface_type: 'wizard_stage', location: 'n.tsx' },
      '/kept': { id: '/kept', surface_type: 'route', location: 'k.tsx' },
      '/notgap': { id: '/notgap', surface_type: 'cta', location: 'c.tsx' },
    }
    const out = ig.mergeJudgedState(prior, verdicts, candidates, '2026-07-20')

    expect(out['/new'].disposition).toBe('new')
    expect(out['/new'].rubric_rule).toBe('flow')
    expect(out['/new'].dashboard_question).toBe('drop-off?')
    expect(out['/new'].judge_reason).toBe('stage')
    expect(out['/new'].reason).toBe('') // human field stays empty
    expect(out['/new'].first_seen).toBe('2026-07-20')

    expect(out['/kept'].disposition).toBe('dismissed')
    expect(out['/kept'].reason).toBe('human said chrome')
    expect(out['/kept'].first_seen).toBe('2026-07-01')
    expect(out['/kept'].last_seen).toBe('2026-07-20')
    expect(out['/kept'].rubric_rule).toBe('route-x')
    expect(out['/kept'].judge_reason).toBe('judge thinks gap')

    expect('/notgap' in out).toBe(false)
  })

  it('leaves an unseen prior entry untouched', () => {
    const prior = {
      '/old': {
        id: '/old',
        disposition: 'open',
        reason: '',
        rank: 3,
        last_seen: '2026-07-14',
      },
    }
    const out = ig.mergeJudgedState(prior, {}, {}, '2026-07-20')
    expect(out['/old'].last_seen).toBe('2026-07-14')
    expect(out['/old'].disposition).toBe('open')
  })

  it('preserves a ticket stamp', () => {
    const prior = {
      a: {
        id: 'a',
        surface_type: 'route',
        location: 'app/x/page.tsx',
        disposition: 'accepted',
        reason: '',
        first_seen: '2026-08-03',
        last_seen: '2026-08-03',
        ticket_url: 'https://clickup.com/t/DATA-1',
        actioned_at: '2026-08-03',
        rank: 1,
      },
    }
    const out = ig.mergeJudgedState(
      prior,
      { a: gapVerdict('a', { reason: 'still a gap', rank: 1 }) },
      { a: { id: 'a', surface_type: 'route', location: 'app/x/page.tsx' } },
      '2026-08-10',
    )
    expect(out.a.ticket_url).toBe('https://clickup.com/t/DATA-1')
    expect(out.a.actioned_at).toBe('2026-08-03')
    expect(out.a.disposition).toBe('accepted')
  })

  it('blanks a hallucinated question and marks it low value', () => {
    const out = ig.mergeJudgedState(
      {},
      {
        'a#form_submit': gapVerdict('a#form_submit', {
          answers_question: 'made_up',
        }),
      },
      {
        'a#form_submit': {
          id: 'a#form_submit',
          surface_type: 'form_submit',
          location: 'a.tsx',
        },
      },
      '2026-10-21',
      { questionIds: ['real_q'] },
    )
    expect(out['a#form_submit'].answers_question).toBe('')
    expect(out['a#form_submit'].value).toBe('low')
  })

  it('keeps a real question and marks it needed', () => {
    const out = ig.mergeJudgedState(
      {},
      {
        'a#form_submit': gapVerdict('a#form_submit', {
          answers_question: 'real_q',
        }),
      },
      {
        'a#form_submit': {
          id: 'a#form_submit',
          surface_type: 'form_submit',
          location: 'a.tsx',
        },
      },
      '2026-10-21',
      { questionIds: ['real_q'] },
    )
    expect(out['a#form_submit'].value).toBe('needed')
  })

  it('keeps every wizard stage needed', () => {
    const out = ig.mergeJudgedState(
      {},
      { 'w#wizard_stage': gapVerdict('w#wizard_stage') },
      {
        'w#wizard_stage': {
          id: 'w#wizard_stage',
          surface_type: 'wizard_stage',
          location: 'w.tsx',
        },
      },
      '2026-10-21',
      { questionIds: [] },
    )
    expect(out['w#wizard_stage'].value).toBe('needed')
  })

  it('stores the extend fix', () => {
    const out = ig.mergeJudgedState(
      {},
      {
        'a#form_submit': gapVerdict('a#form_submit', {
          fix: 'extend',
          extend_event: 'Outreach - Sent',
          extend_property: 'launchSource',
        }),
      },
      {
        'a#form_submit': {
          id: 'a#form_submit',
          surface_type: 'form_submit',
          location: 'a.tsx',
        },
      },
      '2026-10-21',
      { questionIds: [] },
    )
    expect([
      out['a#form_submit'].fix,
      out['a#form_submit'].extend_event,
      out['a#form_submit'].extend_property,
    ]).toEqual(['extend', 'Outreach - Sent', 'launchSource'])
  })

  it('upgrades low to needed on a re-judge and keeps the human disposition', () => {
    const candidates = {
      'a#form_submit': {
        id: 'a#form_submit',
        surface_type: 'form_submit',
        location: 'a.tsx',
      },
    }
    const first = ig.mergeJudgedState(
      {},
      { 'a#form_submit': gapVerdict('a#form_submit') },
      candidates,
      '2026-10-21',
      { questionIds: ['real_q'] },
    )
    first['a#form_submit'].disposition = 'open'
    const second = ig.mergeJudgedState(
      first,
      {
        'a#form_submit': gapVerdict('a#form_submit', {
          answers_question: 'real_q',
        }),
      },
      candidates,
      '2026-10-28',
      { questionIds: ['real_q'] },
    )
    expect(second['a#form_submit'].value).toBe('needed')
    expect(second['a#form_submit'].disposition).toBe('open')
  })
})

describe('closeResolvedEntries', () => {
  it('closes an instrumented surface as resolved, preserving human fields', () => {
    const state = {
      'a/B.tsx#form_submit': entry('a/B.tsx#form_submit', {
        ticket_url: 'http://t/1',
      }),
    }
    const surfaces = [
      {
        id: 'a/B.tsx#form_submit',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
    ]
    const [out, closed] = ig.closeResolvedEntries(
      state,
      surfaces,
      new Set(),
      '2026-09-25',
    )
    const e = out['a/B.tsx#form_submit']
    expect(closed).toBe(1)
    expect(e.disposition).toBe('resolved')
    expect(e.resolved_cause).toBe('instrumented')
    expect(e.resolved_at).toBe('2026-09-25')
    expect(e.reason).toBe('human reason')
    expect(e.first_seen).toBe('2026-08-01')
    expect(e.ticket_url).toBe('http://t/1')
  })

  it('retires a vanished surface as surface_gone', () => {
    const state = { 'a/B.tsx#form_submit': entry('a/B.tsx#form_submit') }
    const [out, closed] = ig.closeResolvedEntries(
      state,
      [],
      new Set(),
      '2026-09-25',
    )
    expect(closed).toBe(1)
    expect(out['a/B.tsx#form_submit'].disposition).toBe('retired')
    expect(out['a/B.tsx#form_submit'].resolved_cause).toBe('surface_gone')
  })

  it('gives a resplit surface its own cause', () => {
    // The id changed but the file still offers surfaces of this type: the surface lives, so
    // this must not read as a disappearance.
    const state = { 'a/B.tsx#form_submit': entry('a/B.tsx#form_submit') }
    const surfaces = [
      {
        id: 'a/B.tsx#form_submit#Alpha',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
      {
        id: 'a/B.tsx#form_submit#Beta',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
    ]
    const [out, closed] = ig.closeResolvedEntries(
      state,
      surfaces,
      new Set(),
      '2026-09-25',
    )
    expect(closed).toBe(1)
    expect(out['a/B.tsx#form_submit'].disposition).toBe('retired')
    expect(out['a/B.tsx#form_submit'].resolved_cause).toBe('resplit')
    expect(out['a/B.tsx#form_submit'].reason).toBe('human reason')
  })

  it('leaves a still-a-gap entry alone', () => {
    const state = {
      'a/B.tsx#form_submit': entry('a/B.tsx#form_submit', {
        disposition: 'new',
      }),
    }
    const surfaces = [
      {
        id: 'a/B.tsx#form_submit',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
    ]
    const [out, closed] = ig.closeResolvedEntries(
      state,
      surfaces,
      new Set(['a/B.tsx#form_submit']),
      '2026-09-25',
    )
    expect(closed).toBe(0)
    expect(out['a/B.tsx#form_submit'].disposition).toBe('new')
  })

  it('does not re-close an already closed entry', () => {
    const state = {
      'a/B.tsx#form_submit': entry('a/B.tsx#form_submit', {
        disposition: 'resolved',
        resolved_at: '2026-09-01',
      }),
    }
    const [out, closed] = ig.closeResolvedEntries(
      state,
      [],
      new Set(),
      '2026-09-25',
    )
    expect(closed).toBe(0)
    expect(out['a/B.tsx#form_submit'].resolved_at).toBe('2026-09-01')
  })
})

describe('buildPriorRulings', () => {
  it('attaches a resplit predecessor’s ruling to each live sibling', () => {
    const state = {
      'a/B.tsx#form_submit': entry('a/B.tsx#form_submit', {
        reason: 'known handler',
      }),
    }
    const surfaces = [
      {
        id: 'a/B.tsx#form_submit#Alpha',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
      {
        id: 'a/B.tsx#form_submit#Beta',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
    ]
    const rulings = ig.buildPriorRulings(
      state,
      surfaces,
      new Set(),
      '2026-09-25',
    )
    expect(new Set(Object.keys(rulings))).toEqual(
      new Set(['a/B.tsx#form_submit#Alpha', 'a/B.tsx#form_submit#Beta']),
    )
    for (const ruling of Object.values(rulings)) {
      expect(ruling.id).toBe('a/B.tsx#form_submit')
      expect(ruling.disposition).toBe('accepted')
      expect(ruling.reason).toBe('known handler')
    }
  })

  it('never inherits the predecessor’s disposition onto the successor', () => {
    // The safety property this whole ticket exists to guarantee: a dismissed predecessor
    // auto-dismissing a genuinely untracked sibling handler would be exactly the silent miss
    // the ticket removes. prior_ruling is context on the entry, never its disposition.
    const prior = {
      'a/B.tsx#form_submit': entry('a/B.tsx#form_submit', {
        disposition: 'dismissed',
        reason: 'not worth it',
      }),
    }
    const ruling = {
      id: 'a/B.tsx#form_submit',
      disposition: 'dismissed',
      reason: 'not worth it',
      ruled_on: '2026-08-06',
    }
    const out = ig.mergeJudgedState(
      prior,
      {
        'a/B.tsx#form_submit#Alpha': gapVerdict('a/B.tsx#form_submit#Alpha', {
          rubric_rule: 'flow',
          dashboard_question: 'q',
          rank: 1,
          reason: 'judge says gap',
        }),
      },
      {
        'a/B.tsx#form_submit#Alpha': {
          id: 'a/B.tsx#form_submit#Alpha',
          surface_type: 'form_submit',
          location: 'a/B.tsx',
        },
      },
      '2026-09-25',
      { priorRulings: { 'a/B.tsx#form_submit#Alpha': ruling } },
    )
    expect(out['a/B.tsx#form_submit#Alpha'].disposition).toBe('new')
    expect(out['a/B.tsx#form_submit#Alpha'].prior_ruling).toEqual(ruling)
  })

  it('attaches on creation only and is not overwritten', () => {
    const ruling = {
      id: 'old',
      disposition: 'accepted',
      reason: 'r',
      ruled_on: '2026-08-01',
    }
    const candidates = {
      new_id: { id: 'new_id', surface_type: 'form_submit', location: 'a.tsx' },
    }
    const verdicts = {
      new_id: gapVerdict('new_id', {
        rubric_rule: 'flow',
        dashboard_question: 'q',
        rank: 1,
        reason: 'gap',
      }),
    }
    const first = ig.mergeJudgedState({}, verdicts, candidates, '2026-09-25', {
      priorRulings: { new_id: ruling },
    })
    expect(first.new_id.prior_ruling).toEqual(ruling)

    // Second run: a different ruling is offered for the same id, but the entry already exists —
    // the field records what was true at creation and must not be refreshed.
    const second = ig.mergeJudgedState(
      first,
      {
        new_id: gapVerdict('new_id', {
          rubric_rule: 'flow',
          dashboard_question: 'q',
          rank: 1,
          reason: 'still a gap',
        }),
      },
      candidates,
      '2026-09-26',
      {
        priorRulings: {
          new_id: {
            id: 'old',
            disposition: 'dismissed',
            reason: 'different',
            ruled_on: '2026-09-01',
          },
        },
      },
    )
    expect(second.new_id.prior_ruling).toEqual(ruling)
  })

  it('is not regenerated for an already closed entry', () => {
    // An entry closed as resplit on an earlier run already handed its ruling to the successors
    // that existed then. Re-emitting every run keeps an ancient predecessor's reason alive.
    const state = {
      'a/B.tsx#form_submit': entry('a/B.tsx#form_submit', {
        disposition: 'retired',
        resolved_cause: 'resplit',
        resolved_at: '2026-09-01',
      }),
    }
    const surfaces = [
      {
        id: 'a/B.tsx#form_submit#Alpha',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
      {
        id: 'a/B.tsx#form_submit#Beta',
        location: 'a/B.tsx',
        surface_type: 'form_submit',
      },
    ]
    expect(
      ig.buildPriorRulings(state, surfaces, new Set(), '2026-09-28'),
    ).toEqual({})
  })
})

describe('the collapse guard', () => {
  it('believes a scan with no baseline', () => {
    expect(ig.scanIsBelievable(undefined, 3)).toBe(true)
    expect(ig.scanIsBelievable(0, 3)).toBe(true)
    expect(ig.scanIsBelievable('400', 3)).toBe(true)
  })

  it('disbelieves a scan below half the previous count', () => {
    expect(ig.scanIsBelievable(400, 200)).toBe(true)
    expect(ig.scanIsBelievable(400, 199)).toBe(false)
  })

  it('closes nothing when the scan collapsed', async () => {
    // A broken glob must not retire the backlog.
    const root = scratch('collapse')
    const statePath = join(root, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({ 'a/B.tsx#form_submit': entry('a/B.tsx#form_submit') }),
    )
    const runStatePath = join(root, 'run.json')
    writeFileSync(runStatePath, JSON.stringify({ surface_count: 400 }))
    write(
      join(root, 'packages/gp-webapp/app/x/page.tsx'),
      'export default function P(){return null}',
    )
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const swept = await ig.runSweep(
      root,
      join(root, 'none.yaml'),
      statePath,
      '2026-09-25',
      {
        apiKey: null,
        enableJudge: false,
        runStatePath,
      },
    )
    expect(swept.state['a/B.tsx#form_submit'].disposition).toBe('accepted')
    expect(errors.mock.calls.flat().join(' ')).toContain('closing skipped')
    errors.mockRestore()
  })

  it('keeps the old surface count through main on a collapsed scan', async () => {
    // The highest-risk invariant: if a collapsed run writes its own tiny count back as the
    // baseline, the guard is disarmed for every future run and nothing reports it.
    const root = scratch('collapse-main')
    const statePath = join(root, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({ 'a/B.tsx#form_submit': entry('a/B.tsx#form_submit') }),
    )
    const runStatePath = join(root, 'run.json')
    writeFileSync(runStatePath, JSON.stringify({ surface_count: 400 }))
    write(
      join(root, 'packages/gp-webapp/app/x/page.tsx'),
      'export default function P(){return null}',
    )
    const stdout = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const rc = await ig.main([
      '--repo',
      root,
      '--state',
      statePath,
      '--run-state',
      runStatePath,
      '--config',
      join(root, 'none.yaml'),
      '--no-judge',
      '--no-log',
      '--today',
      '2026-09-25',
    ])
    const stderr = errors.mock.calls.flat().join(' ')
    stdout.mockRestore()
    errors.mockRestore()
    expect(rc).toBe(0)
    expect(stderr).toContain('closing skipped')
    expect(
      JSON.parse(readFileSync(statePath, 'utf8'))['a/B.tsx#form_submit']
        .disposition,
    ).toBe('accepted')
    expect(JSON.parse(readFileSync(runStatePath, 'utf8')).surface_count).toBe(
      400,
    )
  })
})

describe('state IO', () => {
  it('reads a missing state as an empty map', () => {
    expect(ig.loadState(join(scratch('state'), 'nope.json'))).toEqual({})
    expect(ig.loadState(null)).toEqual({})
  })

  it('raises CorruptStateError on bad JSON', () => {
    const dir = scratch('corrupt')
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{ not json')
    expect(() => ig.loadState(bad)).toThrow(ig.CorruptStateError)
  })

  it('raises CorruptStateError on a non-object', () => {
    const dir = scratch('arr')
    const bad = join(dir, 'list.json')
    writeFileSync(bad, '[1, 2, 3]')
    expect(() => ig.loadState(bad)).toThrow(ig.CorruptStateError)
  })

  it('never raises reading run state', () => {
    // Unlike loadState, this one degrades instead of raising: the streak counter is a
    // reporting nicety and must never be able to fail the unattended cron.
    const dir = scratch('run-bad')
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{ not json')
    expect(ig.loadRunState(bad)).toEqual({})
    const arr = join(dir, 'arr.json')
    writeFileSync(arr, '[]')
    expect(ig.loadRunState(arr)).toEqual({})
    expect(ig.loadRunState(null)).toEqual({})
    expect(ig.loadRunState(join(dir, 'nope.json'))).toEqual({})
  })

  it('round-trips the state through a sorted write', () => {
    const dir = scratch('write')
    const path = join(dir, 'state.json')
    ig.atomicWrite(path, JSON.stringify({ b: 1, a: 2 }, null, 2) + '\n')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ b: 1, a: 2 })
  })
})

describe('nextRunState', () => {
  it('increments on a failure', () => {
    const out = ig.nextRunState(
      { judge_consecutive_failures: 3, last_ok: '2026-08-17' },
      'failed: overloaded',
      '2026-09-09',
    )
    expect(out.judge_consecutive_failures).toBe(4)
    expect(out.last_ok).toBe('2026-08-17') // preserved, it is when it last worked
  })

  it('resets and stamps last_ok on ok', () => {
    const out = ig.nextRunState(
      { judge_consecutive_failures: 9, last_ok: '2026-08-17' },
      'ok',
      '2026-09-09',
    )
    expect(out.judge_consecutive_failures).toBe(0)
    expect(out.last_ok).toBe('2026-09-09')
  })

  it('holds when the judge never ran', () => {
    // Neither evidence of health nor of failure. "no-candidates" had nothing to judge, and
    // --no-judge is a deliberate opt-out — a local run of it must not commit a spurious streak,
    // and neither may silently clear a real one.
    for (const status of ['no-candidates', ig.NO_JUDGE_STATUS]) {
      const out = ig.nextRunState(
        { judge_consecutive_failures: 4, last_ok: '2026-08-17' },
        status,
        '2026-09-09',
      )
      expect(out.judge_consecutive_failures).toBe(4)
      expect(out.last_ok).toBe('2026-08-17')
    }
  })

  it('counts a missing api key', () => {
    // A standing "skipped: ANTHROPIC_API_KEY unset" is exactly the silent degradation this
    // counter exists to surface, so unlike --no-judge it does count.
    const out = ig.nextRunState(
      {},
      'skipped: ANTHROPIC_API_KEY unset',
      '2026-09-09',
    )
    expect(out.judge_consecutive_failures).toBe(1)
  })

  it('treats a garbage counter as zero', () => {
    const out = ig.nextRunState(
      { judge_consecutive_failures: 'lots' },
      'failed: x',
      '2026-09-09',
    )
    expect(out.judge_consecutive_failures).toBe(1)
  })

  it('only carries the surface count forward when given one', () => {
    const held = ig.nextRunState({ surface_count: 400 }, 'ok', '2026-09-09')
    expect(held.surface_count).toBe(400)
    const updated = ig.nextRunState(
      { surface_count: 400 },
      'ok',
      '2026-09-09',
      398,
    )
    expect(updated.surface_count).toBe(398)
  })
})

describe('digest rendering', () => {
  it('escapes pipes, newlines and blanks', () => {
    expect(ig.mdCell(null)).toBe('-')
    expect(ig.mdCell('   ')).toBe('-')
    expect(ig.mdCell('a | b')).toBe('a \\| b')
    expect(ig.mdCell('line1\nline2')).toBe('line1 line2')
  })

  it('shows the judged columns and orders by rank', () => {
    const state = {
      '/wiz': {
        id: '/wiz',
        surface_type: 'wizard_stage',
        location: 'a.tsx',
        disposition: 'new',
        rank: 0,
        rubric_rule: 'flow stage',
        dashboard_question: 'where do users drop off?',
      },
      '/plain': {
        id: '/plain',
        surface_type: 'route',
        location: 'b.tsx',
        disposition: 'new',
        rank: 3,
      },
    }
    const out = ig.renderGapSection(state, '2026-07-20')
    expect(out).toContain('rubric rule')
    expect(out).toContain('dashboard question')
    expect(out).toContain('flow stage')
    expect(out.indexOf('/wiz')).toBeLessThan(out.indexOf('/plain'))
    const plainRow = out
      .split('\n')
      .find((line) => line.includes('/plain')) as string
    expect(plainRow).toContain('| - |')
  })

  it('reports judgment unavailable', () => {
    const out = ig.renderGapSection({}, '2026-07-20', 10, {
      judgmentStatus: 'skipped: ANTHROPIC_API_KEY unset',
      pendingCount: 42,
    })
    expect(out).toContain('Judgment unavailable')
    expect(out).toContain('42 candidate')
    expect(out).toContain('ANTHROPIC_API_KEY unset')
  })

  it('has no unavailable line for an ok status', () => {
    const out = ig.renderGapSection(
      {
        '/x': {
          id: '/x',
          surface_type: 'route',
          location: 'x.tsx',
          disposition: 'new',
          rank: 3,
        },
      },
      '2026-07-20',
      10,
      { judgmentStatus: 'ok' },
    )
    expect(out).not.toContain('Judgment unavailable')
  })

  it('reports enumeration and suppression, and the numbers reconcile', () => {
    const state = {
      a: entry('a', { id: 'a', disposition: 'new' }),
      b: entry('b', { id: 'b', disposition: 'resolved' }),
      c: entry('c', { id: 'c', disposition: 'retired' }),
    }
    const section = ig.renderGapSection(state, '2026-09-25', 10, {
      surfacesEnumerated: 448,
      suppressedByTracking: 107,
    })
    expect(section).toContain('3 tracked')
    expect(section).toContain('1 resolved')
    expect(section).toContain('1 retired')
    expect(section).toContain('448 surfaces enumerated')
    expect(section).toContain('107 already tracked')
    expect(section).toContain('341 candidates')
  })

  it('counts low-value gaps and shows the fix', () => {
    const stateEntry = (
      gid: string,
      value: string,
      over: Record<string, unknown> = {},
    ) => ({
      id: gid,
      surface_type: 'form_submit',
      location: `${gid}.tsx`,
      disposition: 'new',
      first_seen: '2026-10-21',
      last_seen: '2026-10-21',
      rank: 1,
      value,
      rubric_rule: 'r',
      dashboard_question: 'q',
      fix: 'new_event',
      extend_event: '',
      extend_property: '',
      ...over,
    })
    const out = ig.renderGapSection(
      {
        a: stateEntry('a', 'needed', {
          fix: 'extend',
          extend_event: 'E',
          extend_property: 'p',
        }),
        b: stateEntry('b', 'low'),
        c: stateEntry('c', 'low'),
      },
      '2026-10-21',
    )
    expect(out).toContain('extend `E` with `p`')
    expect(out).not.toContain('| b |')
    expect(out).toContain(
      '2 low-value gap(s) not listed (no question anyone asked needs them).',
    )
  })
})

const stateEntry = (
  gid: string,
  value: string,
  over: Record<string, unknown> = {},
) => ({
  id: gid,
  surface_type: 'form_submit',
  location: `${gid}.tsx`,
  disposition: 'new',
  first_seen: '2026-10-21',
  last_seen: '2026-10-21',
  rank: 1,
  value,
  rubric_rule: 'r',
  dashboard_question: 'q',
  fix: 'new_event',
  extend_event: '',
  extend_property: '',
  ...over,
})

describe('newThisRun', () => {
  it('filters by disposition and first_seen, ranking needed first', () => {
    const state = {
      a: { id: 'a', disposition: 'new', first_seen: '2026-08-03', rank: 2 },
      b: { id: 'b', disposition: 'new', first_seen: '2026-07-27', rank: 1 },
      c: {
        id: 'c',
        disposition: 'dismissed',
        first_seen: '2026-08-03',
        rank: 0,
      },
      d: { id: 'd', disposition: 'new', first_seen: '2026-08-03', rank: 1 },
    }
    expect(ig.newThisRun(state, '2026-08-03').map((e) => e.id)).toEqual([
      'd',
      'a',
    ])
  })

  it('puts needed gaps before low ones', () => {
    const state = {
      a: stateEntry('a', 'low', { rank: 0 }),
      b: stateEntry('b', 'needed', { rank: 3 }),
    }
    expect(ig.newThisRun(state, '2026-10-21').map((e) => e.id)).toEqual([
      'b',
      'a',
    ])
  })
})

describe('buildSlackPayload', () => {
  it('caps and shapes the new gaps', () => {
    const runDate = '2026-07-21'
    const state: ig.State = {}
    for (let i = 0; i < 15; i++) {
      state[`/r${i}`] = {
        id: `/r${i}`,
        surface_type: 'route',
        disposition: 'new',
        rubric_rule: 'rr',
        dashboard_question: 'q',
        location: `r${i}.tsx`,
        rank: i % 3,
        first_seen: runDate,
      }
    }
    state['/done'] = {
      id: '/done',
      surface_type: 'route',
      disposition: 'accepted',
      rank: 0,
    }
    // carried-over untriaged gap: disposition "new" but first_seen from an earlier run — must
    // be excluded from new_count/new_gaps (delta, not existence, based).
    state['/carried'] = {
      id: '/carried',
      surface_type: 'route',
      disposition: 'new',
      rubric_rule: 'rr',
      dashboard_question: 'q',
      location: 'old.tsx',
      rank: 0,
      first_seen: '2026-07-01',
    }
    const payload = ig.buildSlackPayload(state, runDate, 'ok', 0, {
      browseUrl: 'b',
      feedbackUrl: 'f',
      topN: 10,
    })
    expect(payload.new_count).toBe(15)
    expect(payload.new_gaps).toHaveLength(10)
    expect(Number(payload.new_gaps[0].rank)).toBeLessThanOrEqual(
      Number(payload.new_gaps[payload.new_gaps.length - 1].rank),
    )
    expect(payload.new_gaps.some((g) => g.id === '/carried')).toBe(false)
    expect(payload.status).toBe('ok')
    expect(payload.browse_url).toBe('b')
  })

  it('lists needed gaps and counts low ones', () => {
    const state = {
      a: stateEntry('a', 'needed'),
      b: stateEntry('b', 'low'),
      c: stateEntry('c', 'low'),
    }
    const payload = ig.buildSlackPayload(state, '2026-10-21', 'ok', 0, {
      browseUrl: null,
      feedbackUrl: null,
    })
    expect(payload.new_count).toBe(1)
    expect(payload.low_value_count).toBe(2)
    expect(payload.new_gaps.map((g) => g.id)).toEqual(['a'])
  })

  it('carries the streak and the coverage counts', () => {
    const payload = ig.buildSlackPayload(
      {},
      '2026-09-09',
      'failed: overloaded',
      25,
      {
        browseUrl: null,
        feedbackUrl: null,
        judgeConsecutiveFailures: 4,
        surfacesEnumerated: 402,
        suppressedByTracking: 110,
      },
    )
    expect(payload.judge_consecutive_failures).toBe(4)
    expect(payload.surfaces_enumerated).toBe(402)
    expect(payload.suppressed_by_tracking).toBe(110)
    expect(
      ig.buildSlackPayload({}, '2026-09-09', 'ok', 0, {
        browseUrl: null,
        feedbackUrl: null,
      }).judge_consecutive_failures,
    ).toBe(0)
  })
})

describe('urls', () => {
  it('honours env overrides and defaults', () => {
    const previous = {
      browse: process.env.GP_GAPS_BROWSE_URL,
      feedback: process.env.GP_GAPS_FEEDBACK_URL,
    }
    delete process.env.GP_GAPS_BROWSE_URL
    expect(ig.gapsBrowseUrl().startsWith('https://claude.ai/artifact/')).toBe(
      true,
    )
    process.env.GP_GAPS_BROWSE_URL = 'https://x'
    expect(ig.gapsBrowseUrl()).toBe('https://x')
    process.env.GP_GAPS_FEEDBACK_URL = 'https://fb'
    expect(ig.gapsFeedbackUrl()).toBe('https://fb')
    for (const [key, value] of [
      ['GP_GAPS_BROWSE_URL', previous.browse],
      ['GP_GAPS_FEEDBACK_URL', previous.feedback],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
})

describe('seed artifacts', () => {
  it('renders parseable blocks', () => {
    const md = ig.renderSeedArtifact({
      '/a': {
        id: '/a',
        surface_type: 'route',
        rank: 0,
        location: 'a.tsx',
        rubric_rule: 'flow',
        dashboard_question: 'q',
        judge_reason: 'jr',
        disposition: 'new',
        reason: '',
      },
    })
    expect(md).toContain('## /a')
    expect(md).toContain('- disposition:')
    expect(md).toContain('- reason:')
    expect(md).toContain('- location: a.tsx')
  })

  it('reads only filled dispositions', () => {
    const md =
      '# header\n\n' +
      '## /a\n- surface_type: route\n- disposition: dismissed\n- reason: chrome\n\n' +
      '## /b\n- surface_type: route\n- disposition:\n- reason:\n\n'
    const parsed = ig.parseSeedArtifact(md)
    expect(Object.keys(parsed)).toEqual(['/a'])
    expect(parsed['/a']).toEqual({ disposition: 'dismissed', reason: 'chrome' })
  })

  it('updates known ids only', () => {
    const state = {
      '/a': {
        id: '/a',
        disposition: 'new',
        reason: '',
        first_seen: '2026-07-01',
      },
    }
    const [newState, applied] = ig.applySeedDispositions(
      state,
      {
        '/a': { disposition: 'dismissed', reason: 'chrome' },
        '/gone': { disposition: 'accepted', reason: '' },
      },
      '2026-07-21',
    )
    expect(applied).toBe(1)
    expect(newState['/a'].disposition).toBe('dismissed')
    expect(newState['/a'].reason).toBe('chrome')
    expect(newState['/a'].first_seen).toBe('2026-07-01')
    expect('/gone' in newState).toBe(false)
  })

  it('skips an invalid disposition and warns', () => {
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const state = {
      '/a': {
        id: '/a',
        disposition: 'new',
        reason: '',
        first_seen: '2026-07-01',
      },
      '/b': {
        id: '/b',
        disposition: 'new',
        reason: '',
        first_seen: '2026-07-01',
      },
    }
    const [newState, applied] = ig.applySeedDispositions(
      state,
      {
        '/a': { disposition: 'dismissed', reason: 'chrome' },
        '/b': { disposition: 'dismised', reason: "typo'd disposition" },
      },
      '2026-07-21',
    )
    const stderr = errors.mock.calls.flat().join(' ')
    errors.mockRestore()
    expect(applied).toBe(1)
    expect(newState['/a'].disposition).toBe('dismissed')
    expect(newState['/b'].disposition).toBe('new')
    expect(stderr).toContain('/b')
    expect(stderr).toContain('dismised')
  })

  it('reads the reviewer verbs as written', () => {
    // A console handoff says accept / dismiss / defer; the artifact used to need the stored
    // values, and a verb written as-is was dropped with only a stderr line.
    const state = Object.fromEntries(
      ['/a', '/b', '/c'].map((gid) => [
        gid,
        { id: gid, disposition: 'new', reason: '', first_seen: '2026-07-01' },
      ]),
    )
    const text =
      '## /a\n- disposition: accept\n- reason:\n\n' +
      '## /b\n- disposition: dismiss\n- reason: chrome\n\n' +
      '## /c\n- disposition: defer\n- reason:\n'
    const [newState, applied] = ig.applySeedDispositions(
      state,
      ig.parseSeedArtifact(text),
      '2026-07-21',
    )
    expect(applied).toBe(3)
    expect(['/a', '/b', '/c'].map((gid) => newState[gid].disposition)).toEqual([
      'accepted',
      'dismissed',
      'open',
    ])
    expect(newState['/b'].reason).toBe('chrome')
  })

  it('round-trips after a hand edit', () => {
    const state = {
      '/a': {
        id: '/a',
        surface_type: 'route',
        rank: 0,
        location: 'a.tsx',
        rubric_rule: 'flow',
        dashboard_question: 'q',
        judge_reason: 'jr',
        disposition: 'new',
        reason: '',
        first_seen: '2026-07-01',
      },
      '/b': {
        id: '/b',
        surface_type: 'route',
        rank: 3,
        location: 'b.tsx',
        rubric_rule: 'flow',
        dashboard_question: 'q',
        judge_reason: 'jr',
        disposition: 'new',
        reason: '',
        first_seen: '2026-07-01',
      },
    }
    const md = ig.renderSeedArtifact(state)
    const edited = md.replace(
      '- disposition:\n- reason:',
      '- disposition: accepted\n- reason: real gap',
    )
    const parsed = ig.parseSeedArtifact(edited)
    expect(Object.keys(parsed)).toEqual(['/a']) // /b left blank -> skipped
    const [newState, applied] = ig.applySeedDispositions(
      state,
      parsed,
      '2026-07-21',
    )
    expect(applied).toBe(1)
    expect(newState['/a'].disposition).toBe('accepted')
    expect(newState['/a'].reason).toBe('real gap')
    expect(newState['/a'].last_seen).toBe('2026-07-21')
    expect(newState['/b'].disposition).toBe('new')
  })

  it('restricts the weekly review artifact to this run’s batch', () => {
    const state = {
      a: stateEntry('a', 'needed', {
        surface_type: 'route',
        location: 'app/x/page.tsx',
        first_seen: '2026-08-03',
        judge_reason: 'jr',
      }),
      old: stateEntry('old', 'needed', { first_seen: '2026-07-01' }),
    }
    const artifact = ig.renderReviewArtifact(state, '2026-08-03')
    expect(artifact).toContain('## a')
    expect(artifact).not.toContain('## old')
    const filled = artifact
      .replace('- disposition:', '- disposition: dismissed')
      .replace('- reason:', '- reason: not a funnel step')
    const [newState, applied] = ig.applySeedDispositions(
      state,
      ig.parseSeedArtifact(filled),
      '2026-08-03',
    )
    expect(applied).toBe(1)
    expect(newState.a.disposition).toBe('dismissed')
    expect(newState.a.reason).toBe('not a funnel step')
  })
})

describe('action stamps', () => {
  it('stamps and reads actioned gaps', () => {
    const state: ig.State = { a: { id: 'a', disposition: 'accepted' } }
    ig.stampGap(state, 'a', {
      ticketUrl: 'https://clickup.com/t/DATA-9999',
      actionedAt: '2026-08-03',
    })
    expect(String(state.a.ticket_url).endsWith('DATA-9999')).toBe(true)
    expect(state.a.actioned_at).toBe('2026-08-03')
    expect(ig.isActioned(state.a)).toBe(true)
    expect(ig.isActioned({ id: 'b', disposition: 'accepted' })).toBe(false)
  })

  it('is a no-op for an unknown id', () => {
    const state = {}
    expect(ig.stampGap(state, 'missing', { ticketUrl: 'x' })).toEqual({})
  })
})

describe('loadRealQuestions', () => {
  const questionsEnv = () => {
    const dir = scratch('questions')
    const watchlist = join(dir, 'w.yaml')
    writeFileSync(
      watchlist,
      'behaviors:\n' +
        '  - id: live_q\n' +
        '    question: How many export?\n' +
        '    surfaces: []\n' +
        '  - id: old_q\n' +
        '    question: Old question?\n' +
        '    superseded: [{event: X}]\n' +
        '    surfaces: []\n',
    )
    return { dir, watchlist }
  }

  it('reads live behaviors and watched metrics', async () => {
    const { dir, watchlist } = questionsEnv()
    const questions = await ig.loadRealQuestions(watchlist, dir, async () => ({
      live_metric: [{ key: 'Live Event', watched: true }],
      old_metric: [{ key: 'Old Event', watched: false }],
    }))
    expect(questions.map((q) => q.id)).toEqual(['live_q', 'metric:live_metric'])
    expect(questions[0].question).toBe('How many export?')
    expect(questions[1].question).toBe(
      'OKR metric live_metric, counted from: Live Event',
    )
  })

  it('never raises on missing sources', async () => {
    const dir = scratch('noquestions')
    const questions = await ig.loadRealQuestions(
      join(dir, 'none.yaml'),
      join(dir, 'nosem'),
      async () => {
        throw new Error('no vendored anchors')
      },
    )
    expect(questions).toEqual([])
  })

  it('builds an empty section with no questions', () => {
    expect(ig.questionsPromptSection([])).toBe('')
    const section = ig.questionsPromptSection([{ id: 'q1', question: 'Why?' }])
    expect(section).toContain('q1')
    expect(section).toContain('Why?')
  })
})

const onePageRepo = (root: string, rubric: string) => {
  writeFileSync(rubric, 'RUBRIC-BODY')
  write(
    join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
    'export default function P(){return null}',
  )
}

describe('runSweep', () => {
  it('adds nothing without judgment and reports the pending count', async () => {
    const root = scratch('sweep-nojudge')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return null}',
    )
    const swept = await ig.runSweep(
      root,
      join(root, 'none.yaml'),
      join(root, 'state.json'),
      '2026-07-20',
      { enableJudge: false },
    )
    expect(swept.gaps.length).toBeGreaterThan(0)
    expect(swept.state).toEqual({}) // nothing enters state without judgment
    expect(swept.judgmentStatus.startsWith('skipped')).toBe(true)
    expect(swept.pendingCount).toBeGreaterThanOrEqual(1)
  })

  it('adds judge-confirmed gaps', async () => {
    const root = scratch('sweep-judge')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return null}',
    )
    const swept = await ig.runSweep(
      root,
      join(root, 'none.yaml'),
      join(root, 'state.json'),
      '2026-07-20',
      {
        apiKey: 'sk-ant-x',
        model: 'claude-sonnet-5',
        clientFactory: fakeClient(verdictPayload([gapVerdict('/dashboard')])),
      },
    )
    expect(swept.judgmentStatus).toBe('ok')
    expect(swept.state['/dashboard'].disposition).toBe('new')
    expect(swept.state['/dashboard'].rubric_rule).toBe('route')
  })

  it('is idempotent on the same day', async () => {
    const root = scratch('sweep-idem')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return null}',
    )
    const statePath = join(root, 'state.json')
    const factory = fakeClient(verdictPayload([gapVerdict('/dashboard')]))
    const first = await ig.runSweep(
      root,
      join(root, 'n.yaml'),
      statePath,
      '2026-07-20',
      { apiKey: 'sk-ant-x', model: 'm', clientFactory: factory },
    )
    writeFileSync(statePath, JSON.stringify(first.state, null, 2) + '\n')
    const second = await ig.runSweep(
      root,
      join(root, 'n.yaml'),
      statePath,
      '2026-07-20',
      { apiKey: 'sk-ant-x', model: 'm', clientFactory: factory },
    )
    expect(Object.keys(second.state)).toHaveLength(1)
    expect(second.state['/dashboard'].first_seen).toBe('2026-07-20')
  })

  it('blanks a hallucinated question', async () => {
    const root = scratch('sweep-invented')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return null}',
    )
    const dir = scratch('sweep-q')
    const watchlist = join(dir, 'w.yaml')
    writeFileSync(watchlist, 'behaviors: []\n')
    const swept = await ig.runSweep(
      root,
      join(root, 'none.yaml'),
      join(root, 'state.json'),
      '2026-07-20',
      {
        apiKey: 'sk-ant-x',
        model: 'm',
        clientFactory: fakeClient(
          verdictPayload([
            gapVerdict('/dashboard', { answers_question: 'invented' }),
          ]),
        ),
        watchlistPath: watchlist,
        semDir: dir,
        loadAnchors: async () => ({}),
      },
    )
    expect(swept.state['/dashboard'].answers_question).toBe('')
    expect(swept.state['/dashboard'].value).toBe('low')
  })

  it('survives a corrupt prior-rulings file', async () => {
    const root = scratch('sweep-rulings')
    const statePath = join(root, 'state.json')
    writeFileSync(statePath, '{}')
    const priorRulings = join(root, 'prior_rulings.json')
    writeFileSync(priorRulings, '{ not json')
    write(
      join(root, 'packages/gp-webapp/app/x/page.tsx'),
      'export default function P(){return null}',
    )
    const swept = await ig.runSweep(
      root,
      join(root, 'none.yaml'),
      statePath,
      '2026-09-25',
      { apiKey: null, enableJudge: false, priorRulingsPath: priorRulings },
    )
    expect(swept.priorRulings).toEqual({})
  })

  it('threads the questions into the prompt at the sweep’s call site', async () => {
    const root = scratch('sweep-q2')
    const rubric = join(root, 'SKILL.md')
    onePageRepo(root, rubric)
    const dir = scratch('sweep-q2-src')
    const watchlist = join(dir, 'w.yaml')
    writeFileSync(watchlist, 'behaviors: []\n')
    const systems: string[] = []
    await ig.runSweep(
      root,
      join(root, 'none.yaml'),
      join(root, 'state.json'),
      '2026-07-20',
      {
        apiKey: 'sk-ant-x',
        model: 'm',
        rubricPath: rubric,
        clientFactory: () => async (request) => {
          systems.push(request.system)
          throw new Error('stop after prompt assembly')
        },
        watchlistPath: watchlist,
        semDir: dir,
        loadAnchors: async () => ({
          live_metric: [{ key: 'Live Event', watched: true }],
        }),
      },
    )
    expect(systems[0]).toContain('OKR metric live_metric')
  })
})

describe('runSeed', () => {
  it('scans the whole repo and confirms', async () => {
    const root = scratch('seed')
    write(
      join(root, 'packages/gp-webapp/app/foo/page.tsx'),
      'export default () => <div/>',
    )
    const config = join(root, 'c.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const rubric = join(root, 'r.md')
    writeFileSync(rubric, 'RUBRIC')
    const [newState, status, judged] = await ig.runSeed(
      root,
      config,
      join(root, 's.json'),
      '2026-07-21',
      {
        apiKey: 'sk-ant-x',
        model: 'm',
        rubricPath: rubric,
        clientFactory: fakeClient(verdictPayload([gapVerdict('/foo')])),
      },
    )
    expect(status).toBe('ok')
    expect(newState['/foo'].disposition).toBe('new')
    expect(judged).toBe(1)
  })

  it('reports no-candidates', async () => {
    const root = scratch('seed-empty')
    const config = join(root, 'c.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const [newState, status, judged] = await ig.runSeed(
      root,
      config,
      join(root, 's.json'),
      '2026-07-21',
      {
        apiKey: 'sk-ant-x',
        model: 'm',
        rubricPath: join(root, 'r.md'),
        clientFactory: fakeClient(verdictPayload([])),
      },
    )
    expect(status).toBe('no-candidates')
    expect(judged).toBe(0)
    expect(newState).toEqual({})
  })

  it('skips without a key and does not alias the prior map', async () => {
    const root = scratch('seed-nokey')
    write(
      join(root, 'packages/gp-webapp/app/foo/page.tsx'),
      'export default () => <div/>',
    )
    const config = join(root, 'c.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const prior = { '/keep': { id: '/keep', disposition: 'accepted' } }
    const statePath = join(root, 's.json')
    writeFileSync(statePath, JSON.stringify(prior))
    const [newState, status, judged] = await ig.runSeed(
      root,
      config,
      statePath,
      '2026-07-21',
      { apiKey: null, model: 'm', rubricPath: join(root, 'r.md') },
    )
    expect(status).toBe('skipped: ANTHROPIC_API_KEY unset')
    expect(judged).toBe(0)
    expect(newState).toEqual(prior)
    expect(newState).not.toBe(prior)
  })

  it('skips when the rubric is unreadable', async () => {
    const root = scratch('seed-norubric')
    write(
      join(root, 'packages/gp-webapp/app/foo/page.tsx'),
      'export default () => <div/>',
    )
    const config = join(root, 'c.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const [newState, status, judged] = await ig.runSeed(
      root,
      config,
      join(root, 's.json'),
      '2026-07-21',
      { apiKey: 'sk-ant-x', model: 'm', rubricPath: root }, // a directory -> EISDIR
    )
    expect(status).toBe('skipped: rubric unavailable')
    expect(judged).toBe(0)
    expect(newState).toEqual({})
  })

  it('swallows a judge exception', async () => {
    const root = scratch('seed-error')
    write(
      join(root, 'packages/gp-webapp/app/foo/page.tsx'),
      'export default () => <div/>',
    )
    const config = join(root, 'c.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const rubric = join(root, 'r.md')
    writeFileSync(rubric, 'RUBRIC')
    const [newState, status, judged] = await ig.runSeed(
      root,
      config,
      join(root, 's.json'),
      '2026-07-21',
      {
        apiKey: 'sk-ant-x',
        model: 'm',
        rubricPath: rubric,
        clientFactory: () => async () => {
          throw new Error('429 overloaded')
        },
      },
    )
    expect(status.startsWith('failed:')).toBe(true)
    expect(judged).toBe(0)
    expect(newState).toEqual({})
  })

  it('threads the gotchas book into the prompt at the seed’s call site', async () => {
    // The seed CALL SITE, not just judgeAll's parameter. Testing the helper with an explicit
    // gotchas= proves nothing about whether runSeed passes one.
    const root = scratch('seed-gotchas')
    const rubric = join(root, 'SKILL.md')
    onePageRepo(root, rubric)
    const seen: string[] = []
    await ig.runSeed(
      root,
      join(root, 'none.yaml'),
      join(root, 'state.json'),
      '2026-07-20',
      {
        apiKey: 'sk-ant-x',
        model: 'm',
        rubricPath: rubric,
        clientFactory: () => async (request) => {
          seen.push(request.system)
          throw new Error('stop after prompt assembly')
        },
      },
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]).toContain('RUBRIC-BODY')
    // The committed book's judge-input section, read through the same loader the call site uses.
    const book = loadGotchas()
    if (book) expect(seen[0]).toContain(book.slice(0, 40))
  })
})

describe('main', () => {
  const runMain = async (argv: string[], options: ig.MainOptions = {}) => {
    const stdout = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const rc = await ig.main(argv, options)
    const out = stdout.mock.calls.flat().join('')
    const err = errors.mock.calls.flat().join(' ')
    stdout.mockRestore()
    errors.mockRestore()
    return { rc, out, err }
  }

  it('leaves a corrupt state file untouched', async () => {
    const root = scratch('main-corrupt')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return null}',
    )
    const statePath = join(root, 'state.json')
    const log = join(root, 'log.md')
    const corrupt = '{ this is not valid json'
    writeFileSync(statePath, corrupt)
    const { rc, err } = await runMain([
      '--repo',
      root,
      '--config',
      join(root, 'none.yaml'),
      '--state',
      statePath,
      '--log',
      log,
      '--today',
      '2026-07-17',
    ])
    expect(rc).toBe(0)
    expect(readFileSync(statePath, 'utf8')).toBe(corrupt)
    expect(() => readFileSync(log)).toThrow()
    expect(err.toLowerCase()).toMatch(/unreadable|corrupt/)
  })

  it('warns when no scan root exists', async () => {
    const root = scratch('main-noroots')
    const { rc, err } = await runMain([
      '--repo',
      root,
      '--config',
      join(root, 'none.yaml'),
      '--state',
      join(root, 'state.json'),
      '--log',
      join(root, 'log.md'),
      '--today',
      '2026-07-17',
    ])
    expect(rc).toBe(0)
    expect(err).toContain('no configured scan root found')
  })

  it('survives a malformed config file', async () => {
    // The scan-roots pre-check must degrade like every other failure path here — one stderr
    // line and rc 0 — never a raw traceback from the YAML loader.
    const root = scratch('main-badcfg')
    const badConfig = join(root, 'bad.yaml')
    writeFileSync(badConfig, 'exclude_globs: [\n  - "unclosed\n')
    const { rc, err } = await runMain([
      '--config',
      badConfig,
      '--no-judge',
      '--no-log',
      '--state',
      join(root, 'state.json'),
      '--today',
      '2026-07-17',
    ])
    expect(rc).toBe(0)
    expect(err).toContain('gap-sweep:')
  })

  it('writes an empty state with a pending note under --no-judge', async () => {
    const root = scratch('main-nojudge')
    write(
      join(root, 'packages/gp-webapp/app/dashboard/page.tsx'),
      'export default function P(){return null}',
    )
    const statePath = join(root, 'state.json')
    const log = join(root, 'log.md')
    const { rc } = await runMain([
      '--repo',
      root,
      '--config',
      join(root, 'none.yaml'),
      '--state',
      statePath,
      '--log',
      log,
      '--today',
      '2026-07-20',
      '--no-judge',
    ])
    expect(rc).toBe(0)
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({})
    expect(readFileSync(log, 'utf8')).toContain('Judgment unavailable')
  })

  it('writes the slack-out file', async () => {
    const root = scratch('main-slack')
    write(
      join(root, 'packages/gp-webapp/app/foo/page.tsx'),
      'export default () => <div/>',
    )
    const config = join(root, 'cfg.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const rubric = join(root, 'rub.md')
    writeFileSync(rubric, 'RUBRIC')
    const out = join(root, 'gap_slack.json')
    const previous = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-ant-x'
    const { rc } = await runMain(
      [
        '--repo',
        root,
        '--config',
        config,
        '--state',
        join(root, 'state.json'),
        '--rubric',
        rubric,
        '--no-log',
        '--today',
        '2026-07-21',
        '--slack-out',
        out,
      ],
      { clientFactory: fakeClient(verdictPayload([gapVerdict('/foo')])) },
    )
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = previous
    expect(rc).toBe(0)
    const data = JSON.parse(readFileSync(out, 'utf8'))
    expect(data.status).toBe('ok')
    // The fake judge names no real question, so the gap is counted, not listed.
    expect(data.new_gaps).toEqual([])
    expect(data.low_value_count).toBe(1)
  })

  it('writes state and the seed artifact under --seed', async () => {
    const root = scratch('main-seed')
    write(
      join(root, 'packages/gp-webapp/app/foo/page.tsx'),
      'export default () => <div/>',
    )
    const config = join(root, 'cfg.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const rubric = join(root, 'rub.md')
    writeFileSync(rubric, 'RUBRIC')
    const state = join(root, 'state.json')
    const log = join(root, 'log.md')
    const artifact = join(root, 'seed.md')
    const previous = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-ant-x'
    const { rc } = await runMain(
      [
        '--repo',
        root,
        '--config',
        config,
        '--state',
        state,
        '--rubric',
        rubric,
        '--log',
        log,
        '--today',
        '2026-07-21',
        '--seed',
        '--seed-artifact',
        artifact,
      ],
      { clientFactory: fakeClient(verdictPayload([gapVerdict('/foo')])) },
    )
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = previous
    expect(rc).toBe(0)
    expect(JSON.parse(readFileSync(state, 'utf8'))['/foo'].disposition).toBe(
      'new',
    )
    expect(() => readFileSync(log)).toThrow() // --seed skips the log write
    const md = readFileSync(artifact, 'utf8')
    expect(md).toContain('## /foo')
    expect(md).toContain('- disposition:')
  })

  it('applies a filled seed artifact and prints counts', async () => {
    const root = scratch('main-loadseed')
    const state = join(root, 'state.json')
    writeFileSync(
      state,
      JSON.stringify({
        '/a': {
          id: '/a',
          disposition: 'new',
          reason: '',
          first_seen: '2026-07-01',
          last_seen: '2026-07-01',
        },
      }),
    )
    const artifact = join(root, 'seed.md')
    writeFileSync(
      artifact,
      '## /a\n- disposition: dismissed\n- reason: chrome\n\n' +
        '## /gone\n- disposition: accepted\n- reason:\n\n',
    )
    const { rc, out } = await runMain([
      '--state',
      state,
      '--load-seed',
      artifact,
      '--today',
      '2026-07-21',
    ])
    expect(rc).toBe(0)
    const newState = JSON.parse(readFileSync(state, 'utf8'))
    expect(newState['/a'].disposition).toBe('dismissed')
    expect(newState['/a'].reason).toBe('chrome')
    expect(newState['/a'].last_seen).toBe('2026-07-21')
    expect('/gone' in newState).toBe(false)
    expect(out).toContain('applied 1')
    expect(out).toContain('skipped 1')
  })

  it('skips --load-seed on a corrupt state', async () => {
    const root = scratch('main-loadseed-corrupt')
    const state = join(root, 'state.json')
    const corrupt = '{ not valid json'
    writeFileSync(state, corrupt)
    const artifact = join(root, 'seed.md')
    writeFileSync(
      artifact,
      '## /a\n- disposition: dismissed\n- reason: chrome\n\n',
    )
    const { rc, err } = await runMain([
      '--state',
      state,
      '--load-seed',
      artifact,
      '--today',
      '2026-07-21',
    ])
    expect(rc).toBe(0)
    expect(readFileSync(state, 'utf8')).toBe(corrupt)
    expect(err.toLowerCase()).toMatch(/unreadable|corrupt/)
  })

  it('is graceful when the seed artifact is missing', async () => {
    const root = scratch('main-loadseed-missing')
    const state = join(root, 'state.json')
    const prior = {
      '/a': {
        id: '/a',
        disposition: 'new',
        reason: '',
        first_seen: '2026-07-01',
      },
    }
    writeFileSync(state, JSON.stringify(prior))
    const { rc, err } = await runMain([
      '--state',
      state,
      '--load-seed',
      join(root, 'does-not-exist.md'),
      '--today',
      '2026-07-21',
    ])
    expect(rc).toBe(0)
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual(prior)
    expect(err).toContain('does-not-exist.md')
  })

  it('rejects mutually exclusive one-shot flags before acting', async () => {
    const root = scratch('main-exclusive')
    const seed = join(root, 'seed.md')
    writeFileSync(seed, '# seed\n')
    const review = join(root, 'review.md')
    writeFileSync(review, '# review\n')
    const { rc, err } = await runMain([
      '--load-seed',
      seed,
      '--load-review',
      review,
    ])
    expect(rc).toBe(1)
    expect(err).toContain('mutually exclusive')
  })

  it('rejects --review-artifact with --load-seed before writing an artifact', async () => {
    const root = scratch('main-exclusive2')
    const out = join(root, 'review.md')
    const seed = join(root, 'seed.md')
    writeFileSync(seed, '# seed\n')
    const { rc, err } = await runMain([
      '--review-artifact',
      out,
      '--load-seed',
      seed,
    ])
    expect(rc).toBe(1)
    expect(err).toContain('mutually exclusive')
    expect(() => readFileSync(out)).toThrow()
  })

  it('prints usage and exits 0 on --help', async () => {
    const { rc, out } = await runMain(['--help'])
    expect(rc).toBe(0)
    expect(out).toContain('Usage: instrumentation-gaps.ts')
  })

  it('rejects an unknown flag', async () => {
    const { rc, err } = await runMain(['--nonsense'])
    expect(rc).toBe(1)
    expect(err).toContain('unrecognized argument')
  })

  it('lists this run’s new gaps', async () => {
    const root = scratch('main-listnew')
    const statePath = join(root, 'gaps.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        a: { id: 'a', disposition: 'new', first_seen: '2026-08-03', rank: 1 },
        old: {
          id: 'old',
          disposition: 'new',
          first_seen: '2026-07-01',
          rank: 1,
        },
      }),
    )
    const { rc, out } = await runMain([
      '--state',
      statePath,
      '--today',
      '2026-08-03',
      '--list-new',
    ])
    expect(rc).toBe(0)
    expect(JSON.parse(out).map((e: { id: string }) => e.id)).toEqual(['a'])
  })

  it('skips --list-new on a corrupt state', async () => {
    const root = scratch('main-listnew-corrupt')
    const statePath = join(root, 'gaps.json')
    const corrupt = '{ not valid json'
    writeFileSync(statePath, corrupt)
    const { rc, err } = await runMain([
      '--state',
      statePath,
      '--today',
      '2026-08-03',
      '--list-new',
    ])
    expect(rc).toBe(0)
    expect(readFileSync(statePath, 'utf8')).toBe(corrupt)
    expect(err.toLowerCase()).toMatch(/unreadable|corrupt/)
  })

  it('writes this run’s review batch', async () => {
    const root = scratch('main-review')
    const statePath = join(root, 'gaps.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        a: {
          id: 'a',
          disposition: 'new',
          first_seen: '2026-08-03',
          rank: 1,
          surface_type: 'route',
          location: 'app/x/page.tsx',
        },
        old: {
          id: 'old',
          disposition: 'new',
          first_seen: '2026-07-01',
          rank: 1,
        },
      }),
    )
    const out = join(root, 'review.md')
    const { rc } = await runMain([
      '--state',
      statePath,
      '--today',
      '2026-08-03',
      '--review-artifact',
      out,
    ])
    expect(rc).toBe(0)
    const text = readFileSync(out, 'utf8')
    expect(text).toContain('## a')
    expect(text).not.toContain('## old')
    expect(text).toContain('- disposition:')
  })
})

describe('the judge-failure streak end to end', () => {
  const fakeRepo = (root: string) => {
    write(
      join(root, 'packages/gp-webapp/app/foo/page.tsx'),
      'export default () => <div/>',
    )
    const config = join(root, 'cfg.yaml')
    writeFileSync(config, 'exclude_globs: []\n')
    const rubric = join(root, 'rub.md')
    writeFileSync(rubric, 'RUBRIC')
    return { config, rubric }
  }

  it('accumulates across runs and resets on success', async () => {
    const root = scratch('streak')
    const { config, rubric } = fakeRepo(root)
    const statePath = join(root, 'state.json')
    const runStatePath = join(root, 'run_state.json')
    const out = join(root, 'gap_slack.json')
    const previous = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-ant-x'
    const stdout = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)

    const run = async (
      day: string,
      clientFactory: (apiKey: string) => JudgeClient,
    ) => {
      const rc = await ig.main(
        [
          '--repo',
          root,
          '--config',
          config,
          '--state',
          statePath,
          '--rubric',
          rubric,
          '--no-log',
          '--today',
          day,
          '--run-state',
          runStatePath,
          '--slack-out',
          out,
        ],
        { clientFactory },
      )
      expect(rc).toBe(0)
      return JSON.parse(readFileSync(out, 'utf8'))
    }

    // the judge is reachable but broken — the shape the truncation bug actually had
    const broken: (apiKey: string) => JudgeClient = () => async () => {
      throw new Error('overloaded')
    }
    expect((await run('2026-09-01', broken)).judge_consecutive_failures).toBe(1)
    expect((await run('2026-09-02', broken)).judge_consecutive_failures).toBe(2)
    expect(
      JSON.parse(readFileSync(runStatePath, 'utf8')).judge_consecutive_failures,
    ).toBe(2)

    const good = fakeClient(verdictPayload([gapVerdict('/foo')]))
    expect((await run('2026-09-03', good)).judge_consecutive_failures).toBe(0)
    expect(JSON.parse(readFileSync(runStatePath, 'utf8')).last_ok).toBe(
      '2026-09-03',
    )
    stdout.mockRestore()
    errors.mockRestore()
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = previous
  })

  it('starts the count at one when the run-state file is corrupt', async () => {
    // This file must never be able to break the cron: a bad one restarts the count at 1 rather
    // than failing the run.
    const root = scratch('streak-corrupt')
    const { config, rubric } = fakeRepo(root)
    const runStatePath = join(root, 'run_state.json')
    writeFileSync(runStatePath, '{ broken')
    const out = join(root, 'gap_slack.json')
    const previous = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_API_KEY
    const stdout = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const rc = await ig.main([
      '--repo',
      root,
      '--config',
      config,
      '--state',
      join(root, 'state.json'),
      '--rubric',
      rubric,
      '--no-log',
      '--today',
      '2026-09-09',
      '--run-state',
      runStatePath,
      '--slack-out',
      out,
    ])
    stdout.mockRestore()
    errors.mockRestore()
    if (previous !== undefined) process.env.ANTHROPIC_API_KEY = previous
    expect(rc).toBe(0)
    expect(
      JSON.parse(readFileSync(out, 'utf8')).judge_consecutive_failures,
    ).toBe(1)
  })

  it('leaves the streak alone under --no-judge', async () => {
    // A local --no-judge run must not write a streak that the next digest would report.
    const root = scratch('streak-nojudge')
    const { config, rubric } = fakeRepo(root)
    const runStatePath = join(root, 'run_state.json')
    const out = join(root, 'gap_slack.json')
    const stdout = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const rc = await ig.main([
      '--repo',
      root,
      '--config',
      config,
      '--state',
      join(root, 'state.json'),
      '--rubric',
      rubric,
      '--no-log',
      '--today',
      '2026-09-09',
      '--no-judge',
      '--run-state',
      runStatePath,
      '--slack-out',
      out,
    ])
    stdout.mockRestore()
    errors.mockRestore()
    expect(rc).toBe(0)
    expect(
      JSON.parse(readFileSync(out, 'utf8')).judge_consecutive_failures,
    ).toBe(0)
  })
})
