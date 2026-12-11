import * as aws from '@pulumi/aws'

// Grafana Cloud's log archiver writes to this bucket. The principal is fixed by
// Grafana's Cloud Logs Export wizard: a single IAM user in Grafana Labs' own
// account, named after our Loki cell. It is not a role we can narrow with a
// condition, so the grant below is exactly the policy the wizard prints and
// nothing more.
const LOGS_ARCHIVER_PRINCIPAL =
  'arn:aws:iam::008923505280:user/logs-archiver-loki-prod-042-prod-us-east-3'

export const LOKI_EXPORT_BUCKET_NAME = 'goodparty-grafana-logs-archive'

// Grafana requires the bucket to sit in the same cloud, region and account
// family as the Loki cell. Our cell is `prod-us-east-3`, which Grafana maps to
// AWS us-east-1 — deliberately not the us-west-2 the rest of this stack uses,
// so every resource here names its own provider rather than inheriting the
// stack's.
const LOKI_EXPORT_REGION = 'us-east-1'

export const createLokiExportBucket = () => {
  const provider = new aws.Provider('loki-export-provider', {
    region: LOKI_EXPORT_REGION,
  })

  const bucket = new aws.s3.Bucket(
    'loki-export-bucket',
    {
      bucket: LOKI_EXPORT_BUCKET_NAME,
      forceDestroy: false,
    },
    { provider },
  )

  // The archive is ours; Grafana is the only other reader. Blocking public
  // access is not enough on its own here, because a bucket policy grants the
  // archiver user — that is the intended exception.
  new aws.s3.BucketPublicAccessBlock(
    'loki-export-pab',
    {
      bucket: bucket.id,
      blockPublicAcls: true,
      blockPublicPolicy: false,
      ignorePublicAcls: true,
      restrictPublicBuckets: true,
    },
    { provider },
  )

  new aws.s3.BucketServerSideEncryptionConfigurationV2(
    'loki-export-sse',
    {
      bucket: bucket.id,
      rules: [{ applyServerSideEncryptionByDefault: { sseAlgorithm: 'AES256' } }],
    },
    { provider },
  )

  // Objects are never rewritten: the archiver writes each Loki chunk once and
  // the archive is only read when a case needs a slice of it. Aborting an
  // incomplete multipart upload after a week keeps a failed sync from
  // accumulating storage forever.
  new aws.s3.BucketLifecycleConfigurationV2(
    'loki-export-lifecycle',
    {
      bucket: bucket.id,
      rules: [
        {
          id: 'archive-tiering',
          status: 'Enabled',
          filter: {},
          transitions: [
            { days: 30, storageClass: 'INTELLIGENT_TIERING' },
            { days: 365, storageClass: 'GLACIER_IR' },
          ],
          abortIncompleteMultipartUpload: { daysAfterInitiation: 7 },
        },
      ],
    },
    { provider },
  )

  // Grafana advises an alert on the bucket's usage: the archiver keeps copying
  // whether or not we are looking, and a runaway stream costs real money.
  new aws.s3.BucketMetric(
    'loki-export-metric',
    {
      bucket: bucket.id,
      name: 'loki-export-archive',
    },
    { provider },
  )

  new aws.s3.BucketPolicy(
    'loki-export-policy',
    {
      bucket: bucket.id,
      policy: bucket.arn.apply((arn) =>
        JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Principal: { AWS: LOGS_ARCHIVER_PRINCIPAL },
              Action: 's3:ListBucket',
              Resource: arn,
            },
            {
              Effect: 'Allow',
              Principal: { AWS: LOGS_ARCHIVER_PRINCIPAL },
              Action: [
                's3:GetObject',
                's3:GetObjectAttributes',
                's3:PutObject',
                's3:GetObjectVersion',
                's3:GetObjectVersionAttributes',
              ],
              Resource: `${arn}/*`,
            },
          ],
        }),
      ),
    },
    { provider },
  )

  return { bucket }
}
