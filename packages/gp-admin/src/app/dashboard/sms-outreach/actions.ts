'use server'

import { auth, currentUser } from '@clerk/nextjs/server'
import { revalidatePath } from 'next/cache'
import { SdkError } from '@/shared/gpApi'
import { PERMISSIONS } from '@/lib/permissions'
import { extractApiErrorMessage } from '@/lib/utils/sdkError'
import { gpAction } from '@/shared/util/gpClient.util'
import type {
  SmsAdminDetailResponse,
  SmsApprovalQueueItem,
  SmsApprovalQueueResponse,
  SmsJobReplaceReason,
  SmsVendorAccount,
} from '@goodparty_org/contracts'
import type { SmsActionResult } from './types'

const ADMIN_ROLE = 'org:admin'

// Approve/deny are decision actions: org:admin only (product decision
// 2026-09-01). The queue itself is visible to anyone who can read campaigns.
async function requireApprover() {
  const { has } = await auth()
  if (!has?.({ role: ADMIN_ROLE })) {
    throw new Error('Only admins can decide SMS campaigns')
  }
  const user = await currentUser()
  const email =
    user?.primaryEmailAddress?.emailAddress ??
    user?.emailAddresses[0]?.emailAddress
  if (!email) {
    throw new Error('Could not resolve your admin identity')
  }
  return { email }
}

export const getSmsQueue = async (): Promise<SmsApprovalQueueResponse> => {
  const { has } = await auth()
  if (!has?.({ permission: PERMISSIONS.READ_CAMPAIGNS })) {
    throw new Error('Missing read_campaigns permission')
  }
  return gpAction(async (client) => client.smsOutreachAdmin.getQueue())
}

// A vendor hiccup must not take the queue down with it: the balance is
// header context, so any failure renders as "unavailable".
export const getSmsVendorBalance =
  async (): Promise<SmsVendorAccount | null> => {
    const { has } = await auth()
    if (!has?.({ permission: PERMISSIONS.READ_CAMPAIGNS })) {
      throw new Error('Missing read_campaigns permission')
    }
    try {
      const { account } = await gpAction(async (client) =>
        client.smsOutreachAdmin.getBalance()
      )
      return account
    } catch {
      return null
    }
  }

export const getSmsDetail = async (
  id: number
): Promise<SmsAdminDetailResponse> => {
  const { has } = await auth()
  if (!has?.({ permission: PERMISSIONS.READ_CAMPAIGNS })) {
    throw new Error('Missing read_campaigns permission')
  }
  return gpAction(async (client) => client.smsOutreachAdmin.getDetail(id))
}

// Refusals come back as data because a thrown server action reaches the
// client redacted in prod (e.g. "the send window closed").
export const approveSms = async (id: number): Promise<SmsActionResult> => {
  try {
    const { email } = await requireApprover()
    await gpAction(async (client) =>
      client.smsOutreachAdmin.approve(id, { approvedBy: email })
    )
  } catch (error) {
    return toActionResult(error, 'Failed to approve campaign')
  }
  revalidatePath('/dashboard/sms-outreach')
  revalidatePath(`/dashboard/sms-outreach/${id}`)
  return { error: null }
}

export const denySms = async (
  id: number,
  reason: string
): Promise<SmsApprovalQueueItem> => {
  const { email } = await requireApprover()
  const item = await gpAction(async (client) =>
    client.smsOutreachAdmin.deny(id, { deniedBy: email, reason })
  )
  revalidatePath('/dashboard/sms-outreach')
  revalidatePath(`/dashboard/sms-outreach/${id}`)
  return item
}

export const cancelSms = async (id: number): Promise<SmsActionResult> => {
  const fallback = 'Failed to cancel campaign'
  try {
    const { email } = await requireApprover()
    await gpAction(async (client) =>
      client.smsOutreachAdmin.cancel(id, { canceledBy: email })
    )
  } catch (error) {
    return {
      error:
        error instanceof SdkError
          ? extractApiErrorMessage(error, fallback)
          : error instanceof Error
            ? error.message
            : fallback,
    }
  }
  revalidatePath('/dashboard/sms-outreach')
  revalidatePath(`/dashboard/sms-outreach/${id}`)
  return { error: null }
}

