import * as pulumi from '@pulumi/pulumi'
import * as aws from '@pulumi/aws'
import { sortBy } from 'es-toolkit'

export interface ServiceConfig {
  environment: 'preview' | 'dev' | 'prod'
  stage: string

  imageUri: string

  vpcId: string
  securityGroupIds: string[]
  // Public subnets host the internet-facing ALB. Fargate tasks run in the
  // private subnets and reach the internet via NAT, so they no longer need
  // public IPs.
  publicSubnetIds: string[]
  privateSubnetIds: string[]

  hostedZoneId: string
  domain: string
  certificateArn: string
  // Set on preview stacks once the shared preview ALB exists: the preview
  // then routes through a host-header rule on it instead of its own ALB.
  sharedPreviewListenerArn?: string

  secrets: pulumi.Input<Record<string, pulumi.Input<string>>>
  environmentVariables: pulumi.Input<Record<string, pulumi.Input<string>>>

  permissions: pulumi.Input<
    {
      Effect: 'Allow' | 'Deny'
      Action: string[]
      Resource: pulumi.Input<pulumi.Input<string>[]>
      Condition?: Record<string, Record<string, string>>
    }[]
  >
  dependsOn: pulumi.ResourceOptions['dependsOn']
  modelAgreements: pulumi.Resource[]
}

// Owned by thegoodparty/ops (step 6a of its docs/deploy-role-trust.md). The
// role preview deploys run under may create or edit a role only when it
// carries this boundary, so a preview role is capped by it whatever its own
// policies say. Dev and prod roles carry none.
const PREVIEW_ROLE_PERMISSIONS_BOUNDARY =
  'arn:aws:iam::333022194791:policy/GpApiPreviewRoleBoundary'

// The ECS agent reads every container secret through the execution role, so
// the role is granted exactly the secrets the task definition names. Derived
// from the `valueFrom` entries themselves so the two cannot drift. The
// `-??????` stands in for the random suffix Secrets Manager appends, which
// keeps the grant valid if a secret is ever recreated under the same name.
const SECRETS_MANAGER_VALUE_FROM =
  /^(arn:aws:secretsmanager:[^:]+:\d{12}:secret:[^:]+-)[A-Za-z0-9]{6}(:|$)/

export const executionRoleSecretArns = (valueFroms: string[]): string[] => {
  const arns = valueFroms.map((valueFrom) => {
    const match = SECRETS_MANAGER_VALUE_FROM.exec(valueFrom)
    if (!match) {
      throw new Error(
        `Container secret ${valueFrom} is not a full Secrets Manager ARN, ` +
          'so the execution role cannot be scoped to it.',
      )
    }
    return `${match[1]}??????`
  })
  return [...new Set(arns)].sort()
}

type ServiceOutput = {
  ecsService: aws.ecs.Service
  url: pulumi.Output<string>
  logGroupName: pulumi.Output<string>
  logGroupArn: pulumi.Output<string>
}

