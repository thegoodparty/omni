import { Alert } from './alerts.types'

/**
 * Browser errors from gp-webapp, as Grafana Frontend Observability (Faro)
 * stores them in Loki: one logfmt line per exception on the
 * `{service_name="gp-webapp-$ENV", kind="exception"}` stream, carrying
 * `app_environment`, `type`, `value` (the message), `session_id` and the
 * stack trace. `service_name` is the Frontend Observability app's name
 * (`gp-webapp-prod`, `gp-webapp-dev`), not the SDK's `app.name`. The dev app
 * also takes PR previews, so `app_environment` still narrows to the alert's
 * own environment.
 *
 * AN ERROR GROUP IS ITS TYPE AND MESSAGE. That is what Faro's own exception
 * `hash` is computed from, and both come back as labels on every alert
 * instance (`error_type`, `error_message`), so one firing per group reaches
 * the dev-alerts webhook with labels Delegate can file and dedup one ticket
 * on. The policy tree groups notifications by `alert_slug` (and
 * `request_endpoint`, which these do not carry), so two groups firing in the
 * same window arrive in one delivery as two alerts, each with its own labels.
 *
 * NOT A STREAM SHARED WITH gp-api, so these sit outside the gp-api budget in
 * global-alerts.test.ts, which counts days of the gp-api prod stream. Their
 * own budget is in frontend-error-alerts.test.ts. The stream is small: the
 * previous error tracker recorded about 85 issues in the 30 days to
 * 2026-11-04, and Faro wrote 85 exception lines to this stream in the 7 days
 * to 2026-11-11, of which these two rules count 9. See
 * {@link OUR_CODE_FRAMES} for what the rest were.
 */

/**
 * Messages a browser gives a fetch that never got an answer: the network
 * dropped, the tab navigated away, a blocker refused it. Chrome, Safari,
 * Firefox and React Native's wording in turn, with Chrome's optional
 * `(<host>)` suffix. Anchored, so `Failed to fetch dynamically imported
 * module` (a chunk that no longer exists after a deploy) still counts.
 *
 * THE WRAPPED FORM IS WHAT A CAUGHT ONE LOOKS LIKE. gp-webapp's fetch
 * client is ofetch, which composes its own message before any call site sees
 * the error: `[GET] "/api/v1/elected-office/mine": <no response> Failed to
 * fetch`. A call site that catches a `clientRequest` rejection and reports it
 * through `reportClientError` reports that wrapper, so `value` is never the
 * bare wording above and the anchored pattern missed it — every cancelled
 * request on an endpoint new to failure filed its own ticket (ENG-11636:
 * 2026-11-13T12:06:40Z, a back/forward navigation cancelled the request while
 * gp-api answered 200 in 8 ms). The optional prefix covers the wrapper.
 *
 * A RESPONSE OF ANY KIND IS STILL OURS. ofetch puts the status where the
 * wrapper says `<no response>`, and a `[POST] "/v1/x": 400 ` or a 504 is a
 * server we can fix, so only the no-response form matches.
 *
 * RE2 syntax, matched case-insensitively and sent as a raw (backtick)
 * LogQL string, so the backslashes reach Loki as written. Exported so the tests can check it
 * against the messages it is meant to drop and keep.
 */
export const NETWORK_FAILURE_MESSAGES =
  '^(\\[[a-z]+\\] "[^"]*": <no response> )?(failed to fetch|load failed|networkerror when attempting to fetch resource\\.?|network request failed)( \\(.*\\))?$'

