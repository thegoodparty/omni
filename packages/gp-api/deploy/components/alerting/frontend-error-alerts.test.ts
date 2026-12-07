import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { alertQueryModel, alertTimeRange } from '../grafana'
import {
  DOM_MUTATION_MESSAGES,
  FRONTEND_ERROR_ALERTS,
  NETWORK_FAILURE_MESSAGES,
  OUR_CODE_FRAMES,
} from './frontend-error-alerts'
import { provisionedAlertSlugs } from './provisioned-alerts'

const UNIT_SECONDS: Record<string, number> = { m: 60, h: 3600, d: 86400 }

/** Every range vector in a LogQL expression, in seconds. */
const rangeVectors = (expr: string) =>
  [...expr.matchAll(/\[(\d+)([mhd])\]/g)].map(
    ([, amount, unit]) => Number(amount) * UNIT_SECONDS[unit!]!,
  )

const spreading = FRONTEND_ERROR_ALERTS.find(
  (a) => a.slug === 'frontend-error-spreading',
)!
const newError = FRONTEND_ERROR_ALERTS.find(
  (a) => a.slug === 'frontend-error-new',
)!

describe('front-end error alerts', () => {
  it('are provisioned, so the routing check walks them', () => {
    for (const alert of FRONTEND_ERROR_ALERTS) {
      expect(provisionedAlertSlugs()).toContain(alert.slug)
    }
  })

  it('read only the gp-webapp exception stream, for the alert environment', () => {
    for (const alert of FRONTEND_ERROR_ALERTS) {
      const expr = JSON.parse(alertQueryModel(alert, 'prod')).expr as string
      expect(expr, alert.slug).toContain(
        '{service_name="gp-webapp-prod", kind="exception"}',
      )
      expect(expr, alert.slug).toContain('app_environment = "prod"')
      expect(expr, alert.slug).not.toContain('$ENV')
    }
  })

  // The labels are what Delegate files and dedups a ticket on, and what the
  // notification title names, so every series has to carry the group.
  it('return one series per error group, labelled with it', () => {
    for (const alert of FRONTEND_ERROR_ALERTS) {
      expect(alert.expr, alert.slug).toMatch(
        /^(count|sum) by \(error_type, error_message\)/,
      )
      expect(alert.summaryDetail, alert.slug).toContain('error_message')
    }
  })

  it('page on three distinct sessions, not three errors', () => {
    expect(spreading.threshold).toBe(2)
    expect(spreading.expr).toContain(
      'sum by (error_type, error_message, session_id)',
    )
  })

  it('call a group new only when the week before the window lacks it', () => {
    expect(newError.expr).toContain(' unless ')
    expect(newError.expr).toContain('[7d] offset 1h')
    expect(newError.threshold).toBe(0)
  })

  // What keeps a browser-injected script out of the ticket queue is that no
  // frame of it is in code we wrote. Both rules have to carry it.
  it('count only an exception with a frame in code we wrote', () => {
    for (const alert of FRONTEND_ERROR_ALERTS) {
      expect(alert.expr, alert.slug).toContain(`|~ \`${OUR_CODE_FRAMES}\``)
    }
  })

  // A DOM mutation by the browser leaves a react-dom frame in our bundle, so
  // the frame filters keep it. Both rules have to drop it by message instead.
  it('drop the DOM mutation a browser makes under react-dom', () => {
    for (const alert of FRONTEND_ERROR_ALERTS) {
      expect(alert.expr, alert.slug).toContain(
        `| value !~ \`(?i)${DOM_MUTATION_MESSAGES}\``,
      )
    }
  })

  // A window narrower than the interval leaves time no evaluation reads.
  it('leave no gap between one evaluation and the next', () => {
    for (const alert of FRONTEND_ERROR_ALERTS) {
      const current = Math.min(...rangeVectors(alert.expr))
      expect(current, alert.slug).toBeGreaterThanOrEqual(
        alert.evaluationIntervalSeconds!,
      )
      expect(alertTimeRange(alert).from - alertTimeRange(alert).to).toBe(
        current,
      )
    }
  })

  /**
   * Days of the gp-webapp exception stream read per day, the same measure
   * global-alerts.test.ts applies to the gp-api stream: Loki bills the bytes
   * each evaluation decompresses, which is the sum of its range vectors.
   *
   * 12 for the spreading rule (an hour, every five minutes) and 169 for the
   * new-error rule (a week and an hour, hourly). The stream is small, about
   * 85 issues a month in the previous error tracker, so 181 days of it a day is
   * well under what one day of gp-api costs. The ceiling is here so that a
   * faster interval on the week-long read shows up as a test failure rather
   * than a bill.
   */
  it('stay inside their read budget', () => {
    const rereads = FRONTEND_ERROR_ALERTS.reduce(
      (sum, alert) =>
        sum +
        rangeVectors(alert.expr).reduce((a, b) => a + b, 0) /
          alert.evaluationIntervalSeconds!,
      0,
    )
    expect(rereads).toBeLessThanOrEqual(200)
  })
})

