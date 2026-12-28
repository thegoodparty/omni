import { FetchError } from 'ofetch'

// The webapp's /api proxy on Vercel caps request bodies at 4.5 MB. Keep
// uploaded image files below that with headroom for multipart framing.
export const MAX_UPLOAD_IMAGE_BYTES = 4_000_000
export const ACCEPTED_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
] as const

export const IMAGE_UNSUPPORTED_MESSAGE = 'Choose a JPG, PNG, or GIF image.'
export const IMAGE_TOO_LARGE_MESSAGE =
  'That image is too large. Choose an image under 4 MB.'
export const IMAGE_UNREADABLE_MESSAGE =
  "Couldn't read that image. Choose a JPG, PNG, or GIF under 4 MB."

const IMAGE_MAX_EDGE = 1600
const IMAGE_SCALES = [1, 0.75, 0.5]
const IMAGE_QUALITIES = [0.9, 0.75, 0.5]

export type PrepareImageResult =
  | { ok: true; file: File }
  | { ok: false; message: string }

// Rejects unsupported types and redraws a supported image over the proxy cap
// into a JPEG that fits, so the browser never sends a body the /api proxy
// refuses with 413.
export const prepareImageForUpload = async (
  file: File,
): Promise<PrepareImageResult> => {
  if (
    !ACCEPTED_IMAGE_TYPES.includes(
      file.type as (typeof ACCEPTED_IMAGE_TYPES)[number],
    )
  ) {
    return { ok: false, message: IMAGE_UNSUPPORTED_MESSAGE }
  }
  if (file.size <= MAX_UPLOAD_IMAGE_BYTES) return { ok: true, file }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, {
      imageOrientation: 'from-image',
    })
  } catch {
    return { ok: false, message: IMAGE_UNREADABLE_MESSAGE }
  }

  try {
    const edge = Math.max(bitmap.width, bitmap.height)
    if (edge <= 0) return { ok: false, message: IMAGE_UNREADABLE_MESSAGE }
    const base = Math.min(IMAGE_MAX_EDGE, edge)
    for (const scale of IMAGE_SCALES) {
      const ratio = (base * scale) / edge
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio))
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio))
      const ctx = canvas.getContext('2d')
      if (!ctx) return { ok: false, message: IMAGE_UNREADABLE_MESSAGE }
      // JPEG has no transparency: a PNG avatar fills white, not black.
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      for (const quality of IMAGE_QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', quality),
        )
        if (blob && blob.size <= MAX_UPLOAD_IMAGE_BYTES) {
          const name = file.name.replace(/\.[^.]+$/, '') || 'image'
          return {
            ok: true,
            file: new File([blob], `${name}.jpeg`, { type: 'image/jpeg' }),
          }
        }
      }
    }
    return { ok: false, message: IMAGE_TOO_LARGE_MESSAGE }
  } finally {
    bitmap.close()
  }
}

export const isImageTooLargeError = (error: unknown): boolean =>
  error instanceof FetchError &&
  (error.status === 413 || error.response?.status === 413)
