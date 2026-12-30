import { local } from '@pulumi/command'
import * as vercel from '@pulumiverse/vercel'

const TEAM_ID = 'team_e4HAh1NYJW4yYc38qx66yTtG'

// Settings the provider cannot hold safely go through the Vercel CLI
// (AGENTS.md). The CLI reads VERCEL_TOKEN from the environment infra-cli.ts
// runs Pulumi in, so the token is in no command string and not in state.
const VERCEL_CLI = 'npx -y vercel@65.16.0'

// The Delegate swarm's team webhook, created through the API rather than here
// so its signing secret stays out of state (AGENTS.md).
const DELEGATE_SWARM_WEBHOOK_ID = 'account_hook_AsfPO8hKMo4S67hBAl8aa1ED'

// Import IDs must be known before the lookups below resolve, so the project
// IDs are spelled out for them. Inputs take the looked-up IDs.
const GP_UI_PROJECT_ID = 'prj_4Ef0XA655ylZnQNCIgs0ZARGKLyk'
const CANDIDATE_SITES_PROJECT_ID = 'prj_PFN2Upwy18Fg5jjF0BTD3vcEq5eO'
const GP_MARKETING_PROJECT_ID = 'prj_xUbQGrErwISW8pqTZtKzk9wN5gFc'
const GP_ADMIN_WEB_PROJECT_ID = 'prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT'
const ARTIFACTS_PROJECT_ID = 'prj_mZyNcY3dqoIihryPvjp9rCdrf2TY'

const provider = new vercel.Provider('vercel', { team: TEAM_ID })

const gpUi = vercel.getProjectOutput({ name: 'gp-ui' }, { provider })
const candidateSites = vercel.getProjectOutput(
  { name: 'candidate-sites' },
  { provider },
)
const gpMarketing = vercel.getProjectOutput(
  { name: 'gp-marketing' },
  { provider },
)
const gpAdminWeb = vercel.getProjectOutput(
  { name: 'gp-admin-web' },
  { provider },
)
const artifacts = vercel.getProjectOutput({ name: 'artifacts' }, { provider })

new vercel.ProjectDeploymentProtection(
  'gp-ui',
  {
    projectId: gpUi.id,
    vercelAuthentication: { deploymentType: 'preview' },
  },
  { provider, import: `${TEAM_ID}/${GP_UI_PROJECT_ID}`, protect: true },
)

new vercel.DeploymentProtectionException(
  'gp-ui-dev-goodparty-org',
  { projectId: gpUi.id, alias: 'dev.goodparty.org' },
  {
    provider,
    import: `${TEAM_ID}/${GP_UI_PROJECT_ID}/dev.goodparty.org`,
    protect: true,
  },
)

new vercel.ProjectDeploymentRetention(
  'gp-ui',
  {
    projectId: gpUi.id,
    expirationPreview: '1m',
    expirationProduction: '1m',
    expirationCanceled: '1m',
    expirationErrored: '1m',
  },
  { provider, import: `${TEAM_ID}/${GP_UI_PROJECT_ID}`, protect: true },
)

// No `owasp` block. The live config carries per-category CRS settings but no
// OWASP ruleset marker, so the ruleset is off, and declaring the block here
// would switch it on.
new vercel.FirewallConfig(
  'gp-ui',
  {
    projectId: gpUi.id,
    enabled: true,
    managedRulesets: {
      botProtection: { action: 'log', active: true },
    },
  },
  { provider, import: `${TEAM_ID}/${GP_UI_PROJECT_ID}`, protect: true },
)

// gp-webapp on dev embeds candidate sites from this alias in the website
// editor, so it stays public like dev.goodparty.org.
const candidatesDevException = new vercel.DeploymentProtectionException(
  'candidate-sites-candidates-dev-goodparty-org',
  { projectId: candidateSites.id, alias: 'candidates-dev.goodparty.org' },
  { provider, protect: true },
)

new vercel.ProjectDeploymentProtection(
  'candidate-sites',
  {
    projectId: candidateSites.id,
    vercelAuthentication: { deploymentType: 'preview' },
  },
  { provider, protect: true, dependsOn: [candidatesDevException] },
)

new vercel.ProjectDeploymentRetention(
  'candidate-sites',
  {
    projectId: candidateSites.id,
    expirationPreview: '1m',
    expirationProduction: '1m',
    expirationCanceled: '1m',
    expirationErrored: '1m',
  },
  {
    provider,
    import: `${TEAM_ID}/${CANDIDATE_SITES_PROJECT_ID}`,
    protect: true,
  },
)

