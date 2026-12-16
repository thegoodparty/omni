import * as aws from '@pulumi/aws'
import * as pulumi from '@pulumi/pulumi'

// Web Answer is AWS's managed connector: it runs the searches, reads the
// pages and writes the cited answer, and the only thing gp-api calls is the
// Gateway in front of it. The connector exists in us-east-1 alone, so this
// resource names its own provider rather than inheriting the stack's
// us-west-2.
const WEB_ANSWER_REGION = 'us-east-1'
const WEB_ANSWER_CONNECTOR_ID = 'web-answer'
const WEB_ANSWER_TOOL_ARN =
  'arn:aws:bedrock-agentcore:us-east-1:aws:tool/web-answer.v1'

type WebAnswerGatewayConfig =
  | { environment: 'dev' | 'prod' }
  | { environment: 'preview'; prNumber: string }

export const PREVIEW_WEB_ANSWER_ROLE_BOUNDARY =
  'arn:aws:iam::333022194791:policy/GpApiPreviewRoleBoundary'

// One gateway and one Web Answer target per stack. A preview's names include
// its PR number, and its roles carry the preview boundary and tags.
export const createWebAnswerGateway = (config: WebAnswerGatewayConfig) => {
  const preview = config.environment === 'preview'
  const stackName = preview ? config.prNumber : config.environment
  const tags = preview
    ? { Environment: 'preview', Project: 'gp-api' }
    : undefined
  const provider = new aws.Provider('web-answer-provider', {
    region: WEB_ANSWER_REGION,
    ...(tags ? { defaultTags: { tags } } : {}),
  })

  const serviceRole = new aws.iam.Role(
    'web-answer-gateway-role',
    {
      name: preview
        ? `gp-pr-${stackName}-web-answer-gateway`
        : `gp-api-web-answer-gateway-${stackName}`,
      permissionsBoundary: preview
        ? PREVIEW_WEB_ANSWER_ROLE_BOUNDARY
        : undefined,
      ...(tags ? { tags } : {}),
      assumeRolePolicy: JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Principal: { Service: 'bedrock-agentcore.amazonaws.com' },
            Action: 'sts:AssumeRole',
          },
        ],
      }),
      inlinePolicies: [
        {
          name: 'invoke-web-answer',
          policy: JSON.stringify({
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Allow',
                Action: ['bedrock-agentcore:InvokeWebAnswer'],
                Resource: WEB_ANSWER_TOOL_ARN,
              },
            ],
          }),
        },
      ],
    },
    { provider },
  )

  const gateway = new aws.bedrock.AgentcoreGateway(
    'web-answer-gateway',
    {
      name: preview
        ? `gp-api-web-answer-pr-${stackName}`
        : `gp-api-web-answer-${stackName}`,
      roleArn: serviceRole.arn,
      authorizerType: 'AWS_IAM',
      protocolType: 'MCP',
    },
    { provider },
  )

  new aws.bedrock.AgentcoreGatewayTarget(
    'web-answer-target',
    {
      name: 'web-answer',
      gatewayIdentifier: gateway.gatewayId,
      targetConfiguration: {
        mcp: {
          connector: {
            source: { connectorId: WEB_ANSWER_CONNECTOR_ID },
            configurations: [
              { name: 'WebAnswer', parameterValues: JSON.stringify({}) },
            ],
          },
        },
      },
      credentialProviderConfiguration: { gatewayIamRole: {} },
    },
    { provider, dependsOn: [serviceRole, gateway] },
  )

  return {
    gatewayUrl: gateway.gatewayUrl,
    // The one action gp-api's task role needs. The gateway authenticates the
    // caller with the task role's SigV4 signature, so there is no key.
    invokePermission: {
      Effect: 'Allow' as const,
      Action: ['bedrock-agentcore:InvokeGateway'],
      Resource: [gateway.gatewayArn],
    },
  }
}

export type WebAnswerGateway = ReturnType<typeof createWebAnswerGateway>

export const webAnswerGatewayUrl = (
  gateway: WebAnswerGateway | undefined,
): pulumi.Input<string> => gateway?.gatewayUrl ?? ''
