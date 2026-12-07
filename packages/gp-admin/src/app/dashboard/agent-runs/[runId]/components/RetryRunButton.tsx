'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@radix-ui/themes'
import { ProtectedContent } from '@/components/ProtectedContent'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useToast } from '@/components/Toast'
import { PERMISSIONS } from '@/lib/permissions'
import { describeActionFailure } from '@/shared/util/actionFailure.util'
import { retryComplianceRun } from '../../actions'

export const RetryRunButton = ({
  campaignId,
  runId,
}: {
  campaignId: number
  runId: string
}) => {
  const router = useRouter()
  const { showToast } = useToast()
  const [loading, setLoading] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const handleRetry = async () => {
    setLoading(true)
    try {
      const result = await retryComplianceRun(campaignId, runId)
      if (result.runId) {
        setConfirmOpen(false)
        router.push(`/dashboard/agent-runs/${result.runId}`)
      } else {
        showToast(result.error ?? 'No compliance run was confirmed.')
      }
    } catch (error) {
      showToast(describeActionFailure(error, 'Failed to retry compliance run'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <ProtectedContent
      requiredPermission={PERMISSIONS.WRITE_AGENT_RUNS}
      hideWhenUnauthorized
    >
      <Button variant="outline" onClick={() => setConfirmOpen(true)}>
        Retry compliance run
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        onConfirm={handleRetry}
        title="Retry compliance run?"
        description="Start a new run from the current filing and website."
        confirmLabel="Retry compliance run"
        color="blue"
        loading={loading}
      />
    </ProtectedContent>
  )
}