/**
 * A stack frame in code WE wrote: the attribution test both rules apply, and
 * the property that decides whether an exception is a bug we can fix.
 *
 * Three shapes count:
 *
 * - a frame whose source-mapped path sits in a source root we compile into the
 *   bundle, either one of gp-webapp's own directories
 *   (`turbopack:///[project]/packages/gp-webapp/app/…`) or the styleguide it
 *   transpiles from source (`…/packages/styleguide/src/…`), both in the Next
 *   16 build;
 * - a frame the browser points at one of our built chunks, `/_next/static/…`.
 *   The chunk-load failure that names a chunk which no longer exists says so
 *   in its MESSAGE, and a line filter reads the message as readily as a frame,
 *   which is why the chunk shape is a path and not a frame position;
 * - a React render error React throws itself, which it names by a minified
 *   code in the MESSAGE. It is ours, it frames only in react-dom, and its
 *   message is the only place this pattern can see it.
 *
 * THIS IS A POSITIVE FILTER, and that is the point. A rule can carry a list
 * of things that are not ours — an extension scheme, a fetch wording, a tag
 * runtime — and that list has no end: every browser release and every
 * extension adds one, and each one pages a human until somebody widens the
 * list. "A frame in code we wrote" is instead a property we can test, and
 * everything that fails it is by definition not a bug we can fix. What fails
 * it:
 *
 * - a script injected into the page by the browser or an extension. It runs
 *   in the page's own context, so its frame is the DOCUMENT URL with a
 *   synthetic line and column (`at global code (https://app.goodparty.org/
 *   dashboard:1:16)`), not `chrome-extension://`. Brave's wallet injector on
 *   iOS did exactly that 12 times in one session on 2026-11-11, and every one
 *   of them looked like a new error in our own code.
 * - a cross-origin script error, which browsers redact to `Script error.`
 *   with a single `:0:0` frame on the document URL. 27 of the 85 lines in the
 *   week to 2026-11-11.
 * - a third-party tag runtime loaded by our analytics snippet, which frames at
 *   its own bundle (27 of the 85: Google Tag Manager's `gtag` failing to
 *   load).
 * - an exception Faro recorded with no stack at all, which has no frame for a
 *   reader to act on anyway.
 * - an error a library we bundle raises on its own account, which is what the
 *   build-wide test this replaced could not tell apart from ours.
 *
 * THAT LAST ONE IS WHY THE SOURCE ROOTS ARE NAMED. The test used to be the bare
 * `turbopack:///`, i.e. "is any frame in the build we just shipped", and the
 * build contains every dependency, so a frame in `node_modules` passed it:
 * ENG-11833 filed a ticket on Clerk's own script loader failing to fetch a
 * script from Clerk's CDN (2026-12-02T23:08:12Z, /dashboard/outreach, one
 * Android Chrome session), a throw no change of ours can make or fix. It was
 * the third of its kind, and the two before it were dropped by adding a message
 * to a list rather than by fixing the test: the DOM node-staleness wording
 * (ENG-11620, ce283335f9, whose own commit message already says the frame test
 * is "necessary and not sufficient") and the ofetch wrapper (ENG-11636, #3787).
 * A fourth message would have kept the same defect, so the test now names the
 * source roots we compile into the bundle: the directories of gp-webapp that
 * exist today, and the styleguide package it transpiles from source. Which
 * `node_modules` the frame sits in decides the shape of the fix: hoisted dependency frames
 * read `[project]/node_modules/…`, and Next's compiled react-dom frames read
 * `packages/gp-webapp/node_modules/next/…`, so a bare `packages/gp-webapp/`
 * prefix would count a dependency's throw as ours again.
 *
 * THE STYLEGUIDE IS A SOURCE ROOT TOO. gp-webapp builds `packages/styleguide`
 * from TypeScript rather than from a dist (`transpilePackages` in its
 * `next.config.ts`; `@styleguide` maps to `../styleguide/src` in its
 * `tsconfig.json`), so a throw inside a styleguide dialog, form input or data
 * table frames there and nowhere in gp-webapp. Unnamed, it was dropped with
 * the dependencies: no line in the prod stream carried such a frame in the 14
 * days measured below, so naming it moves no count.
 *
 * THE REACT ARM IS THE WHOLE MINIFIED-ERROR FAMILY, not the hydration codes it
 * started as. React throws its invariants from inside react-dom, during a
 * render pass React itself drove, so the component that caused one never gets
 * a frame and the code in the message is all a reader has: #418/#419 and
 * #421–#425 are hydration mismatches, but #31 (an object rendered as a child),
 * #130 (an undefined element type, i.e. a bad import or export) and #310 (more
 * hooks on a second render) are defects in our code with exactly that shape.
 * A hand-picked list of six codes counted the hydration family and dropped the
 * rest, so a render regression after a deploy would file no ticket; a prefix
 * for the family cannot miss a code the way a hand-written character class did
 * (#424 was missing from #42[1235]). What it lets in is a React invariant
 * tripped inside a dependency's own component, which is still a bug we can fix
 * by upgrading that dependency, and which the build-wide test counted too.
 *
 * The list cannot be a negative ("anything but node_modules") because RE2 has
 * no lookahead, so it is checked instead: frontend-error-alerts.test.ts walks
 * the top-level directories of both roots and fails when one that ships is
 * missing here, so a new source root cannot quietly drop out of the alerts.
 * The walk spells out the install and test output it skips (`node_modules`,
 * `coverage`, `test-results`, `playwright-report`) instead of filtering it
 * quietly, so it asserts those are dropped too.
 *
 * The cost: an error thrown by inline script in our own HTML has no chunk
 * frame and is dropped with them. Nothing in the stream above came from
 * inline code, and gp-webapp's app code is all chunks. A frame in one of
 * gp-webapp's root-level entry files (`instrumentation-client.ts`, `appEnv.ts`)
 * is outside the alternation too; no line in the 14 days measured below
 * carried one.
 *
 * Measured on the prod stream over the 14 days to 2026-12-03: this pattern
 * keeps 10 error groups and 53 lines where the build-wide test kept 12 and 57.
 * The four lines it removes are exactly the Clerk loader (one) and the ofetch
 * wrapper's `<no response> Load failed` (three), and the hydration group
 * survives on the message arm, its 28 lines framing inside the package's own
 * tree. Widening that arm from the six codes to the whole React family removed
 * nothing and added nothing: the only React error in the window was #418.
 *
 * RE2 syntax, sent as a raw (backtick) LogQL string below so the backslashes
 * reach Loki as written. It is a line filter, so it searches the whole line
 * rather than matching the parsed `stacktrace` value whole — which is what lets
 * a message carry the match for a chunk or a hydration mismatch, the safe
 * direction to be wrong in.
 */
