import { z } from 'zod'

// The single source of truth for "what env vars does gp-api read". Every
// name here is grepped straight from `process.env` reads under `src/`
// (plus a handful resolved through a `<PREFIX>SUFFIX` indirection — see the
// Databricks section below — that a literal grep can't see) and reconciled
// against `.env.example`. Bare Node import only: no Nest, no Prisma (the
// Prisma client loads `.env` on import and has broken env-gated tests
// before), so this can be required from a plain script or a CI check.
//
// Tiers describe what SHOULD gate boot. `./env.ts`'s `resolveEnvVar` is the
// resolution helper degradable vendor sites consume (ENG-11195) — see e.g.
// vendors/vercel/services/vercel.service.ts for the pattern. A few
// `requireEnv()` import-time throws on `optional`/`degradable` vars remain
// outside that inventory (e.g. vendors/stripe/services/stripe.service.ts's own
// STRIPE_SECRET_KEY / STRIPE_WEBSOCKET_SECRET / WEBAPP_ROOT_URL checks) —
// migrating those is still a separate piece of work.
//
// - required    — boot should fail fast without it.
// - degradable  — missing/placeholder disables one named feature surface.
// - optional    — a setting, tunable, or vendor key with no boot dependency.
export type EnvVarTier = 'required' | 'degradable' | 'optional'

export type EnvVarSpec = {
  tier: EnvVarTier
  // Required on every `degradable` entry: the feature surface that goes
  // dark when this var is absent or left at its placeholder.
  feature?: string
  // The sentinel `.env.example` ships for this var, e.g. Amplitude's
  // `some_key` convention (features.service.ts) that a service can compare
  // its live value against to detect "never configured".
  placeholder?: string
  // The value the reading code falls back to when unset, where one exists.
  default?: string
}

