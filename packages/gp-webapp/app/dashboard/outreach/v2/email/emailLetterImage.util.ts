import {
  EMAIL_IMAGE_ALLOWED_MIME_TYPES,
  EMAIL_IMAGE_MAX_BYTES,
} from '@goodparty_org/contracts'

export const LETTER_PHOTO_RATIO = 3 / 2

// The email is 600px wide; twice that stays sharp on a high-density screen.
export const EMAIL_IMAGE_MAX_WIDTH = 1200

const QUALITIES = [0.9, 0.8, 0.7, 0.5]

export type EmailImageType = (typeof EMAIL_IMAGE_ALLOWED_MIME_TYPES)[number]

export const emailImageType = (file: File): EmailImageType | undefined =>
  EMAIL_IMAGE_ALLOWED_MIME_TYPES.find((type) => type === file.type)

export interface CropBox {
  x: number
  y: number
  width: number
  height: number
}

// Opens inset, as the text crop does, so the dimmed edge shows what is cut.
const DEFAULT_CROP_SCALE = 0.8

export const defaultLetterCrop = (width: number, height: number): CropBox => {
  const fitWidth = Math.min(width, height * LETTER_PHOTO_RATIO)
  const boxWidth = fitWidth * DEFAULT_CROP_SCALE
  const boxHeight = boxWidth / LETTER_PHOTO_RATIO
  return {
    x: (width - boxWidth) / 2,
    y: (height - boxHeight) / 2,
    width: boxWidth,
    height: boxHeight,
  }
}

export const loadImage = async (
  file: File,
): Promise<HTMLImageElement | null> => {
  const url = URL.createObjectURL(file)
  const image = new Image()
  image.src = url
  try {
    await image.decode()
    return image
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

const toBlob = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality),
  )

// The file the email gets: the crop (or the whole image) redrawn as a JPEG
// at most 1200px wide, so a large photo is downsized rather than refused. A
// whole image already small enough goes up as it is, which keeps a GIF
// moving. Null only when even the smallest redraw is over the upload cap.
export const fitEmailImage = async (
  file: File,
  image: HTMLImageElement,
  crop: CropBox | null,
): Promise<File | null> => {
  const width = image.naturalWidth
  const height = image.naturalHeight
  if (
    crop === null &&
    file.size <= EMAIL_IMAGE_MAX_BYTES &&
    width <= EMAIL_IMAGE_MAX_WIDTH
  ) {
    return file
  }
  const source = crop ?? { x: 0, y: 0, width, height }
  if (source.width <= 0 || source.height <= 0) return null
  const scale = Math.min(1, EMAIL_IMAGE_MAX_WIDTH / source.width)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.width * scale))
  canvas.height = Math.max(1, Math.round(source.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(
    image,
    source.x,
    source.y,
    source.width,
    source.height,
    0,
    0,
    canvas.width,
    canvas.height,
  )
  for (const quality of QUALITIES) {
    const blob = await toBlob(canvas, quality)
    if (blob && blob.size <= EMAIL_IMAGE_MAX_BYTES) {
      const name = file.name.replace(/\.[^.]+$/, '') || 'photo'
      return new File([blob], `${name}.jpeg`, { type: 'image/jpeg' })
    }
  }
  return null
}
