import { load } from 'js-yaml'
import { parseAnchors } from './guard-inputs'

export type AnalyticsReview = {
  reviewer: string
  state: string
  commit: string
  id: number
  submittedAt: string
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

/** Key order in a YAML mapping carries no meaning, so two revisions are compared by value. */
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  const record = asRecord(value)
  if (record) {
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

const definitions = (texts: readonly string[]) => {
  const out = new Map<string, { watched: boolean; fingerprint: string }>()
  for (const text of texts) {
    if (!text.trim()) continue
    const anchors = parseAnchors(text)
    for (const raw of asArray(asRecord(load(text))?.metrics)) {
      const metric = asRecord(raw)
      const name = String(metric?.name ?? '')
      if (!metric || !name) continue
      out.set(name, {
        watched:
          Boolean(out.get(name)?.watched) ||
          (anchors[name] ?? []).some((leg) => leg.watched),
        fingerprint: stable(metric),
      })
    }
  }
  return out
}

/** A governed metric can move without any registered event changing: re-anchoring it,
 * editing its business rule or its filter is the same kind of decision as changing an
 * event it counts. Both sides of the comparison are read, so adding or retiring a key
 * metric counts too; a metric no watched leg ever anchors on is an ordinary one. */
export const changedProtectedMetrics = (
  base: readonly string[],
  head: readonly string[],
) => {
  const before = definitions(base)
  const after = definitions(head)
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((name) => before.get(name)?.watched || after.get(name)?.watched)
    .filter(
      (name) => before.get(name)?.fingerprint !== after.get(name)?.fingerprint,
    )
    .sort()
}

export type PushActivity = {
  type: string
  actor: string | null
  after: string
}

/** Pushers from GitHub's branch activity (newest first), back to the newest creation of
 * the branch. A history that has no creation or does not end at the head is partial, and
 * returns nothing so that no exemption rests on it. */
export const pushersFrom = (
  rows: readonly PushActivity[],
  head: string,
): (string | null)[] => {
  const created = rows.findIndex((row) => row.type === 'branch_creation')
  if (created < 0 || rows[0]?.after !== head) return []
  return rows.slice(0, created + 1).map((row) => row.actor)
}

export const evaluateAnalyticsApproval = ({
  changedEvents,
  changedMetrics = [],
  protectedEvents,
  author,
  pushers = [],
  head,
  approvers,
  reviews,
}: {
  changedEvents: Iterable<string>
  changedMetrics?: Iterable<string>
  protectedEvents: ReadonlySet<string>
  author: string
  pushers?: readonly (string | null)[]
  head: string
  approvers: Iterable<string>
  reviews: readonly AnalyticsReview[]
}) => {
  const events = [...new Set(changedEvents)]
    .filter((event) => protectedEvents.has(event))
    .sort()
  const metrics = [...new Set(changedMetrics)].sort()
  const required = [...events, ...metrics].sort()
  if (!required.length) {
    return { required, events, metrics, approved: true, reviewer: null }
  }

  const eligible = new Set(
    [...approvers].map((name) => name.trim().toLowerCase()).filter(Boolean),
  )
  /* GitHub never lets an author approve their own PR, so a designated approver who
   * authored the change would otherwise wait on another one. Delegate still reviews it.
   * Every push must be theirs: a branch they opened can carry someone else's change. */
  const own = author.toLowerCase()
  if (
    eligible.has(own) &&
    pushers.length > 0 &&
    pushers.every((login) => login?.toLowerCase() === own)
  )
    return { required, events, metrics, approved: true, reviewer: author }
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
    events,
    metrics,
    approved: approval !== undefined,
    reviewer: approval ?? null,
  }
}
