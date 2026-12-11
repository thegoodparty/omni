import { describe, expect, it } from 'vitest'
import { GLOBAL_ALERTS } from '../alerts'
import { alertQueryModel } from '../grafana'
import { replicationAlerts } from './replication-alerts'

const bySlug = (slug: string) => {
  const alert = replicationAlerts.find((a) => a.slug === slug)
  expect(alert, slug).toBeDefined()
  return alert!
}

describe('replication alerts', () => {
  it('registers every rule', () => {
    const slugs = GLOBAL_ALERTS.map((a) => a.slug)
    for (const alert of replicationAlerts) {
      expect(slugs).toContain(alert.slug)
    }
  })

  it('watches the slot, the NLB and the Lambda in both environments', () => {
    expect(replicationAlerts.map((a) => a.slug).sort()).toEqual(
      [
        'cdc-dev-replication-slot-lag',
        'cdc-dev-replication-nlb-no-healthy-target',
        'cdc-dev-replication-ip-sync-errors',
        'cdc-prod-replication-slot-lag',
        'cdc-prod-replication-nlb-no-healthy-target',
        'cdc-prod-replication-ip-sync-errors',
      ].sort(),
    )
  })

  it('fires the slot rule at half of max_slot_wal_keep_size, in bytes', () => {
    expect(bySlug('cdc-dev-replication-slot-lag').threshold).toBe(5 * 1024 ** 3)
    expect(bySlug('cdc-prod-replication-slot-lag').threshold).toBe(
      10 * 1024 ** 3,
    )
  })

  it("reads the cluster's writer, so the rule follows a failover", () => {
    const model = JSON.parse(
      alertQueryModel(bySlug('cdc-prod-replication-slot-lag'), 'prod'),
    )
    expect(model).toMatchObject({
      namespace: 'AWS/RDS',
      metricName: 'OldestReplicationSlotLag',
      statistic: 'Maximum',
      dimensions: { DBClusterIdentifier: ['gp-api-db-prod'], Role: ['WRITER'] },
    })
  })

  it('fires the NLB rule when the healthy target count falls below one', () => {
    const alert = bySlug('cdc-dev-replication-nlb-no-healthy-target')
    expect(alert.thresholdType).toBe('lt')
    expect(alert.threshold).toBe(1)
    expect(alert.cloudwatchStatistic).toBe('Minimum')
    expect(alert.for).toBe('10m')
  })

  it('names the Lambda by function, not the account-wide aggregate', () => {
    for (const env of ['dev', 'prod']) {
      const alert = bySlug(`cdc-${env}-replication-ip-sync-errors`)
      expect(alert.cloudwatchDimensions).toEqual({
        FunctionName: [`gp-api-db-${env}-replication-ip-sync`],
      })
    }
  })

  it('keeps the last answer when CloudWatch cannot be read', () => {
    for (const alert of replicationAlerts) {
      expect(alert.execErrState, alert.slug).toBe('KeepLast')
    }
  })

  it("names each environment's own parameter group in the slot page", () => {
    expect(bySlug('cdc-dev-replication-slot-lag').message).toContain(
      '`gp-api-db-dev-cdc`',
    )
    const prod = bySlug('cdc-prod-replication-slot-lag').message
    expect(prod).toContain('`gp-api-db-prod-cdc`')
    expect(prod).not.toContain('dev-cdc')
  })
})
