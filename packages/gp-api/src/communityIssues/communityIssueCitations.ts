import type { WebCitation } from '@goodparty_org/contracts'
import type { CommunityIssue } from '../generated/prisma'
import { webCitations } from '@/shared/util/webCitations.util'
import { DetailSchema } from './communityIssueArtifact.validation'

type CommunityIssueCitationFields = Pick<
  CommunityIssue,
  'detail' | 'focusCitationUrls' | 'lastRefreshedRunId'
>

export const communityIssueCitations = (
  issue: CommunityIssueCitationFields,
): WebCitation[] => {
  const detail =
    issue.lastRefreshedRunId === null
      ? DetailSchema.safeParse(issue.detail)
      : null
  const detailUrls =
    detail?.success === true
      ? detail.data.sources.flatMap(({ url }) => (url ? [url] : []))
      : []
  return webCitations([...detailUrls, ...issue.focusCitationUrls])
}
