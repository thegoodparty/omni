import {
  BedrockClient,
  GetFoundationModelAvailabilityCommand,
  GetInferenceProfileCommand,
} from '@aws-sdk/client-bedrock'
import { bedrockfoundation } from '@pulumi/aws'
import { secret } from '@pulumi/pulumi'
import { modelCatalog } from '../../src/llm/modelCatalog'

export const createBedrockModelAgreements = async (region: string) => {
  const bedrock = new BedrockClient({ region })
  try {
    return await Promise.all(
      modelCatalog.bedrock.map(async (modelId) => {
        const inferenceProfileIdentifier = `us.${modelId}`
        const [availability, profile] = await Promise.all([
          bedrock.send(new GetFoundationModelAvailabilityCommand({ modelId })),
          bedrock.send(
            new GetInferenceProfileCommand({ inferenceProfileIdentifier }),
          ),
        ])
        if (profile.status !== 'ACTIVE') {
          throw new Error(
            `Bedrock profile ${inferenceProfileIdentifier} is not active`,
          )
        }
        const status = availability.agreementAvailability?.status
        const name = `bedrock-agreement-${modelId}`
        if (status === 'AVAILABLE') {
          if (
            availability.entitlementAvailability !== 'AVAILABLE' ||
            availability.regionAvailability !== 'AVAILABLE'
          ) {
            throw new Error(`Bedrock model ${modelId} is not ready to invoke`)
          }
          // AWS cannot return the required offer token for an existing agreement.
          // Keep the same Pulumi name and AWS ID as the managed resource below.
          // The engine relinquishes a same-ID resource with a read, not a
          // replacement or deletion, even if the managed entry was protected.
          return bedrockfoundation.ModelAgreement.get(name, modelId, {
            modelId,
            region,
          })
        }
        if (status !== 'NOT_AVAILABLE') {
          throw new Error(
            `Bedrock agreement for ${modelId} is ${status ?? 'unknown'}`,
          )
        }
        const offerToken = bedrockfoundation
          .getModelAgreementOffersOutput({
            modelId,
            offerType: 'PUBLIC',
            region,
          })
          .apply(({ offers }) => {
            const offer = offers[0]
            if (!offer)
              throw new Error(`No public Bedrock offer for ${modelId}`)
            return offer.offerToken
          })
        return new bedrockfoundation.ModelAgreement(
          name,
          { modelId, offerToken: secret(offerToken), region },
          { protect: true, retainOnDelete: true },
        )
      }),
    )
  } finally {
    bedrock.destroy()
  }
}
