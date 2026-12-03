import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMAIL_IMAGE_MAX_BYTES } from '@goodparty_org/contracts'
import {
  EMAIL_IMAGE_MAX_WIDTH,
  defaultLetterCrop,
  emailImageType,
  fitEmailImage,
  loadImage,
} from './emailLetterImage.util'

const fileOf = (name: string, type: string, size = 10) =>
  new File([new Uint8Array(size)], name, { type })

const imageOf = (naturalWidth: number, naturalHeight: number) =>
  ({ naturalWidth, naturalHeight }) as HTMLImageElement

// jsdom has no canvas: a stub that records the drawing and answers toBlob
// with a blob whose size the test picks per quality.
const stubCanvas = ({
  context = true,
  sizeAt = () => 100,
}: {
  context?: boolean
  sizeAt?: (quality: number) => number
} = {}) => {
  const ctx = {
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  }
  const qualities: number[] = []
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => (context ? ctx : null)),
    toBlob: vi.fn(
      (cb: (blob: Blob | null) => void, type: string, quality: number) => {
        qualities.push(quality)
        cb(new Blob([new Uint8Array(sizeAt(quality))], { type }))
      },
    ),
  }
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(
    (tag: string, options?: ElementCreationOptions) =>
      tag === 'canvas'
        ? (canvas as unknown as HTMLCanvasElement)
        : create(tag, options),
  )
  return { canvas, ctx, qualities }
}

describe('fitEmailImage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('passes a small uncropped image through untouched, keeping a GIF', async () => {
    const { canvas } = stubCanvas()
    const gif = fileOf('wave.gif', 'image/gif')

    expect(await fitEmailImage(gif, imageOf(600, 400), null)).toBe(gif)
    expect(canvas.toBlob).not.toHaveBeenCalled()
  })

  it('scales a wide image down to 1200px on a white background', async () => {
    const { canvas, ctx, qualities } = stubCanvas()
    const image = imageOf(2400, 1600)

    const fitted = await fitEmailImage(
      fileOf('town-hall.png', 'image/png'),
      image,
      null,
    )

    expect(canvas.width).toBe(EMAIL_IMAGE_MAX_WIDTH)
    expect(canvas.height).toBe(800)
    expect(ctx.fillStyle).toBe('#ffffff')
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 1200, 800)
    expect(ctx.drawImage).toHaveBeenCalledWith(
      image,
      0,
      0,
      2400,
      1600,
      0,
      0,
      1200,
      800,
    )
    expect(qualities).toEqual([0.9])
    expect(fitted?.name).toBe('town-hall.jpeg')
    expect(fitted?.type).toBe('image/jpeg')
  })

  it('redraws a crop at its own size when it is narrow enough', async () => {
    const { canvas, ctx } = stubCanvas()
    const image = imageOf(1000, 1000)
    const crop = { x: 100, y: 200, width: 600, height: 400 }

    await fitEmailImage(fileOf('a.jpg', 'image/jpeg'), image, crop)

    expect(canvas.width).toBe(600)
    expect(canvas.height).toBe(400)
    expect(ctx.drawImage).toHaveBeenCalledWith(
      image,
      100,
      200,
      600,
      400,
      0,
      0,
      600,
      400,
    )
  })

  it('steps the JPEG quality down until the file is under the cap', async () => {
    const { qualities } = stubCanvas({
      sizeAt: (quality) =>
        quality > 0.7 ? EMAIL_IMAGE_MAX_BYTES + 1 : EMAIL_IMAGE_MAX_BYTES,
    })

    const fitted = await fitEmailImage(
      fileOf('big.photo.png', 'image/png', EMAIL_IMAGE_MAX_BYTES + 1),
      imageOf(800, 600),
      null,
    )

    expect(qualities).toEqual([0.9, 0.8, 0.7])
    expect(fitted?.size).toBe(EMAIL_IMAGE_MAX_BYTES)
    expect(fitted?.name).toBe('big.photo.jpeg')
  })

  it('is null when even the lowest quality is over the cap', async () => {
    const { qualities } = stubCanvas({
      sizeAt: () => EMAIL_IMAGE_MAX_BYTES + 1,
    })

    expect(
      await fitEmailImage(
        fileOf('huge.png', 'image/png'),
        imageOf(3000, 2000),
        null,
      ),
    ).toBeNull()
    expect(qualities).toEqual([0.9, 0.8, 0.7, 0.5])
  })

  it('is null for a crop with no size', async () => {
    const { canvas } = stubCanvas()

    expect(
      await fitEmailImage(fileOf('a.png', 'image/png'), imageOf(800, 600), {
        x: 10,
        y: 10,
        width: 0,
        height: 40,
      }),
    ).toBeNull()
    expect(canvas.getContext).not.toHaveBeenCalled()
  })

  it('is null without a 2d context', async () => {
    const { canvas } = stubCanvas({ context: false })

    expect(
      await fitEmailImage(
        fileOf('a.png', 'image/png'),
        imageOf(2400, 1600),
        null,
      ),
    ).toBeNull()
    expect(canvas.toBlob).not.toHaveBeenCalled()
  })
})

describe('defaultLetterCrop', () => {
  it('insets a 3:2 box in a wide image, fitted to its height', () => {
    expect(defaultLetterCrop(3000, 1000)).toEqual({
      x: 900,
      y: 100,
      width: 1200,
      height: 800,
    })
  })

  it('insets a 3:2 box in a tall image, fitted to its width', () => {
    expect(defaultLetterCrop(1500, 3000)).toEqual({
      x: 150,
      y: 1100,
      width: 1200,
      height: 800,
    })
  })
})

describe('emailImageType', () => {
  it('takes the types the email accepts', () => {
    expect(emailImageType(fileOf('a.jpg', 'image/jpeg'))).toBe('image/jpeg')
    expect(emailImageType(fileOf('a.png', 'image/png'))).toBe('image/png')
    expect(emailImageType(fileOf('a.gif', 'image/gif'))).toBe('image/gif')
  })

  it('refuses any other type', () => {
    expect(emailImageType(fileOf('a.webp', 'image/webp'))).toBeUndefined()
    expect(emailImageType(fileOf('a.pdf', 'application/pdf'))).toBeUndefined()
  })
})

describe('loadImage', () => {
  // jsdom's images have no decode, so each case gives them one.
  const decodeWith = (decode: () => Promise<void>) =>
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      configurable: true,
      value: decode,
    })

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:picked')
    URL.revokeObjectURL = vi.fn()
  })

  afterEach(() => {
    Reflect.deleteProperty(HTMLImageElement.prototype, 'decode')
  })

  it('answers the decoded image and frees its object URL', async () => {
    decodeWith(() => Promise.resolve())
    const image = await loadImage(fileOf('a.png', 'image/png'))
    expect(image).toBeInstanceOf(HTMLImageElement)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picked')
  })

  it('is null for an image that fails to decode, and still frees the URL', async () => {
    decodeWith(() => Promise.reject(new Error('EncodingError')))
    expect(await loadImage(fileOf('broken.png', 'image/png'))).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picked')
  })
})
