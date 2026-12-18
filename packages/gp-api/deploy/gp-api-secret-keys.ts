// The keys of `GP_API_DEV` and `GP_API_PROD` that the task definition
// injects. Declared here so the Pulumi program never reads either secret's
// value, which is what lets a pull request's `pulumi preview` run without
// `secretsmanager:GetSecretValue`. `infra-cli.ts` checks the live secret
// against this list on every dev and prod deploy. Previews use the dev list
// minus the Grafana Cloud token, so a preview sends nothing to Grafana: each
// PR stack otherwise exports its own copy of every series. They also leave out
// the case scout's Delegate webhook URL and signing secret: a preview runs any
// open pull request's code and never sends, so it must not hold the key that
// signs a handoff. The Scale to Win secret is dev and prod: dev's belongs to
// the S2W sandbox account, prod's to the main account. Previews leave it out,
// since a preview runs any open pull request's code.
// Previews use the dev Fireworks key for agent evals.
//
// Credentials only (docs/adr/2026-12-18-gp-api-secrets-hold-credentials-only.md).
// A hostname, URL, bucket name, ids, a publishable key or a flag is a task
// definition env var in index.ts, not a key here.
const SHARED = [
  'AMPLITUDE_EXPERIMENT_DEPLOYMENT_KEY',
  'ASHBY_KEY',
  'AUTH_SECRET',
  'BALLOT_READY_KEY',
  'BRAVE_API_KEY',
  'CALLHUB_API_KEY',
  'CASE_SCOUT_DELEGATE_WEBHOOK_SECRET',
  'CASE_SCOUT_DELEGATE_WEBHOOK_URL',
  'CLERK_SECRET_KEY',
  'CONTENTFUL_ACCESS_TOKEN',
  'DATABRICKS_CLIENT_SECRET',
  'DB_PASSWORD',
  'ELECTION_DATABASE_URL',
  'EMAIL_UNSUBSCRIBE_SIGNING_KEY',
  'FIREWORKS_API_KEY',
  'FORWARDEMAIL_API_TOKEN',
  'FULLSTORY_API_KEY',
  'GEOAPIFY_API_KEY',
  'GOOGLE_API_KEY',
  'GP_API_MACHINE_SECRET',
  'INBOUND_DOMAIN_EMAIL_WEBHOOK_SECRET',
  'L2_DATA_KEY',
  'MAILGUN_API_KEY',
  'MARKETING_REVALIDATE_SECRET',
  'NEW_RELIC_LICENSE_KEY',
  'OPEN_AI_KEY',
  'OTEL_EXPORTER_OTLP_HEADERS',
  'PEERLY_MD5_EMAIL',
  'PEERLY_MD5_PASSWORD',
  'PEOPLE_DATABRICKS_CLIENT_SECRET',
  'RUMBLE_APP_API_KEY',
  'SEGMENT_WRITE_KEY',
  'SLACK_APP_BOT_TOKEN',
  'SLACK_BOT_10DLC_COMPLIANCE_CHANNEL_TOKEN',
  'SLACK_BOT_DEV_CHANNEL_TOKEN',
  'SLACK_BOT_FEEDBACK_CHANNEL_TOKEN',
  'SLACK_BOT_PATH_TO_VICTORY_CHANNEL_TOKEN',
  'SLACK_BOT_PATH_TO_VICTORY_ISSUES_CHANNEL_TOKEN',
  'SLACK_BOT_POLITICS_CHANNEL_TOKEN',
  'SLACK_CAS_CLICKUP_TASKS_CHANNEL_TOKEN',
  'SLACK_USER_FEEDBACK_CHANNEL_TOKEN',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBSOCKET_SECRET',
  'TAVILY_API_KEY',
  'TOGETHER_AI_KEY',
  'VERCEL_TOKEN',
  'VOTER_DB_PASSWORD',
  'WIN_DATABRICKS_CLIENT_SECRET',
] as const

const NOT_ON_PREVIEW: readonly string[] = [
  'CASE_SCOUT_DELEGATE_WEBHOOK_SECRET',
  'CASE_SCOUT_DELEGATE_WEBHOOK_URL',
  'OTEL_EXPORTER_OTLP_HEADERS',
  'S2W_API_KEY_SECRET',
]

const DEV = [...SHARED, 'CLERK_WEBHOOK_SECRET', 'S2W_API_KEY_SECRET']

export const GP_API_SECRET_KEYS: Record<
  'preview' | 'dev' | 'prod',
  readonly string[]
> = {
  preview: DEV.filter((key) => !NOT_ON_PREVIEW.includes(key)),
  dev: DEV,
  prod: [
    ...SHARED,
    'HUBSPOT_TOKEN',
    'S2W_API_KEY_SECRET',
    'SLACK_SHARED_PEERLY_10DLC_CHANNEL_TOKEN',
  ],
}
