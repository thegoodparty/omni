import { execSync, ExecSyncOptions } from 'node:child_process'
import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'
import { SSM } from '@aws-sdk/client-ssm'
import { SecretsManager } from '@aws-sdk/client-secrets-manager'
import { userInfo } from 'node:os'
import { GP_API_SECRET_KEYS } from './gp-api-secret-keys'
import { checkMarketingRevalidateSecret } from './marketing-revalidation'

const ECR_REGISTRY = '333022194791.dkr.ecr.us-west-2.amazonaws.com'

const ENVIRONMENTS = ['preview', 'dev', 'prod'] as const

const AWS_REGION = 'us-west-2'

// Our one Grafana Cloud stack, which dev and prod both provision into.
const GRAFANA_STACK_ID = 1532096

const ssm = new SSM({ region: AWS_REGION })

let PULUMI_CONFIG_PASSPHRASE: string | undefined
let GRAFANA_AUTH: string | undefined
let GRAFANA_SM_ACCESS_TOKEN: string | undefined

const getSSMParameter = async (name: string) => {
  const { Parameter } = await ssm.getParameter({
    Name: name,
    WithDecryption: true,
  })

  if (!Parameter?.Value) {
    console.error(`Error: Failed to pull ${name} from SSM`)
    process.exit(1)
  }
  return Parameter.Value
}

// Deploy only, and only dev and prod: the one place the secret's value is
// read, so `diff` and PR previews, which run Pulumi code from the pull
// request, never need `secretsmanager:GetSecretValue` on it. A declared key
// the secret lacks would fail every task start, so it stops the deploy here
// instead.
const checkSecretKeys = async (env: 'dev' | 'prod') => {
  const secretId = env === 'prod' ? 'GP_API_PROD' : 'GP_API_DEV'
  const { SecretString } = await new SecretsManager({
    region: AWS_REGION,
  }).getSecretValue({ SecretId: secretId })

  // JSON.parse returns any — AWS secret is always a string-keyed object
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const values = JSON.parse(SecretString || '{}') as Record<string, string>
  const actual = Object.keys(values)
  const declared = GP_API_SECRET_KEYS[env]
  const missing = declared.filter((key) => !actual.includes(key))
  const extra = actual.filter((key) => !declared.includes(key))

  if (extra.length > 0) {
    console.warn(
      `Warning: ${secretId} holds keys not declared in ` +
        `deploy/gp-api-secret-keys.ts, so tasks do not get them: ` +
        extra.join(', '),
    )
  }

  if (missing.length > 0) {
    console.error(
      `Error: ${secretId} is missing keys declared in ` +
        `deploy/gp-api-secret-keys.ts: ${missing.join(', ')}. Add them to ` +
        `the secret, or remove them from the list.`,
    )
    process.exit(1)
  }

  return values
}

const MARKETING_REVALIDATE_BYPASS = 'SKIP_MARKETING_REVALIDATE_CHECK'

const verifyMarketingRevalidateSecret = async (
  env: 'dev' | 'prod',
  secretValues: Record<string, string>,
) => {
  // Break-glass escape hatch: an incident in gp-marketing or an edge 503 must
  // not strand gp-api deploys with no way to ship.
  if (process.env[MARKETING_REVALIDATE_BYPASS] === 'true') {
    console.warn(
      `Warning: ${MARKETING_REVALIDATE_BYPASS}=true, skipping the ` +
        `${env} MARKETING_REVALIDATE_SECRET probe.`,
    )
    return
  }
  const result = await checkMarketingRevalidateSecret(
    env,
    secretValues.MARKETING_REVALIDATE_SECRET,
  )
  if (result.ok) {
    console.log(`✅ MARKETING_REVALIDATE_SECRET matches gp-marketing (${env})`)
    return
  }
  if (result.kind === 'unverified') {
    console.warn(`Warning: ${result.message}`)
    return
  }
  console.error(
    `Error: ${result.message} To ship anyway, set ` +
      `${MARKETING_REVALIDATE_BYPASS}=true.`,
  )
  process.exit(1)
}

type RunOptions = ExecSyncOptions & {
  // When true, a non-zero exit from `cmd` is swallowed: no console.error,
  // no process.exit. Use this for commands whose stderr stream is captured
  // into a file that must stay clean (e.g. `pulumi preview --json` in CI,
  // see the diff handler below).
  silentOnFailure?: boolean
}

