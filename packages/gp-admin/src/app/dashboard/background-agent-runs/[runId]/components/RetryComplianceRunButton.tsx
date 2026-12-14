'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@radix-ui/themes'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ProtectedContent } from '@/components/ProtectedContent'
import { useToast } from '@/components/Toast'
import { PERMISSIONS } from '@/lib/permissions'
import { describeActionFailure } from '@/shared/util/actionFailure.util'
import { retryComplianceRun } from '../actions'

export const RetryComplianceRunButton = ({
  campaignId,
  runId,
}: {
  campaignId: number
  runId: string
}) => {
  const router = useRouter()
  const { showToast } = useToast()
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)

  const retry = async () => {
    setLoading(true)
    try {
      const result = await retryComplianceRun(campaignId, runId)
      if (result.runId) {
        setOpen(false)
        router.push(`/dashboard/background-agent-runs/${result.runId}`)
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
      <Button variant="outline" onClick={() => setOpen(true)}>
        Retry compliance run
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        onConfirm={retry}
        title="Retry compliance run?"
        description="Start a new run from the current filing and website."
        confirmLabel="Retry compliance run"
        color="blue"
        loading={loading}
      />
    </ProtectedContent>
  )
}