describe('front-end error noise', () => {
  const isNetworkFailure = (message: string) =>
    new RegExp(NETWORK_FAILURE_MESSAGES, 'i').test(message)

  it.each([
    'Failed to fetch',
    'Failed to fetch (gp-api.goodparty.org)',
    'Load failed',
    'NetworkError when attempting to fetch resource.',
    'Network request failed',
    // The wrapper ofetch composes before a call site sees the error. This is
    // the exact value of the line that filed ENG-11636.
    '[GET] "/api/v1/elected-office/mine": <no response> Failed to fetch',
    '[POST] "/api/v1/campaigns": <no response> Load failed',
    '[GET] "/api/v1/x": <no response> Failed to fetch (gp-api.goodparty.org)',
  ])('drops the network failure %j', (message) => {
    expect(isNetworkFailure(message)).toBe(true)
  })

  it.each([
    'Connection closed',
    'Failed to fetch dynamically imported module: https://app.goodparty.org/_next/static/chunks/1.js',
    'Loading chunk 123 failed.',
    "Cannot read properties of undefined (reading 'slug')",
    // ofetch's wrapper again, but with a response: a status we can fix.
    '[POST] "/v1/contacts": 400 ',
    '[GET] "/api/v1/x": 504 Gateway Timeout',
    '[GET] "/api/v1/x": <no response> Failed to fetch dynamically imported module',
  ])('keeps %j', (message) => {
    expect(isNetworkFailure(message)).toBe(false)
  })

  // The line filter, as Loki applies it: a search of the whole line, so one
  // frame in code we wrote anywhere in the stack is enough.
  const isOurCode = (line: string) => new RegExp(OUR_CODE_FRAMES).test(line)

  it.each([
    'at ? (https://app.goodparty.org/_next/static/chunks/2wzp7ubb6f37q.js:2:299639)',
    'at ? (turbopack:///[project]/packages/gp-webapp/gpApi/typed-request.ts:116:19)',
    // The styleguide compiles from source, so its frames are ours: a throw in
    // a dialog or the data table has no gp-webapp frame at all.
    'at ? (turbopack:///[project]/packages/styleguide/src/components/ui/dialog.tsx:88:13)',
    // A stale chunk names itself in the message, and a line filter reads the
    // message: its stack has no frame of ours.
    'Error: Failed to load chunk /_next/static/chunks/2410.8f2c9d1e.js from module 73504',
    // A hydration mismatch frames only in react-dom, inside the package's own
    // tree, and names its code in the message (28 lines in the 14 days to
    // 2026-12-03, the largest group these rules count).
    'Error: Minified React error #418; visit https://react.dev/errors/418 for the full message\n  at throwOnHydrationMismatch (turbopack:///[project]/packages/gp-webapp/node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js:2979:14)',
    // A render invariant is OUR bug and has the same shape: React calls the
    // component, so the component gets no frame and the code in the message is
    // the only trace. #31 an object rendered as a child, #130 an undefined
    // element type (a bad import or export), #310 more hooks on a second
    // render -- each is a render regression that would otherwise file no
    // ticket.
    'Error: Minified React error #31; visit https://react.dev/errors/31?args[]=object%20with%20keys%20%7Bid%2C%20name%7D for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\n  at throwOnInvalidObjectType (turbopack:///[project]/packages/gp-webapp/node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js:4251:13)',
    'Error: Minified React error #130; visit https://react.dev/errors/130?args[]=undefined&args[]= for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\n  at Ca (turbopack:///[project]/packages/gp-webapp/node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js:5312:9)',
    'Error: Minified React error #310; visit https://react.dev/errors/310 for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\n  at updateWorkInProgressHook (turbopack:///[project]/packages/gp-webapp/node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js:6104:7)',
    // #424 was the one a hand-written #42[1235] character class missed, so the
    // family is matched by its prefix instead.
    'Error: Minified React error #424; visit https://react.dev/errors/424 for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\n  at updateDehydratedSuspenseComponent (turbopack:///[project]/packages/gp-webapp/node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js:9455:13)',
  ])('keeps %j, a frame in code we wrote', (frame) => {
    expect(isOurCode(frame)).toBe(true)
  })

  it.each([
    // Brave's wallet injector on iOS runs in the page's own context, so the
    // only frame is the document URL at a synthetic position (2026-11-11).
    "TypeError: undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')\n  at global code (https://app.goodparty.org/dashboard:1:16)",
    // A cross-origin script error: the browser redacts the frame to :0:0.
    'Error: Script error.\n  at ? (https://app.goodparty.org/dashboard:0:0)',
    // An extension running in its own context rather than the page's.
    'at n (chrome-extension://abcdef/content.js:1:200)',
    // A third-party tag runtime, framing at its own bundle.
    'at o.onerror (webpack://Destination/../browser-destination-runtime/dist/esm/load-script.js:33:19)',
    // A library's own throw. This is ENG-11833's line, and the case the
    // build-wide test counted as ours: the message is Clerk's wording, and
    // both frames are dependencies, one nested inside the other.
    'Error: Clerk: Failed to load Clerk JS, failed to load script: https://clerk.goodparty.org/npm/@clerk/clerk-js@6/dist/clerk.browser.js (code="failed_to_load_clerk_js")\n  at e (https://clerk.goodparty.org/npm/@clerk/clerk-js@6/dist/clerk.browser.js:0:0)\n  at ? (turbopack:///[project]/node_modules/@clerk/react/node_modules/@clerk/shared/src/loadClerkJsScript.ts:135:4)\n  at ? (turbopack:///[project]/node_modules/@clerk/react/node_modules/@clerk/shared/src/loadClerkJsScript.ts:172:11)',
    // Next's compiled react-dom sits in the PACKAGE's node_modules, so naming
    // `packages/gp-webapp/` alone would count it as ours again. A react-dom
    // frame with no React code in the message is still a dependency's own
    // throw, which is the ENG-11833 shape.
    'at throwOnHydrationMismatch (turbopack:///[project]/packages/gp-webapp/node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js:2979:14)',
    // A message that merely talks about React is not a React invariant.
    'Error: React error boundary caught a render failure\n  at e (turbopack:///[project]/node_modules/@sentry/react/esm/index.js:1:1)',
  ])('drops %j, no frame in code we wrote', (stack) => {
    expect(isOurCode(stack)).toBe(false)
  })

  /**
   * The source roots are named one by one because RE2 has no lookahead, so
   * `node_modules` cannot be excluded the other way round. That makes the list
   * silent-rot-shaped in the one direction that matters: a new top-level
   * directory of app code would ship, frame there, and have its errors dropped
   * without anyone noticing. This walks the real tree, so adding one fails here
   * until it is named.
   */
  it('name every directory of gp-webapp that compiles into the bundle', () => {
    const webapp = join(__dirname, '../../../../gp-webapp')
    // Not ours: markdown docs, the Playwright suite, static files served as
    // they are, and the npm tasks' node scripts. Nor the output of an install
    // or a test run, which no checkout has and every machine that has run one
    // does: the root `npm ci` installs into `packages/gp-webapp/node_modules`
    // (package-lock.json lists nested installs there), and vitest and
    // Playwright write the other three.
    const NOT_SHIPPED = new Set([
      'docs',
      'e2e-tests',
      'public',
      'scripts',
      'node_modules',
      'coverage',
      'test-results',
      'playwright-report',
    ])
    const frameIn = (dir: string) =>
      `at ? (turbopack:///[project]/packages/gp-webapp/${dir}/Component.tsx:1:1)`

    const dirs = readdirSync(webapp, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)

    // A moved or renamed gp-webapp would otherwise read as "every directory
    // passes" while the list says nothing about the app.
    expect(dirs).toContain('app')
    for (const dir of dirs) {
      if (NOT_SHIPPED.has(dir)) {
        expect(isOurCode(frameIn(dir)), dir).toBe(false)
      } else {
        expect(
          isOurCode(frameIn(dir)),
          `${dir} is missing from OUR_CODE_FRAMES`,
        ).toBe(true)
      }
    }
  })

  // gp-webapp is not the only source root in the bundle: it transpiles the
  // styleguide (`transpilePackages`, `@styleguide` → `../styleguide/src`), so a
  // throw in a styleguide component frames there and nowhere in gp-webapp.
  // Walk that root too, for the same reason the walk above exists.
  it('name the styleguide source root it transpiles', () => {
    const styleguide = join(__dirname, '../../../../styleguide/src')
    const dirs = readdirSync(styleguide, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)

    expect(dirs).toContain('components')
    for (const dir of dirs) {
      const frame = `at ? (turbopack:///[project]/packages/styleguide/src/${dir}/index.ts:1:1)`
      expect(
        isOurCode(frame),
        `styleguide/src/${dir} is missing from OUR_CODE_FRAMES`,
      ).toBe(true)
    }
  })

  // Wrapped the way Loki matches a label regex, which is against the whole
  // value: without it this test would still pass if the `.*` on both ends of
  // DOM_MUTATION_MESSAGES, the part that makes it a substring search, went.
  const isDomMutation = (message: string) =>
    new RegExp(`^(?:${DOM_MUTATION_MESSAGES})$`, 'i').test(message)

  // The DOM standard's wording, so Chrome, Firefox and Safari all reach it, in
  // both the insert and the remove direction (2026-11-11: insertBefore on
  // /onboarding/office-selection, with Chrome translating the page).
  it.each([
    "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
    "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
    'NotFoundError: Node.insertBefore: The node before which the new node is to be inserted is not a child of this node.',
  ])('drops the DOM mutation %j', (message) => {
    expect(isDomMutation(message)).toBe(true)
  })

  it.each([
    // A genuinely wrong argument, which would be our bug: the parent would
    // nest inside the child.
    "Failed to execute 'insertBefore' on 'Node': The new child element contains the parent.",
    // The DOM's other NotFoundError wording, raised before a node exists.
    'NotFoundError: The object can not be found here.',
    "Cannot read properties of null (reading 'parentNode')",
  ])('keeps %j', (message) => {
    expect(isDomMutation(message)).toBe(false)
  })
})
