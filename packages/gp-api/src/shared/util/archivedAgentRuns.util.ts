import type { PrismaClient } from '@/generated/prisma'

type ArchiveReads = Pick<PrismaClient, '$queryRaw'>

export const hasArchivedAgentRun = async (
  client: ArchiveReads,
  runId: string,
): Promise<boolean> => {
  const [row] = await client.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM staff_agent_history.archived_run WHERE run_id = ${runId}
    ) AS found
  `
  return row?.found ?? false
}
