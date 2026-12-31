import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import {
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_UNSUPPORTED_MESSAGE,
  MAX_UPLOAD_IMAGE_BYTES,
} from '@shared/utils/imageUpload'

const { clientFetch } = vi.hoisted(() => ({ clientFetch: vi.fn() }))

vi.mock('gpApi/clientFetch', () => ({ clientFetch }))
vi.mock('helpers/analyticsHelper', () => ({
  trackEvent: vi.fn(),
  EVENTS: { Settings: { PersonalInfo: { ClickUpload: 'ClickUpload' } } },
}))

import UploadAvatarDialog from './UploadAvatarDialog'

const renderDialog = (currentImage: string | null = null) => {
  const onSave = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <UploadAvatarDialog
      open
      onOpenChange={onOpenChange}
      currentImage={currentImage}
      onSave={onSave}
    />,
  )
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  return { input, onSave, onOpenChange }
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

type FakeBitmap = {
  width: number
  height: number
  close: ReturnType<typeof vi.fn>
}

const stubCanvas = () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
    function (callback) {
      callback(new Blob([new Uint8Array(100_000)], { type: 'image/jpeg' }))
    },
  )
}

const largeJpeg = (name: string) =>
  new File([new Uint8Array(MAX_UPLOAD_IMAGE_BYTES + 1)], name, {
    type: 'image/jpeg',
  })

beforeEach(() => {
  clientFetch.mockReset()
  clientFetch.mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    data: { avatar: 'https://assets.example/avatar.jpg' },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('UploadAvatarDialog', () => {
  it('redraws an image over the proxy cap before uploading it', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({ width: 3000, height: 2000, close: vi.fn() }),
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
      function (callback) {
        callback(new Blob([new Uint8Array(100_000)], { type: 'image/jpeg' }))
      },
    )
    const { input, onSave } = renderDialog()

    fireEvent.change(input, {
      target: {
        files: [
          new File([new Uint8Array(MAX_UPLOAD_IMAGE_BYTES + 1)], 'large.jpg', {
            type: 'image/jpeg',
          }),
        ],
      },
    })

    await waitFor(() =>
      expect(screen.getByAltText('Avatar preview')).toBeInTheDocument(),
    )
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith('https://assets.example/avatar.jpg'),
    )
    expect(clientFetch).toHaveBeenCalledTimes(1)
    const uploaded = (clientFetch.mock.calls[0]![1] as FormData).get(
      'file',
    ) as File
    expect(uploaded.type).toBe('image/jpeg')
    expect(uploaded.size).toBe(100_000)
    expect(uploaded.name).toBe('large.jpeg')
  })

  it('shows a clear size message when the upload returns 413', async () => {
    clientFetch.mockResolvedValueOnce({
      ok: false,
      status: 413,
      statusText: 'Payload Too Large',
      data: '',
    })
    const { input } = renderDialog()

    fireEvent.change(input, {
      target: {
        files: [new File(['png'], 'avatar.png', { type: 'image/png' })],
      },
    })
    await waitFor(() =>
      expect(screen.getByAltText('Avatar preview')).toBeInTheDocument(),
    )
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() =>
      expect(screen.getByText(IMAGE_TOO_LARGE_MESSAGE)).toBeInTheDocument(),
    )
  })

  it('disables Save while a large image redraw is in flight', async () => {
    const bitmap = deferred<FakeBitmap>()
    vi.stubGlobal('createImageBitmap', vi.fn().mockReturnValue(bitmap.promise))
    stubCanvas()
    const { input, onSave, onOpenChange } = renderDialog()

    fireEvent.change(input, { target: { files: [largeJpeg('large.jpg')] } })

    const save = screen.getByRole('button', { name: /^save$/i })
    await waitFor(() => expect(save).toBeDisabled())
    expect(onOpenChange).not.toHaveBeenCalled()

    bitmap.resolve({ width: 3000, height: 2000, close: vi.fn() })
    await waitFor(() =>
      expect(screen.getByAltText('Avatar preview')).toBeInTheDocument(),
    )
    expect(save).toBeEnabled()
    await userEvent.click(save)
    await waitFor(() => expect(onSave).toHaveBeenCalled())
  })

  it('ignores an earlier redraw that finishes after a newer selection', async () => {
    const first = deferred<FakeBitmap>()
    const second = deferred<FakeBitmap>()
    const createImageBitmap = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    vi.stubGlobal('createImageBitmap', createImageBitmap)
    stubCanvas()
    const { input, onSave } = renderDialog()

    fireEvent.change(input, { target: { files: [largeJpeg('first.jpg')] } })
    fireEvent.change(input, { target: { files: [largeJpeg('second.jpg')] } })
    await waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(2))

    second.resolve({ width: 3000, height: 2000, close: vi.fn() })
    await waitFor(() =>
      expect(screen.getByAltText('Avatar preview')).toBeInTheDocument(),
    )
    const firstBitmap = { width: 1000, height: 1000, close: vi.fn() }
    first.resolve(firstBitmap)
    await waitFor(() => expect(firstBitmap.close).toHaveBeenCalled())

    await userEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    const uploaded = (clientFetch.mock.calls[0]![1] as FormData).get(
      'file',
    ) as File
    expect(uploaded.name).toBe('second.jpeg')
  })

  it('ignores a redraw that finishes after the image is removed', async () => {
    const pending = deferred<FakeBitmap>()
    vi.stubGlobal('createImageBitmap', vi.fn().mockReturnValue(pending.promise))
    stubCanvas()
    const { input, onSave, onOpenChange } = renderDialog(
      'https://assets.example/old.jpg',
    )
    expect(screen.getByAltText('Avatar preview')).toBeInTheDocument()

    fireEvent.change(input, { target: { files: [largeJpeg('large.jpg')] } })
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /remove image/i }),
      ).toBeInTheDocument(),
    )
    fireEvent.click(screen.getByRole('button', { name: /remove image/i }))
    const bitmap = { width: 3000, height: 2000, close: vi.fn() }
    pending.resolve(bitmap)
    await waitFor(() => expect(bitmap.close).toHaveBeenCalled())

    expect(screen.queryByAltText('Avatar preview')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSave).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(clientFetch).not.toHaveBeenCalled()
  })

  it('rejects an unsupported image type before uploading', async () => {
    const { input } = renderDialog()

    fireEvent.change(input, {
      target: {
        files: [new File(['webp'], 'avatar.webp', { type: 'image/webp' })],
      },
    })

    await waitFor(() =>
      expect(screen.getByText(IMAGE_UNSUPPORTED_MESSAGE)).toBeInTheDocument(),
    )
    expect(clientFetch).not.toHaveBeenCalled()
  })
})
