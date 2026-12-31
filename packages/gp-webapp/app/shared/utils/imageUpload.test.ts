import { afterEach, describe, expect, it, vi } from 'vitest'
import { FetchError } from 'ofetch'
import {
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_UNREADABLE_MESSAGE,
  IMAGE_UNSUPPORTED_MESSAGE,
  MAX_UPLOAD_IMAGE_BYTES,
  isImageTooLargeError,
  prepareImageForUpload,
} from './imageUpload'

const imageFile = (
  size: number,
  type = 'image/jpeg',
  name = 'headshot.jpg',
): File => new File([new Uint8Array(size)], name, { type })

const stubBitmap = (width = 3000, height = 2000) => {
  const bitmap = { width, height, close: vi.fn() }
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
  return bitmap
}

const stubCanvas = (sizes: number[]) => {
  const calls: { width: number; height: number; quality?: number }[] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
    _type,
    quality,
  ) {
    calls.push({ width: this.width, height: this.height, quality })
    const size = sizes[calls.length - 1] ?? 0
    callback(new Blob([new Uint8Array(size)], { type: 'image/jpeg' }))
  })
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('prepareImageForUpload', () => {
  it('returns a supported image already under the cap unchanged', async () => {
    const file = imageFile(500_000, 'image/png', 'avatar.png')
    const decode = vi.fn()
    vi.stubGlobal('createImageBitmap', decode)

    expect(await prepareImageForUpload(file)).toEqual({ ok: true, file })
    expect(decode).not.toHaveBeenCalled()
  })

  it('redraws an oversized photo as a JPEG under the proxy cap', async () => {
    const file = imageFile(MAX_UPLOAD_IMAGE_BYTES + 1)
    const bitmap = stubBitmap()
    const calls = stubCanvas([MAX_UPLOAD_IMAGE_BYTES + 1, 250_000])

    const result = await prepareImageForUpload(file)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.file.type).toBe('image/jpeg')
    expect(result.file.size).toBe(250_000)
    expect(result.file.name).toBe('headshot.jpeg')
    expect(calls).toEqual([
      { width: 1600, height: 1067, quality: 0.9 },
      { width: 1600, height: 1067, quality: 0.75 },
    ])
    expect(bitmap.close).toHaveBeenCalled()
  })

  it('reports the size error when no redraw fits', async () => {
    const file = imageFile(MAX_UPLOAD_IMAGE_BYTES + 1)
    stubBitmap()
    const calls = stubCanvas(
      Array.from({ length: 9 }, () => MAX_UPLOAD_IMAGE_BYTES + 1),
    )

    expect(await prepareImageForUpload(file)).toEqual({
      ok: false,
      message: IMAGE_TOO_LARGE_MESSAGE,
    })
    expect(calls).toHaveLength(9)
  })

  it('rejects an unsupported file type without redrawing', async () => {
    const file = imageFile(500_000, 'image/webp', 'avatar.webp')
    const decode = vi.fn()
    vi.stubGlobal('createImageBitmap', decode)

    expect(await prepareImageForUpload(file)).toEqual({
      ok: false,
      message: IMAGE_UNSUPPORTED_MESSAGE,
    })
    expect(decode).not.toHaveBeenCalled()
  })

  it('reports an unreadable image instead of sending it', async () => {
    const file = imageFile(MAX_UPLOAD_IMAGE_BYTES + 1)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockRejectedValue(new Error('cannot decode')),
    )

    expect(await prepareImageForUpload(file)).toEqual({
      ok: false,
      message: IMAGE_UNREADABLE_MESSAGE,
    })
  })
})

describe('isImageTooLargeError', () => {
  it('recognises a 413 FetchError', () => {
    expect(
      isImageTooLargeError(
        Object.assign(new FetchError('413'), { status: 413 }),
      ),
    ).toBe(true)
  })

  it('ignores other errors', () => {
    expect(isImageTooLargeError(new Error('network'))).toBe(false)
    expect(
      isImageTooLargeError(
        Object.assign(new FetchError('400'), { status: 400 }),
      ),
    ).toBe(false)
  })
})
