import { FetchError } from 'ofetch'
import {
  OutreachDraftConflictSchema,
  type CreateOutreachDraftRequest,
  type OutreachDetail,
  type UpdateOutreachDraftRequest,
} from '@goodparty_org/contracts'
import {
  createOutreachDraft as createOutreachDraftApi,
  createRobocallDraft as createRobocallDraftApi,
  updateOutreachDraft as updateOutreachDraftApi,
} from 'gpApi/outreachDraft.api'
import { clientRequest } from 'gpApi/typed-request'

export interface CreateOutreachDraftResult {
  draft: OutreachDetail | null
  /**
   * The draft this campaign already holds for the channel (409). The flow
   * resumes that row rather than reporting a failure — the candidate has one
   * saved text, not a broken save.
   */
  conflictId: number | null
}

export const createOutreachDraft = async (
  payload: CreateOutreachDraftRequest,
  image: File | null = null,
): Promise<CreateOutreachDraftResult> => {
  try {
    // An elected official's text is `text`, saved on the Serve route.
    const resp = await createOutreachDraftApi(
      payload,
      image,
      payload.outreachType === 'text',
    )
    if (resp.status === 409) {
      const conflict = OutreachDraftConflictSchema.safeParse(resp.data)
      return {
        draft: null,
        conflictId: conflict.success ? conflict.data.existingId : null,
      }
    }
    if (!resp.ok) {
      console.error('Error creating outreach draft:', resp.statusText)
      return { draft: null, conflictId: null }
    }
    return { draft: resp.data ?? null, conflictId: null }
  } catch (e) {
    console.error('error creating outreach draft', e)
    return { draft: null, conflictId: null }
  }
}

/**
 * The robocall sibling: JSON rather than multipart, so the typed route
 * throws on a non-2xx instead of handing back a status to branch on. Same
 * result shape, so a flow reads the 409 the same way the texting one does.
 */
export const createRobocallDraft = async (
  payload: CreateOutreachDraftRequest,
): Promise<CreateOutreachDraftResult> => {
  try {
    const { data } = await createRobocallDraftApi(payload)
    return { draft: data ?? null, conflictId: null }
  } catch (e) {
    if (e instanceof FetchError && e.status === 409) {
      const conflict = OutreachDraftConflictSchema.safeParse(e.data)
      return {
        draft: null,
        conflictId: conflict.success ? conflict.data.existingId : null,
      }
    }
    console.error('error creating robocall draft', e)
    return { draft: null, conflictId: null }
  }
}

/**
 * Save a draft again, both channels. Null on any failure: the flow keeps the
 * candidate where they are and says the draft wasn't saved.
 */
export const updateOutreachDraft = async (
  id: number,
  payload: UpdateOutreachDraftRequest,
  image: File | null = null,
): Promise<OutreachDetail | null> => {
  try {
    const { data } = await updateOutreachDraftApi(id, payload, image)
    return data ?? null
  } catch (e) {
    console.error('error updating outreach draft', e)
    return null
  }
}

/**
 * A social or phone banking draft, Win or Serve. JSON on both: the flow's
 * state rides in `draftState`, with no file. A free Win campaign's second
 * draft of a type 409s, which reads the same way the texting one does.
 */
export const createFlowDraft = async (
  isServe: boolean,
  payload: CreateOutreachDraftRequest,
): Promise<CreateOutreachDraftResult> => {
  try {
    const { data } = isServe
      ? await clientRequest('POST /v1/outreach/serve/drafts', payload)
      : await clientRequest('POST /v1/outreach/drafts', payload)
    return { draft: data ?? null, conflictId: null }
  } catch (e) {
    if (e instanceof FetchError && e.status === 409) {
      const conflict = OutreachDraftConflictSchema.safeParse(e.data)
      return {
        draft: null,
        conflictId: conflict.success ? conflict.data.existingId : null,
      }
    }
    console.error('error creating outreach draft', e)
    return { draft: null, conflictId: null }
  }
}

export const updateFlowDraft = async (
  isServe: boolean,
  id: number,
  payload: UpdateOutreachDraftRequest,
): Promise<boolean> => {
  const body = { id: String(id), ...payload }
  // keepalive lets a save fired as the page unloads finish, but the browser
  // rejects a keepalive body over 64KB, so a large draft (many door knocking
  // turfs) goes without it.
  const options = {
    keepalive: new Blob([JSON.stringify(body)]).size < 60_000,
  }
  try {
    await (isServe
      ? clientRequest('PUT /v1/outreach/serve/drafts/:id', body, options)
      : clientRequest('PUT /v1/outreach/drafts/:id', body, options))
    return true
  } catch (e) {
    console.error('error updating outreach draft', e)
    return false
  }
}
