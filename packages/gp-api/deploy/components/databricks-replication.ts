import * as aws from '@pulumi/aws'
import * as pulumi from '@pulumi/pulumi'
import { DATABRICKS_SERVERLESS_OUTBOUND_CIDRS } from './databricks-federation'

const POSTGRES_PORT = 5432

// Points the NLB target group at the IP the writer endpoint resolves to. It
// registers the new address before it removes the old one, so the group is
// never empty during a switch. Pulumi never registers targets itself, so a
// `pulumi up` cannot put back an address Aurora has since moved off.
export const replicationIpSyncSource = `import { resolve4 } from 'node:dns/promises'
import {
  DeregisterTargetsCommand,
  DescribeTargetHealthCommand,
  ElasticLoadBalancingV2Client,
  RegisterTargetsCommand,
} from '@aws-sdk/client-elastic-load-balancing-v2'

const client = new ElasticLoadBalancingV2Client({})

export const handler = async (event) => {
  const TargetGroupArn = process.env.TARGET_GROUP_ARN
  const Port = Number(process.env.TARGET_PORT)
  const wanted = [...new Set(await resolve4(process.env.DOMAIN_NAME))].sort()
  if (wanted.length === 0) throw new Error('writer endpoint resolved to no addresses')
  const { TargetHealthDescriptions = [] } = await client.send(
    new DescribeTargetHealthCommand({ TargetGroupArn }),
  )
  const registered = TargetHealthDescriptions.map((d) => d.Target.Id).sort()
  const added = wanted.filter((ip) => !registered.includes(ip))
  const removed = registered.filter((ip) => !wanted.includes(ip))
  if (added.length > 0) {
    await client.send(
      new RegisterTargetsCommand({
        TargetGroupArn,
        Targets: added.map((Id) => ({ Id, Port })),
      }),
    )
  }
  if (removed.length > 0) {
    await client.send(
      new DeregisterTargetsCommand({
        TargetGroupArn,
        Targets: removed.map((Id) => ({ Id, Port })),
      }),
    )
  }
  const result = { trigger: event?.source ?? event?.trigger ?? 'manual', wanted, registered, added, removed }
  console.log(JSON.stringify(result))
  return result
}
`

interface DatabricksReplicationConfig {
  name: string
  vpcId: string
  publicSubnetIds: string[]
  // Created ahead of the RDS security group, whose inline ingress names it.
  nlbSecurityGroup: aws.ec2.SecurityGroup
  rdsSecurityGroupId: pulumi.Input<string>
  // The cluster's writer endpoint, which follows the writer across failovers.
  writerEndpoint: pulumi.Input<string>
}

