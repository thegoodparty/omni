import { describe, expect, it } from 'vitest'
import {
  buildAlertDescription,
  buildAlertSummary,
  EVALUATION_ERROR_NOTE,
} from './alert-notification'
import { Alert } from './alerts.types'

const alert: Alert = {
  slug: 'GET--v1-door-knocking-turfs--id-route-error-count',
  name: '[door-knocking] GET /v1/door-knocking/turfs/:id/route - Errors detected',
  type: 'log',
  expr: 'sum(count_over_time({deployment_environment_name="$ENV"} [10m]))',
  for: '1m',
  threshold: 0,
  message: '`GET /v1/door-knocking/turfs/:id/route` returned server errors.',
}

// The regression, and it cost real triage time on the 2026-08-20
// door-knocking page: both environments provision this rule from the same
// definition, and a Slack notification carries neither the rule's environment
// label nor its folder. The two pages were identical, so the recipient could not tell whether production was broken
// without opening Grafana. Neither the title nor the body may be the field
// their contact point happens to show, so both have to name the environment.
describe.each([
  ['summary', buildAlertSummary],
  ['description', buildAlertDescription],
])('%s', (_field, build) => {
  it('names the environment the alert fired in', () => {
    expect(build(alert, 'prod')).toContain('[PROD]')
    expect(build(alert, 'dev')).toContain('[DEV]')
  })

  it('reads differently for dev than for prod', () => {
    expect(build(alert, 'dev')).not.toEqual(build(alert, 'prod'))
  })
})

describe('buildAlertSummary', () => {
  it('keeps the rule name that identifies the route', () => {
    expect(buildAlertSummary(alert, 'prod')).toContain(alert.name)
  })

  // One rule now covers every route on a controller and fires once per route,
  // so the rule name alone says only which controller is unhappy. The title is
  // what someone scanning Slack reads before deciding whether to open it, so
  // the route that actually broke has to survive into it.
  it('appends the per-instance detail for a multi-series rule', () => {
    const summary = buildAlertSummary(
      { ...alert, summaryDetail: '`{{ $labels.request_endpoint }}`' },
      'prod',
    )

    expect(summary).toContain('{{ $labels.request_endpoint }}')
  })

  it('leaves no dangling separator for a rule without detail', () => {
    expect(buildAlertSummary(alert, 'prod').trimEnd()).toEqual(
      buildAlertSummary(alert, 'prod'),
    )
  })
})

describe('buildAlertDescription', () => {
  it('substitutes $ENV', () => {
    const description = buildAlertDescription(
      { ...alert, message: 'errors in $ENV' },
      'prod',
    )

    expect(description).toContain('errors in prod')
  })

  // The regression is the 2026-09-28 Grafana query-service outage: 190 of 216
  // rules fired at once because `execErrState` is `Alerting`, and each page was
  // written from its rule's own message. The prod memory one advised restarting
  // the service while memory sat at 17%. A reader cannot tell an evaluation
  // failure from the fault the rule looks for without being told what a state
  // reason of `Error` and values of `-1` mean, so every description says it.
  it('warns that an evaluation error means nothing was measured', () => {
    expect(buildAlertDescription(alert, 'prod')).toContain(
      EVALUATION_ERROR_NOTE,
    )
  })

  // The note is fixed prose, so it must not smuggle in a placeholder that only
  // `message` and `expr` are substituted for.
  it('needs no environment substitution of its own', () => {
    expect(EVALUATION_ERROR_NOTE).not.toContain('$ENV')
  })
})