const run = (cmd: string, opts?: RunOptions) => {
  const { silentOnFailure, ...execOpts } = opts ?? {}
  try {
    execSync(cmd, {
      stdio: 'inherit',
      cwd: __dirname,
      env: {
        ...process.env,
        AWS_REGION,
        PULUMI_CONFIG_PASSPHRASE,
        GRAFANA_AUTH,
        GRAFANA_SM_ACCESS_TOKEN,
      },
      ...execOpts,
    })
  } catch (e) {
    if (silentOnFailure) return
    console.error(`\nCommand failed: ${cmd}`)
    // Caught error has no static type — extracting exit code for process.exit
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    process.exit((e as { status?: number }).status ?? 1)
  }
}

const setupStack = async (env: string) => {
  // env is validated by this includes check — narrowing string to environment literal
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  if (!ENVIRONMENTS.includes(env as (typeof ENVIRONMENTS)[number])) {
    console.error(
      `Invalid environment: ${env}. Must be one of: ${ENVIRONMENTS.join(', ')}`,
    )
    process.exit(1)
  }

  let stack: string
  if (env === 'preview') {
    const prNumber = process.env.GITHUB_PR_NUMBER
    if (!prNumber) {
      console.error(
        'Error: GITHUB_PR_NUMBER environment variable is required for preview environment',
      )
      process.exit(1)
    }
    stack = `organization/gp-api/gp-api-pr-${prNumber}`
  } else {
    stack = `organization/gp-api/gp-api-${env}`
  }

  try {
    execSync('aws sts get-caller-identity', { stdio: 'pipe' })
  } catch {
    console.error(
      'It looks like you are not authenticated via the AWS CLI. Please authenticate and try again.',
    )
    process.exit(1)
  }

  let imageUri = process.env.IMAGE_URI
  if (!imageUri) {
    console.warn(
      'IMAGE_URI environment variable is not set, building image locally',
    )
    run('npm run generate', { cwd: `${__dirname}/..` })
    run('npm run build', { cwd: `${__dirname}/..` })

    run(
      `aws ecr get-login-password --region us-west-2 | docker login --username AWS --password-stdin ${ECR_REGISTRY}`,
    )
    imageUri = `${ECR_REGISTRY}/gp-api:${userInfo().username}-${Date.now()}`
    run(
      `docker build --platform linux/amd64 -t "${imageUri}" -f ./Dockerfile .. --push`,
    )
    console.log('✅  Built and pushed image to ECR')
  }

  PULUMI_CONFIG_PASSPHRASE = await getSSMParameter(
    'pulumi-state-config-passphrase',
  )

  // Not on preview. `index.ts` calls `createGrafanaResources` only when
  // `environment !== 'preview'`, so a preview run constructs no Grafana
  // provider and these two values are never read. Fetching them anyway pulls
  // two live credentials, decrypted, onto a path whose Pulumi program comes
  // from the pull request. Skipping the fetch is what lets the PR preview
  // role hold no SSM grant for them at all.
  if (env !== 'preview') {
    GRAFANA_AUTH = await getSSMParameter('grafana-shared-service-account-token')
    GRAFANA_SM_ACCESS_TOKEN = await getSSMParameter('grafana-sm-access-token')
  }

  // In CI, every setup pulumi command must keep both stdout AND stderr fully
  // silenced. The infrastructure-diffs workflow runs the diff with
  // `> /tmp/preview-$env.json 2>&1`, so any stream a child process inherits
  // ends up in the JSON file and breaks jq parsing. Pulumi setup commands
  // write success/configuration lines (the original culprit, fixed by
  // ignoring stdout) and occasionally backend-state warnings to stderr; both
  // need to go to /dev/null in CI.
  //
  // The trade-off: if a setup command fails in CI we lose pulumi's underlying
  // error message. The `try/catch` in `run()` still surfaces the failed
  // command and exit code via console.error, so the workflow log will still
  // show *that* a command failed, just not pulumi's specific reason. A
  // failed setup is also rare (these are non-mutating reads + idempotent
  // config writes). Worth it to keep CI green.
  const setupStdio: ExecSyncOptions['stdio'] = process.env.CI
    ? ['inherit', 'ignore', 'ignore']
    : 'inherit'

  run('pulumi login s3://goodparty-iac-state', { stdio: setupStdio })
  run(`pulumi stack select ${stack} --create`, { stdio: setupStdio })

  // One `set-all` rather than a `pulumi config set` per key: each call is a
  // separate CLI start, and the dozen of them added ~10s to every deploy.
  // `--path` is what lets the defaultTags keys address into the tags map; for
  // the flat keys it is a no-op.
  const config: Record<string, string> = {
    'aws:region': AWS_REGION,
    environment: env,
    imageUri,
    'grafana:url': 'https://goodparty.grafana.net',
    // Grafana's app-platform APIs address resources by namespace, and the
    // provider builds that as `stacks-<stackId>`. Left unset, its autodiscovery
    // falls back to `default` — the namespace a self-hosted Grafana uses — and
    // Grafana Cloud rejects every write to it as a bare HTTP 403, with no hint
    // that the namespace is what it objected to. Only the newer resource kinds
    // go through that API, which is why the legacy alert rules provision fine
    // without this and the recording rules do not.
    'grafana:stackId': String(GRAFANA_STACK_ID),
    'grafana:smUrl': 'https://synthetic-monitoring-api-us-east-3.grafana.net',
    ...(env === 'preview'
      ? { prNumber: String(process.env.GITHUB_PR_NUMBER) }
      : {}),
    'aws:defaultTags.tags.Environment': env,
    'aws:defaultTags.tags.Project': 'gp-api',
  }
  run(
    `pulumi config set-all --path ${Object.entries(config)
      .map(([key, value]) => `--plaintext '${key}=${value}'`)
      .join(' ')}`,
    { stdio: setupStdio },
  )
}