// Lets the Lakeflow Connect CDC pipeline on Databricks serverless compute open
// a logical replication connection to Aurora. RDS Proxy cannot carry
// replication, so this is a separate internet-facing NLB, open only to
// Databricks' published us-west-2 ranges, that forwards to the writer's IP.
// The federation NLB cannot be reused: it targets RDS Proxy. Runbook:
// deploy/databricks/lakeflow/README.md (lands with the pipeline).
export const createDatabricksReplication = ({
  name,
  vpcId,
  publicSubnetIds,
  nlbSecurityGroup,
  rdsSecurityGroupId,
  writerEndpoint,
}: DatabricksReplicationConfig) => {
  for (const cidr of DATABRICKS_SERVERLESS_OUTBOUND_CIDRS) {
    new aws.vpc.SecurityGroupIngressRule(
      `databricksReplicationNlbFrom-${cidr.replace(/[./]/g, '-')}`,
      {
        securityGroupId: nlbSecurityGroup.id,
        description: 'Databricks serverless us-west-2',
        ipProtocol: 'tcp',
        fromPort: POSTGRES_PORT,
        toPort: POSTGRES_PORT,
        cidrIpv4: cidr,
      },
    )
  }

  new aws.vpc.SecurityGroupEgressRule('databricksReplicationNlbToRds', {
    securityGroupId: nlbSecurityGroup.id,
    description: 'replication NLB to the gp-api Aurora cluster',
    ipProtocol: 'tcp',
    fromPort: POSTGRES_PORT,
    toPort: POSTGRES_PORT,
    referencedSecurityGroupId: rdsSecurityGroupId,
  })

  const nlb = new aws.lb.LoadBalancer('databricksReplicationNlb', {
    name,
    internal: false,
    loadBalancerType: 'network',
    subnets: publicSubnetIds,
    securityGroups: [nlbSecurityGroup.id],
    // The writer sits in one zone and the NLB has a node in each.
    enableCrossZoneLoadBalancing: true,
  })

  // Targets are registered only by the IP-sync Lambda below.
  const targetGroup = new aws.lb.TargetGroup('databricksReplicationTargets', {
    name,
    port: POSTGRES_PORT,
    protocol: 'TCP',
    targetType: 'ip',
    vpcId,
    // Aurora then sees the NLB's address, which its security group allows,
    // rather than a Databricks one.
    preserveClientIp: 'false',
    deregistrationDelay: 30,
    healthCheck: { protocol: 'TCP', interval: 10, healthyThreshold: 2 },
  })

  new aws.lb.Listener('databricksReplicationListener', {
    loadBalancerArn: nlb.arn,
    port: POSTGRES_PORT,
    protocol: 'TCP',
    defaultActions: [{ type: 'forward', targetGroupArn: targetGroup.arn }],
  })

  const ipSyncName = `${name}-ip-sync`

  const ipSyncRole = new aws.iam.Role('databricksReplicationIpSyncRole', {
    name: ipSyncName,
    assumeRolePolicy: aws.iam.assumeRolePolicyForPrincipal({
      Service: 'lambda.amazonaws.com',
    }),
  })

  new aws.iam.RolePolicyAttachment('databricksReplicationIpSyncLogs', {
    role: ipSyncRole.name,
    policyArn: aws.iam.ManagedPolicy.AWSLambdaBasicExecutionRole,
  })

  const ipSyncPolicy = new aws.iam.RolePolicy(
    'databricksReplicationIpSyncTargets',
    {
      role: ipSyncRole.id,
      policy: pulumi.jsonStringify({
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Action: 'elasticloadbalancing:DescribeTargetHealth',
            Resource: '*',
          },
          {
            Effect: 'Allow',
            Action: [
              'elasticloadbalancing:RegisterTargets',
              'elasticloadbalancing:DeregisterTargets',
            ],
            Resource: targetGroup.arn,
          },
        ],
      }),
    },
  )

  const ipSyncLogGroup = new aws.cloudwatch.LogGroup(
    'databricksReplicationIpSyncLogGroup',
    {
      name: `/aws/lambda/${ipSyncName}`,
      retentionInDays: 14,
    },
  )

  const ipSync = new aws.lambda.Function(
    'databricksReplicationIpSync',
    {
      name: ipSyncName,
      description:
        'Points the replication NLB target group at the IP the Aurora writer endpoint resolves to',
      runtime: aws.lambda.Runtime.NodeJS22dX,
      handler: 'index.handler',
      role: ipSyncRole.arn,
      timeout: 30,
      memorySize: 128,
      code: new pulumi.asset.AssetArchive({
        'index.mjs': new pulumi.asset.StringAsset(replicationIpSyncSource),
      }),
      environment: {
        variables: {
          DOMAIN_NAME: writerEndpoint,
          TARGET_GROUP_ARN: targetGroup.arn,
          TARGET_PORT: String(POSTGRES_PORT),
        },
      },
    },
    { dependsOn: [ipSyncLogGroup] },
  )

  const schedule = new aws.cloudwatch.EventRule(
    'databricksReplicationIpSyncSchedule',
    {
      name: `${ipSyncName}-schedule`,
      description: `Runs ${ipSyncName} every 5 minutes`,
      scheduleExpression: 'rate(5 minutes)',
    },
  )

  new aws.cloudwatch.EventTarget('databricksReplicationIpSyncSchedule', {
    rule: schedule.name,
    arn: ipSync.arn,
  })

  new aws.lambda.Permission('databricksReplicationIpSyncSchedule', {
    action: 'lambda:InvokeFunction',
    function: ipSync.name,
    principal: 'events.amazonaws.com',
    sourceArn: schedule.arn,
  })

  // Registers the first target on the deploy itself, and again whenever the
  // endpoint or the target group changes, instead of waiting for the schedule.
  new aws.lambda.Invocation(
    'databricksReplicationIpSyncFirstRun',
    {
      functionName: ipSync.name,
      input: JSON.stringify({ trigger: 'pulumi' }),
      triggers: {
        domainName: writerEndpoint,
        targetGroupArn: targetGroup.arn,
      },
    },
    { dependsOn: [ipSyncPolicy] },
  )

  return { nlb }
}