// Challenge mode (ENG-11895): the bot filter flagged 79% of a week's requests,
// almost all from data-center scrapers posing as browsers. Verified bots such
// as Googlebot are never flagged. A flagged browser sees Vercel's Security
// Checkpoint page while it solves a JavaScript check, then passes for an hour.
// The bypass rules keep the clients that cannot run a challenge: our E2E
// suite, gp-api's live-site check and Forward Email.
new vercel.FirewallConfig(
  'candidate-sites',
  {
    projectId: candidateSites.id,
    enabled: true,
    managedRulesets: {
      botProtection: { action: 'challenge', active: true },
    },
    rules: {
      rules: [
        {
          name: 'Allow gp-e2e',
          description:
            "gp-webapp's Playwright suite, which appends gp-e2e to its user agent and cannot pass a challenge.",
          active: true,
          action: { action: 'bypass' },
          conditionGroups: [
            {
              conditions: [{ type: 'user_agent', op: 'sub', value: 'gp-e2e' }],
            },
          ],
        },
        {
          name: 'Allow gp-api live check',
          description:
            "gp-api's verifyLive fetches a candidate's homepage server-side to confirm the site is live (GoodParty-LiveCheck user agent in websites.service.ts).",
          active: true,
          action: { action: 'bypass' },
          conditionGroups: [
            {
              conditions: [
                {
                  type: 'user_agent',
                  op: 'eq',
                  value: 'GoodParty-LiveCheck/1.0',
                },
                { type: 'path', op: 'eq', value: '/' },
                { type: 'method', op: 'eq', value: 'GET' },
              ],
            },
          ],
        },
        {
          name: 'Allow Forward Email',
          description:
            'forwardemail.net, about 9k requests a week. Kept open until we know whether candidate domains use it (ENG-11895).',
          active: true,
          action: { action: 'bypass' },
          conditionGroups: [
            {
              conditions: [
                { type: 'user_agent', op: 'sub', value: 'forward-email' },
              ],
            },
          ],
        },
      ],
    },
  },
  { provider, protect: true },
)

new vercel.ProjectDeploymentRetention(
  'gp-marketing',
  {
    projectId: gpMarketing.id,
    expirationPreview: '1m',
    expirationProduction: '1m',
    expirationCanceled: '1m',
    expirationErrored: '1m',
  },
  {
    provider,
    import: `${TEAM_ID}/${GP_MARKETING_PROJECT_ID}`,
    protect: true,
  },
)