yargs(hideBin(process.argv))
  .scriptName('infra')
  .usage('$0 <command> <environment>')
  .command(
    'diff <environment>',
    'Show infrastructure changes without deploying',
    (yargs) =>
      yargs
        .positional('environment', {
          describe: 'Target environment',
          choices: ENVIRONMENTS,
          demandOption: true,
        })
        .option('json', {
          describe: 'Output as JSON',
          type: 'boolean',
          default: false,
        }),
    async (argv) => {
      await setupStack(argv.environment)
      // In CI, the `--json` variant is consumed by jq (see
      // .github/workflows/infrastructure-diffs.yml). The workflow redirects
      // with `> file 2>&1`, so any byte we let into stderr lands in the
      // JSON file and breaks jq parsing. Two sources to silence:
      //   1. pulumi's own stderr (progress lines, warnings).
      //   2. our `run()` wrapper's "Command failed: ..." console.error,
      //      which fires when pulumi exits non-zero (and pulumi exits
      //      non-zero whenever the preview surfaces ANY error in
      //      .diagnostics, even though the JSON it emits is well-formed
      //      and complete).
      // The workflow already inspects .diagnostics for errors and prints
      // them in the PR comment (infrastructure-diffs.yml:66), so we're
      // not losing information.
      const isJsonInCi = argv.json && Boolean(process.env.CI)
      const refresh =
        argv.environment === 'prod' && process.env.CI
          ? ''
          : ' --refresh --run-program'
      run(`pulumi preview ${argv.json ? '--json' : '--diff'}${refresh}`, {
        stdio: isJsonInCi ? ['inherit', 'inherit', 'ignore'] : 'inherit',
        silentOnFailure: isJsonInCi,
      })
    },
  )
  .command(
    'deploy <environment>',
    'Deploy infrastructure changes',
    (yargs) =>
      yargs.positional('environment', {
        describe: 'Target environment',
        choices: ENVIRONMENTS,
        demandOption: true,
      }),
    async (argv) => {
      await setupStack(argv.environment)
      if (argv.environment !== 'preview') {
        const secretValues = await checkSecretKeys(argv.environment)
        await verifyMarketingRevalidateSecret(argv.environment, secretValues)
      }
      if (process.env.CI) {
        // Preview stacks still skip planning, but v7 must refresh existing
        // queue state before applying to avoid an empty SetQueueAttributes.
        const skipPreview =
          argv.environment === 'preview' ? ' --skip-preview' : ''
        run(`pulumi up --diff --yes --refresh --run-program${skipPreview}`)
      } else {
        run('pulumi up --diff --refresh --run-program')
      }
    },
  )
  .command(
    'refresh <environment>',
    'Refresh the Pulumi stack',
    (yargs) =>
      yargs.positional('environment', {
        describe: 'Target environment',
        choices: ENVIRONMENTS,
        demandOption: true,
      }),
    async (argv) => {
      // We don't need an image URI to refresh, so we'll just use a placeholder
      process.env.IMAGE_URI = 'placeholder'
      await setupStack(argv.environment)
      run('pulumi refresh --diff --run-program')
    },
  )
  .demandCommand(1, 'You must specify a command')
  .strict()
  .help()
  .parse()
