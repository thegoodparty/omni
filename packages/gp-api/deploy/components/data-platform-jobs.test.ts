import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  dataPlatformJobsElectionDbIngress,
  dataPlatformJobsSettings,
} from './data-platform-jobs'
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

  it('give dev one inline ingress entry from the jobs group, and prod none', () => {
    expect(dataPlatformJobsElectionDbIngress('dev', 'sg-jobs')).toEqual([
      {
        protocol: 'tcp',
        fromPort: 5432,
        toPort: 5432,
        description: 'gp-data-platform in-VPC Airflow jobs',
        securityGroups: ['sg-jobs'],
      },
    ])
    expect(dataPlatformJobsElectionDbIngress('prod', 'sg-jobs')).toEqual([])
    expect(dataPlatformJobsElectionDbIngress('preview', 'sg-jobs')).toEqual([])
    expect(dataPlatformJobsElectionDbIngress('dev', undefined)).toEqual([])
  })

  // The election DB shares rdsSecurityGroup with gp-api's Aurora, and that
  // group's ingress is an inline list: Pulumi deletes any rule added to it from
  // outside on the next deploy, which is what removed the first version of this
  // door. The entry has to sit in the list, and nothing may add one beside it.
  it('put the jobs ingress in the RDS group inline list, never as a separate rule', () => {
    const index = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8')
    const rdsGroup = index.slice(
      index.indexOf("new aws.ec2.SecurityGroup('rdsSecurityGroup'"),
      index.indexOf('const subnetGroup'),
    )
    expect(rdsGroup).toContain('...dataPlatformJobsElectionDbIngress(')

    const jobs = readFileSync(join(__dirname, 'data-platform-jobs.ts'), 'utf8')
    expect(jobs).not.toContain('SecurityGroupIngressRule')
  })
})
