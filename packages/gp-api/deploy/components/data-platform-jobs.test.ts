import { describe, expect, it } from 'vitest'
import {
  dataPlatformJobsElectionDbIngress,
  dataPlatformJobsSettings,
} from './data-platform-jobs'

// gp-data-platform's in-VPC Airflow steps reach the election database through
// one entry in rdsSecurityGroup's inline ingress (index.ts). Prod gets none
// until its launcher is reviewed, and the names must match Terraform's.
describe('the data-platform jobs', () => {
  it('open each environment election db to its own jobs', () => {
    expect(dataPlatformJobsSettings('dev').electionDbIngress).toBe(true)
    expect(dataPlatformJobsSettings('prod').electionDbIngress).toBe(true)
  })

  it('use the names the Terraform roles and the Airflow config expect', () => {
    for (const env of ['dev', 'prod'] as const) {
      const s = dataPlatformJobsSettings(env)
      expect(s.clusterName).toBe(`data-platform-jobs-${env}`)
      expect(s.securityGroupName).toBe(`data-platform-jobs-${env}`)
    }
  })

  it('give dev and prod one inline ingress entry from their jobs group, and preview none', () => {
    expect(dataPlatformJobsElectionDbIngress('dev', 'sg-jobs')).toEqual([
      {
        protocol: 'tcp',
        fromPort: 5432,
        toPort: 5432,
        description: 'gp-data-platform in-VPC Airflow jobs',
        securityGroups: ['sg-jobs'],
      },
    ])
    expect(dataPlatformJobsElectionDbIngress('prod', 'sg-jobs')).toEqual([
      {
        protocol: 'tcp',
        fromPort: 5432,
        toPort: 5432,
        description: 'gp-data-platform in-VPC Airflow jobs',
        securityGroups: ['sg-jobs'],
      },
    ])
    expect(dataPlatformJobsElectionDbIngress('preview', 'sg-jobs')).toEqual([])
    expect(dataPlatformJobsElectionDbIngress('dev', undefined)).toEqual([])
  })
})