export const ENV_VAR_CONTRACT: Record<string, EnvVarSpec> = {
  // --- Required: boot fails fast without these ------------------------
  DATABASE_URL: { tier: 'required' },
  CORS_ORIGIN: { tier: 'required' },
  AUTH_SECRET: { tier: 'required' },
  CLERK_PUBLISHABLE_KEY: { tier: 'required' },
  CLERK_SECRET_KEY: { tier: 'required' },
  GP_API_MACHINE_SECRET: { tier: 'required' },
  AGENT_MCP_TOKEN_SECRET: { tier: 'required' },

  // --- Degradable: vendor clusters, feature dark without them ----------
  VERCEL_TOKEN: { tier: 'degradable', feature: 'candidate-domains' },
  VERCEL_PROJECT_ID: { tier: 'degradable', feature: 'candidate-domains' },
  VERCEL_TEAM_ID: { tier: 'degradable', feature: 'candidate-domains' },

  FORWARDEMAIL_API_TOKEN: {
    tier: 'degradable',
    feature: 'campaign-email-forwarding',
  },
  FORWARDEMAIL_BASE_URL: {
    tier: 'degradable',
    feature: 'campaign-email-forwarding',
  },
  // Signs the unsubscribe links in outreach email. Without it the send
  // sweep sends nothing.
  EMAIL_UNSUBSCRIBE_SIGNING_KEY: {
    tier: 'degradable',
    feature: 'email-outreach-sending',
  },

  // The SNS topic that delivers replies to outreach email. The webhook
  // accepts messages from this topic only.
  EMAIL_INBOUND_TOPIC_ARN: {
    tier: 'degradable',
    feature: 'email-outreach-replies',
  },

  // The only bucket the reply handler reads inbound mail from.
  EMAIL_INBOUND_BUCKET: {
    tier: 'degradable',
    feature: 'email-outreach-replies',
  },

  // The bucket SES's Firehose destination writes per-email events to. Unset,
  // the event sweep does nothing.
  SES_EVENTS_BUCKET: {
    tier: 'degradable',
    feature: 'email-outreach-delivery-tracking',
  },

  PEERLY_MD5_EMAIL: { tier: 'degradable', feature: 'peerly-texting' },
  PEERLY_MD5_PASSWORD: { tier: 'degradable', feature: 'peerly-texting' },
  PEERLY_API_BASE_URL: { tier: 'degradable', feature: 'peerly-texting' },
  PEERLY_ACCOUNT_NUMBER: { tier: 'degradable', feature: 'peerly-texting' },
  PEERLY_HTTP_TIMEOUT: {
    tier: 'degradable',
    feature: 'peerly-texting',
    default: '60000',
  },
  EXPLICITLY_LOG_PEERLY_TOKEN: {
    tier: 'degradable',
    feature: 'peerly-texting',
    default: 'false',
  },

  GOOGLE_API_KEY: { tier: 'degradable', feature: 'google-services' },
  GEMINI_API_KEY: { tier: 'degradable', feature: 'google-services' },

  SLACK_APP_ID: { tier: 'degradable', feature: 'slack-notifications' },
  SLACK_APP_BOT_TOKEN: { tier: 'degradable', feature: 'slack-notifications' },
  SLACK_BOT_DEV_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_DEV_CHANNEL_TOKEN: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_POLITICS_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_POLITICS_CHANNEL_TOKEN: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_FEEDBACK_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_FEEDBACK_CHANNEL_TOKEN: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_USER_FEEDBACK_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_USER_FEEDBACK_CHANNEL_TOKEN: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_10DLC_COMPLIANCE_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_10DLC_COMPLIANCE_CHANNEL_TOKEN: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_TEVYN_API_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_BOT_TEVYN_API_CHANNEL_TOKEN: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_CAS_CLICKUP_TASKS_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_CAS_CLICKUP_TASKS_CHANNEL_TOKEN: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },
  SLACK_SHARED_PEERLY_10DLC_CHANNEL_ID: {
    tier: 'degradable',
    feature: 'slack-notifications',
  },

  STRIPE_WEBSOCKET_SECRET: { tier: 'degradable', feature: 'stripe-webhooks' },

  // The `server-` key of gp-api's own `gp-api` Experiment deployment, not the
  // Project API Key: Amplitude's API cannot attach a flag to the Project API
  // Key deployment, so a flag created through the API or MCP would never
  // serve here.
  AMPLITUDE_EXPERIMENT_DEPLOYMENT_KEY: {
    tier: 'degradable',
    feature: 'feature-flags',
    placeholder: 'some_key',
  },

  // LlmService only checks presence, so the .env.example placeholder boots
  // fine and every chat then 401s. Declaring it lets setup name the gap.
  ANTHROPIC_API_KEY: {
    tier: 'degradable',
    feature: 'ai-chat',
    placeholder: 'your-anthropic-key',
  },

  // ballotReady.service throws at import when unset, so the placeholder is
  // what boots a laptop, and onboarding's office step then 401s on it.
  BALLOT_READY_KEY: {
    tier: 'degradable',
    feature: 'office-search',
    placeholder: 'key',
  },

  // Secrets Manager id of the curated local-dev bundle POST /v1/dev-env/
  // bundle vends. Set on the dev deploy only; unset everywhere else, which
  // is what keeps vending dark rather than failing boot before the secret
  // exists.
  LOCAL_DEV_ENV_SECRET_ID: {
    tier: 'degradable',
    feature: 'dev-env-vending',
  },

  // Private bucket holding the local election seed POST /v1/dev-env/
  // election-seed hands out. Dev deploy only, like the secret above.
  LOCAL_ELECTION_SEED_BUCKET: {
    tier: 'degradable',
    feature: 'dev-env-vending',
  },

  // The trio behind resolvePeopleDbxConfig(); PEOPLE_DATABRICKS_API_KEY is
  // the local personal-access-token alternative to the OAuth pair, same
  // feature. Read via a keyed-constant `process.env[WAREHOUSE_ID_ENV]`
  // indirection in peopleDb/databricks/peopleDbx.config.ts, not a literal
  // `process.env.X` — a plain grep misses these.
  PEOPLE_DATABRICKS_WAREHOUSE_ID: {
    tier: 'degradable',
    feature: 'voter-data-databricks',
  },
  PEOPLE_DATABRICKS_CLIENT_ID: {
    tier: 'degradable',
    feature: 'voter-data-databricks',
  },
  PEOPLE_DATABRICKS_CLIENT_SECRET: {
    tier: 'degradable',
    feature: 'voter-data-databricks',
  },
  PEOPLE_DATABRICKS_API_KEY: {
    tier: 'degradable',
    feature: 'voter-data-databricks',
  },

  // The election-db client connects fail-soft (electionDb.service.ts), so
  // gp-api boots without it and every election read throws at request time.
  // The deploy entrypoint's migration step is what fails a deploy without it.
  ELECTION_DATABASE_URL: { tier: 'degradable', feature: 'election-data' },

  // --- Optional: everything else ---------------------------------------
  CLERK_JWT_KEY: { tier: 'optional' },
  PYROSCOPE_ENABLED: { tier: 'optional', default: 'false' },
  NODE_ENV: { tier: 'optional' },
  LOG_LEVEL: { tier: 'optional', default: 'debug' },
  ENABLE_QUERY_LOGGING: { tier: 'optional', default: 'false' },
  PORT: { tier: 'optional', default: '3000' },
  HOST: { tier: 'optional', default: 'localhost' },
  GIT_SHA: { tier: 'optional' },
  IS_PREVIEW: { tier: 'optional' },
  MAX_STRING_LENGTH: { tier: 'optional' },

  WEBAPP_ROOT_URL: { tier: 'optional' },
  APP_ROOT_URL: { tier: 'optional' },
  ASSET_DOMAIN: { tier: 'optional' },
  PUBLIC_API_URL: { tier: 'optional' },
  API_PUBLIC_ROOT_URL: { tier: 'optional' },
  GP_ADMIN_BASE_URL: { tier: 'optional' },
  MARKETING_REVALIDATE_SECRET: { tier: 'optional' },
  MARKETING_REVALIDATE_URL: { tier: 'optional' },

  CLERK_AUTHORIZED_PARTIES: { tier: 'optional' },
  CLERK_API_TIMEOUT_MS: { tier: 'optional' },
  VERCEL_OIDC_ALLOWED_PROJECTS: { tier: 'optional' },
  VERCEL_OIDC_ADMIN_PROJECTS: { tier: 'optional' },
  GITHUB_OIDC_ALLOWED_WORKFLOWS: { tier: 'optional' },

  AWS_REGION: { tier: 'optional', default: 'us-west-2' },
  // Not read via `process.env.X` in our own code — the AWS SDK's default
  // credential provider chain picks these up for every S3/SQS/Textract/
  // Polly client we construct. Documented here so `.env.example` stays
  // complete for local dev.
  AWS_ACCESS_KEY_ID: { tier: 'optional' },
  AWS_SECRET_ACCESS_KEY: { tier: 'optional' },
  SQS_QUEUE: { tier: 'optional' },
  SQS_QUEUE_BASE_URL: { tier: 'optional' },

  CONTENTFUL_SPACE_ID: { tier: 'optional' },
  CONTENTFUL_ACCESS_TOKEN: { tier: 'optional' },

  HUBSPOT_TOKEN: { tier: 'optional' },
  HUBSPOT_OFFICE_HOLDER_SYNC_ENABLED: { tier: 'optional' },
  HUBSPOT_OFFICE_HOLDER_OBJECT_TYPE_ID: { tier: 'optional' },
  HUBSPOT_OFFICE_HOLDER_CONTACT_ASSOCIATION_TYPE_ID: { tier: 'optional' },
  HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID: { tier: 'optional' },

  MAILGUN_API_KEY: { tier: 'optional' },
  MAILGUN_INTERCEPT_EMAIL: { tier: 'optional' },
  TRACK_MAILGUN_EMAILS: { tier: 'optional', default: 'false' },
  PCT_DISTRICTZIP_TO_ZIP_THRESHOLD: { tier: 'optional', default: '0.005' },

  AI_MODELS: { tier: 'optional' },
  AI_FALLBACK_MODEL: { tier: 'optional' },
  // Not read directly by our code; the `ai` SDK's provider registry checks
  // this name automatically when resolving a together.ai-hosted model id
  // out of AI_MODELS. Stubbed out in llm.service tests to keep them
  // deterministic regardless of the host's ambient env.
  TOGETHER_AI_KEY: { tier: 'optional' },
  BRAINTRUST_API_KEY: { tier: 'optional' },

  GEOAPIFY_API_KEY: { tier: 'optional' },
  BRAVE_API_KEY: { tier: 'optional' },
  SEGMENT_WRITE_KEY: { tier: 'optional' },

  STRIPE_SECRET_KEY: { tier: 'optional' },

  CALLHUB_API_KEY: { tier: 'optional' },
  CALLHUB_API_BASE_URL: {
    tier: 'optional',
    default: 'https://api-na1.callhub.io',
  },
  CALLHUB_HTTP_TIMEOUT: { tier: 'optional', default: '30000' },
  CALLHUB_VB_CALLS_PER_MINUTE: { tier: 'optional', default: '120' },

  // Scale to Win Text API. Dev only, for the S2W sandbox account, until the
  // main account has API access. Prod, preview and tests run without them,
  // so the client asserts these at first use, never at boot.
  S2W_API_KEY_ID: { tier: 'optional' },
  S2W_API_KEY_SECRET: { tier: 'optional' },
  S2W_SUBACCOUNT_ID: { tier: 'optional' },
  // The staff phone a built panel wave's preview text goes to. Not secret.
  // Unset skips the preview.
  S2W_PREVIEW_PHONE: { tier: 'optional' },
  // Every panel wave's sending number, ahead of sendingNumbers.config.ts.
  // Dev only: the S2W sandbox owns none of the prod numbers. Not secret.
  S2W_SENDING_NUMBER: { tier: 'optional' },

  ENABLE_DOMAIN_PURCHASE: { tier: 'optional', default: 'false' },

  CAMPAIGN_PLAN_SHARES_BUCKET: { tier: 'optional' },

  AGENT_DISPATCH_QUEUE_NAME: { tier: 'optional' },
  AGENT_RUN_INPUTS_BUCKET: { tier: 'optional' },

  // Read only by seed/seed.ts, outside src/ — kept here so the contract
  // stays a complete match against .env.example.
  SKIP_MTFCC_SEED: { tier: 'optional', default: 'false' },

  // Read only by scripts/setup/lib/cli.ts, outside src/ — a dedicated
  // local-setup Clerk dev machine's secret, used to mint a per-run M2M token
  // for calling this package's own test-fixtures endpoints from
  // `npm run setup`. Kept here so the contract stays a complete match
  // against .env.example; absent = setup.sh's login-seeding step skips.
  LOCAL_SETUP_CLERK_MACHINE_SECRET: { tier: 'optional' },

  WINNERS_ELECTION_YEAR: { tier: 'optional', default: '2024' },

  ROBOCALL_AUDIO_BUCKET: { tier: 'optional' },
  ROBOCALL_TEST_OVERRIDE_NUMBER: { tier: 'optional' },
  // The free election-eve robocall offer's Stripe coupon. Unset hides the
  // offer, which is how prod stays dark until the live coupon exists.
  ROBOCALL_FREE_OFFER_COUPON_ID: { tier: 'optional' },
  SERVE_ANALYSIS_BUCKET_NAME: { tier: 'optional' },
  // Issue capture synthesis (constituentFeedback/). Unset means the
  // deployed pipeline; `mock` keeps everything in-process.
  FEEDBACK_SYNTHESIS_ENGINE: { tier: 'optional', default: 'pipeline' },
  FEEDBACK_SYNTHESIS_MOCK_GROUPING: { tier: 'optional', default: 'llm' },
  // Issue capture's offline memos (speech/services/transcribeFile.service.ts).
  // Unset means S3 and batch Transcribe; `mock` keeps both on the laptop.
  SPEECH_TRANSCRIBE_FILE_MODE: { tier: 'optional', default: 'aws' },
  TEVYN_POLL_CSVS_BUCKET: { tier: 'optional' },
  // Intentionally unset in every environment: falls back to
  // TEVYN_POLL_CSVS_BUCKET above (see outreachTextDelivery.service.ts).
  OUTREACH_TEXT_CSVS_BUCKET: { tier: 'optional' },
  ZIP_TO_AREA_CODE_BUCKET: { tier: 'optional' },
  MEETING_PIPELINE_BUCKET: { tier: 'optional' },
  ANNOTATION_ATTACHMENTS_BUCKET: { tier: 'optional' },
  CHAT_ATTACHMENTS_BUCKET: { tier: 'optional' },
  // Original CSVs from Import contacts (src/contactUploads/AGENTS.md).
  CONTACT_UPLOADS_BUCKET: { tier: 'optional' },
  // The dbt view the people reads join for orgs with serve-import-contacts
  // on; dev reads the view over the dev federated catalog.
  PEOPLE_DBX_CONTACT_OVERLAY_VIEW: {
    tier: 'optional',
    default: 'gp_api_contact_overlay',
  },
  // The same overlay for the Serve agents' mart, keyed by voter_key.
  SERVE_AGENT_CONTACT_OVERLAY_VIEW: {
    tier: 'optional',
    default: 'serve_agent_contact_overlay',
  },
  // The same overlay for the Win Campaign Manager's mart.
  WIN_AGENT_CONTACT_OVERLAY_VIEW: {
    tier: 'optional',
    default: 'win_agent_contact_overlay',
  },
  // Resident comments for the Serve welcome's map, as catalog.schema.table.
  // A sandbox table until the data team publishes it; the read answers
  // empty while the people identity cannot select from it.
  RESIDENT_VOICES_TABLE: {
    tier: 'optional',
    default: 'goodparty_data_catalog.sandbox.pro_district_resident_voices',
  },
  // How long that read may take before the welcome goes on without the map.
  RESIDENT_VOICES_TIMEOUT_MS: { tier: 'optional', default: '4000' },

  CAMPAIGN_TRACKER_AUTOMATION_ENABLED: { tier: 'optional' },
  MEETINGS_AUTOMATION_ENABLED: { tier: 'optional' },
  // Experiment ids that run on gp-api's own agents (src/agents) instead of
  // the PMF Engine, comma-separated. Unset sends every one to the PMF Engine.
  AGENTS_ON_GP_API: { tier: 'optional' },
  ORDINANCES_AUTOMATION_ENABLED: { tier: 'optional' },
  CAMPAIGN_MANAGER_DATE_CHECK_LINE_ENABLED: { tier: 'optional' },
  ORDINANCE_RESOLVE_TIMEOUT_MS: { tier: 'optional' },
  // The nightly case scout (src/caseScout/AGENTS.md): the bucket name, the
  // caps, the first night's window, the on switch and the switch that sends
  // the night to Delegate.
  CASE_SCOUT_ENABLED: { tier: 'optional', default: 'false' },
  CASE_SCOUT_SEND_TO_DELEGATE: { tier: 'optional', default: 'false' },
  CASE_SCOUT_BUCKET: { tier: 'optional' },
  CASE_SCOUT_SPEND_CAP_USD: { tier: 'optional', default: '50' },
  CASE_SCOUT_SESSION_CAP: { tier: 'optional', default: '75' },
  // Unset, the nightly draft cap follows the merge-share ladder.
  CASE_SCOUT_NIGHTLY_CAP: { tier: 'optional' },
  CASE_SCOUT_FIRST_NIGHT_WINDOW_HOURS: { tier: 'optional', default: '24' },
  // Secrets, read only when CASE_SCOUT_SEND_TO_DELEGATE is on.
  CASE_SCOUT_DELEGATE_WEBHOOK_URL: {
    tier: 'degradable',
    feature: 'case-scout-delegate-handoff',
  },
  CASE_SCOUT_DELEGATE_WEBHOOK_SECRET: {
    tier: 'degradable',
    feature: 'case-scout-delegate-handoff',
  },
  // Decision models (src/decisionModels/AGENTS.md). Gemini reuses
  // GEMINI_API_KEY; TYPESAFE_API_KEY is in no secret store yet, so the
  // typesafe provider fails as not_configured until one is wired.
  DECISION_MODEL_PROVIDER: { tier: 'optional', default: 'gemini' },
  DECISION_MODEL_ID: { tier: 'optional' },
  TYPESAFE_API_KEY: { tier: 'optional' },
  // Logs a decision model's reading of each ingested text reply beside the
  // regex's. Changes nothing stored or shown. Off unless "true".
  REPLY_INTENT_DECISION_SHADOW: { tier: 'optional', default: 'false' },

  CV_SCAN_PROFILE_SPACING_MS: { tier: 'optional' },
  CV_SCAN_RETRIEVE_SPACING_MS: { tier: 'optional' },
  DETAIL_FAILED_RETRY_COOLDOWN_MS: { tier: 'optional' },
  DETAIL_OUTSTANDING_RETRY_COOLDOWN_MS: { tier: 'optional' },
  OWNER_CACHE_TTL_MS: { tier: 'optional' },
  QUEUE_JOBS_CACHE_TTL_MS: { tier: 'optional' },
  ROBOCALL_SEND_LAUNCH_SPACING_MS: { tier: 'optional' },
  ROBOCALL_SEND_MAX_PER_SWEEP: { tier: 'optional' },
  SESSIONS_FLUSH_INTERVAL_MS: { tier: 'optional' },
  TEST_SEND_COOLDOWN_MS: { tier: 'optional' },
  VENDOR_READ_TIMEOUT_MS: { tier: 'optional' },
  // Routes vendor HTTP clients at in-process mocks instead of live APIs.
  // Accepted values: 'live' | 'mock'. Default logic lives in
  // appEnvironment.util.ts — absent (local/test), 'preview', or 'dev' →
  // mock; 'prod' → always live (never overridable). A Docker-built dev or
  // preview refuses 'live' at startup (assertVendorModeBoot), so only a
  // local process sets it (see docs/vendor-mock-dev.md).
  VENDOR_MODE: { tier: 'optional' },
  // Comma list of vendors that call their live API while VENDOR_MODE is
  // mock. Read on dev only, so a preview or test never reaches a vendor.
  // peerly, vercel and route53 are refused at startup on a Docker-built dev.
  LIVE_VENDORS: { tier: 'optional' },
  // One known approved Peerly identity id for the nightly vendor drift probe's
  // get_usecases call (vendors/vendorDriftProbe.service.ts). An id, not a
  // credential. Unset skips that one probe with a note.
  DRIFT_PROBE_PEERLY_IDENTITY_ID: { tier: 'optional' },
  // A Scale to Win campaign id (a template) the drift probe reads with GET.
  // An id, not a credential. Unset skips that probe with a note.
  DRIFT_PROBE_S2W_CAMPAIGN_ID: { tier: 'optional' },

  // Set per-deploy by deploy/index.ts to 'preview' | 'dev' | 'prod'. Also
  // drives IS_PROD_DEPLOY / IS_NON_PROD_DEPLOY in appEnvironment.util.ts —
  // the only reliable prod-vs-non-prod signal, since NODE_ENV is pinned to
  // 'production' in every Docker build.
  OTEL_SERVICE_ENVIRONMENT: { tier: 'optional', default: 'dev' },
  OTEL_EXPORTER_OTLP_HEADERS: { tier: 'optional' },
  OTEL_SERVICE_INSTANCE_ID: { tier: 'optional' },

  // The shared Serve credential (default prefix in
  // llm/tools/databricksConnection.ts's resolveDatabricksConnection()) and
  // Campaign Manager's dedicated identity (WIN_DATABRICKS_ prefix). Read via
  // `process.env[\`${prefix}SUFFIX\`]` template-literal indirection, not a
  // literal `process.env.X` — a plain grep misses these.
  DATABRICKS_SERVER_HOSTNAME: { tier: 'optional' },
  DATABRICKS_HTTP_PATH: { tier: 'optional' },
  DATABRICKS_CLIENT_ID: { tier: 'optional' },
  DATABRICKS_CLIENT_SECRET: { tier: 'optional' },
  DATABRICKS_API_KEY: { tier: 'optional' },
  WIN_DATABRICKS_SERVER_HOSTNAME: { tier: 'optional' },
  WIN_DATABRICKS_HTTP_PATH: { tier: 'optional' },
  WIN_DATABRICKS_CLIENT_ID: { tier: 'optional' },
  WIN_DATABRICKS_CLIENT_SECRET: { tier: 'optional' },
}

export const envSchema = z.object(
  Object.fromEntries(
    Object.entries(ENV_VAR_CONTRACT).map(([name, spec]) => [
      name,
      spec.tier === 'required' ? z.string().min(1) : z.string().optional(),
    ]),
  ),
)

export type EnvContract = z.infer<typeof envSchema>
