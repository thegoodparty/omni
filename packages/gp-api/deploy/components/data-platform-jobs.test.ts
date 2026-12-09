import { describe, expect, it } from 'vitest'
import { dataPlatformJobsSettings } from './data-platform-jobs'
import { electionDbPhysical } from './election-db'

// gp-data-platform's in-VPC Airflow steps reach the election database through
// this ingress. Pointing an environment's jobs at the other environment's
// database would run dev's sync against prod, or the reverse.
describe('the data-platform jobs', () => {
  it('reach only their own environment election db', () => {
    for (const env of ['dev', 'prod'] as const) {
      expect(dataPlatformJobsSettings(env).electionDbSecurityGroupId).toBe(
        electionDbPhysical[env].securityGroup,
      )
    }
    expect(electionDbPhysical.dev.securityGroup).not.toBe(
      electionDbPhysical.prod.securityGroup,
    )
  })

  it('open the prod election db to nothing until the launcher is in place', () => {
    expect(dataPlatformJobsSettings('dev').electionDbIngress).toBe(true)
    expect(dataPlatformJobsSettings('prod').electionDbIngress).toBe(false)
  })

  it('use the names the Terraform roles and the Airflow config expect', () => {
    for (const env of ['dev', 'prod'] as const) {
      const s = dataPlatformJobsSettings(env)
      expect(s.clusterName).toBe(`data-platform-jobs-${env}`)
      expect(s.securityGroupName).toBe(`data-platform-jobs-${env}`)
    }
  })
})
