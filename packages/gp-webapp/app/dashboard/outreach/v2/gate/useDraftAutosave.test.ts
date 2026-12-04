import { describe, it, expect, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { OutreachDetail } from '@goodparty_org/contracts'
import type { CreateOutreachDraftResult } from 'helpers/createOutreachDraft'
import { useDraftAutosave } from './useDraftAutosave'

const detail = (id: number) => ({ id }) as OutreachDetail

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const setup = (
  create: () => Promise<CreateOutreachDraftResult | null>,
  update: (id: number) => Promise<boolean | null> = () => Promise.resolve(true),
) => {
  const updateMock = vi.fn(update)
  const createMock = vi.fn(create)
  const hook = renderHook(
    ({ open }: { open: boolean }) =>
      useDraftAutosave({
        enabled: true,
        open,
        initialDraft: null,
        create: createMock,
        update: updateMock,
      }),
    { initialProps: { open: true } },
  )
  return { ...hook, createMock, updateMock }
}

describe('useDraftAutosave', () => {
  it('saves a draft that exists when the page is left', async () => {
    const { result, unmount, updateMock } = setup(() =>
      Promise.resolve({ draft: detail(55), conflictId: null }),
    )
    await act(async () => {
      await result.current.save()
    })

    unmount()
    await act(() => Promise.resolve())
    expect(updateMock).toHaveBeenCalledWith(55)
  })

  it('saves it again when the tab is hidden', async () => {
    const { result, updateMock } = setup(() =>
      Promise.resolve({ draft: detail(55), conflictId: null }),
    )
    await act(async () => {
      await result.current.save()
    })

    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    visibility.mockRestore()
    expect(updateMock).toHaveBeenCalledWith(55)
  })

  it('creates nothing on leaving before the first save', async () => {
    const { unmount, createMock } = setup(() =>
      Promise.resolve({ draft: detail(55), conflictId: null }),
    )

    unmount()
    await act(() => Promise.resolve())
    expect(createMock).not.toHaveBeenCalled()
  })

  it('counts an update with nothing to save yet as saved', async () => {
    const { result } = setup(
      () => Promise.resolve({ draft: detail(55), conflictId: null }),
      () => Promise.resolve(null),
    )
    await act(async () => {
      await result.current.save()
    })

    await act(async () => {
      expect(await result.current.save()).toBe(true)
    })
    expect(result.current.failed).toBe(false)
  })

  it('fails when the update does', async () => {
    const { result } = setup(
      () => Promise.resolve({ draft: detail(55), conflictId: null }),
      () => Promise.resolve(false),
    )
    await act(async () => {
      await result.current.save()
    })

    await act(async () => {
      expect(await result.current.save()).toBe(false)
    })
    expect(result.current.failed).toBe(true)
  })

  it('carries on saving the draft a 409 names', async () => {
    const { result, createMock, updateMock } = setup(() =>
      Promise.resolve({ draft: null, conflictId: 55 }),
    )

    await act(async () => {
      expect(await result.current.save()).toBe(true)
    })
    await act(async () => {
      await result.current.save()
    })

    expect(createMock).toHaveBeenCalledTimes(1)
    expect(updateMock).toHaveBeenCalledWith(55)
    expect(result.current.draftId).toBe(55)
  })

  it('fails when the create names no draft', async () => {
    const { result } = setup(() =>
      Promise.resolve({ draft: null, conflictId: null }),
    )

    await act(async () => {
      expect(await result.current.save()).toBe(false)
    })

    expect(result.current.failed).toBe(true)
    expect(result.current.draftId).toBeNull()
  })

  it('updates, not creates, when a save queues behind a create in flight', async () => {
    const pending = deferred<CreateOutreachDraftResult | null>()
    const { result, createMock, updateMock } = setup(() => pending.promise)

    let first: Promise<boolean> = Promise.resolve(false)
    let second: Promise<boolean> = Promise.resolve(false)
    act(() => {
      first = result.current.save()
      second = result.current.save()
    })
    await act(async () => {
      pending.resolve({ draft: detail(77), conflictId: null })
      await Promise.all([first, second])
    })

    expect(createMock).toHaveBeenCalledTimes(1)
    expect(updateMock).toHaveBeenCalledTimes(1)
    expect(updateMock).toHaveBeenCalledWith(77)
  })

  it('drops a save from an earlier open', async () => {
    const pending = deferred<CreateOutreachDraftResult | null>()
    const { result, rerender, updateMock } = setup(() => pending.promise)

    let stale: Promise<boolean> = Promise.resolve(false)
    act(() => {
      stale = result.current.save()
    })
    rerender({ open: false })
    rerender({ open: true })
    await act(async () => {
      pending.resolve({ draft: detail(77), conflictId: null })
      await stale
    })

    expect(result.current.draftId).toBeNull()
    expect(result.current.saving).toBe(false)
    expect(updateMock).not.toHaveBeenCalled()
  })
})
