# Secrets

**You do not need AWS access to add, rotate, or wire up a secret.** Every secret
change is a code change in a PR. If you are about to ask a human for AWS
credentials, console access, or an IAM grant, stop and read this file — the answer
is in here, and the answer is never "get access".

## Never ask for AWS access

Agents must not ask for AWS credentials, an IAM user, a console login, or a
role grant, and must not ask a human to paste a secret value into chat, a PR, or a
ticket. No task in this repo requires holding a prod secret. Standing access to
prod secrets is the one thing we deliberately don't hand out — malware, a confused
agent, and a fat-fingered `update-secret` all do the same damage, and the point of
the setup below is that none of them can.

What to do instead: open the PR that does the declaring and the wiring (that is
95% of every secret change), then hand off the one step that needs an admin. The
[handoff](#the-one-step-that-needs-an-admin) is a single Slack message with a
fixed shape.

## Where secrets live

Each row is **one** AWS Secrets Manager secret holding a flat JSON object of
string keys. There is no per-key secret and no SSM parameter for app secrets.

| Secret                               | Consumed by                              | Environments         |
| ------------------------------------ | ---------------------------------------- | -------------------- |
| `GP_API_PROD` / `GP_API_DEV`         | gp-api ECS tasks                         | prod / dev + preview |
| `AI_SECRETS_PROD` / `AI_SECRETS_DEV` | gp-ai Terraform roots (Fargate + Lambda) | prod / dev           |
| `LOCAL_DEV_ENV`                      | laptops, via `POST /v1/dev-env/bundle`   | dev only             |

Preview stacks share the `*_DEV` secrets. gp-api omits the Grafana token,
Case Scout webhook credentials, and Scale to Win keys from previews. Previews
use the dev Fireworks key for agent evals. Deployed gp-api calls Claude on
Bedrock using the ECS task role, so its secret allowlist does not inject
the direct Anthropic key. Local and separate eval callers still manage
their own keys.

### `LOCAL_DEV_ENV`

The one blob that leaves the account by design. `npm run setup`'s GitHub
device-flow default (`docs/development.md`) calls the dev-only vending
endpoint, `POST /v1/dev-env/bundle` (`packages/gp-api/src/devEnv/AGENTS.md`),
which hands a verified `thegoodparty` GitHub org member the values for a
fresh laptop checkout — dev-grade only, never a prod credential, with one
read-only exception. It is keyed by package
(`{ "gp-api": { … }, "gp-webapp": { … }, "mcp": { … } }`). `mcp` holds the
Grafana MCP's Viewer token (`docs/mcp.md`), the one vended value that reads
prod data: Grafana's logs cover every environment. It is read-only, and the
vending audit line names who fetched it.

It is vendable **by construction**, not by a filter that could get it wrong:
the endpoint reads only this one secret, and `DECLARED_ENV_VARS` rejects any
key the blob holds that isn't declared in that package's env contract
(`ENV_VAR_CONTRACT` in `env.schema.ts`) — there is no code path that can leak
a key nobody meant to vend. Adding a vendable key is a reviewed edit to both
the secret and the receiving package's env contract, like any other secret
change.

**A key that lives in both `GP_API_DEV` and `LOCAL_DEV_ENV` rotates in both
places** — accepted tech debt, deliberately traded for that guarantee.

### The delegate swarm

The swarm that drives Scale to Win for agent-handled panel waves keeps its
secrets outside AWS, as global config in the swarm dashboard
(Settings > Secrets), and holds no gp-api credential.

| Key                                             | Used by                              |
| ----------------------------------------------- | ------------------------------------ |
| `S2W_USERNAME`, `S2W_PASSWORD`, `S2W_TOTP_SEED` | the Scale to Win login and 2FA       |
| `SLACK_BOT_TOKEN`                               | the hand-off scripts read #tevyn-api |

A person enters or rotates these in the dashboard. The Scale to Win login, TOTP
seed and backup codes are also kept in the team vault, which is where to recover
them. The swarm's S3 write to `agent-replies/` uses its EC2 instance role
(granted in the ops repo), not a stored key.

## Third-party register

Every row is a third party that holds one of our credentials or our data, and
the table is ordered by blast radius, worst first. A cell reading "not
established" is an open question, not a clean bill: treat an unknown as the
worst case until someone fills it in. The rows are also what a post-mortem
action can shrink, by narrowing a scope, shortening a lifetime or raising an
exit.

| Integration                                        | Data class it holds                                                                                                                                                                                       | Credential and scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Lifetime and who rotates                                                                                                                                                                                                                 | Blast radius: one compromised connection reaches, and what we rotate the next morning                                                                                                                                                                                                                                                                                                                                       | Exit cost                                                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| gp-api Postgres (`gp-api-db-prod`, Aurora)         | Product/usage, PII, contact records, financial, credentials. The product database: candidate and user accounts, password hashes, contacts, plan purchases and outreach payment holds, Peerly list tokens. | `DB_PASSWORD`, and `DB_USER` is the cluster's `masterUsername` (`gpuser`, `deploy/index.ts`). It is the master role, not a scoped one: every table, read and write.                                                                                                                                                                                                                                                                                                                                               | No expiry. The master password is not managed by Pulumi, so a rotation is a manual RDS change and then the admin handoff writes `GP_API_PROD` and `GP_API_DEV`.                                                                          | Every row of every table in prod, including the columns the Databricks federation role is denied (`user.password`, `peerly_phone_list.token`). Next morning: rotate the master password, write it to both blobs, cycle the tasks, and read the RDS logs for the window.                                                                                                                                                     | None against the vendor: the cluster is ours. Leaving PostgreSQL is a dump and restore.                                      |
| Airbyte (data pipeline ingest)                     | Whatever its nine sources hold: voter file and L2, contact records, financial, product/usage (`packages/runbooks/books/platform-overview.md`).                                                            | not established. Neither this repo nor `gp-data-platform` holds Airbyte's connection config; the connections live in the Airbyte instance, and the sources they read are named in `platform-overview.md`.                                                                                                                                                                                                                                                                                                         | not established.                                                                                                                                                                                                                         | One workspace holds the source credentials for all nine systems at once, so compromising it reaches Stripe, HubSpot, Amplitude, the gp-api database and the L2 feed together. Next morning: every one of those source credentials is rotated, and which are OAuth grants rather than keys is not established.                                                                                                               | not established. Re-pointing nine sources is a pipeline rebuild.                                                             |
| Databricks                                         | Voter file, L2, PII: names, addresses, phones, party, turnout, modeled scores.                                                                                                                            | Three OAuth service principals, read-only by grant: `PEOPLE_DATABRICKS_CLIENT_ID` + `PEOPLE_DATABRICKS_CLIENT_SECRET` (`gp_api`, `mart_gp_api`), `DATABRICKS_CLIENT_ID` + `_SECRET` (`sp_serve_agent`), `WIN_DATABRICKS_CLIENT_ID` + `_SECRET` (`sp_win_agent`). The code also has a PAT fallback (`DATABRICKS_API_KEY`, `PEOPLE_DATABRICKS_API_KEY`), which the deploy does not inject: neither key is in the declared list. The identities are not interchangeable (`docs/databricks.md`).                      | No expiry on the client secret; the minted M2M tokens are short-lived. Rotated at Databricks, then the admin handoff. Who holds workspace admin is not established.                                                                      | `gp_api`'s secret reads the whole voter mart, 200M+ L2 records plus the census marts, for any district. It cannot write. Next morning: rotate that principal's secret, write `PEOPLE_DATABRICKS_CLIENT_SECRET` in both environments, cycle gp-api, and read the warehouse query history for the window.                                                                                                                     | High. Every SQL builder, the district-column contract and the mart's column names are written against this workspace.        |
| L2 Political (voter file supplier)                 | Voter file, L2.                                                                                                                                                                                           | `L2_DATA_KEY`. Declared in `gp-api-secret-keys.ts` with no reader in the code today; the file arrives over SFTP into S3 and then Databricks (`platform-overview.md`), so what the key still unlocks at L2 is not established.                                                                                                                                                                                                                                                                                     | not established.                                                                                                                                                                                                                         | not established. If it is still a live export credential it reaches our paid voter-file downloads at L2, not our systems. Next morning: revoke it at L2, then delete the key.                                                                                                                                                                                                                                               | High. The file has to be re-exported, and every filter vocabulary and district column is written to L2's column names.       |
| Voter database (`VOTER_DB_PASSWORD`)               | not established. The name points at voter data; nothing in the repo reads it.                                                                                                                             | `VOTER_DB_PASSWORD`, in the shared list, so dev, prod and previews all inject it, with no reader in the code today. Which database it opens, and what that role can do, is not established.                                                                                                                                                                                                                                                                                                                       | not established.                                                                                                                                                                                                                         | not established. A database password nobody has recorded a target or a role for. Next morning starts with finding out what it opens, and revoking it if that answer is nothing.                                                                                                                                                                                                                                             | not established.                                                                                                             |
| Clerk (identity)                                   | PII (names, emails, phones) and credentials (sessions; passwords stay at Clerk).                                                                                                                          | `CLERK_SECRET_KEY`, the instance's backend secret key. The code calls `users`, `invitations`, `signInTokens`, `emailAddresses` and `actorTokens` (`vendors/clerk/`): the whole instance, read and write. gp-ai's autopilot task also holds `AUTOPILOT_MACHINE_SECRET`, a machine secret on the dev instance that mints its QA token at run start.                                                                                                                                                                 | No expiry; the admin handoff above.                                                                                                                                                                                                      | Sign-in and actor tokens mean a leaked key can mint a session as any user without a password, then read or rewrite every user record. That is takeover of any candidate account. Next morning: rotate the key and review recent sessions and invitations for anything we did not do.                                                                                                                                        | High. Every route's `SessionGuard`, the M2M guards and gp-admin's login are built on it.                                     |
| Stripe                                             | Financial: customers, payment intents, refunds, subscriptions, plan purchases.                                                                                                                            | `STRIPE_SECRET_KEY`, passed straight to `new Stripe(key)`. The code creates customers, payment intents, checkout sessions and refunds, and cancels subscriptions. Whether it is a restricted key, and what else the account holds, is not established.                                                                                                                                                                                                                                                            | No expiry; the admin handoff above.                                                                                                                                                                                                      | Every customer, charge, refund and subscription on the account: real refunds, cancelled subscriptions, customer PII. Next morning: roll the key and reconcile refunds and checkout sessions for the window.                                                                                                                                                                                                                 | High. Payment history and saved cards stay at Stripe.                                                                        |
| Peerly (P2P texting, 10DLC)                        | Contact records, PII: the voter names and cell phones we upload as phone lists.                                                                                                                           | `PEERLY_MD5_EMAIL`, `PEERLY_MD5_PASSWORD` and `PEERLY_ACCOUNT_NUMBER`: one account login for the whole account, with no per-campaign scoping. It reaches every identity, phone list, job and media file (`vendors/peerly/`).                                                                                                                                                                                                                                                                                      | The session JWT is re-minted from the login in process; the login has no expiry. A password change at Peerly, then the admin handoff.                                                                                                    | Every campaign's phone lists, every 10DLC identity (including submitting and approving them), and job creation and assignment, which is sending. Next morning: change the account password, re-check the TCR identities, and look for lists and jobs we did not create.                                                                                                                                                     | High. Audiences are re-exported and each campaign's 10DLC registration is redone.                                            |
| CallHub (phone banking)                            | Contact records, PII: the voter names and phone numbers uploaded as phonebooks, plus call results and the DNC list.                                                                                       | `CALLHUB_API_KEY`, in the shared list, so dev, prod and previews inject it. The code imports CSVs, builds phonebooks, creates campaigns and checks DNC (`vendors/callhub/`). Whether the key is bound to one account is not established.                                                                                                                                                                                                                                                                          | No expiry; the admin handoff above.                                                                                                                                                                                                      | Every phonebook and campaign on the account, and the ability to start calls to a list. Next morning: rotate the key, then read the account's campaigns for calls we did not start.                                                                                                                                                                                                                                          | Medium. Phonebooks are re-exported and campaigns rebuilt.                                                                    |
| Scale to Win (panel waves)                         | Contact records: constituent phone numbers on a wave, and their replies.                                                                                                                                  | Two independent credentials on the same account. gp-api's `S2W_API_KEY_ID`, `S2W_API_KEY_SECRET` and `S2W_SUBACCOUNT_ID` (`vendors/scaleToWin/`), in `GP_API_DEV` (the sandbox account) and `GP_API_PROD` (the main account), never on previews. The swarm's `S2W_USERNAME`, `S2W_PASSWORD` and `S2W_TOTP_SEED` in its dashboard: the login and its second factor. The API key's scopes at Scale to Win are not established, and the client can read them back from `GET /test-key` (`scaleToWinKey.service.ts`). | No expiry, on either. The API key rotates at Scale to Win, then the admin handoff writes `GP_API_PROD` and `GP_API_DEV`; the login rotates in the dashboard and the team vault. Both have to happen: rotating one leaves the other live. | Every wave's recipients and replies, the per-org sending numbers, and the ability to load a contact list, copy a template campaign, start it and send as us. Next morning: rotate the API key and the password together, the TOTP seed and the backup codes with them, because the seed alone defeats a password change, then read that subaccount's campaigns for sends we did not start.                                  | Medium. The swarm is re-pointed, but waves in flight have to be rebuilt.                                                     |
| Vercel (candidate sites, domains)                  | Product (the candidate sites) and whatever environment variables the team's projects hold.                                                                                                                | `VERCEL_TOKEN` beside `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID` (`vendors/vercel/`). The code attaches, verifies and removes project domains, buys domains through the registrar, and writes DNS records. The token's role at Vercel is not established.                                                                                                                                                                                                                                                           | No expiry; the admin handoff above.                                                                                                                                                                                                      | A team-scoped token reaches every project the team holds: change a candidate site's domains, buy domains, rewrite DNS. Whether it can read project environment variables, and so every secret those hold, is not established. Next morning: roll the token, audit domains and DNS, and check the registrar for purchases.                                                                                                   | Medium. The sites are Vercel projects, so leaving means a rebuild and moving DNS.                                            |
| GitHub App (the delegate App)                      | Our source code. No customer data.                                                                                                                                                                        | `GITHUB_APP_PRIVATE_KEY` in `AI_SECRETS_<ENV>` (`modules/autopilot-agent-fargate/main.tf`), which mints installation tokens for the App.                                                                                                                                                                                                                                                                                                                                                                          | The private key has no expiry; a minted token lasts an hour. Generate a new key in the App settings, then the admin handoff.                                                                                                             | An installation token reaches whatever the installation grants, which is at least code write and pull requests. The repositories and permissions on that installation are not established. Next morning: revoke the key and audit pushes and pull requests for the window.                                                                                                                                                  | Low. The App is ours; another App or a PAT replaces it.                                                                      |
| HubSpot (CRM)                                      | Contact records, PII: the users and campaigns synced to the CRM.                                                                                                                                          | `HUBSPOT_TOKEN`, prod only, a private-app token. The code reads and writes companies, contacts, owners and associations (`campaigns/services/crmCampaigns.service.ts`).                                                                                                                                                                                                                                                                                                                                           | No expiry; the admin handoff above.                                                                                                                                                                                                      | Read and rewrite the CRM's companies and contacts and their associations. Next morning: refresh the private-app token and diff the CRM against our own tables.                                                                                                                                                                                                                                                              | High. The CRM is the record of the relationship; leaving means exporting contacts and rebuilding the flows.                  |
| Slack                                              | Messages, and PII where feedback and support posts carry it.                                                                                                                                              | `SLACK_APP_BOT_TOKEN` for the app, plus one incoming-webhook token for each of six channels (`SLACK_*_CHANNEL_TOKEN`, `vendors/slack/slackService.config.ts`), so each token posts into one channel. Three channels post as the app through the Web API instead, one of them (`productChatsDigest`) with a channel id hard-coded in that config. `AUTOPILOT_SLACK_BOT_TOKEN` in `AI_SECRETS_<ENV>` is the gp-ai autopilot's own app, a separate token.                                                            | No expiry; the admin handoff above.                                                                                                                                                                                                      | One channel token posts into that channel only. The app token posts as the app into every channel it belongs to, the Peerly Slack Connect channel included. Reading history is not what these tokens are used for, and whether they can is not established. Next morning: rotate the app token and the affected webhooks.                                                                                                   | Low. Notifications are re-pointed.                                                                                           |
| Grafana Cloud (logs, metrics, traces)              | Product/usage, and PII as log lines carry it: request logs, contact and user identifiers inside messages, error payloads.                                                                                 | Ingest side, `OTEL_EXPORTER_OTLP_HEADERS`: the Grafana Cloud token gp-api exports with, left off previews so they send nothing (`deploy/AGENTS.md`). Read side, the MCP Viewer token vended in `LOCAL_DEV_ENV` (`docs/mcp.md`), which reads every environment and is read-only. The ingest token's scopes at Grafana Cloud are not established.                                                                                                                                                                   | No expiry on either. Rotate both at Grafana Cloud, then the admin handoff writes `GP_API_PROD` and `GP_API_DEV` for the ingest token and `LOCAL_DEV_ENV` for the Viewer token.                                                           | The ingest token writes metrics, logs and traces into our stack, which is enough to poison a dashboard or hide an incident, and to spend our retention. The Viewer token reads every environment, and log lines carry PII. Next morning: rotate both, and read the vending audit line for who fetched the bundle.                                                                                                           | Low. The exporter is one environment variable, and the dashboards and alert rules are code (`deploy/components/grafana.ts`). |
| AWS Bedrock (Claude inference)                     | Product/usage, and prompt text: gp-api's people-db tools return constituent rows, so PII and voter-file fields can reach a model in a prompt. Which fields actually do is not established.                | No stored key. gp-api signs with the ECS task role's ambient credentials (`defaultProvider()` in `llm/services/inferenceModels.ts`), and the role's `bedrock:InvokeModel*` statement reaches every foundation model plus the account's inference profiles (`deploy/index.ts`).                                                                                                                                                                                                                                    | No secret and no expiry: the credential lives as long as the task, so what changes it is the task role's policy.                                                                                                                         | Invoking any foundation model in the account, billed to us. It cannot read our data; a model only sees what a prompt carries. There is nothing to rotate the next morning, so the work goes into CloudTrail's `InvokeModel` history for calls that are not our tasks, and into narrowing the statement.                                                                                                                     | Medium. The model ids are AWS ids in `modelCatalog.ts`, and prompts and evals re-baseline.                                   |
| Fireworks (the second model in the chain)          | Product/usage, and prompt text: a Fireworks model sees the prompt a chat turn builds, including constituent rows a people-db tool returned. Which fields actually do is not established.                  | `FIREWORKS_API_KEY` in the shared list, so dev and prod each inject their own key (`deploy/AGENTS.md`), and previews use the dev key for agent evals. Its scopes at Fireworks are not established.                                                                                                                                                                                                                                                                                                                | No expiry; the admin handoff above.                                                                                                                                                                                                      | Inference on our Fireworks account, billed to us, and the prompt text of any turn that routes to that model. It cannot reach our systems: a model acts only through tool calls, which run as gp-api with gp-api's own credentials. Next morning: rotate that environment's key and read the usage for the window.                                                                                                           | Low. One entry in `modelCatalog.ts` plus the routes that name it; prompts and evals re-baseline.                             |
| Google Gemini (gp-api content, gp-ai clustering)   | Product/usage, and prompt text: a campaign story, a community issue or a local-news prompt in gp-api, and SMS poll replies or feedback text in gp-ai's clustering.                                        | `GEMINI_API_KEY`, injected in two places: gp-api from `GP_API_*`, and gp-ai's serve-analyze task from `AI_SECRETS_<ENV>` (`modules/serve-analyze-fargate/main.tf`). Its scopes at Google are not established.                                                                                                                                                                                                                                                                                                     | No expiry; a rotation writes both secrets.                                                                                                                                                                                               | Inference on our Google account, billed to us, and the text a prompt carries, including what constituents wrote. It cannot reach our systems: a model acts only through tool calls, which run as the service with that service's own credentials. Next morning: rotate the key and write both secrets.                                                                                                                      | Low. Each caller names a model id (`vendors/google/gemini.types.ts`), and prompts and evals re-baseline.                     |
| Anthropic (gp-ai autopilot)                        | Prompt text of an autopilot run: source code, ClickUp tickets and the run's own inputs. Whether a run can carry customer records is not established.                                                      | `ANTHROPIC_API_KEY` in `AI_SECRETS_<ENV>`, injected into the autopilot Fargate task (`modules/autopilot-agent-fargate/main.tf`), where Claude Code reads it. gp-api's deployed tasks do not get it: `gp-api-secret-keys.test.ts` asserts it is absent from that list, and deployed gp-api reaches Claude through Bedrock instead. Its role at Anthropic is not established.                                                                                                                                       | No expiry; the admin handoff above, writing `AI_SECRETS_<ENV>` rather than `GP_API_*`.                                                                                                                                                   | Inference on our Anthropic organization, and the prompt text of a run. The key itself cannot reach our systems; the model acts through that task's tools, and the task also holds the GitHub App private key, the Clerk machine secret, the ClickUp key and the autopilot Slack token, so the damage is bounded by what a tool call does in one run. Next morning: rotate the key and read that task's runs for the window. | Low. Another provider, or the task's own model choice.                                                                       |
| Amplitude (flags, product analytics)               | Product/usage, PII: email, name, phone and ZIP ride along as flag-evaluation traits.                                                                                                                      | `AMPLITUDE_EXPERIMENT_DEPLOYMENT_KEY`, the server key of gp-api's own Experiment deployment rather than a Project API Key (`env.schema.ts`), and `AMPLITUDE_MANAGEMENT_API_KEY` for the gp-ai autopilot.                                                                                                                                                                                                                                                                                                          | No expiry; the admin handoff above.                                                                                                                                                                                                      | The deployment key decides which flag variants gp-api serves and receives the traits above, so it can read our rollout rules and serve any variant on demand. Whether it can change a flag is not established. Next morning: rotate it and check that every rollout is the one we set.                                                                                                                                      | Low. Flags fall back to the repo-side defaults.                                                                              |
| Election database (`election-api-db-prod`, Aurora) | Public: races, positions, candidacies, stances, places.                                                                                                                                                   | `ELECTION_DATABASE_URL`, a full connection URL in the secret. The code only reads (`src/electionDb/`). The URL's role, and so whether it can write, is not established.                                                                                                                                                                                                                                                                                                                                           | The cluster's master password is not managed by Pulumi; a manual cluster change, then the admin handoff.                                                                                                                                 | Read every election table in prod, and whatever write the role allows. Next morning: rotate the password and confirm the nightly ETL load still runs.                                                                                                                                                                                                                                                                       | Medium. The ETL writes it from `gp-data-platform`.                                                                           |
| ForwardEmail (candidate email forwarding)          | PII in transit: mail sent to a candidate's own domain, and the aliases that receive it.                                                                                                                   | `FORWARDEMAIL_API_TOKEN` and `FORWARDEMAIL_BASE_URL`, in the shared list. The code adds domains and creates and updates catch-all aliases (`vendors/forwardEmail/`). Whether the token is scoped to one account or to every domain we forward is not established.                                                                                                                                                                                                                                                 | No expiry; the admin handoff above.                                                                                                                                                                                                      | Add domains and rewrite aliases, so mail to a candidate's domain is delivered where the caller points it, and read the alias list. Next morning: rotate the token, then compare every domain and alias with what we expect.                                                                                                                                                                                                 | Low. Point the MX records elsewhere and re-create the aliases.                                                               |
| Mailgun                                            | PII in transit: recipients' addresses and message bodies.                                                                                                                                                 | `MAILGUN_API_KEY` for the `mg.goodparty.org` domain, used to send only (`email/mailgun.service.ts`). Whether it reaches other domains or inbound mail is not established.                                                                                                                                                                                                                                                                                                                                         | No expiry; the admin handoff above.                                                                                                                                                                                                      | Send mail as `mg.goodparty.org` to any recipient, borrowing our sending reputation, and read that domain's sending data. Next morning: roll the key and check for a sending spike.                                                                                                                                                                                                                                          | Low. Re-point the sender domain and re-warm its reputation.                                                                  |

Three notes on reading the table:

- **Where each credential is declared.** gp-api keys are declared in
  `packages/gp-api/deploy/gp-api-secret-keys.ts` and injected from
  `GP_API_DEV` / `GP_API_PROD`. gp-ai keys are declared per service in
  `packages/gp-ai/infrastructure/modules/*/main.tf` and injected from
  `AI_SECRETS_DEV` / `AI_SECRETS_PROD`. The swarm's Scale to Win and Slack keys
  are global config in the swarm dashboard, listed under "The delegate swarm"
  above. Airbyte's connections are configured in the Airbyte instance, and the
  sources they read are named in `platform-overview.md`.
- **One key is injected by both stacks, from two different secrets.**
  `GEMINI_API_KEY` comes from `GP_API_*` for gp-api and from `AI_SECRETS_<ENV>`
  for gp-ai's serve-analyze task, so a rotation has to write both, whether or
  not the two hold the same value. `ANTHROPIC_API_KEY` and
  `BRAINTRUST_API_KEY` are gp-ai only (the autopilot task and serve-analyze,
  both from `AI_SECRETS_<ENV>`), so their rotations never touch `GP_API_*`.
- **"The admin handoff above" is the same step every time.** The new value is
  issued in the vendor's console and written to the secret by an admin
  ([The one step that needs an admin](#the-one-step-that-needs-an-admin)).
  Which person holds each vendor's console seat is worth recording per row, and
  is not established for any of them.

Deliberately not a row, because a leaked credential there cannot reach our
systems: Segment (`SEGMENT_WRITE_KEY`, write-only ingest), Fullstory and New
Relic (write-only telemetry), Braintrust (hosted prompt text, no data of ours),
BallotReady (public election reference data), Geoapify (public geocoding, and it
receives addresses for route planning but its key reads nothing back), ClickUp
(internal tickets), Contentful (public content, read). The other model and
search keys (`OPEN_AI_KEY`, `TOGETHER_AI_KEY`, `GOOGLE_API_KEY`,
`BRAVE_API_KEY`, `TAVILY_API_KEY`) fail the same way: a leak spends our quota
and, for a model, exposes prompt text. None of them opens a
door into gp-api or the data behind it.

Seven declared keys have no reader in this repo today: `ASHBY_KEY`,
`OPEN_AI_KEY`, `FULLSTORY_API_KEY`, `NEW_RELIC_LICENSE_KEY`,
`RUMBLE_APP_API_KEY`, `L2_DATA_KEY` and `VOTER_DB_PASSWORD` (both of the latter
are in the table). The deploy stops on a declared key the secret lacks, so a
value for each is still in the secret. Retiring one, or wiring it, is the
smallest action this table can produce.

## How a secret reaches running code

The ECS task definition carries a `secrets` block whose `valueFrom` is
`<secret-arn>:<KEY>::`. ECS resolves it at task start and injects it as an
environment variable, so the value lives only in the running container: not in an
image, not in a `.env`, not in Pulumi or Terraform state.

The two stacks differ in how a key gets into that block, which decides whether
adding one needs a code change:

- **gp-api needs a one-line change.** The Pulumi program never reads the
  secret's value. It wires the keys listed per environment in
  `packages/gp-api/deploy/gp-api-secret-keys.ts`, so a pull request's
  `pulumi preview` needs no `GetSecretValue`. Every dev and prod deploy checks
  the live secret against that list (`infra-cli.ts`) and stops on a declared
  key the secret lacks. The ECS agent reads
  those values through the execution role, which may read only the secrets the
  task definition names (`executionRoleSecretArns` in
  `packages/gp-api/deploy/components/service.ts`, derived from the
  `valueFrom` entries). A key in `GP_API_<ENV>` is covered already; a
  container secret drawn from any other secret gets its grant by being added
  to `containerSecrets` in `deploy/index.ts`, and an SSM parameter as a
  source fails the deploy.
- **gp-ai needs a Terraform edit.** Each key is listed explicitly in the module's
  `secrets` array, so a new one means a new `valueFrom` entry plus an
  `AI_SECRETS_<ENV>` resource in the task role's IAM policy.

`SECRETS_MANAGER_KEYS` lists the same container variable names and drives log redaction
(`packages/nest-common/src/observability/log-redaction.ts`), so a key added to the
blob is automatically scrubbed from logs. That only covers the Node services —
gp-ai does its own redaction.

**Never read a secret value in IaC.** A `data "aws_secretsmanager_secret_version"`
writes the whole blob to state in **plaintext** and makes every plan need
`GetSecretValue`, and a managed `aws_secretsmanager_secret_version` is refreshed
on every plan the same way. Never add one, a `TF_VAR_*`, or a Pulumi config value
that carries a secret value — use `valueFrom` and let the runtime resolve it.

The one exception is `SERVE_API_KEY` in gp-ai's `shared-infra` roots. Its ALB
listener rules match the `x-api-key` header against a literal, so the value sits
in the rule and in state whatever supplies it. It arrives as
`TF_VAR_serve_api_key` from `ci-apply-root.sh` (Secrets Manager) and
`ci-plan-root.sh` (the root's own state), which keeps the rest of
`AI_SECRETS_<ENV>` out of state and lets a plan run with no secret access.

## Adding or rotating a secret

Do everything except the value write, in one PR.

1. **Check whether it needs to be a secret at all.** A hostname, a bucket name, an
   ARN, a feature flag, or anything already public is an environment variable, not
   a secret. Put it in `environmentVariables` (gp-api) or a
   Terraform variable and skip the rest of this.
2. **Name it** in `SCREAMING_SNAKE_CASE`, matching whatever the vendor calls it
   (`BRAINTRUST_API_KEY`, not `BT_KEY`). The same name is used in every
   environment; the environment is the secret, not the key.
3. **Wire it in code.**
   - gp-api: add the key to `packages/gp-api/deploy/gp-api-secret-keys.ts`
     (the shared list, or `dev` or `prod` only), read it via
     `process.env.YOUR_KEY`, and add it to whatever env validation the service
     does at boot.
   - gp-ai: add the `valueFrom` entry to the module's `secrets` array and extend
     the task role's `secretsmanager:GetSecretValue` statement. Both live in
     `packages/gp-ai/infrastructure/modules/<service>/main.tf`.
4. **Declare the key where a human can see it.** If the secret is
   Terraform-managed, add the key to the description list on the container so an
   operator populating it knows every key it needs; otherwise say it in the PR
   body.
5. **Handle the missing-value case gracefully.** gp-api is the exception: its
   deploy stops on a declared key the secret lacks, so the value has to be
   written before the PR merges. Elsewhere, your PR merges and deploys before
   the value exists, so the code must not crash-loop on a missing key — the ECS
   circuit breaker will roll the service back and the deploy looks like an
   unrelated failure. Fail the specific feature, not boot, unless the secret is
   genuinely required for the service to serve traffic.
6. **Then do the handoff, below.**

Rotating is the same minus the code: the key already exists, so it is only the
handoff step. Removing is the code change plus a handoff to delete the key.

### The one step that needs an admin

Writing the value. Post this in `#devs-only`, one message:

> Secret value write needed for <PR link>.
> Secret: `GP_API_PROD`
> Key: `VENDOR_API_KEY`
> Where the value comes from: <vendor dashboard / who issued it>
> Needs to land: before/after the PR merges

Send the value itself through 1Password, not Slack. Tomer, Dan, Swain or Jeff
writes it.

Nobody holds standing AWS admin, including them. Whoever does the write first
gets temporary admin: run `/breakglass` in Slack, give the PR link as the reason,
and wait for a different approver to approve it in `#sensitive-access-requests`.
Then sign in again and pick `AdministratorAccess` (the `gp-admin` profile from
`packages/gp-api/scripts/aws-setup.sh`). Access ends on its own after 1 to 4
hours. How it works: `docs/sheriff.md` in the `ops` repo.

That handoff is a stopgap. The write-only path that removes it — an engineer
encrypts a value against a public key committed to this repo, CI decrypts and
writes it, nobody gains read access — is planned in
`docs/secrets-iac-plan.md`. When it lands, this section gets replaced by it.

## You cannot read a prod value, and you don't need to

Every real reason for wanting one has a better answer:

| You want the value because                    | Do this instead                                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A prod call is 401/403ing                     | Read the failure in Loki via the Grafana MCP. The response body says whether the key is missing, malformed, expired, or scoped wrong — enough to act on. See `docs/observability.md`. |
| You need to confirm a key is set              | `aws secretsmanager describe-secret` and the `SECRETS_MANAGER_KEYS` env var both list key **names** without values; an admin (via `/breakglass`) can confirm presence in a sentence.  |
| You're testing an integration locally         | Use your own sandbox credential from the vendor, in your gitignored `.env`. Never a prod one.                                                                                         |
| You're reproducing a prod-only bug            | Reproduce against dev with a dev credential. If it only reproduces with the prod key, the bug is in the key's configuration at the vendor, not in the code.                           |
| A vendor call needs to run once, against prod | Ask an admin to run it, or add it as a one-shot script the deployed service runs with its task role.                                                                                  |

## Local development

Local secrets live in a gitignored `.env` per package (`.env.example` lists the
keys). Fill it with dev or personal sandbox credentials. Never put a prod value in
a `.env`, a test fixture, a snapshot, a commit message, or a PR comment — a prod
value that touches a developer laptop is a rotation, not a shortcut.

## Rules

- **Never commit a plaintext secret.** If you do, it is burned: rotate it, don't
  just amend the commit. Git history and every CI log that saw it keep the value.
- **Never print a secret.** No `console.log`, no debug print, no dumping
  `process.env` in a test.
- **Never pass a secret through Terraform or Pulumi.** No data sources, no
  `TF_VAR_*`, no `pulumi config set`. It lands in state, which is a wider-read
  surface than the secret itself.
- **One key, every environment.** Same name in dev and prod, different values.
- **A secret that leaves the account is rotated, not reused.**
