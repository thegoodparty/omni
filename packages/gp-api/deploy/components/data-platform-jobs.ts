import * as aws from '@pulumi/aws'
import { electionDbPhysical } from './election-db'

const POSTGRES_PORT = 5432

// gp-data-platform's Airflow runs outside this VPC. A step that has to reach
// the election database (the nightly election sync) runs as a Fargate task on
// this cluster instead, in the private subnets, launched by its
// VpcEcsTaskOperator. Its task definition, roles, image and secrets are
// gp-terraform-dataplatform's (vpc_ecs_jobs.tf), which builds this cluster's
// ARN from the same name. Here: the cluster, the tasks' security group, and
// the one door into the election database.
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

export const createDataPlatformJobs = (
  environment: 'dev' | 'prod',
  vpcId: string,
) => {
  const s = dataPlatformJobsSettings(environment)
  const tags = { Project: 'data-platform-jobs', Environment: environment }

  const cluster = new aws.ecs.Cluster('dataPlatformJobsCluster', {
    name: s.clusterName,
    settings: [{ name: 'containerInsights', value: 'enabled' }],
    tags,
  })

  // No ingress: nothing calls the tasks. Egress is open because a step reads
  // Databricks over HTTPS through the NAT gateways, as gp-api's tasks do.
  const securityGroup = new aws.ec2.SecurityGroup(
    'dataPlatformJobsSecurityGroup',
    {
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
      tags: { ...tags, Name: s.securityGroupName },
    },
  )

  // Standalone, because election-db.ts refers to its group by ID and manages
  // no rules on it.
  if (s.electionDbIngress) {
    new aws.vpc.SecurityGroupIngressRule('electionDbFromDataPlatformJobs', {
      securityGroupId: s.electionDbSecurityGroupId,
      description: 'gp-data-platform in-VPC Airflow jobs',
      ipProtocol: 'tcp',
      fromPort: POSTGRES_PORT,
      toPort: POSTGRES_PORT,
      referencedSecurityGroupId: securityGroup.id,
      tags,
    })
  }

  return { cluster, securityGroup }
}