const toActionResult = (error: unknown, fallback: string): SmsActionResult => ({
  error:
    error instanceof SdkError
      ? extractApiErrorMessage(error, fallback)
      : error instanceof Error
        ? error.message
        : fallback,
})

// Rescheduling moves the vendor send window (and rebooks canvassers on a
// booked send), and now moves the wall-clock start too, so it carries the
// same org:admin gate as deciding. Refusals come back as data because the
// dialog shows them (e.g. "already sending").
export const editSmsDate = async (
  id: number,
  sendAt: string,
  scheduledLocalDate: string,
  scheduledLocalTime?: string
): Promise<SmsActionResult> => {
  try {
    const { email } = await requireApprover()
    await gpAction(async (client) =>
      client.smsOutreachAdmin.editDate(id, {
        sendAt: new Date(sendAt),
        scheduledLocalDate,
        ...(scheduledLocalTime ? { scheduledLocalTime } : {}),
        editedBy: email,
      })
    )
  } catch (error) {
    return toActionResult(error, 'Failed to update the send date')
  }
  revalidatePath('/dashboard/sms-outreach')
  revalidatePath(`/dashboard/sms-outreach/${id}`)
  return { error: null }
}

// Replacing a job cancels it at the vendor and makes a new one, so it
// carries the same org:admin gate as deciding. Refusals come back as data
// because the confirm step shows them (e.g. "already sending").
export const replaceSmsJob = async (
  id: number,
  input: {
    sendAt: string
    scheduledLocalDate: string
    currentJobId: string
    reason: SmsJobReplaceReason
    otherReason?: string
  }
): Promise<SmsActionResult> => {
  try {
    const { email } = await requireApprover()
    await gpAction(async (client) =>
      client.smsOutreachAdmin.replaceJob(id, {
        ...input,
        sendAt: new Date(input.sendAt),
        replacedBy: email,
      })
    )
  } catch (error) {
    return toActionResult(error, 'Failed to replace the Peerly job')
  }
  revalidatePath('/dashboard/sms-outreach')
  revalidatePath(`/dashboard/sms-outreach/${id}`)
  return { error: null }
}

// Same gate: it repoints which vendor job the send follows.
export const linkSmsJob = async (
  id: number,
  input: {
    jobId: string
    currentJobId: string
    reason: SmsJobReplaceReason
    otherReason?: string
  }
): Promise<SmsActionResult> => {
  try {
    const { email } = await requireApprover()
    await gpAction(async (client) =>
      client.smsOutreachAdmin.linkJob(id, { ...input, linkedBy: email })
    )
  } catch (error) {
    return toActionResult(error, 'Failed to link the Peerly job')
  }
  revalidatePath('/dashboard/sms-outreach')
  revalidatePath(`/dashboard/sms-outreach/${id}`)
  return { error: null }
}

// A test send fires a real text (the campaign's live template) to the
// typed phone, so it carries the same org:admin gate as deciding. It
// changes nothing server-side, so no revalidation.
export const sendTestSms = async (id: number, phone: string): Promise<void> => {
  await requireApprover()
  await gpAction(async (client) =>
    client.smsOutreachAdmin.sendTest(id, { phone })
  )
}

// The usual fix path: staff correct the message, then approve. Editing is
// as consequential as deciding (the text sends under the candidate's
// name), so it carries the same org:admin gate.
export const editSms = async (
  id: number,
  script: string
): Promise<SmsApprovalQueueItem> => {
  const { email } = await requireApprover()
  const item = await gpAction(async (client) =>
    client.smsOutreachAdmin.edit(id, { script, editedBy: email })
  )
  revalidatePath('/dashboard/sms-outreach')
  revalidatePath(`/dashboard/sms-outreach/${id}`)
  return item
}

// The backfill reads Peerly reports for every Win send in retention, so it
// carries the same org:admin gate as deciding. It only queues a job; the
// summary lands in gp-api's logs.
export const startWinReplyBackfill = async (
  dryRun: boolean
): Promise<SmsActionResult> => {
  try {
    await requireApprover()
    await gpAction(async (client) =>
      client.smsOutreachAdmin.backfillReplies({ dryRun })
    )
  } catch (error) {
    return toActionResult(error, 'Failed to start the reply backfill')
  }
  return { error: null }
}