export const OUR_CODE_FRAMES =
  'turbopack:///\\[project\\]/packages/(gp-webapp/(app|pages|helpers|gpApi|styles|types)|styleguide/src)/' +
  '|/_next/static/' +
  '|Minified React error #'

/**
 * The DOM's own wording when the node `insertBefore` or `removeChild` is given
 * is not where its caller's tree says it is: `Failed to execute 'insertBefore'
 * on 'Node': The node before which the new node is to be inserted is not a
 * child of this node.`, and `removeChild`'s `The node to be removed is not a
 * child of this node.` The phrase is the DOM standard's, so Chrome, Firefox and
 * Safari all produce it and there is no second wording to add later.
 *
 * THE CAUSE IS NEVER OUR CODE. react-dom passes `insertBefore` the sibling it
 * committed for that parent, so the call only fails once something outside
 * React has moved, wrapped or replaced that node. The throw site is in our
 * bundle, react-dom being a dependency, so the frame test counted it while it
 * asked only whether a frame was in the build we shipped; the frame says where
 * the DOM refused, not what made the tree stale.
 *
 * The message filter stays although the frame arm of {@link OUR_CODE_FRAMES}
 * no longer matches a react-dom path, and this message is not a React error so
 * the React arm does not match it either: a portal into a node our own code
 * found in the DOM puts a frame of ours above the throw, and the class is one
 * nobody can close either way.
 *
 * On 2026-11-11T05:27:07Z, on /onboarding/office-selection, the cause was
 * Chrome translating the page: `browser_language=ko-KR` on `<html lang="en">`
 * content. The session's own ad-tech hits report `document.title` as our
 * English `Candidate Onboarding | GoodParty.org` at 05:25:54Z and as the
 * Korean translation of our root title at 05:27:13Z, so the DOM text was
 * rewritten between the two and the exception falls in that window. gp-webapp
 * ships no Korean string and has no locale layer, so only the browser
 * rewrote it. Nothing in our code can prevent that, no component appears in
 * the stack to fix, and the user was not harmed: the same session went on to
 * /dashboard/profile and 140 more events. React also offers no way to resync a
 * mutation it did not make (facebook/react#11538), and every browser
 * translation feature rewrites text nodes the same way, so the rule drops the
 * class instead of filing a ticket nobody can close.
 *
 * The cost: a `createPortal` into a node our own code found in the DOM
 * (`app/dashboard/shared/StepFooter.tsx`,
 * `app/dashboard/shared/DashboardNavHeaderAction.tsx`) would be dropped too.
 * Neither has produced one of these in the 29 days the stream covers.
 *
 * The `.*` on both ends are load-bearing: Loki anchors a label-match regex to
 * the whole value, so unlike the line filters above this is not a substring
 * search, and `NETWORK_FAILURE_MESSAGES` anchors on purpose for the same
 * reason. Verified against the prod stream at the 2026-11-11T05:42Z
 * evaluation: with this filter the rule returns no series, without it the one
 * `NotFoundError` group above.
 */
