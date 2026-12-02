'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { EmailSend } from '@goodparty_org/contracts'
import { Spinner } from '@styleguide'
import FeatureFlagGuard from 'app/shared/experiments/FeatureFlagGuard'
import { useEmailPhotoLetterEditorFlag } from 'app/shared/experiments/emailPhotoLetterEditorFlag'
import { WIN_EMAIL_OUTREACH_FLAG_KEY } from 'app/shared/experiments/winEmailOutreachFlag'
import { EmailFlow } from './EmailFlow'
import { useEmailSend } from './emailApi'
import { editsInFlow } from './emailFlow.util'

const OUTREACH_PATH = '/dashboard/outreach'

// Only a draft the flow can edit reopens in it. Anything else, or an id
// that doesn't load, goes to its status page. The first read decides: the flow's own
// saves and payment change the send under it afterwards.
const DraftEmailFlow = ({
  id,
  onClose,
}: {
  id: number
  onClose: () => void
}) => {
  const router = useRouter()
  const { data, isError } = useEmailSend(false, id)
  const letterFlag = useEmailPhotoLetterEditorFlag(false, false)
  const [draft, setDraft] = useState<EmailSend | null>(null)
  useEffect(() => {
    if (draft) return
    if (isError || (data && data.status !== 'draft')) {
      router.replace(`${OUTREACH_PATH}/email/${id}`)
      return
    }
    // A letter draft waits for the flag that says whether it can reopen.
    if (!data || !letterFlag.ready) return
    if (!editsInFlow(data, letterFlag.enabled)) {
      router.replace(`${OUTREACH_PATH}/email/${id}`)
      return
    }
    setDraft(data)
  }, [data, draft, id, isError, letterFlag.ready, letterFlag.enabled, router])
  if (!draft) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner />
      </div>
    )
  }
  return <EmailFlow open onClose={onClose} draft={draft} />
}

export const EmailFlowPage = ({ draftId }: { draftId?: number }) => {
  const router = useRouter()
  const close = () => router.push(OUTREACH_PATH)
  return (
    <FeatureFlagGuard
      flagKey={WIN_EMAIL_OUTREACH_FLAG_KEY}
      redirectTo={OUTREACH_PATH}
    >
      {draftId === undefined ? (
        <EmailFlow open onClose={close} />
      ) : (
        <DraftEmailFlow id={draftId} onClose={close} />
      )}
    </FeatureFlagGuard>
  )
}
