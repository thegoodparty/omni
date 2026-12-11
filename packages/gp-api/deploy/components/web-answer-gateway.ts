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

interface WebAnswerGatewayConfig {
  environment: 'dev' | 'prod'
}

// One gateway and one Web Answer target per environment. The gateway's role
// is the only identity allowed to call the connector, and the task role is
// the only identity allowed to call the gateway, so neither can be borrowed
// by the other environment.
export const createWebAnswerGateway = ({
  environment,
}: WebAnswerGatewayConfig) => {
  const provider = new aws.Provider('web-answer-provider', {
    region: WEB_ANSWER_REGION,
  })

  const serviceRole = new aws.iam.Role(
    'web-answer-gateway-role',
    {
      name: `gp-api-web-answer-gateway-${environment}`,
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
      name: `gp-api-web-answer-${environment}`,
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
            configurations: [{ name: 'WebAnswer' }],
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