// Imported exactly as live, OWASP absent as on gp-ui. Rule descriptions are
// copied verbatim, including the leading space, so the import has no diff.
new vercel.FirewallConfig(
  'gp-marketing',
  {
    projectId: gpMarketing.id,
    enabled: true,
    managedRulesets: {
      botProtection: { action: 'challenge', active: true },
    },
    rules: {
      rules: [
        {
          name: 'Allow OptimizeTrack SEO crawler',
          description:
            'John Stephens (SEO consultant). OptimizeTrack crawls with several user agents (OptimizeTrack-Indexation/1.0, OptimizeTrack Ask/1.0, OptimizeTrack Content Analyzer/1.0); all skip Bot Protection.',
          active: true,
          action: { action: 'bypass' },
          conditionGroups: [
            {
              conditions: [
                { type: 'user_agent', op: 'sub', value: 'OptimizeTrack' },
              ],
            },
          ],
        },
        {
          name: 'Allow gp-api revalidation',
          description:
            " Lets gp-api's server-to-server cache bust through bot protection (ENG-11536). The endpoint checks its own secret.",
          active: true,
          action: { action: 'bypass' },
          conditionGroups: [
            {
              conditions: [
                { type: 'path', op: 'eq', value: '/api/revalidate-person' },
                { type: 'method', op: 'eq', value: 'POST' },
                { type: 'header', op: 'ex', key: 'x-revalidate-secret' },
              ],
            },
          ],
        },
        {
          name: 'Block low-value crawlers',
          description:
            'Crawlers that send no visitors: Exa, Parallel ShapBot, Meta training crawler, Petal, SE Ranking, Barkrowler. Added 2026-11-10.',
          active: true,
          action: { action: 'deny' },
          conditionGroups: [
            {
              conditions: [
                {
                  type: 'user_agent',
                  op: 're',
                  value:
                    'ExaSearchBot|ShapBot|meta-externalagent|PetalBot|SERankingBacklinksBot|Barkrowler',
                },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    provider,
    import: `${TEAM_ID}/${GP_MARKETING_PROJECT_ID}`,
    protect: true,
  },
)

// Created rather than imported: no method was on, and an import must match
// live. Production stays public behind gp-admin's own Clerk sign-in.
new vercel.ProjectDeploymentProtection(
  'gp-admin-web',
  {
    projectId: gpAdminWeb.id,
    vercelAuthentication: { deploymentType: 'preview' },
  },
  { provider, protect: true },
)

new vercel.ProjectDeploymentRetention(
  'gp-admin-web',
  {
    projectId: gpAdminWeb.id,
    expirationPreview: '1m',
    expirationProduction: '1m',
    expirationCanceled: '1m',
    expirationErrored: '1m',
  },
  { provider, import: `${TEAM_ID}/${GP_ADMIN_WEB_PROJECT_ID}`, protect: true },
)

// Every deployment, the custom domains included: artifact pages are private.
new vercel.ProjectDeploymentProtection(
  'artifacts',
  {
    projectId: artifacts.id,
    vercelAuthentication: { deploymentType: 'all' },
  },
  { provider, import: `${TEAM_ID}/${ARTIFACTS_PROJECT_ID}`, protect: true },
)

new vercel.ProjectDeploymentRetention(
  'artifacts',
  {
    projectId: artifacts.id,
    expirationPreview: '1m',
    expirationProduction: '1m',
    expirationCanceled: '1m',
    expirationErrored: '1m',
  },
  { provider, import: `${TEAM_ID}/${ARTIFACTS_PROJECT_ID}`, protect: true },
)

// Standard Protection, as the team has it today. A command runs only on
// `up`: on create, and as its `update` when the command or stdin changes.
// No `triggers`: a trigger change replaces the command, which `protect`
// blocks. `--silent` keeps the response, which carries the team invite code,
// out of the stdout recorded in state.
const teamDefaultCommand = `${VERCEL_CLI} api /v2/teams/${TEAM_ID} -X PATCH --input - --scope good-party --silent`
const teamDefaultDeploymentProtection = new local.Command(
  'team-default-deployment-protection',
  {
    create: teamDefaultCommand,
    update: teamDefaultCommand,
    stdin: JSON.stringify({
      defaultDeploymentProtection: {
        ssoProtection: { deploymentType: 'all_except_custom_domains' },
      },
    }),
  },
  { protect: true },
)

const observabilityPlusProjects = [
  { name: 'gp-ui', enabled: true },
  { name: 'candidate-sites', enabled: true },
  { name: 'gp-marketing', enabled: false },
  { name: 'gp-admin-web', enabled: true },
  { name: 'artifacts', enabled: true },
]
for (const { name, enabled } of observabilityPlusProjects) {
  const cli = `${VERCEL_CLI} project observability ${enabled ? 'enable' : 'disable'} ${name} --yes --scope good-party --json`
  // Enabling an already enabled project exits 1 with this API error, so it
  // counts as success. Disabling an already disabled project exits 0.
  const command = enabled
    ? `if out=$(${cli} 2>&1); then printf '%s\\n' "$out"; else printf '%s\\n' "$out" >&2; printf '%s' "$out" | grep -q 'Project does not belong to the disabled projects'; fi`
    : cli
  // After the team default, so its `npx` fills the package cache first and
  // these five do not race to install the CLI into it.
  new local.Command(
    `${name}-observability-plus`,
    { create: command, update: command },
    { protect: true, dependsOn: [teamDefaultDeploymentProtection] },
  )
}

// Vercel's default monitor only matches high severity and it cannot be changed
// or imported. No usage filter means all five usage metrics.
// Severity is configured per monitor, not per project, so one floor shared by
// two projects of different size made a routine crawl of 944 candidate sites a
// medium incident (ENG-11870): gp-ui's median is ~56k requests an hour,
// candidate-sites' ~2.9k. Three monitors, so each project pays for the floor
// its own scale justifies. Alerts below a floor are still recorded in
// Observability; the floor only decides what reaches the swarm.

// 5xx errors, both projects, medium: a failed request is a visitor seeing an
// error whatever the project's size. The aliases keep the URNs from before
// candidate-sites joined, so the rename updates the live monitor and its
// webhook link instead of replacing them.
const projectAnomalies = new vercel.Monitor(
  'project-anomalies',
  {
    type: 'built-in',
    name: 'gp-ui and candidate-sites 5xx error anomalies',
    ruleScope: {
      type: 'include',
      projectIds: [gpUi.id, candidateSites.id],
    },
    triggers: [{ type: 'error_anomaly', filter: 'statusGroup:5xx' }],
    matchMinimumSeverityLevel: 'medium',
    notificationSettings: { enableTeamOwnerNotifications: false },
  },
  { provider, protect: true, aliases: [{ name: 'gp-ui-anomalies' }] },
)

new vercel.MonitorWebhookNotification(
  'project-anomalies-delegate-swarm',
  { monitorId: projectAnomalies.id, webhookId: DELEGATE_SWARM_WEBHOOK_ID },
  {
    provider,
    protect: true,
    aliases: [{ name: 'gp-ui-anomalies-delegate-swarm' }],
  },
)

// gp-ui usage, high. Its usage series is 92.6% preview traffic: the end-to-end
// suite runs six Playwright shards against every PR preview and dev (1,347,560
// of the 1,455,000 requests in the 24 hours to 2026-12-09T17:00Z), and this
// trigger's only filter is the meter name, so the floor is the only lever on
// what that suite can raise. At medium, a pile-up of twelve runs crossed three
// meters in one quarter-hour and filed four tickets for a CI coincidence
// (ENG-11873 to ENG-11876) while no visitor saw a 5xx. High is the floor
// Vercel's own ar_default already pages at. After a three-preview CI pile-up
// cleared high on 2026-12-30 (ENG-12026), the swarm link comes off: the monitor
// stays at high and still records every alert in Observability, and ar_default
// still emails the team owners at high. The 5xx monitor above stays at medium
// and still routes to the swarm, because a failed request is what a visitor
// actually feels.
const gpUiUsageAnomalies = new vercel.Monitor(
  'gp-ui-usage-anomalies',
  {
    type: 'built-in',
    name: 'gp-ui usage anomalies',
    ruleScope: { type: 'include', projectIds: [gpUi.id] },
    triggers: [{ type: 'usage_anomaly' }],
    matchMinimumSeverityLevel: 'high',
    notificationSettings: { enableTeamOwnerNotifications: false },
  },
  { provider, protect: true },
)

// ENG-12026: this link goes. The monitor's usage series is dominated by the
// end-to-end suite's preview traffic, and a high-severity CI pile-up filed a
// ticket again on 2026-12-30: three previews ran the suite together, 99.2% of
// the alert bucket was preview traffic and zero 5xx. A usage trigger filters on
// the meter name only, so no floor can separate that from visitors. A protected
// resource cannot be deleted, so its protection is dropped here and the link
// goes in the PR that follows. The monitor stays at high, still records in
// Observability, and ar_default still emails the team owners at high severity.
new vercel.MonitorWebhookNotification(
  'gp-ui-usage-anomalies-delegate-swarm',
  { monitorId: gpUiUsageAnomalies.id, webhookId: DELEGATE_SWARM_WEBHOOK_ID },
  { provider },
)

// candidate-sites, high only. Its low baseline (735 requests per 15 minutes,
// 48 a minute across the whole fleet) makes any crawl a 5x lift worth a medium
// score, so medium there is a page on routine traffic, not an incident. High
// keeps genuinely large bursts, and Vercel's own default monitor ar_default
// already covers high and emails team owners.
const candidateSitesUsageAnomalies = new vercel.Monitor(
  'candidate-sites-usage-anomalies',
  {
    type: 'built-in',
    name: 'candidate-sites usage anomalies',
    ruleScope: { type: 'include', projectIds: [candidateSites.id] },
    triggers: [{ type: 'usage_anomaly' }],
    matchMinimumSeverityLevel: 'high',
    notificationSettings: { enableTeamOwnerNotifications: false },
  },
  { provider, protect: true },
)

new vercel.MonitorWebhookNotification(
  'candidate-sites-usage-anomalies-delegate-swarm',
  {
    monitorId: candidateSitesUsageAnomalies.id,
    webhookId: DELEGATE_SWARM_WEBHOOK_ID,
  },
  { provider, protect: true },
)
