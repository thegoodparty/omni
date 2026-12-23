import * as aws from '@pulumi/aws'
import * as pulumi from '@pulumi/pulumi'
import { createAnnotationAttachmentsBucket } from './components/annotation-attachments-bucket'
import { createChatAttachmentsBucket } from './components/chat-attachments-bucket'
import { createContactUploadsBucket } from './components/contact-uploads-bucket'
import { createCampaignPlanSharesBucket } from './components/campaign-plan-shares-bucket'
import { createDatabricksFederation } from './components/databricks-federation'
import { createDatabricksReplication } from './components/databricks-replication'
import { createAssetsBucket } from './components/assets-bucket'
import { createAssetsRouter } from './components/assets-router'
import { createGrafanaResources } from './components/grafana'
import { createLokiExportBucket } from './components/loki-export-bucket'
import { createMeetingPipelineBucket } from './components/meeting-pipeline-bucket'
import {
  createPreviewSharedAlb,
  PREVIEW_SHARED_ALB_NAME,
} from './components/preview-shared-alb'
import { createPanelRepliesIngest } from './components/panel-replies-ingest'
import { createPreviewSharedCluster } from './components/preview-shared-cluster'
import {
  createEmailInbound,
  emailInboundBucketName,
  emailInboundTopicArn,
} from './components/email-inbound'
import { emailEventsBucketName } from './components/email-events'
import { createEmailOutreach } from './components/email-outreach'
import { createElectionDb } from './components/election-db'
import {
  createDataPlatformJobsCluster,
  createDataPlatformJobsSecurityGroup,
  dataPlatformJobsElectionDbIngress,
} from './components/data-platform-jobs'
import { createRobocallAudioBucket } from './components/robocall-audio-bucket'
import { createService } from './components/service'
import {
  createWebAnswerGateway,
  webAnswerGatewayUrl,
} from './components/web-answer-gateway'
import { createSitemapsBucket } from './components/sitemaps-bucket'
import { createVpc } from './components/vpc'
import { GP_API_SECRET_KEYS } from './gp-api-secret-keys'
import type { BedrockModelId } from '../src/llm/modelCatalog'
import { createBedrockModelAgreements } from './components/bedrock-model-agreements'

