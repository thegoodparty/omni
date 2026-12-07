import type {
  CreateOutreachDraftRequest,
  OutreachDetail,
  UpdateOutreachDraftRequest,
} from '@goodparty_org/contracts'
import { packageFormData } from 'helpers/packageFormData'
import { clientFetch } from './clientFetch'
import type { ApiResponse } from './clientFetch'
import { apiRoutes } from './routes'
import { clientRequest, type Response as TypedResponse } from './typed-request'

/**
 * Save an outreach as a draft (POST /outreach/drafts, or the Serve route for
 * an elected official's text). Multipart always: a texting draft carries its
 * image on the same request, and the server reads every field as a string.
 */
export const createOutreachDraft = async (
  payload: CreateOutreachDraftRequest,
  image: File | null = null,
  isServe = false,
): Promise<ApiResponse<OutreachDetail | null>> =>
  clientFetch<OutreachDetail | null>(
    isServe ? apiRoutes.outreach.serveDrafts : apiRoutes.outreach.drafts,
    packageFormData({ ...payload }, image),
  )

/**
 * Save a robocall as a draft (POST /outreach/drafts). JSON, not multipart:
 * a robocall draft carries no file, so it goes through the typed route and
 * gets its request and response types checked. Throws on a non-2xx (the
 * 409 included) — `helpers/createOutreachDraft` maps that.
 */
export const createRobocallDraft = async (
  payload: CreateOutreachDraftRequest,
): Promise<TypedResponse<OutreachDetail>> =>
  clientRequest('POST /v1/outreach/drafts', payload)

/**
 * Save a draft again (PUT /outreach/drafts/:id), a full replace. A texting
 * draft goes multipart, with its image only when the candidate picked a new
 * one; a robocall draft goes as JSON. Throws on a non-2xx, as clientRequest
 * does. keepalive lets a save fired as the page unloads finish; the browser
 * caps a keepalive body at 64KB, so a save carrying an image goes without it.
 */
export const updateOutreachDraft = async (
  id: number,
  payload: UpdateOutreachDraftRequest,
  image: File | null = null,
): Promise<TypedResponse<OutreachDetail>> =>
  payload.outreachType === 'text'
    ? clientRequest(
        'PUT /v1/outreach/serve/drafts/:id',
        { id: String(id), ...payload },
        {
          body: packageFormData({ ...payload }, image),
          keepalive: image === null,
        },
      )
    : clientRequest(
        'PUT /v1/outreach/drafts/:id',
        { id: String(id), ...payload },
        payload.outreachType === 'p2p'
          ? {
              body: packageFormData({ ...payload }, image),
              keepalive: image === null,
            }
          : { keepalive: true },
      )
