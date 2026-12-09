import * as aws from '@pulumi/aws'
import type * as pulumi from '@pulumi/pulumi'
import { electionDbPhysical } from './election-db'

const POSTGRES_PORT = 5432

// gp-data-platform's Airflow runs outside this VPC. A step that has to reach
// the election database (the nightly election sync) runs as a Fargate task on
// this cluster instead, in the private subnets, launched by its
// VpcEcsTaskOperator. Its task definition, roles, image and secrets are
// gp-terraform-dataplatform's (vpc_ecs_jobs.tf), which builds this cluster's
// ARN from the same name. Here: the cluster and the tasks' security group.
//
// The door into the election database is not here. That database shares its
// security group with gp-api's Aurora (rdsSecurityGroup in index.ts), whose
// ingress is an inline list, so Pulumi deletes any rule added from outside it
// on the next deploy. index.ts adds the jobs group to that list instead, when
// `electionDbIngress` says so.
//
// The prod ingress waits on the launcher function (gp-terraform-dataplatform):
// until Airflow cannot choose a task's security group, a dev identity could
// launch with the prod jobs group, so the prod database admits nothing yet.
const electionDbIngress = { dev: true, prod: false }

export const dataPlatformJobsSettings = (environment: 'dev' | 'prod') => ({
  clusterName: `data-platform-jobs-${environment}`,
  securityGroupName: `data-platform-jobs-${environment}`,
  // The election cluster's own group, so the two cannot drift apart.
  electionDbSecurityGroupId: electionDbPhysical[environment].securityGroup,
  electionDbIngress: electionDbIngress[environment],
})

// Created ahead of the RDS security group, whose inline ingress names it.
export const createDataPlatformJobsSecurityGroup = (
  environment: 'dev' | 'prod',
  vpcId: string,
) => {
  const s = dataPlatformJobsSettings(environment)
  // No ingress: nothing calls the tasks. Egress is open because a step reads
  // Databricks over HTTPS through the NAT gateways, as gp-api's tasks do.
  return new aws.ec2.SecurityGroup('dataPlatformJobsSecurityGroup', {
    name: s.securityGroupName,
    description: `gp-data-platform in-VPC Airflow job tasks (${environment})`,
    vpcId,
    egress: [
      {
        protocol: '-1',
        fromPort: 0,
        toPort: 0,
        cidrBlocks: ['0.0.0.0/0'],
      },
    ],
    tags: {
      Project: 'data-platform-jobs',
      Environment: environment,
      Name: s.securityGroupName,
    },
  })
}

// The rdsSecurityGroup ingress entry for the jobs, or none. Its own function so
// the test can pin it, since an entry added anywhere but that list is deleted.
export const dataPlatformJobsElectionDbIngress = (
  environment: 'preview' | 'dev' | 'prod',
  jobsSecurityGroupId: pulumi.Input<string> | undefined,
) =>
  environment !== 'preview' &&
  dataPlatformJobsSettings(environment).electionDbIngress &&
  jobsSecurityGroupId
    ? [
        {
          protocol: 'tcp',
          fromPort: POSTGRES_PORT,
          toPort: POSTGRES_PORT,
          description: 'gp-data-platform in-VPC Airflow jobs',
          securityGroups: [jobsSecurityGroupId],
        },
      ]
    : []

export const createDataPlatformJobsCluster = (environment: 'dev' | 'prod') => {
  const s = dataPlatformJobsSettings(environment)
  return new aws.ecs.Cluster('dataPlatformJobsCluster', {
    name: s.clusterName,
    settings: [{ name: 'containerInsights', value: 'enabled' }],
    tags: { Project: 'data-platform-jobs', Environment: environment },
  })
}
