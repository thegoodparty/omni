import { describe, expect, it } from 'vitest'
import { dataPlatformJobsSettings } from './data-platform-jobs'

// gp-data-platform's in-VPC Airflow steps reach the election database through
// this ingress. Pointing an environment's jobs at the other environment's
// database would run dev's sync against prod, or the reverse.
describe('the data-platform jobs', () => {
  it('reach only their own environment election db', () => {
    expect(dataPlatformJobsSettings('dev').electionDbSecurityGroupId).toBe(
      'sg-0b834a3f7b64950d0',
    )
    expect(dataPlatformJobsSettings('prod').electionDbSecurityGroupId).toBe(
      'sg-03783e4adbbee87dc',
    )
  })

  it('use the names the Terraform roles and the Airflow config expect', () => {
    for (const env of ['dev', 'prod'] as const) {
      const s = dataPlatformJobsSettings(env)
      expect(s.clusterName).toBe(`data-platform-jobs-${env}`)
      expect(s.securityGroupName).toBe(`data-platform-jobs-${env}`)
    }
  })
})
