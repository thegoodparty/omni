import { useQuery } from '@tanstack/react-query'
import type { PriorityResultsGaps } from '@goodparty_org/contracts'
import { clientRequest } from 'gpApi/typed-request'

export type PriorityFocus = {
  priorityId: string
  title: string
  gaps: PriorityResultsGaps
}

const hasGaps = ({ areas, unnamedAreas, groups }: PriorityResultsGaps) =>
  areas.length > 0 || unnamedAreas > 0 || groups.length > 0

// The priority the page opens on, with who it has not heard from. Both reads
// 404 on a priority this office does not hold, so a foreign id, a failed
// read or a priority with no gaps all leave the page as it is.
export const usePriorityFocus = (
  priorityId: string | null,
): { pending: boolean; focus: PriorityFocus | null } => {
  const query = useQuery({
    queryKey: ['civic-panel-priority-focus', priorityId],
    enabled: priorityId !== null,
    retry: false,
    queryFn: async (): Promise<PriorityFocus | null> => {
      const id = priorityId ?? ''
      const [priority, results] = await Promise.all([
        clientRequest('GET /v1/priorities/:id', { id }),
        clientRequest('GET /v1/priorities/:id/results', { id }),
      ])
      const gaps = results.data.overview?.gaps
      return gaps && hasGaps(gaps)
        ? { priorityId: id, title: priority.data.title, gaps }
        : null
    },
  })
  if (priorityId === null) return { pending: false, focus: null }
  return { pending: query.isPending, focus: query.data ?? null }
}
