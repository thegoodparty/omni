import { useCallback, useEffect, useRef, useState } from 'react'
import type { OutreachDetail } from '@goodparty_org/contracts'
import type { CreateOutreachDraftResult } from 'helpers/createOutreachDraft'

// The words a paid flow's Exit uses: the toast email's flow already shows,
// and the error that keeps the flow open when the save fails.
export const DRAFT_AUTOSAVE_COPY = {
  saved: 'Draft saved',
  failed: "Couldn't save your draft. Try again.",
}

interface UseDraftAutosaveParams {
  // A paid candidate who can send: their work saves as they go. Off, every
  // save is a no-op that succeeds, so the flow behaves as it does today.
  enabled: boolean
  // The flow's sheet visibility: the draft id resets with it.
  open: boolean
  // The saved draft the flow was opened on, if any. Its saves update it.
  initialDraft: OutreachDetail | null
  // The channel's first write. `null` means there is nothing to save yet
  // (no audience, image or recording), which is not a failure.
  create: () => Promise<CreateOutreachDraftResult | null>
  // Every later write: a full replace of the draft with this id. Resolves
  // whether it saved, or `null` when there is nothing to save yet (a reopened
  // draft whose list has not loaded), which is not a failure either.
  update: (id: number) => Promise<boolean | null>
  onCreated?: (draft: OutreachDetail) => void
}

export interface DraftAutosave {
  draftId: number | null
  saving: boolean
  // The last save failed. Cleared by the next save that lands.
  failed: boolean
  // Creates the draft or saves it again, one write at a time. Resolves true
  // when the draft is saved, or when there is nothing to save yet.
  save: () => Promise<boolean>
}

// A paid flow's draft, saved on each step and on Exit the way email's is. The
// first save creates it; every later one replaces it, so the candidate always
// has one row for the send they are building, however many steps they take.
export const useDraftAutosave = ({
  enabled,
  open,
  initialDraft,
  create,
  update,
  onCreated,
}: UseDraftAutosaveParams): DraftAutosave => {
  const [draftId, setDraftId] = useState<number | null>(
    initialDraft?.id ?? null,
  )
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  // Read by a save queued behind another: it must update the row the first
  // one created, not create a second.
  const draftIdRef = useRef<number | null>(initialDraft?.id ?? null)
  const queueRef = useRef<Promise<boolean>>(Promise.resolve(true))
  // Bumped on every open: a save still in flight from an earlier open must
  // not hand its draft id to this one.
  const generationRef = useRef(0)

  useEffect(() => {
    if (!open) return
    generationRef.current += 1
    draftIdRef.current = initialDraft?.id ?? null
    setDraftId(initialDraft?.id ?? null)
    setSaving(false)
    setFailed(false)
    queueRef.current = Promise.resolve(true)
  }, [open, initialDraft])

  const write = useCallback(
    async (generation: number): Promise<boolean> => {
      const id = draftIdRef.current
      if (id !== null) {
        const saved = await update(id).catch(() => false)
        return saved !== false
      }
      const result = await create()
      if (generation !== generationRef.current) return true
      if (result === null) return true
      // A 409 names the draft that already holds this work (a robocall's
      // recording saved twice): this flow carries on saving that one.
      const createdId = result.draft?.id ?? result.conflictId
      if (createdId === null || createdId === undefined) return false
      draftIdRef.current = createdId
      setDraftId(createdId)
      if (result.draft) onCreated?.(result.draft)
      return true
    },
    [create, update, onCreated],
  )

  const save = useCallback((): Promise<boolean> => {
    if (!enabled) return Promise.resolve(true)
    const generation = generationRef.current
    setSaving(true)
    const next = queueRef.current.then(async () => {
      if (generation !== generationRef.current) return true
      const ok = await write(generation)
      if (generation !== generationRef.current) return ok
      setSaving(false)
      setFailed(!ok)
      return ok
    })
    queueRef.current = next
    return next
  }, [enabled, write])

  // Steps and Exit save, but leaving the page does neither, so the last edit
  // was lost. Only a draft that exists is saved again here: before the first
  // save there may be nothing worth keeping yet.
  const flushRef = useRef<(() => void) | null>(null)
  flushRef.current = () => {
    if (enabled && open && draftIdRef.current !== null) void save()
  }
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flushRef.current?.()
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      flushRef.current?.()
    }
  }, [])

  return { draftId, saving, failed, save }
}
