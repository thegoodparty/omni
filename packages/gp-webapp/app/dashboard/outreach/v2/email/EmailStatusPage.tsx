'use client'

import { useRouter } from 'next/navigation'
import FeatureFlagGuard from 'app/shared/experiments/FeatureFlagGuard'
import { useEmailPhotoLetterEditorFlag } from 'app/shared/experiments/emailPhotoLetterEditorFlag'
import { WIN_EMAIL_OUTREACH_FLAG_KEY } from 'app/shared/experiments/winEmailOutreachFlag'
import { OutreachFlowShell } from '../OutreachFlowShell'
import { ChannelBadge } from '../channelMeta'
import { RESUME_COPY } from '../gate/gateCopy'
import { EmailStatus } from './EmailStatus'
import { useEmailSend } from './emailApi'
import { editsInFlow, emailDraftHref } from './emailFlow.util'
import { WIN_EMAIL_SURFACE } from './emailSurface'

const OUTREACH_PATH = '/dashboard/outreach'

export const EmailStatusPage = ({ id }: { id: number }) => {
  const router = useRouter()
  const close = () => router.push(OUTREACH_PATH)
  const { data: send } = useEmailSend(false, id)
  const letterFlag = useEmailPhotoLetterEditorFlag(false, false)
  const draft = send?.status === 'draft' ? send : null
  // A draft's way forward is back into the flow, where it was left. A letter
  // draft waits for the flag that says whether the flow can open it.
  const cta =
    draft && !letterFlag.ready && !editsInFlow(draft, false)
      ? {
          label: RESUME_COPY.email.cta,
          onClick: () => undefined,
          disabled: true,
          loading: true,
        }
      : draft && editsInFlow(draft, letterFlag.enabled)
        ? {
            label: RESUME_COPY.email.cta,
            onClick: () => router.push(emailDraftHref(id)),
          }
        : { label: 'Done', onClick: close }
  return (
    <FeatureFlagGuard
      flagKey={WIN_EMAIL_OUTREACH_FLAG_KEY}
      redirectTo={OUTREACH_PATH}
    >
      <OutreachFlowShell
        open
        onClose={close}
        title="Email"
        headerBadge={<ChannelBadge type="email" />}
        currentStep={0}
        totalSteps={0}
        dirty={false}
        cta={cta}
      >
        <EmailStatus surface={WIN_EMAIL_SURFACE} id={id} />
      </OutreachFlowShell>
    </FeatureFlagGuard>
  )
}
