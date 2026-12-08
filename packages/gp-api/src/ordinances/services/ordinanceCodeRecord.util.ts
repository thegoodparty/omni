import {
  OrdinanceConfidence,
  OrdinanceDataQuality,
  OrdinanceHostType,
  Prisma,
} from '@/generated/prisma'
import type { OrdinanceArtifact } from '../schemas/ordinanceArtifact.schema'

const DATA_QUALITY_BY_ARTIFACT: Record<
  OrdinanceArtifact['data_quality'],
  OrdinanceDataQuality
> = {
  ok: OrdinanceDataQuality.OK,
  partial: OrdinanceDataQuality.PARTIAL,
  uncodified: OrdinanceDataQuality.UNCODIFIED,
  not_found: OrdinanceDataQuality.NOT_FOUND,
  ambiguous: OrdinanceDataQuality.AMBIGUOUS,
}

const CONFIDENCE_BY_ARTIFACT: Record<
  OrdinanceArtifact['confidence'],
  OrdinanceConfidence
> = {
  high: OrdinanceConfidence.HIGH,
  medium: OrdinanceConfidence.MEDIUM,
  low: OrdinanceConfidence.LOW,
}

const HOST_TYPE_BY_ARTIFACT: Record<
  NonNullable<OrdinanceArtifact['code_source']>['host_type'],
  OrdinanceHostType
> = {
  municode: OrdinanceHostType.MUNICODE,
  ecode360: OrdinanceHostType.ECODE360,
  american_legal: OrdinanceHostType.AMERICAN_LEGAL,
  codepublishing: OrdinanceHostType.CODEPUBLISHING,
  encodeplus: OrdinanceHostType.ENCODEPLUS,
  municipalcodeonline: OrdinanceHostType.MUNICIPALCODEONLINE,
  city_gov: OrdinanceHostType.CITY_GOV,
  other: OrdinanceHostType.OTHER,
}

const mapCodeSource = (source: OrdinanceArtifact['code_source']) =>
  source
    ? {
        hostType: HOST_TYPE_BY_ARTIFACT[source.host_type],
        url: source.url,
        editionOrDate: source.edition_or_date ?? null,
        clientId: source.client_id ?? null,
        productId: source.product_id ?? null,
      }
    : {
        hostType: null,
        url: null,
        editionOrDate: null,
        clientId: null,
        productId: null,
      }

export const ordinanceCodeArtifactFields = (
  artifact: Pick<
    OrdinanceArtifact,
    | 'code_found'
    | 'data_quality'
    | 'confidence'
    | 'code_source'
    | 'jurisdiction'
  >,
) => ({
  codeFound: artifact.code_found,
  dataQuality: DATA_QUALITY_BY_ARTIFACT[artifact.data_quality],
  confidence: CONFIDENCE_BY_ARTIFACT[artifact.confidence],
  ...mapCodeSource(artifact.code_source),
  place: artifact.jurisdiction.place,
  state: artifact.jurisdiction.state,
  verifiedEvidence: artifact.jurisdiction.verified_evidence,
})

// Serializes the read-guard-write below per organization: two results for
// the same org arriving concurrently (cron + signup dispatches completing
// together) must not interleave the ordering/never-regress guards.
const ORDINANCE_PERSIST_ADVISORY_LOCK_KEY = 71_882_301

export const lockOrdinanceCode = (
  tx: Prisma.TransactionClient,
  organizationSlug: string,
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(${ORDINANCE_PERSIST_ADVISORY_LOCK_KEY}::integer, hashtext(${organizationSlug})::integer)`
