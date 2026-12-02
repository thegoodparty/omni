export type AnalyticsReview = {
  reviewer: string
  state: string
  commit: string
  id: number
  submittedAt: string
}

export const evaluateAnalyticsApproval = ({
  changedEvents,
  protectedEvents,
  author,
  head,
  approvers,
  reviews,
}: {
  changedEvents: Iterable<string>
  protectedEvents: ReadonlySet<string>
  author: string
  head: string
  approvers: Iterable<string>
  reviews: readonly AnalyticsReview[]
}) => {
  const required = [...new Set(changedEvents)]
    .filter((event) => protectedEvents.has(event))
    .sort()
  if (!required.length) return { required, approved: true, reviewer: null }

  const eligible = new Set(
    [...approvers].map((name) => name.trim().toLowerCase()).filter(Boolean),
  )
  eligible.delete(author.toLowerCase())
  const latest = new Map<string, AnalyticsReview>()
  for (const review of reviews) {
    const reviewer = review.reviewer.toLowerCase()
    if (
      !eligible.has(reviewer) ||
      !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)
    )
      continue
    const previous = latest.get(reviewer)
    if (
      !previous ||
      review.submittedAt > previous.submittedAt ||
      (review.submittedAt === previous.submittedAt && review.id > previous.id)
    ) {
      latest.set(reviewer, review)
    }
  }
  const approval = [...latest.values()]
    .filter((review) => review.state === 'APPROVED' && review.commit === head)
    .map((review) => review.reviewer)
    .sort()[0]
  return {
    required,
    approved: approval !== undefined,
    reviewer: approval ?? null,
  }
}
