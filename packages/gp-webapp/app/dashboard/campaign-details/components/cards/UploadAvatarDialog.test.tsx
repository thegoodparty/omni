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

const renderDialog = () => {
  const onSave = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <UploadAvatarDialog
      open
      onOpenChange={onOpenChange}
      currentImage={null}
      onSave={onSave}
    />,
  )
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  return { input, onSave, onOpenChange }
}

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