export const DOM_MUTATION_MESSAGES = '.*is not a child of this node.*'

/**
 * Every prod exception that is ours, with the group and session as labels.
 * The frame filter is a line filter, applied before parsing, because the frame
 * can sit anywhere in the stack trace. The two message filters run after it, on
 * the parsed value, and drop two things a stack cannot tell apart from ours: a
 * fetch the browser refused, and a DOM mutation a browser made under react-dom.
 */
const ourExceptions = (keep: string) =>
  [
    '{service_name="gp-webapp-$ENV", kind="exception"}',
    `|~ \`${OUR_CODE_FRAMES}\``,
    '| logfmt app_environment, type, value, session_id',
    '| app_environment = "$ENV"',
    `| value !~ \`(?i)${NETWORK_FAILURE_MESSAGES}\``,
    `| value !~ \`(?i)${DOM_MUTATION_MESSAGES}\``,
    '| label_format error_type=type',
    '| label_format error_message=`{{ trunc 200 .value }}`',
    `| keep ${keep}`,
  ].join(' ')

const FIND_IT = [
  'Open Frontend Observability in Grafana (gp-webapp-prod app), Errors tab, and search for the message; the stack trace there is source-mapped.',
  'Or in Explore, on `grafanacloud-logs`: `{service_name="gp-webapp-prod", kind="exception"} | logfmt | app_environment="prod"` and filter on the message.',
].join(' ')

const NOT_COUNTED =
  'Not counted here: a network failure, an error raised inside a dependency we bundle rather than in our own source (a React render error excepted: React throws those from its own package, and the message says which), a browser-extension error, and the DOM "is not a child of this node" error, which means a browser feature (auto-translate, an extension, autofill) rewrote the page under React. None of them is fixed by a change to our code, and a React render error is.'

export const FRONTEND_ERROR_ALERTS: Alert[] = [
  {
    slug: 'frontend-error-spreading',
    name: 'Front-end error hitting several users',
    type: 'log',
    // Distinct sessions per group: the inner sum is one series per session
    // that saw the group, and `count` counts those.
    expr: [
      'count by (error_type, error_message) (',
      'sum by (error_type, error_message, session_id) (',
      `count_over_time(${ourExceptions('error_type, error_message, session_id')} [1h])`,
      '))',
    ].join(' '),
    // Three sessions. The 2026-11-04 incident was one existing error,
    // "Connection closed", reaching 3 users on /dashboard/priorities inside
    // 90 seconds; one user hitting it repeatedly is a bug report, not this.
    threshold: 2,
    for: '0m',
    timeRangeSeconds: 3600,
    evaluationIntervalSeconds: 300,
    summaryDetail: '`{{ $labels.error_message }}`',
    message: [
      'One browser error reached **3 or more user sessions in the last hour** in prod, network failures and errors thrown by code we do not ship aside.',
      FIND_IT,
      NOT_COUNTED,
    ].join('\n\n'),
  },
  {
    slug: 'frontend-error-new',
    name: 'New front-end error in prod',
    type: 'log',
    // Seen this hour and not in the week before it. `unless` matches on the
    // full label set, which is the group on both sides.
    expr: [
      `sum by (error_type, error_message) (count_over_time(${ourExceptions('error_type, error_message')} [1h]))`,
      'unless',
      `sum by (error_type, error_message) (count_over_time(${ourExceptions('error_type, error_message')} [7d] offset 1h))`,
    ].join(' '),
    threshold: 0,
    for: '0m',
    timeRangeSeconds: 3600,
    // Hourly: a new error files a ticket rather than paging, so an hour of
    // latency costs nothing, and every evaluation reads the whole week.
    evaluationIntervalSeconds: 3600,
    // Faro lines reach Loki a few seconds after the error. Ending the window
    // a minute back means the next hour's window, not neither, sees a line
    // that arrived late.
    timeRangeOffsetSeconds: 60,
    summaryDetail: '`{{ $labels.error_message }}`',
    message: [
      'A browser error showed up in prod in the last hour that had not been seen in the 7 days before, network failures and errors thrown by code we do not ship aside.',
      FIND_IT,
      NOT_COUNTED,
    ].join('\n\n'),
  },
]