export = async () => {
  const config = new pulumi.Config()

  // Pulumi config returns string — narrowing to known environment literals, validated by select() usage
  const environment = config.require('environment') as
    | 'preview'
    | 'dev'
    | 'prod'

  const vpcId = 'vpc-0763fa52c32ebcf6a'
  const hostedZoneId = 'Z10392302OXMPNQLPO07K'

  const vpcSubnetIds = {
    public: ['subnet-07984b965dabfdedc', 'subnet-01c540e6428cdd8db'],
    private: ['subnet-053357b931f0524d4', 'subnet-0bb591861f72dcb7f'],
  }
  const vpcSecurityGroupIds = ['sg-01de8d67b0f0ec787']

  const previewCertificateArn =
    'arn:aws:acm:us-west-2:333022194791:certificate/b009d1a6-68ff-4d24-84f7-93683ca3f786'

  const imageUri = config.require('imageUri')

  // Prod-only value: the Peerly probe runs only where Peerly is live.
  const driftProbePeerlyIdentityId =
    environment === 'prod'
      ? config.get('driftProbePeerlyIdentityId')
      : undefined

  const prNumber =
    environment === 'preview' ? config.require('prNumber') : undefined

  const stage = {
    preview: `pr-${prNumber}`,
    dev: 'develop',
    prod: 'master',
  }[environment]

  const select = <T>(values: Record<'preview' | 'dev' | 'prod', T>): T =>
    values[environment]

  // Production deploy manages the VPC. The actual VPC details are hard-coded above as individual variables.
  if (environment === 'prod') {
    createVpc()
    // One global bucket serving prod sitemaps, so only the prod stack
    // creates it (same single-owner pattern as the preview shared cluster
    // on the dev stack).
    createSitemapsBucket()
    // Grafana's log archiver writes here. One bucket for the prod cell, so
    // only the prod stack creates it; dev and preview share nothing with it.
    createLokiExportBucket()
  }

  const secretName = select({
    preview: 'GP_API_DEV',
    dev: 'GP_API_DEV',
    prod: 'GP_API_PROD',
  })

  const secretInfo = await aws.secretsmanager.getSecret({
    name: secretName,
  })

  // The task role and task definition below name these queues by string
  // rather than through the resources' outputs. An SQS create waits ~25s for
  // its attributes to settle, and the DLQ-then-queue chain put ~50s in front
  // of the ECS service on every new preview. Nothing in the task needs the
  // queues until it has booted, by which time they exist.
  const dlqName = `${stage}-DLQ.fifo`
  const queueName = `${stage}-Queue.fifo`

  const dlq = new aws.sqs.Queue('main-dlq', {
    name: dlqName,
    fifoQueue: true,
    messageRetentionSeconds: 7 * 24 * 60 * 60, // 7 days
  })

  const mainQueue = new aws.sqs.Queue('main-queue', {
    name: queueName,
    fifoQueue: true,
    visibilityTimeoutSeconds: 300, // 5 minutes
    messageRetentionSeconds: 7 * 24 * 60 * 60, // 7 days
    delaySeconds: 0,
    receiveWaitTimeSeconds: 0,
    deduplicationScope: 'messageGroup',
    fifoThroughputLimit: 'perMessageGroupId',
    // EventBridge cannot set a MessageDeduplicationId, and a FIFO queue
    // without one rejects the send. gp-api producers all set their own id,
    // which takes precedence over the content hash.
    contentBasedDeduplication: true,
    redrivePolicy: pulumi.jsonStringify({
      deadLetterTargetArn: dlq.arn,
      maxReceiveCount: 3,
    }),
  })

  const tevynPollCsvsBucket = new aws.s3.Bucket('tevyn-poll-csvs-bucket', {
    bucket: `tevyn-poll-csvs-${stage}`,
    forceDestroy: environment === 'preview',
  })

  new aws.s3.BucketPublicAccessBlock('tevyn-poll-csvs-pab', {
    bucket: tevynPollCsvsBucket.id,
    blockPublicAcls: true,
    blockPublicPolicy: true,
    ignorePublicAcls: true,
    restrictPublicBuckets: true,
  })

  if (environment !== 'preview') {
    createPanelRepliesIngest({
      bucket: tevynPollCsvsBucket,
      queue: mainQueue,
    })
  }

  const zipToAreaCodeBucket = new aws.s3.Bucket('zip-to-area-code-bucket', {
    bucket: `zip-to-area-code-mappings-${stage}`,
    forceDestroy: environment === 'preview',
  })
  new aws.s3.BucketPublicAccessBlock('zip-to-area-code-mappings-pab', {
    bucket: zipToAreaCodeBucket.id,
    blockPublicAcls: true,
    blockPublicPolicy: true,
    ignorePublicAcls: true,
    restrictPublicBuckets: true,
  })

  // Private bucket for top-level note attachments (camera shots / uploads).
  // Browser PUTs via presigned URL; gp-api task role reads back for OCR.
  // Preview environments share the dev bucket — no per-PR bucket.
  const annotationAttachmentsBucketName =
    environment === 'preview'
      ? 'annotation-attachments-dev'
      : createAnnotationAttachmentsBucket({ environment }).bucket.bucket

  // Private bucket for chief-of-staff chat attachments (PDFs, images, Word
  // docs, URL snapshots). Browser POSTs via presigned POST; gp-api reads back
  // for text extraction. Preview environments share the dev bucket.
  const chatAttachmentsBucketName =
    environment === 'preview'
      ? 'goodparty-chat-attachments-dev'
      : createChatAttachmentsBucket({ environment }).bucket.bucket

  // Private bucket for Import contacts' original CSVs. The browser PUTs them
  // via presigned URL; gp-api reads them back. Each environment's stack owns
  // its own. Preview environments share the dev bucket.
  const contactUploadsBucketName =
    environment === 'preview'
      ? 'gp-api-contact-uploads-dev'
      : createContactUploadsBucket({ environment }).bucket.bucket

  // Private bucket for shared campaign-plan PDFs. Preview shares the dev
  // bucket — no per-PR buckets.
  const campaignPlanSharesBucketName =
    environment === 'preview'
      ? 'campaign-plan-shares-dev'
      : createCampaignPlanSharesBucket({ environment }).bucket.bucket

  // Private bucket for recorded/uploaded robocall audio. Browser uploads via
  // presigned POST; gp-api task role reads back for delivery. Preview shares
  // the dev bucket — no per-PR bucket.
  const robocallAudioBucketName =
    environment === 'preview'
      ? 'robocall-audio-dev'
      : createRobocallAudioBucket({ environment }).bucket.bucket

  // Private bucket for user-supplied inputs to agent runs (first use: agenda
  // packets uploaded from /briefings). Browser PUTs via presigned URL;
  // gp-api's readAgenda tool reads it back. Created and owned by gp-ai
  // Terraform (modules/agent-run-inputs); gp-api references by name only.
  // Preview environments share the dev bucket.
  const agentRunInputsBucketName = `gp-agent-run-inputs-${
    environment === 'preview' ? 'dev' : environment
  }`

  // Historical agent artifacts. The retired runner wrote them and gp-api
  // reads them for staff history; the Universal Judge also uses the bucket
  // under its own reserved prefix. gp-api references it by name only, and
  // preview shares the dev bucket.
  const agentArtifactsBucketName = `gp-agent-artifacts-${
    environment === 'preview' ? 'dev' : environment
  }`

  // Shared bucket between the external meeting_pipeline (writes briefings)
  // and gp-api TextToSpeechService (caches Polly audio under speech/synth/,
  // then hands the browser presigned GETs). Dev bucket exists out-of-band
  // and is not Pulumi-owned, so preview/dev just reference its name. The
  // prod bucket is created here.
  const meetingPipelineBucketName =
    environment === 'preview' || environment === 'dev'
      ? 'meeting-pipeline-dev'
      : createMeetingPipelineBucket({ environment }).bucket.bucket

  // Assets bucket - used for storing uploaded files, images, etc.
  if (environment !== 'preview') {
    const assetsBucket = createAssetsBucket({ environment })

    createAssetsRouter({
      environment,
      bucket: assetsBucket.bucket,
      bucketRegionalDomainName: assetsBucket.bucketRegionalDomainName,
      hostedZoneId,
    })
  }

  const skipPerPrRds = environment === 'preview'

  // Databricks Lakehouse Federation's path into Aurora, see
  // components/databricks-federation.ts. Previews get none.
  const databricksFederationName = select({
    preview: undefined,
    dev: 'gp-api-db-dev-federation',
    prod: 'gp-api-db-prod-federation',
  })

  // Created ahead of the RDS security group, whose inline ingress names it.
  const databricksFederationProxySecurityGroup = databricksFederationName
    ? new aws.ec2.SecurityGroup('databricksFederationProxySecurityGroup', {
        name: `${databricksFederationName}-proxy`,
        description:
          'Databricks federation RDS Proxy in front of gp-api Aurora',
        vpcId,
      })
    : undefined

  // The Lakeflow Connect CDC pipeline's path into Aurora: its own NLB, because
  // RDS Proxy cannot carry replication. Dev and prod; previews use the shared
  // preview cluster. See components/databricks-replication.ts.
  const databricksReplicationName = select({
    preview: undefined,
    dev: 'gp-api-db-dev-replication',
    prod: 'gp-api-db-prod-replication',
  })

  // Created ahead of the RDS security group, whose inline ingress names it.
  const databricksReplicationNlbSecurityGroup = databricksReplicationName
    ? new aws.ec2.SecurityGroup('databricksReplicationNlbSecurityGroup', {
        name: `${databricksReplicationName}-nlb`,
        description:
          'Databricks replication NLB, open to Databricks serverless',
        vpcId,
      })
    : undefined

  // gp-data-platform's in-VPC jobs. Created ahead of the RDS security group,
  // whose inline ingress names it; see components/data-platform-jobs.ts.
  const dataPlatformJobsSecurityGroup =
    environment !== 'preview'
      ? createDataPlatformJobsSecurityGroup(environment, vpcId)
      : undefined

  // With the shared preview DB the per-PR cluster is skipped, so its security
  // group and subnet group would be orphaned — skip them too.
  const rdsSecurityGroup = skipPerPrRds
    ? undefined
    : new aws.ec2.SecurityGroup('rdsSecurityGroup', {
        name:
          environment === 'dev'
            ? 'api-rds-security-group'
            : `api-${stage}-rds-security-group`,
        description: 'Allow traffic to RDS',
        vpcId,
        ingress: [
          {
            protocol: 'tcp',
            fromPort: 5432,
            toPort: 5432,
            description: 'gp-api app tasks (shared app security group)',
            securityGroups: vpcSecurityGroupIds,
          },
          // Engineer DB access (psql, migrations, debugging) arrives through the
          // OpenVPN server, which NATs VPN clients behind its own private IP — so
          // Postgres sees that instance, not the client. Scoped to the VPN
          // server's security group, not the whole VPC CIDR the rule below once
          // used, so it restores human access without re-widening blast radius.
          {
            protocol: 'tcp',
            fromPort: 5432,
            toPort: 5432,
            description: 'openvpn server (engineer VPN access)',
            securityGroups: ['sg-0fa26a075716d3173'],
          },
          // The previous whole-VPC-CIDR rule (cidrBlocks: ['10.0.0.0/16']) was
          // removed: it let anything in the VPC reach Postgres. App tasks
          // already reach RDS via the app security group rule above, so the
          // broad CIDR grant only widened the blast radius.
          {
            protocol: 'tcp',
            fromPort: 5432,
            toPort: 5432,
            description: 'databricks via vpc peering',
            cidrBlocks: ['172.16.0.0/16'],
          },
          ...(databricksFederationProxySecurityGroup
            ? [
                {
                  protocol: 'tcp',
                  fromPort: 5432,
                  toPort: 5432,
                  description: 'databricks serverless via federation rds proxy',
                  securityGroups: [databricksFederationProxySecurityGroup.id],
                },
              ]
            : []),
          ...dataPlatformJobsElectionDbIngress(
            environment,
            dataPlatformJobsSecurityGroup?.id,
          ),
          ...(databricksReplicationNlbSecurityGroup
            ? [
                {
                  protocol: 'tcp',
                  fromPort: 5432,
                  toPort: 5432,
                  description: 'databricks serverless via replication nlb',
                  securityGroups: [databricksReplicationNlbSecurityGroup.id],
                },
              ]
            : []),
          ...select({
            preview: [],
            // TODOSWAIN: investigate whether these are truly needed in dev
            dev: [
              {
                protocol: 'tcp',
                fromPort: 5432,
                toPort: 5432,
                description: 'internal gp-bastion',
                securityGroups: ['sg-05a21af11aacbe60b'],
              },
            ],
            prod: [
              // Airbyte reaches prod Postgres through this bastion; it lost
              // access when the whole-VPC-CIDR rule was removed.
              {
                protocol: 'tcp',
                fromPort: 5432,
                toPort: 5432,
                description: 'internal gp-bastion',
                securityGroups: ['sg-05a21af11aacbe60b'],
              },
            ],
          }),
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

  const subnetGroup = skipPerPrRds
    ? undefined
    : new aws.rds.SubnetGroup('subnetGroup', {
        name:
          environment === 'dev'
            ? 'api-rds-subnet-group'
            : `api-${stage}-rds-subnet-group`,
        subnetIds: vpcSubnetIds.private,
        tags: {
          Name: `api-${stage}-rds-subnet-group`,
        },
      })

  // Logical replication for the Databricks Lakeflow Connect CDC pipeline.
  // Dev and prod; previews keep the engine default. The static
  // parameters need a writer reboot, and aurora.enhanced_logical_replication
  // stays off on purpose. See "Aurora parameters for Databricks CDC" in
  // deploy/AGENTS.md before changing any of them.
  // Parameter group names are account-wide, so each carries its environment:
  // `gp-api-db-dev-cdc` and `gp-api-db-prod-cdc`. Dev's group used to be
  // `gp-api-db-cdc`. A name change on one resource is a replacement, and RDS
  // refuses to delete a group a cluster still uses, so a one-apply rename
  // stops every release (ENG-11889). Dev's rename is two releases instead
  // (see "Renaming a parameter group a cluster consumes" in deploy/AGENTS.md):
  //
  // 1. This release adds `cdcDevParameterGroup` and points the dev cluster at
  //    it. `cdcParameterGroup` keeps dev's old group, so nothing is deleted.
  //    The dev writer is then `pending-reboot` until someone reboots it.
  // 2. After that reboot, a second release sets `cdcParameterGroupName.dev`
  //    to undefined, which deletes `gp-api-db-cdc`.
  const cdcParameterGroupName = select({
    preview: undefined,
    // Release 2 of the rename: set this to undefined.
    dev: 'gp-api-db-cdc',
    prod: 'gp-api-db-prod-cdc',
  })
  // Aurora invalidates a slot whose WAL passes this, and the pipeline then
  // needs a full refresh. Prod starts at 20 GiB and is
  // resized against its measured WAL rate to hold at least 3 days.
  const cdcMaxSlotWalKeepSizeMb = select({
    preview: undefined,
    dev: '10240',
    prod: '20480',
  })
  const cdcParameterGroupArgs = (
    name: string,
    maxSlotWalKeepSizeMb: string,
  ): aws.rds.ClusterParameterGroupArgs => ({
    name,
    family: 'aurora-postgresql16',
    description:
      'Logical replication for the Databricks Lakeflow Connect CDC pipeline',
    parameters: [
      {
        name: 'rds.logical_replication',
        value: '1',
        applyMethod: 'pending-reboot',
      },
      {
        name: 'aurora.enhanced_logical_replication',
        value: '0',
        applyMethod: 'pending-reboot',
      },
      {
        name: 'aurora.logical_replication_backup',
        value: '1',
        applyMethod: 'pending-reboot',
      },
      {
        name: 'aurora.logical_replication_globaldb',
        value: '1',
        applyMethod: 'pending-reboot',
      },
      {
        name: 'max_slot_wal_keep_size',
        value: maxSlotWalKeepSizeMb,
        applyMethod: 'immediate',
      },
    ],
  })
  // Prod's group, and dev's old one until release 2 of the rename.
  const cdcParameterGroup =
    cdcParameterGroupName && cdcMaxSlotWalKeepSizeMb
      ? new aws.rds.ClusterParameterGroup(
          'cdcParameterGroup',
          cdcParameterGroupArgs(cdcParameterGroupName, cdcMaxSlotWalKeepSizeMb),
        )
      : undefined
  // Dev's group. A separate logical resource, so creating it replaces nothing.
  const cdcDevParameterGroup =
    environment === 'dev' && cdcMaxSlotWalKeepSizeMb
      ? new aws.rds.ClusterParameterGroup(
          'cdcDevParameterGroup',
          cdcParameterGroupArgs('gp-api-db-dev-cdc', cdcMaxSlotWalKeepSizeMb),
        )
      : undefined

  // The master password is not managed here, so no preview reads it and no
  // state holds it. The cluster keeps the one it has, and tasks read
  // DB_PASSWORD from the secret.
  const rdsCluster = skipPerPrRds
    ? undefined
    : new aws.rds.Cluster(
        'rdsCluster',
        {
          clusterIdentifier: select({
            preview: `gp-api-${stage}`,
            dev: 'gp-api-db',
            prod: 'gp-api-db-prod',
          }),
          engine: aws.rds.EngineType.AuroraPostgresql,
          engineMode: aws.rds.EngineMode.Provisioned,
          engineVersion: '16.11',
          databaseName: 'gpdb',
          masterUsername: 'gpuser',
          dbSubnetGroupName: subnetGroup!.name,
          dbClusterParameterGroupName:
            (cdcDevParameterGroup ?? cdcParameterGroup)?.name ??
            'default.aurora-postgresql16',
          vpcSecurityGroupIds: [rdsSecurityGroup!.id],
          storageEncrypted: true,
          serverlessv2ScalingConfiguration: {
            minCapacity: environment === 'prod' ? 1 : 0.5,
            maxCapacity: 64,
          },
          backupRetentionPeriod: select({
            preview: 1,
            dev: 7,
            prod: 14,
          }),
          deletionProtection: true,
          skipFinalSnapshot: false,
          finalSnapshotIdentifier: `gp-api-db-${stage}-final-snapshot`,
        },
        // AWS applies minor engine upgrades on its own; Pulumi must not try
        // to roll them back. The provider sends the configured version on
        // any update once it has read a newer one, and AWS refuses the
        // downgrade.
        { ignoreChanges: ['engineVersion'] },
      )

  const rdsInstance = skipPerPrRds
    ? undefined
    : new aws.rds.ClusterInstance(
        'rdsInstance',
        {
          clusterIdentifier: rdsCluster!.id,
          instanceClass: 'db.serverless',
          engine: aws.rds.EngineType.AuroraPostgresql,
          engineVersion: rdsCluster!.engineVersion,
        },
        { ignoreChanges: ['engineVersion'] },
      )

  const databricksFederation =
    databricksFederationName &&
    databricksFederationProxySecurityGroup &&
    rdsSecurityGroup &&
    rdsCluster
      ? createDatabricksFederation({
          name: databricksFederationName,
          vpcId,
          publicSubnetIds: vpcSubnetIds.public,
          privateSubnetIds: vpcSubnetIds.private,
          proxySecurityGroup: databricksFederationProxySecurityGroup,
          rdsSecurityGroupId: rdsSecurityGroup.id,
          clusterIdentifier: rdsCluster.clusterIdentifier,
        })
      : undefined

  const databricksReplication =
    databricksReplicationName &&
    databricksReplicationNlbSecurityGroup &&
    rdsSecurityGroup &&
    rdsCluster
      ? createDatabricksReplication({
          name: databricksReplicationName,
          vpcId,
          publicSubnetIds: vpcSubnetIds.public,
          nlbSecurityGroup: databricksReplicationNlbSecurityGroup,
          rdsSecurityGroupId: rdsSecurityGroup.id,
          writerEndpoint: rdsCluster.endpoint,
        })
      : undefined

  // Previews read the shared dev election cluster and must not own it.
  // The data-platform jobs cluster sits beside it because its only door is
  // into that database.
  if (environment !== 'preview') {
    createElectionDb(environment)
    createDataPlatformJobsCluster(environment)
  }

  // The dev stack owns the always-on shared preview Aurora cluster. Every PR
  // preview clones its own gpdb_pr_<n> database onto this one cluster (see
  // docker-entrypoint.sh) instead of provisioning a cluster per PR.
  if (environment === 'dev') {
    createPreviewSharedAlb({
      vpcId,
      publicSubnetIds: vpcSubnetIds.public,
      hostedZoneId,
      certificateArn: previewCertificateArn,
    })
    createPreviewSharedCluster({
      vpcId,
      privateSubnetIds: vpcSubnetIds.private,
      appSecurityGroupIds: vpcSecurityGroupIds,
    })
  }

  // Falls back to a per-PR ALB while the shared one does not exist (until
  // the dev stack has deployed it), so previews keep deploying.
  const sharedPreviewListener =
    environment === 'preview'
      ? await aws.lb
          .getLoadBalancer({ name: PREVIEW_SHARED_ALB_NAME })
          .then((lb) =>
            aws.lb.getListener({ loadBalancerArn: lb.arn, port: 443 }),
          )
          .catch(() => undefined)
      : undefined

  const sharedPreviewCluster = skipPerPrRds
    ? await aws.rds.getCluster({
        clusterIdentifier: 'gp-api-preview-shared-db',
      })
    : undefined

  const productDomain = select({
    preview: 'dev.goodparty.org',
    dev: 'dev.goodparty.org',
    prod: 'goodparty.org',
  })

  const domain = select({
    preview: `${stage}.preview.goodparty.org`,
    dev: 'gp-api-dev.goodparty.org',
    prod: 'gp-api.goodparty.org',
  })

  // --- Task-role resource scoping ------------------------------------------
  // The gp-api task role is granted access only to the specific S3 buckets and
  // SQS queues this service actually uses (enumerated from the environment
  // variables below), rather than account-wide s3:*/sqs:* on Resource '*'. A
  // compromised task credential can then only reach gp-api's own resources,
  // not every bucket/queue in the account.
  const region = 'us-west-2'
  const accountId = '333022194791'
  const bedrockInvocations = {
    Effect: 'Allow' as const,
    Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
    Resource: [
      'arn:aws:bedrock:*::foundation-model/*',
      `arn:aws:bedrock:*:${accountId}:application-inference-profile/*`,
      `arn:aws:bedrock:*:${accountId}:inference-profile/*`,
      `arn:aws:bedrock:*:${accountId}:custom-model-deployment/*`,
      `arn:aws:bedrock:*:${accountId}:imported-model/*`,
      `arn:aws:bedrock:*:${accountId}:provisioned-model/*`,
      `arn:aws:bedrock:*:${accountId}:default-prompt-router/*`,
      `arn:aws:bedrock:*:${accountId}:prompt-router/*`,
      `arn:aws:bedrock:*:${accountId}:smart-router/*`,
    ],
  }

  // Previews send through the vendor mock and get no SES resources.
  const emailOutreach =
    environment !== 'preview'
      ? createEmailOutreach({
          environment,
          hostedZoneId,
          region,
          accountId,
        })
      : undefined

  const serveAnalysisBucketName = `serve-analyze-data-${
    environment === 'preview' ? 'dev' : environment
  }`
  const assetsBucketName = select({
    preview: 'assets-dev.goodparty.org',
    dev: 'assets-dev.goodparty.org',
    prod: 'assets.goodparty.org',
  })

  const taskRoleBucketNames: pulumi.Input<string>[] = [
    tevynPollCsvsBucket.bucket,
    zipToAreaCodeBucket.bucket,
    annotationAttachmentsBucketName,
    chatAttachmentsBucketName,
    contactUploadsBucketName,
    campaignPlanSharesBucketName,
    robocallAudioBucketName,
    agentRunInputsBucketName,
    meetingPipelineBucketName,
    serveAnalysisBucketName,
    assetsBucketName,
  ]

  const taskRoleBucketArns = taskRoleBucketNames.map(
    (name) => pulumi.interpolate`arn:aws:s3:::${name}`,
  )
  const taskRoleObjectArns = taskRoleBucketNames.map(
    (name) => pulumi.interpolate`arn:aws:s3:::${name}/*`,
  )

  // Buckets gp-api only reads (externally written), granted GetObject/ListBucket
  // but not write/delete. The agent-artifacts bucket holds historical runs
  // and the Universal Judge's baseline cache under its own reserved top-level
  // prefix. No write is granted here on purpose: a judge run is a CI job that
  // checks out the PR head and its base side by side, so whatever writes those
  // objects authenticates as the shared CI OIDC role (`vars.AWS_ROLE_ARN`),
  // never as
  // this ECS task. The bucket is retained outside this Pulumi stack, and the
  // read below is already whole-bucket, so no judge prefix needs widening on
  // this side.
  const taskRoleReadOnlyBucketNames: pulumi.Input<string>[] = [
    agentArtifactsBucketName,
    ...(environment !== 'preview'
      ? [
          emailInboundBucketName(environment),
          emailEventsBucketName(environment),
        ]
      : []),
  ]
  const taskRoleReadOnlyObjectArns = taskRoleReadOnlyBucketNames.map(
    (name) => pulumi.interpolate`arn:aws:s3:::${name}/*`,
  )
  const taskRoleReadOnlyBucketArns = taskRoleReadOnlyBucketNames.map(
    (name) => pulumi.interpolate`arn:aws:s3:::${name}`,
  )

  // The case scout's bucket, case-scout-<env>, owned by gp-ai Terraform.
  // Previews get none. The bucket is SSE-S3 with no bucket policy, so the
  // grants below are all it needs.
  const caseScoutName = select({
    preview: '',
    dev: 'case-scout-dev',
    prod: 'case-scout-prod',
  })
  const caseScoutPermissions =
    caseScoutName === ''
      ? []
      : [
          {
            Effect: 'Allow' as const,
            Action: ['s3:GetObject', 's3:PutObject'],
            Resource: [`arn:aws:s3:::${caseScoutName}/*`],
          },
          {
            // Without ListBucket a missing key reads as 403, not 404, and the
            // scout could not tell an unwritten object from a denial.
            Effect: 'Allow' as const,
            Action: ['s3:ListBucket'],
            Resource: [`arn:aws:s3:::${caseScoutName}`],
          },
        ]

  const taskRoleQueueArns = [queueName, dlqName]
    .filter((name) => name !== '')
    .map((name) => `arn:aws:sqs:${region}:${accountId}:${name}`)

  // The curated local-dev bundle POST /v1/dev-env/bundle vends. Dev only:
  // preview and prod never get the id, so the endpoint stays dark there even
  // though preview passes the IS_NON_PROD_DEPLOY gate. The ARN is built by
  // hand rather than looked up (`-*` covers the suffix Secrets Manager adds)
  // so the stack still deploys before the secret is created.
  const localDevEnvSecretId = select({
    preview: '',
    dev: 'LOCAL_DEV_ENV',
    prod: '',
  })
  const localDevEnvSecretArns =
    localDevEnvSecretId === ''
      ? []
      : [
          `arn:aws:secretsmanager:${region}:${accountId}:secret:${localDevEnvSecretId}-*`,
        ]

  // The local election seed POST /v1/dev-env/election-seed presigns: the
  // slice of the dev election database local setup loads into `electiondb`.
  // Restricted data, so private and dev only; refresh.sh uploads it.
  const localElectionSeedBucket =
    environment === 'dev'
      ? new aws.s3.BucketV2('local-election-seed-bucket', {
          bucket: 'gp-local-election-seed-dev',
        })
      : undefined
  if (localElectionSeedBucket) {
    new aws.s3.BucketPublicAccessBlock('local-election-seed-pab', {
      bucket: localElectionSeedBucket.id,
      blockPublicAcls: true,
      blockPublicPolicy: true,
      ignorePublicAcls: true,
      restrictPublicBuckets: true,
    })
  }

  const containerSecrets: Record<
    string,
    pulumi.Output<string>
  > = Object.fromEntries(
    select({
      preview: GP_API_SECRET_KEYS.preview,
      dev: GP_API_SECRET_KEYS.dev,
      prod: GP_API_SECRET_KEYS.prod,
    }).map((key) => [key, pulumi.interpolate`${secretInfo.arn}:${key}::`]),
  )

  const modelAgreements =
    environment === 'dev' ? await createBedrockModelAgreements(region) : []

  // Each stack owns its Web Answer Gateway and service role, including each
  // PR preview, so its task role invokes only the gateway in its own stack.
  const webAnswerGateway =
    environment === 'preview'
      ? createWebAnswerGateway({ environment, prNumber: prNumber! })
      : createWebAnswerGateway({ environment })

  const service = createService({
    modelAgreements,
    dependsOn: rdsInstance ? [rdsInstance] : [],
    environment,
    stage,
    imageUri,
    vpcId,
    securityGroupIds: vpcSecurityGroupIds,
    publicSubnetIds: vpcSubnetIds.public,
    privateSubnetIds: vpcSubnetIds.private,
    hostedZoneId,
    domain,
    sharedPreviewListenerArn: sharedPreviewListener?.arn,
    certificateArn: select({
      preview: previewCertificateArn,
      dev: 'arn:aws:acm:us-west-2:333022194791:certificate/227d8028-477a-4d75-999f-60587a8a11e3',
      prod: 'arn:aws:acm:us-west-2:333022194791:certificate/e1969507-2514-4585-a225-917883d8ffef',
    }),
    secrets: containerSecrets,
    environmentVariables: {
      PORT: '80',
      HOST: '0.0.0.0',
      LOG_LEVEL: 'debug',
      OTEL_SERVICE_ENVIRONMENT: environment,
      // Explicit so the running value is visible in the task definition.
      // dev and preview refuse anything but 'mock' at boot; a live vendor
      // there comes from LIVE_VENDORS alone
      // (shared/util/appEnvironment.util.ts: assertVendorModeBoot).
      VENDOR_MODE: select({
        preview: 'mock',
        dev: 'mock',
        prod: 'live',
      }),
      // Dev sends Scale to Win calls to the S2W sandbox account while every
      // other vendor stays mocked. gp-api ignores LIVE_VENDORS outside dev.
      // The sandbox's one sending number, which waves copy from instead of
      // the prod numbers in sendingNumbers.config.ts.
      ...(environment === 'dev'
        ? { LIVE_VENDORS: 'scaleToWin', S2W_SENDING_NUMBER: '+16175550148' }
        : {}),
      CORS_ORIGIN: productDomain,
      AWS_REGION: 'us-west-2',
      PYROSCOPE_ENABLED: select({
        preview: 'false',
        dev: 'true',
        prod: 'true',
      }),
      // Clerk instance public key, so tokens verify without fetching Clerk's
      // JWKS on the request path. Public, so it lives here and not in the
      // secret. Previews use the dev Clerk instance.
      CLERK_JWT_KEY: select({
        preview: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA5vPRpG6stRNHuJkOX/K3
ukS2x2Hp34QXVnTIsQhgJ/D4T8tw7Ui9KRny2oXWMr9hDBPtVawNwYeqJQzvxucZ
4a3bOpd5cY/Pc2KY2ecO5HErB2+GVcg/JetzVHfXcFeIAppL03PRmztrwETUtBV4
G025CUa+131r8QvYMRdrp5BDtEz/2ZY5vJIgkxptGSZuzgNpIP10Vx4bCAMu3yBa
iaQ0t6Zq6Gixa+yKAtGUTLywT28YRJIo/cdt/98GJhIWENGhJsag4WFOvha5YXS5
Teo/vpW87LUUDxFkF1VWCMZwxhUzOyI3ZTKZSBsO8sZK9HtC1CAKHv5CAck47AIn
gQIDAQAB
-----END PUBLIC KEY-----`,
        dev: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA5vPRpG6stRNHuJkOX/K3
ukS2x2Hp34QXVnTIsQhgJ/D4T8tw7Ui9KRny2oXWMr9hDBPtVawNwYeqJQzvxucZ
4a3bOpd5cY/Pc2KY2ecO5HErB2+GVcg/JetzVHfXcFeIAppL03PRmztrwETUtBV4
G025CUa+131r8QvYMRdrp5BDtEz/2ZY5vJIgkxptGSZuzgNpIP10Vx4bCAMu3yBa
iaQ0t6Zq6Gixa+yKAtGUTLywT28YRJIo/cdt/98GJhIWENGhJsag4WFOvha5YXS5
Teo/vpW87LUUDxFkF1VWCMZwxhUzOyI3ZTKZSBsO8sZK9HtC1CAKHv5CAck47AIn
gQIDAQAB
-----END PUBLIC KEY-----`,
        prod: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAv7mX9LgkMjP5eeqaufE/
gKslsuuKY8rRVlYfLiIGHFo6UbB8Nm3ZY4VDHNGCP8ewE0CrEuY5LaRbYaIuDeB5
9dWfgTIbieUBHPr2lmA1crMyRKVQEkYNHFGyvoR6wF3m8FUbiT03gEsnTsmKdeFl
rmbyjAacxbn75BLOwZZm1abvRxPXj6/MwbahCKVSvtrBdsjhQBxxOv5+9UFhQ14p
WedQREHPKVj/GBX8+0NOxdKibVUlppnVyXbDLG31UNXi5iFQVJ52r6B/+7KuZQya
4RFIVMAkgqfj2C8dnFR2sQS2NkR9DqQabf6aY4Yme2/RRT5489atX1kUFh1Tt167
jwIDAQAB
-----END PUBLIC KEY-----`,
      }),
      // Vercel deployments whose OIDC token makes them a service reader, as
      // project_id:environment (gp-marketing, candidate-sites). Not secret:
      // the signed token is the credential. Preview and develop deployments
      // of both projects read dev gp-api; production reads prod. Dev and
      // preview also take gp-marketing's development token, the one
      // `vercel env pull` hands a local `next dev`.
      VERCEL_OIDC_ALLOWED_PROJECTS: select({
        preview:
          'prj_xUbQGrErwISW8pqTZtKzk9wN5gFc:preview,prj_xUbQGrErwISW8pqTZtKzk9wN5gFc:development,prj_PFN2Upwy18Fg5jjF0BTD3vcEq5eO:preview',
        dev: 'prj_xUbQGrErwISW8pqTZtKzk9wN5gFc:preview,prj_xUbQGrErwISW8pqTZtKzk9wN5gFc:development,prj_PFN2Upwy18Fg5jjF0BTD3vcEq5eO:preview',
        prod: 'prj_xUbQGrErwISW8pqTZtKzk9wN5gFc:production,prj_PFN2Upwy18Fg5jjF0BTD3vcEq5eO:production',
      }),
      // Vercel deployments whose OIDC token makes them a full M2M caller, the
      // same as an mt_ token, as project_id:environment (gp-admin). Kept apart
      // from the reader list so a reader entry can never grant admin. The one
      // gp-admin production deployment calls both dev and prod; prod accepts
      // nothing else, so a preview or `vercel env pull` holds no prod admin.
      VERCEL_OIDC_ADMIN_PROJECTS: select({
        preview:
          'prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:production,prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:preview,prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:development',
        dev: 'prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:production,prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:preview,prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:development',
        prod: 'prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:production',
      }),
      // GitHub Actions workflows whose OIDC token (audience gp-api) makes them a
      // service reader, as <owner>/<repo>/<path>@<ref>; <ref> may be *. Not
      // secret: the signed token is the credential. Prod takes only the
      // scheduled run on gp-marketing's default branch; dev and preview take
      // any branch so a PR's workflow can be tried against dev.
      GITHUB_OIDC_ALLOWED_WORKFLOWS: select({
        preview:
          'thegoodparty/gp-marketing/.github/workflows/generate-people-sitemaps.yml@*',
        dev: 'thegoodparty/gp-marketing/.github/workflows/generate-people-sitemaps.yml@*',
        prod: 'thegoodparty/gp-marketing/.github/workflows/generate-people-sitemaps.yml@refs/heads/develop',
      }),
      ASSET_DOMAIN: select({
        preview: 'assets-dev.goodparty.org',
        dev: 'assets-dev.goodparty.org',
        prod: 'assets.goodparty.org',
      }),
      WEBAPP_ROOT_URL: `https://${productDomain}`,
      // Optional marketing-revalidate endpoint override. In prod
      // WEBAPP_ROOT_URL is already the marketing origin, so leaving this empty
      // makes the service fall back to WEBAPP_ROOT + /api/revalidate-person. In
      // non-prod WEBAPP_ROOT_URL is the Clerk-protected product webapp, so dev
      // must point revalidation explicitly at the marketing deployment.
      MARKETING_REVALIDATE_URL: select({
        preview: '',
        dev: 'https://gp-marketing-git-develop-good-party.vercel.app/api/revalidate-person',
        prod: '',
      }),
      AI_MODELS: 'bedrock.anthropic.claude-sonnet-4-6' satisfies BedrockModelId,
      SQS_QUEUE: queueName,
      // Where the per-send button in a fulfilment Slack message points. Not
      // select()-ed by environment on purpose: gp-admin is a single
      // deployment fronting dev and prod (see gp-webapp/appEnv.ts, which
      // makes the same call for NEXT_PUBLIC_GP_ADMIN_URL), so preview, dev
      // and prod all send staff to the same console.
      GP_ADMIN_BASE_URL: 'https://admin.goodparty.org',
      SQS_QUEUE_BASE_URL: 'https://sqs.us-west-2.amazonaws.com/333022194791',
      MEETINGS_AUTOMATION_ENABLED: select({
        preview: '',
        dev: '',
        prod: 'true',
      }),
      // Prod-only on purpose: each weekly regen dispatches a paid CAP run per
      // eligible campaign, so enabling dev would accumulate spend for no
      // audience. Cost was cohort-checked before enabling (Jul 2026).
      CAMPAIGN_TRACKER_AUTOMATION_ENABLED: select({
        preview: '',
        dev: '',
        prod: 'true',
      }),
      // The free election-eve robocall offer's $400 Stripe coupon, created
      // with the same id in test and live mode. Empty hides the offer. The
      // live coupon must be:
      // id robocall-free-offer-2026-11, amount_off 40000 in usd, duration
      // once, redeem_by after Nov 3 2026, and applies_to limited to a product
      // never sold through Stripe Checkout, so a GPOFFER code cannot be
      // redeemed on a text purchase or the Pro subscription. gp-api refuses
      // the code unless the coupon is exactly $400 off in usd.
      ROBOCALL_FREE_OFFER_COUPON_ID: select({
        preview: 'robocall-free-offer-2026-11',
        dev: 'robocall-free-offer-2026-11',
        prod: 'robocall-free-offer-2026-11',
      }),
      // The nightly case scout (src/caseScout/AGENTS.md). On in dev and prod.
      // The bucket belongs to gp-ai's case-scout module. The scout sends
      // nightly to Delegate in prod only; dev and previews hold their batch in
      // the bucket. Dev and prod keep the webhook keys; previews never run it
      // or send, and hold none (deploy/gp-api-secret-keys.ts). Decision:
      // docs/adr/2026-12-17-case-scout-sends-to-delegate-in-prod-only.md.
      CASE_SCOUT_ENABLED: select({
        preview: 'false',
        dev: 'true',
        // In prod the nightly read scans agent_message: created_at has no
        // index. A 120-second statement timeout caps it, so a slow scan
        // fails the job loudly instead of loading the primary. If nights
        // run slow, the follow-up is a concurrent index build.
        prod: 'true',
      }),
      CASE_SCOUT_SEND_TO_DELEGATE: select({
        preview: 'false',
        dev: 'false',
        prod: 'true',
      }),
      CASE_SCOUT_BUCKET: caseScoutName,
      CASE_SCOUT_SPEND_CAP_USD: select({
        preview: '50',
        dev: '50',
        prod: '65',
      }),
      CASE_SCOUT_SESSION_CAP: '75',
      // Production's first nights with sending on: one case per night until a
      // person has read the first fix PRs. Raise after that.
      CASE_SCOUT_NIGHTLY_CAP: select({
        preview: '',
        dev: '',
        prod: '1',
      }),
      // Dev and previews write to prod's HubSpot portal, so the Office Holder
      // sync and its ids are prod only.
      HUBSPOT_OFFICE_HOLDER_SYNC_ENABLED: select({
        preview: '',
        dev: '',
        prod: 'true',
      }),
      HUBSPOT_OFFICE_HOLDER_OBJECT_TYPE_ID: select({
        preview: '',
        dev: '',
        prod: '2-65502604',
      }),
      HUBSPOT_OFFICE_HOLDER_CONTACT_ASSOCIATION_TYPE_ID: select({
        preview: '',
        dev: '',
        prod: '76',
      }),
      HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID: select({
        preview: '',
        dev: '',
        prod: '73',
      }),
      // Dev and prod join their residents. Preview stays off because a
      // preview's database (gpdb_pr_<n>) is unreachable by Databricks, so its
      // reads could never see its own residents.
      PEOPLE_DBX_RESIDENT_LAYER: select({
        preview: 'false',
        dev: 'true',
        prod: 'true',
      }),
      SERVE_ANALYSIS_BUCKET_NAME: `serve-analyze-data-${environment === 'preview' ? 'dev' : environment}`,
      // Non-secret configuration, moved out of GP_API_DEV / GP_API_PROD so
      // the secrets hold credentials only. Everything here is visible in the
      // task definition: IDs, channel names, hosts, URLs and flags.
      DATABRICKS_CLIENT_ID: '6b18e653-11cc-4bce-be1a-b3aa2ab7929c',
      DATABRICKS_HTTP_PATH: '/sql/1.0/warehouses/fe28f5b2b54c17f8',
      DATABRICKS_SERVER_HOSTNAME: 'dbc-3d8ca484-79f3.cloud.databricks.com',
      FORWARDEMAIL_BASE_URL: 'https://api.forwardemail.net/v1',
      ORDINANCES_AUTOMATION_ENABLED: 'true',
      PEERLY_API_BASE_URL: 'https://app.peerly.com/api',
      PEOPLE_DATABRICKS_CLIENT_ID: 'e967b22e-3ec1-491e-8074-9e3dadeab666',
      PEOPLE_DATABRICKS_WAREHOUSE_ID: '2816db6738a2b328',
      SLACK_BOT_10DLC_COMPLIANCE_CHANNEL_ID: 'C09HEMEJEUA',
      SLACK_BOT_DEV_CHANNEL_ID: 'CL23R5BJ4',
      SLACK_BOT_FEEDBACK_CHANNEL_ID: 'C016CQ5A5HS',
      SLACK_BOT_POLITICS_CHANNEL_ID: 'C07AQPKRGCV',
      SLACK_USER_FEEDBACK_CHANNEL_ID: 'C068Z4MQ2LA',
      VERCEL_PROJECT_ID: 'prj_PFN2Upwy18Fg5jjF0BTD3vcEq5eO',
      VERCEL_TEAM_ID: 'team_e4HAh1NYJW4yYc38qx66yTtG',
      WINNERS_ELECTION_YEAR: '2024',
      CASE_SCOUT_DELEGATE_WEBHOOK_URL: select({
        preview: '',
        dev: 'https://delegate-swarm.infra.goodparty.org/api/webhooks/03c48c53-d414-4358-af42-41846609e128',
        prod: 'https://delegate-swarm.infra.goodparty.org/api/webhooks/03c48c53-d414-4358-af42-41846609e128',
      }),
      CLERK_PUBLISHABLE_KEY: select({
        preview: 'pk_test_bGVhZGluZy1jYW1lbC0zMS5jbGVyay5hY2NvdW50cy5kZXYk',
        dev: 'pk_test_bGVhZGluZy1jYW1lbC0zMS5jbGVyay5hY2NvdW50cy5kZXYk',
        prod: 'pk_live_Y2xlcmsuZ29vZHBhcnR5Lm9yZyQ',
      }),
      ENABLE_DOMAIN_PURCHASE: select({
        preview: '',
        dev: '',
        prod: 'true',
      }),
      ORDINANCE_QUALITY_LOOP_ENABLED: select({
        preview: '',
        dev: '',
        prod: 'true',
      }),
      PEERLY_ACCOUNT_NUMBER: select({
        preview: '11536770',
        dev: '11536770',
        prod: '11537225',
      }),
      PEERLY_TEST_ENVIRONMENT: select({
        preview: 'true',
        dev: 'true',
        prod: '',
      }),
      PUBLIC_API_URL: select({
        preview: 'https://gp-api-dev.goodparty.org',
        dev: 'https://gp-api-dev.goodparty.org',
        prod: 'https://gp-api.goodparty.org',
      }),
      ROBOCALL_TEST_OVERRIDE_NUMBER: select({
        preview: '8042221111',
        dev: '8042221111',
        prod: '',
      }),
      S2W_API_KEY_ID: select({
        preview: '',
        dev: '91e6c553-47a2-43e0-b47e-233e4c7c67cc',
        prod: '1ea6ef6d-60b5-4638-8902-bc9b9cd3c0fd',
      }),
      S2W_SUBACCOUNT_ID: select({
        preview: '',
        dev: 'eac4f155-4d79-48cb-91d0-98c15ef1a5b2',
        prod: '52bd4f7b-d887-4264-82fa-3aac69049acf',
      }),
      SLACK_BOT_TEVYN_API_CHANNEL_ID: select({
        preview: 'C09KUHEUY95',
        dev: 'C09KUHEUY95',
        prod: 'C09JMECMP89',
      }),
      SLACK_CAS_CLICKUP_TASKS_CHANNEL_ID: select({
        preview: 'CL23R5BJ4',
        dev: 'CL23R5BJ4',
        prod: 'C08807W3L1Y',
      }),
      SLACK_SHARED_PEERLY_10DLC_CHANNEL_ID: select({
        preview: '',
        dev: '',
        prod: 'C09H3JW4X61',
      }),
      TRACK_MAILGUN_EMAILS: select({
        preview: '',
        dev: '',
        prod: 'true',
      }),
      MEETING_PIPELINE_BUCKET: meetingPipelineBucketName,
      TEVYN_POLL_CSVS_BUCKET: tevynPollCsvsBucket.bucket,
      ZIP_TO_AREA_CODE_BUCKET: zipToAreaCodeBucket.bucket,
      ANNOTATION_ATTACHMENTS_BUCKET: annotationAttachmentsBucketName,
      CHAT_ATTACHMENTS_BUCKET: chatAttachmentsBucketName,
      CONTACT_UPLOADS_BUCKET: contactUploadsBucketName,
      CAMPAIGN_PLAN_SHARES_BUCKET: campaignPlanSharesBucketName,
      ROBOCALL_AUDIO_BUCKET: robocallAudioBucketName,
      API_PUBLIC_ROOT_URL: `https://${domain}`,
      AGENT_RUN_INPUTS_BUCKET: agentRunInputsBucketName,
      LOCAL_DEV_ENV_SECRET_ID: localDevEnvSecretId,
      LOCAL_ELECTION_SEED_BUCKET: localElectionSeedBucket
        ? localElectionSeedBucket.bucket
        : '',
      DB_HOST: sharedPreviewCluster
        ? sharedPreviewCluster.endpoint
        : rdsCluster!.endpoint,
      DB_USER: sharedPreviewCluster
        ? sharedPreviewCluster.masterUsername
        : rdsCluster!.masterUsername,
      DB_NAME: sharedPreviewCluster
        ? `gpdb_pr_${prNumber}`
        : rdsCluster!.databaseName,
      SECRETS_MANAGER_KEYS: Object.keys(containerSecrets).join(','),
      ...(environment !== 'preview'
        ? { DATABASE_SECRET_ARN: secretInfo.arn }
        : {}),
      AGENTCORE_WEB_ANSWER_GATEWAY_URL: webAnswerGatewayUrl(webAnswerGateway),
      // Names, not credentials. The webhook accepts only this topic, and the
      // reply handler reads only this bucket.
      ...(environment !== 'preview'
        ? {
            EMAIL_INBOUND_TOPIC_ARN: emailInboundTopicArn(
              environment,
              region,
              accountId,
            ),
            EMAIL_INBOUND_BUCKET: emailInboundBucketName(environment),
            SES_EVENTS_BUCKET: emailEventsBucketName(environment),
          }
        : {}),
      ...(environment === 'preview' ? { IS_PREVIEW: 'true' } : {}),
      // One known approved Peerly identity for the nightly vendor drift probe.
      // An id, not a credential, so a plain env var rather than the secret.
      // Set per stack (`pulumi config set driftProbePeerlyIdentityId <id>`);
      // unset leaves the var off and the probe skips that one call.
      ...(driftProbePeerlyIdentityId
        ? { DRIFT_PROBE_PEERLY_IDENTITY_ID: driftProbePeerlyIdentityId }
        : {}),
    },
    permissions: [
      {
        Effect: 'Allow',
        Action: ['route53domains:List*', 'route53domains:Get*'],
        Resource: ['*'],
      },
      {
        Effect: 'Allow',
        Action: ['route53domains:CheckDomainAvailability'],
        Resource: ['*'],
      },
      {
        Effect: 'Allow',
        Action: [
          's3:GetObject',
          's3:PutObject',
          's3:DeleteObject',
          's3:AbortMultipartUpload',
        ],
        Resource: taskRoleObjectArns,
      },
      {
        Effect: 'Allow',
        Action: ['s3:ListBucket', 's3:GetBucketLocation'],
        Resource: taskRoleBucketArns,
      },
      // The contact uploads bucket is versioned and nothing in it expires, so
      // deleting an org or an abandoned upload has to list and delete every
      // version of its files.
      {
        Effect: 'Allow',
        Action: ['s3:ListBucketVersions'],
        Resource: [
          pulumi.interpolate`arn:aws:s3:::${contactUploadsBucketName}`,
        ],
      },
      {
        Effect: 'Allow',
        Action: ['s3:DeleteObjectVersion'],
        Resource: [
          pulumi.interpolate`arn:aws:s3:::${contactUploadsBucketName}/*`,
        ],
      },
      {
        Effect: 'Allow',
        Action: ['s3:GetObject'],
        Resource: taskRoleReadOnlyObjectArns,
      },
      {
        Effect: 'Allow',
        Action: ['s3:ListBucket', 's3:GetBucketLocation'],
        Resource: taskRoleReadOnlyBucketArns,
      },
      {
        Effect: 'Allow',
        Action: [
          'sqs:SendMessage',
          'sqs:ReceiveMessage',
          'sqs:DeleteMessage',
          'sqs:GetQueueUrl',
          'sqs:GetQueueAttributes',
          'sqs:ChangeMessageVisibility',
        ],
        Resource: taskRoleQueueArns,
      },
      {
        Effect: 'Allow',
        Action: [
          'ssmmessages:OpenDataChannel',
          'ssmmessages:OpenControlChannel',
          'ssmmessages:CreateDataChannel',
          'ssmmessages:CreateControlChannel',
        ],
        Resource: ['*'],
      },
      {
        // Robocall compliance transcribes the recorded audio (batch Transcribe
        // reads the clip from + writes the transcript to ROBOCALL_AUDIO_BUCKET,
        // already covered by the S3 statements above). Transcribe job actions
        // don't support resource scoping, so they're account-wide.
        Effect: 'Allow',
        Action: [
          'transcribe:StartTranscriptionJob',
          'transcribe:GetTranscriptionJob',
        ],
        Resource: ['*'],
      },
      {
        Effect: 'Allow',
        Action: ['polly:SynthesizeSpeech'],
        Resource: ['*'],
      },
      {
        Effect: 'Allow',
        Action: [
          'transcribe:StartStreamTranscription',
          'transcribe:StartStreamTranscriptionWebSocket',
        ],
        Resource: ['*'],
      },
      {
        // OCR for annotation note attachments. DetectDocumentText reads the
        // S3 object using the caller's credentials, so the s3:GetObject grant
        // above covers that side.
        Effect: 'Allow',
        Action: ['textract:DetectDocumentText', 'textract:AnalyzeDocument'],
        Resource: ['*'],
      },
      {
        // PutMetricData has no resource-level scoping; the namespace condition
        // is the only way to narrow it.
        Effect: 'Allow',
        Action: ['cloudwatch:PutMetricData'],
        Resource: ['*'],
        Condition: {
          StringEquals: { 'cloudwatch:namespace': 'GpApi/Jobs' },
        },
      },
      {
        // renderPage opens one AgentCore Browser session at a time and drives
        // it over its automation stream. Only the AWS-managed browser: the
        // same actions and resource GpApiPreviewRoleBoundary and the
        // gp-engineer profile allow (ops #537).
        Effect: 'Allow',
        Action: [
          'bedrock-agentcore:StartBrowserSession',
          'bedrock-agentcore:GetBrowserSession',
          'bedrock-agentcore:ListBrowserSessions',
          'bedrock-agentcore:StopBrowserSession',
          'bedrock-agentcore:ConnectBrowserAutomationStream',
        ],
        Resource: [
          'arn:aws:bedrock-agentcore:us-west-2:aws:browser/aws.browser.v1',
        ],
      },
      bedrockInvocations,
      ...caseScoutPermissions,
      ...(emailOutreach?.taskRolePermissions ?? []),
      ...(localDevEnvSecretArns.length > 0
        ? [
            {
              Effect: 'Allow' as const,
              Action: ['secretsmanager:GetSecretValue'],
              Resource: localDevEnvSecretArns,
            },
          ]
        : []),
      ...(environment !== 'preview'
        ? [
            {
              // Running tasks re-read DB_PASSWORD and ELECTION_DATABASE_URL
              // from this secret after a rotation so old tasks recover new
              // connections without waiting for ECS to replace them.
              Effect: 'Allow' as const,
              Action: ['secretsmanager:GetSecretValue'],
              Resource: [pulumi.interpolate`${secretInfo.arn}`],
            },
          ]
        : []),
      ...(localElectionSeedBucket
        ? [
            {
              Effect: 'Allow' as const,
              Action: ['s3:GetObject'],
              Resource: [pulumi.interpolate`${localElectionSeedBucket.arn}/*`],
            },
            {
              // Without ListBucket, S3 answers a HeadObject for a key that
              // does not exist with 403 rather than 404, and the endpoint
              // could not tell "not uploaded yet" from a real denial.
              Effect: 'Allow' as const,
              Action: ['s3:ListBucket'],
              Resource: [localElectionSeedBucket.arn],
            },
          ]
        : []),
      ...(webAnswerGateway ? [webAnswerGateway.invokePermission] : []),
    ],
  })

  if (environment !== 'preview') {
    createEmailInbound({
      environment,
      hostedZoneId,
      region,
      accountId,
      webhookUrl: `https://${domain}/v1/email/webhooks/sns`,
      service: service.ecsService,
    })
    await createGrafanaResources({ environment, domain })
  }

  return {
    serviceUrl: service.url,
    databricksFederationHost: databricksFederation?.nlb.dnsName,
    databricksReplicationHost: databricksReplication?.nlb.dnsName,
    dataPlatformJobsSecurityGroupId: dataPlatformJobsSecurityGroup?.id,
  }
}
