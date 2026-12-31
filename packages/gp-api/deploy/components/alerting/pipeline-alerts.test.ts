import { describe, expect, it } from 'vitest'
import { GLOBAL_ALERTS } from '../alerts'
import { alertQueryModel } from '../grafana'
import {
  DATABRICKS_DATASOURCE_UID,
  EVENT_LOG_WAREHOUSE_ID,
  failedFlowsStatement,
  PIPELINE_ID,
  pipelineAlerts,
} from './pipeline-alerts'

const bySlug = (slug: string) => {
  const alert = pipelineAlerts.find((a) => a.slug === slug)
  expect(alert, slug).toBeDefined()
  return alert!
}

const model = (slug: string) =>
  JSON.parse(alertQueryModel(bySlug(slug), 'prod'))

describe('CDC pipeline alerts', () => {
  it('registers every rule', () => {
    const slugs = GLOBAL_ALERTS.map((a) => a.slug)
    for (const alert of pipelineAlerts) {
      expect(slugs).toContain(alert.slug)
    }
  })

  it('watches the pipeline state and failing flows in both environments', () => {
    expect(pipelineAlerts.map((a) => a.slug).sort()).toEqual(
      [
        'cdc-dev-pipeline-not-running',
        'cdc-dev-pipeline-flow-failing',
        'cdc-prod-pipeline-not-running',
        'cdc-prod-pipeline-flow-failing',
      ].sort(),
    )
  })

  it("reads each environment's own pipeline", () => {
    for (const env of ['dev', 'prod'] as const) {
      expect(model(`cdc-${env}-pipeline-not-running`)).toMatchObject({
        datasource: { uid: DATABRICKS_DATASOURCE_UID },
        parser: 'backend',
        url: `/api/2.0/pipelines/${PIPELINE_ID[env]}`,
        url_options: { method: 'GET' },
        columns: [{ selector: 'not_running', type: 'number' }],
      })
    }
  })

  it("queries each environment's own event log, on the observer's warehouse", () => {
    for (const [env, schema] of [
      ['dev', 'gp_api_dev'],
      ['prod', 'gp_api'],
    ] as const) {
      const m = model(`cdc-${env}-pipeline-flow-failing`)
      expect(m.url).toBe('/api/2.0/sql/statements')
      expect(m.url_options.method).toBe('POST')
      const body = JSON.parse(m.url_options.data)
      expect(body.warehouse_id).toBe(EVENT_LOG_WAREHOUSE_ID)
      expect(body.statement).toBe(failedFlowsStatement(env))
      expect(body.statement).toContain(`raw.${schema}.gp_api_cdc_event_log`)
    }
    expect(failedFlowsStatement('prod')).not.toContain('gp_api_dev')
  })

  it('evaluates the event-log rule hourly, so the warehouse stays stopped', () => {
    for (const env of ['dev', 'prod']) {
      expect(
        bySlug(`cdc-${env}-pipeline-flow-failing`).evaluationIntervalSeconds,
      ).toBe(3600)
    }
  })

  it('pages when Databricks cannot be read, so an expired secret is seen', () => {
    for (const alert of pipelineAlerts) {
      expect(alert.execErrState ?? 'Alerting', alert.slug).toBe('Alerting')
    }
  })
})