export function createService({
  environment,
  stage,
  imageUri,
  vpcId,
  securityGroupIds,
  publicSubnetIds,
  privateSubnetIds,
  hostedZoneId,
  domain,
  certificateArn,
  sharedPreviewListenerArn,
  secrets,
  environmentVariables,
  permissions,
  dependsOn,
  modelAgreements,
}: ServiceConfig): ServiceOutput {
  const isProd = environment === 'prod'
  const serviceName = `gp-api-${stage}`

  const select = <T>(values: Record<'preview' | 'dev' | 'prod', T>): T =>
    values[environment]

  const clusterName = `gp-${stage}-fargateCluster`
  const cluster = new aws.ecs.Cluster(
    'ecsCluster',
    {
      name: clusterName,
      settings: [{ name: 'containerInsights', value: 'enabled' }],
    },
    { dependsOn },
  )

  const targetGroupArgs: aws.lb.TargetGroupArgs = {
    namePrefix: 'HTTP',
    port: 80,
    protocol: 'HTTP',
    targetType: 'ip',
    vpcId,
    // A preview has no traffic worth draining, and the drain sat on the
    // critical path of every preview deploy.
    deregistrationDelay: select({ preview: 0, dev: 15, prod: 120 }),
    // Round robin kept handing a task its full share while the hourly
    // outreachInboundSweep cron parsed Peerly CSVs on its one thread, and on
    // 2026-10-21 that task saturated while the others idled. Routing to the
    // task with the fewest requests in flight sends traffic around a busy one.
    loadBalancingAlgorithmType: 'least_outstanding_requests',
    healthCheck: {
      // Still readiness, for one more release. `/v1/health/live` is new in this
      // release, and Pulumi updates this target group in place before the new
      // tasks are healthy, so pointing the probe at the new path here would
      // probe the old tasks, which answer 404, and could empty the pool
      // mid-deploy — the shape of the 2026-11-12 post-mortem. A follow-up
      // release flips this line to `/v1/health/live` once every task serves it,
      // which is what keeps a database restart from taking the whole service
      // out of rotation (ENG-11891).
      path: '/v1/health',
      // `interval * healthyThreshold` is on the critical path of every deploy:
      // the new task is not "healthy" until that many probes pass. At 60s that
      // alone was two of the five minutes Pulumi waits for the service to
      // stabilize, and preview deploys failed the wait by seconds. Dev trades
      // probe volume for a 30s handover and preview for a 10s one; prod keeps
      // 60s. The ALB requires the timeout to be shorter than the interval.
      interval: select({ preview: 5, dev: 15, prod: 60 }),
      timeout: select({ preview: 4, dev: 5, prod: 5 }),
      healthyThreshold: 2,
      unhealthyThreshold: 3,
      matcher: '200',
    },
  }

  let targetGroup: aws.lb.TargetGroup
  let listenerRule: aws.lb.ListenerRule | undefined
  if (sharedPreviewListenerArn) {
    // A fresh logical name: a stack moving off its own ALB gets a new target
    // group here, since one target group cannot sit behind two load balancers
    // while the old listeners are still being torn down.
    targetGroup = new aws.lb.TargetGroup('previewTargetGroup', targetGroupArgs)
    listenerRule = new aws.lb.ListenerRule('previewListenerRule', {
      listenerArn: sharedPreviewListenerArn,
      // PR numbers are unique, so they double as unique rule priorities.
      priority: Number(stage.replace('pr-', '')),
      conditions: [{ hostHeader: { values: [domain] } }],
      actions: [{ type: 'forward', targetGroupArn: targetGroup.arn }],
    })
  } else {
    const albSecurityGroup = new aws.ec2.SecurityGroup('albSecurityGroup', {
      name: select({
        preview: `gp-api-preview-${stage}-sg`,
        dev: 'gp-api-developLoadBalancerSecurityGroup-5ba8676',
        prod: 'gp-api-masterLoadBalancerSecurityGroup-c8b2676',
      }),
      // This is false now, but these names are immutable :sob:
      description: 'Managed by SST',
      vpcId,
      ingress: [
        {
          protocol: 'tcp',
          fromPort: 80,
          toPort: 80,
          cidrBlocks: ['0.0.0.0/0'],
          description: 'HTTP',
        },
        {
          protocol: 'tcp',
          fromPort: 443,
          toPort: 443,
          cidrBlocks: ['0.0.0.0/0'],
          description: 'HTTPS',
        },
      ],
      egress: [
        {
          protocol: '-1',
          fromPort: 0,
          toPort: 0,
          cidrBlocks: ['0.0.0.0/0'],
        },
      ],
    })

    const loadBalancer = new aws.lb.LoadBalancer('loadBalancer', {
      name: select({
        preview: `gpapi-${stage}`,
        dev: 'develop-gpapidevelopLoad',
        prod: 'master-gpapimasterLoadBa',
      }),
      internal: false,
      loadBalancerType: 'application',
      securityGroups: [albSecurityGroup.id],
      subnets: publicSubnetIds,
      enableCrossZoneLoadBalancing: true,
      // 5 minutes — large CSV exports (e.g. constituent contacts proxied from
      // people-api) can stream for several minutes on slow consumer
      // connections. The ALB severs any TCP connection idle longer than this,
      // so we budget room for occasional backpressure stalls without dropping
      // the download. Bytes ordinarily flow continuously.
      idleTimeout: 300,
    })

    targetGroup = new aws.lb.TargetGroup('targetGroup', targetGroupArgs)

    new aws.lb.Listener('httpListener', {
      loadBalancerArn: loadBalancer.arn,
      port: 80,
      protocol: 'HTTP',
      defaultActions: [{ type: 'forward', targetGroupArn: targetGroup.arn }],
    })

    new aws.lb.Listener('httpsListener', {
      loadBalancerArn: loadBalancer.arn,
      port: 443,
      protocol: 'HTTPS',
      certificateArn,
      sslPolicy: 'ELBSecurityPolicy-TLS13-1-2-2021-06',
      defaultActions: [{ type: 'forward', targetGroupArn: targetGroup.arn }],
    })
    // Preview stacks are ephemeral and their per-PR DNS records routinely drift
    // out of Pulumi state (e.g. a stack whose state was cleared while the record
    // lingered in Route53), which makes a redeploy fail with "record already
    // exists". Adopt/overwrite the existing record for preview so a drifted
    // record self-heals; keep the fail-if-exists default for dev/prod.
    const allowOverwrite = environment === 'preview'

    new aws.route53.Record('dnsARecord', {
      zoneId: hostedZoneId,
      name: domain,
      type: 'A',
      allowOverwrite,
      aliases: [
        {
          name: loadBalancer.dnsName,
          zoneId: loadBalancer.zoneId,
          evaluateTargetHealth: true,
        },
      ],
    })
    new aws.route53.Record('dnsAAAARecord', {
      zoneId: hostedZoneId,
      name: domain,
      type: 'AAAA',
      allowOverwrite,
      aliases: [
        {
          name: loadBalancer.dnsName,
          zoneId: loadBalancer.zoneId,
          evaluateTargetHealth: true,
        },
      ],
    })
  }

  const logGroup = new aws.cloudwatch.LogGroup('logGroup', {
    name: `/sst/cluster/gp-${stage}-fargateCluster/gp-api-${stage}/gp-api-${stage}`,
    retentionInDays: isProd ? 60 : 30,
  })

  const permissionsBoundary =
    environment === 'preview' ? PREVIEW_ROLE_PERMISSIONS_BOUNDARY : undefined

  const executionRole = new aws.iam.Role('executionRole', {
    name: `gp-${stage}-gpapi${stage}ExecutionRole-uswest2`,
    permissionsBoundary,
    assumeRolePolicy: JSON.stringify({
      Version: '2012-10-17',
      Statement: [
        {
          Action: 'sts:AssumeRole',
          Effect: 'Allow',
          Principal: {
            Service: 'ecs-tasks.amazonaws.com',
          },
        },
      ],
    }),
    managedPolicyArns: [
      'arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy',
    ],
    inlinePolicies: [
      {
        name: 'inline',
        policy: pulumi.jsonStringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Action: ['secretsmanager:GetSecretValue'],
              Resource: pulumi
                .output(secrets)
                .apply((sec) => executionRoleSecretArns(Object.values(sec))),
            },
          ],
        }),
      },
    ],
  })

  const taskRole = new aws.iam.Role('taskRole', {
    name: `gp-${stage}-gpapi${stage}TaskRole-uswest2`,
    permissionsBoundary,
    assumeRolePolicy: JSON.stringify({
      Version: '2012-10-17',
      Statement: [
        {
          Action: 'sts:AssumeRole',
          Effect: 'Allow',
          Principal: {
            Service: 'ecs-tasks.amazonaws.com',
          },
        },
      ],
    }),
    inlinePolicies: [
      {
        name: 'inline',
        policy: pulumi.jsonStringify({
          Version: '2012-10-17',
          Statement: permissions,
        }),
      },
    ],
  })

  // Preview gets 2 vCPU because its single fixed task takes the PR suite's
  // 24 Playwright workers; at 1 vCPU the same tests took about twice dev's
  // per-test time. Dev and prod stay at 1 vCPU per task, and dev spreads the
  // load across 2-6 tasks.
  const cpu = select({ preview: '2048', dev: '1024', prod: '1024' })
  // agentRun gives every task as many slots as its whole fleet cap (100,
  // src/jobs/jobs.registry.ts), so any one task can be handed 100 model
  // loops, each holding its conversation and a reply of up to 64k output
  // tokens. The loops wait on the provider, so the vCPU above still carries
  // them; the heap is what 100 of them need, and an OOM kills that task's
  // live traffic and every other job it holds with it. Every environment
  // takes 4096 for that, dev included: its judge sweeps queue 42 runs at
  // once, and dev is where a memory-heavy job has OOM'd a task before.
  const memory = '4096'

  const taskDefinition = new aws.ecs.TaskDefinition('taskDefinition', {
    family: `gp-${stage}-fargateCluster-gp-api-${stage}`,
    networkMode: 'awsvpc',
    requiresCompatibilities: ['FARGATE'],
    cpu,
    memory,
    executionRoleArn: executionRole.arn,
    taskRoleArn: taskRole.arn,
    runtimePlatform: {
      cpuArchitecture: 'X86_64',
      operatingSystemFamily: 'LINUX',
    },
    containerDefinitions: pulumi.jsonStringify(
      pulumi.all([environmentVariables, secrets]).apply(([env, sec]) => [
        {
          name: serviceName,
          image: imageUri,
          cpu: parseInt(cpu),
          memory: parseInt(memory),
          essential: true,
          secrets: sortBy(Object.entries(sec), [([name]) => name]).map(
            ([name, valueFrom]) => ({
              name,
              valueFrom,
            }),
          ),
          portMappings: [
            {
              containerPort: 80,
              hostPort: 80,
              protocol: 'tcp',
            },
          ],
          environment: sortBy(Object.entries(env), [([name]) => name]).map(
            ([name, value]) => ({
              name,
              value,
            }),
          ),
          logConfiguration: {
            logDriver: 'awslogs',
            options: {
              'awslogs-group': logGroup.name,
              'awslogs-region': 'us-west-2',
              'awslogs-stream-prefix': '/service',
            },
          },
          pseudoTerminal: true,
          linuxParameters: {
            initProcessEnabled: true,
          },
        },
      ]),
    ),
  })

  // Dev's floor is two tasks because one task was a full outage whenever it
  // died (a statewide pack build OOM'd it twice on 2026-10-21, mid release
  // train E2E). Autoscaling cannot stand in for the second task: it adds one
  // only after the saturation it reacts to, and an OOM is not a CPU signal.
  const minTasks = select({ preview: 1, dev: 2, prod: 4 })

  const ecsService = new aws.ecs.Service(
    'ecsService',
    {
      name: serviceName,
      cluster: cluster.arn,
      taskDefinition: taskDefinition.arn,
      desiredCount: minTasks,
      capacityProviderStrategies: [{ capacityProvider: 'FARGATE', weight: 1 }],
      networkConfiguration: {
        subnets: privateSubnetIds,
        securityGroups: securityGroupIds,
        assignPublicIp: false,
      },
      loadBalancers: [
        {
          targetGroupArn: targetGroup.arn,
          containerName: serviceName,
          containerPort: 80,
        },
      ],
      // Must exceed the slowest boot, or the faster non-prod probe interval
      // starts failing tasks mid-startup. Preview containers are the slow case:
      // ensure-database, `prisma migrate deploy`, then ~45s of Nest boot.
      healthCheckGracePeriodSeconds: 300,
      deploymentCircuitBreaker: {
        enable: true,
        rollback: false,
      },
      // 100 on dev and prod: a 0 floor lets ECS drain the old task before the
      // new one is healthy, creating a brief no-healthy-target window that
      // flaps the health-probe alert. Preview has no such alert and nobody
      // reads it mid-deploy (the webapp E2E waits on this deploy), so it takes
      // the 0: the old task stops while the new one boots instead of after,
      // which took ~60s off every preview redeploy.
      deploymentMinimumHealthyPercent: select({
        preview: 0,
        dev: 100,
        prod: 100,
      }),
      deploymentMaximumPercent: 200,
      enableExecuteCommand: true,
      // Propagate the task-definition's Project tag onto the running tasks so
      // Fargate compute is attributed in Cost Explorer (tasks don't inherit
      // task-def tags otherwise).
      propagateTags: 'TASK_DEFINITION',
      enableEcsManagedTags: true,
      // Preview does not wait: gp-api.yml's "Verify the preview is serving
      // this commit" step polls the commit the preview reports instead. ECS
      // marked a deployment complete ~40s after the new task was already
      // serving, and on a new service Pulumi returned before the app was up
      // anyway.
      waitForSteadyState: environment !== 'preview',
    },
    // Headroom, not a gate: a real crash-on-boot is caught by the deployment
    // circuit breaker, so the only thing a tight wait buys is a red deploy on a
    // service that stabilizes seconds later.
    {
      customTimeouts: { create: '10m', update: '10m' },
      // ECS rejects a target group that no load balancer forwards to yet.
      dependsOn: listenerRule
        ? [listenerRule, ...modelAgreements]
        : modelAgreements,
      // Autoscaling owns the dev and prod task count. Without this, a deploy
      // can reset it to the minimum mid-traffic.
      ignoreChanges: environment === 'preview' ? [] : ['desiredCount'],
    },
  )

  if (environment !== 'preview') {
    // Register and Put are upserts, so on prod these adopt the SST-era target
    // and policies by name instead of creating duplicates. The register is
    // only an upsert while it carries no tags: AWS treats a tagged
    // RegisterScalableTarget as create-only and rejects it when the target
    // already exists, and the stack's aws:defaultTags (infra-cli.ts) would tag
    // it. A provider without defaultTags keeps the adoption working. Dev takes
    // it too: the SST-era stacks registered a target on dev as well, and if
    // one is left, an untagged register adopts it instead of failing.
    const untaggedProvider = new aws.Provider('scalableTargetProvider', {
      region: aws.config.region,
    })
    const scalableTarget = new aws.appautoscaling.Target(
      'scalableTarget',
      {
        serviceNamespace: 'ecs',
        scalableDimension: 'ecs:service:DesiredCount',
        resourceId: pulumi.interpolate`service/${cluster.name}/${ecsService.name}`,
        minCapacity: minTasks,
        // Dev's cap is cost: a stuck worker keeps wait pressure high, and
        // wait-pressure tracking would climb all the way to it.
        maxCapacity: isProd ? 24 : 6,
      },
      { provider: untaggedProvider },
    )

    // The SST-era policies scaled in with a 0s cooldown: on 2026-10-19 they
    // removed a task every minute, 16 down to 2, and the 2 left saturated
    // under election traffic. Average CPU then hid it, because each saturated
    // task failed health checks and its booting replacement read near 0%.
    const scalingPolicy = (
      name: string,
      policyName: string,
      metricType: string,
    ) =>
      new aws.appautoscaling.Policy(name, {
        name: policyName,
        policyType: 'TargetTrackingScaling',
        serviceNamespace: scalableTarget.serviceNamespace,
        scalableDimension: scalableTarget.scalableDimension,
        resourceId: scalableTarget.resourceId,
        targetTrackingScalingPolicyConfiguration: {
          targetValue: 50,
          predefinedMetricSpecification: { predefinedMetricType: metricType },
          scaleInCooldown: 600,
          scaleOutCooldown: 0,
        },
      })

    scalingPolicy(
      'cpuScalingPolicy',
      isProd
        ? 'gp-master-gpapimasterAutoScalingCpuPolicy-xtcnedeu'
        : 'gp-api-dev-cpu-scaling',
      'ECSServiceAverageCPUUtilization',
    )
    scalingPolicy(
      'memoryScalingPolicy',
      isProd
        ? 'gp-master-gpapimasterAutoScalingMemoryPolicy-tttferft'
        : 'gp-api-dev-memory-scaling',
      'ECSServiceAverageMemoryUtilization',
    )

    // Imports and other background jobs wait on Databricks and S3, not CPU,
    // so CPU tracking does not see them back up. JobWaitPressure is how long
    // the oldest startable job has waited over the wait its job allows
    // (src/jobs/AGENTS.md), so one target fits a 50ms job and a 2-hour one,
    // which a job count cannot. 0.5 scales out before a job has used half
    // its allowed wait. Target tracking, not step scaling, because AWS
    // scales in only when every target-tracking policy agrees: this one
    // vetoes CPU and memory removing tasks while jobs still wait, which a
    // step policy cannot. Every task publishes the same value, hence
    // Maximum.
    new aws.appautoscaling.Policy('jobWaitTrackingPolicy', {
      name: `gp-api-${environment}-job-wait-tracking`,
      policyType: 'TargetTrackingScaling',
      serviceNamespace: scalableTarget.serviceNamespace,
      scalableDimension: scalableTarget.scalableDimension,
      resourceId: scalableTarget.resourceId,
      targetTrackingScalingPolicyConfiguration: {
        targetValue: 0.5,
        customizedMetricSpecification: {
          namespace: 'GpApi/Jobs',
          metricName: 'JobWaitPressure',
          dimensions: [{ name: 'Environment', value: environment }],
          statistic: 'Maximum',
        },
        scaleOutCooldown: 60,
        scaleInCooldown: 600,
        disableScaleIn: false,
      },
    })
  }

  return {
    url: pulumi.interpolate`https://${domain}`,
    ecsService,
    logGroupName: logGroup.name,
    logGroupArn: logGroup.arn,
  }
}
