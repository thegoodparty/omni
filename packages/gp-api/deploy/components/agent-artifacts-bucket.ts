import * as aws from '@pulumi/aws-artifacts'
import { getStack } from '@pulumi/pulumi'

export const importAgentArtifactsBucket = (environment: 'dev' | 'prod') => {
  if (getStack() !== `gp-api-${environment}`) {
    throw new Error(`Agent artifacts must be owned by gp-api-${environment}`)
  }

  const bucketName = `gp-agent-artifacts-${environment}`
  const provider = new aws.Provider('agent-artifacts-provider', {
    region: 'us-west-2',
    allowedAccountIds: ['333022194791'],
  })
  const options = { provider, import: bucketName, protect: true }

  new aws.s3.Bucket(
    'agent-artifacts-bucket',
    {
      bucket: bucketName,
      forceDestroy: false,
      tags: {
        Environment: environment,
        Name: 'GP Agent Artifacts',
        Project: 'pmf-engine',
      },
    },
    options,
  )

  new aws.s3.BucketLifecycleConfiguration(
    'agent-artifacts-lifecycle',
    {
      bucket: bucketName,
      transitionDefaultMinimumObjectSize: 'all_storage_classes_128K',
      rules: [
        {
          id: 'transition-to-ia',
          status: 'Enabled',
          filter: { prefix: '' },
          transitions: [{ days: 90, storageClass: 'STANDARD_IA' }],
        },
        {
          id: 'expire-run-logs',
          status: 'Enabled',
          filter: { tag: { key: 'lifecycle', value: 'logs' } },
          expiration: { days: 365 },
        },
        {
          id: 'expire-judge-replay',
          status: 'Enabled',
          filter: { prefix: '_judge/replay/' },
          expiration: { days: 14 },
        },
        {
          id: 'expire-judge-records',
          status: 'Enabled',
          filter: { prefix: '_judge/' },
          expiration: { days: 90 },
        },
      ],
    },
    options,
  )

  new aws.s3.BucketPublicAccessBlock(
    'agent-artifacts-public-access',
    {
      bucket: bucketName,
      blockPublicAcls: true,
      blockPublicPolicy: true,
      ignorePublicAcls: true,
      restrictPublicBuckets: true,
    },
    options,
  )

  new aws.s3.BucketOwnershipControls(
    'agent-artifacts-ownership',
    { bucket: bucketName, rule: { objectOwnership: 'BucketOwnerEnforced' } },
    options,
  )

  new aws.s3.BucketServerSideEncryptionConfiguration(
    'agent-artifacts-encryption',
    {
      bucket: bucketName,
      rules: [
        {
          applyServerSideEncryptionByDefault: { sseAlgorithm: 'AES256' },
          bucketKeyEnabled: false,
          blockedEncryptionTypes: ['SSE-C'],
        },
      ],
    },
    options,
  )
}
