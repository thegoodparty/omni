'use client'

import { useEffect, useRef, useState } from 'react'
import { HiddenFileUploadInput } from '@shared/inputs/HiddenFileUploadInput'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  IconButton,
} from '@styleguide'
import { ImageIcon, XMarkIcon } from '@styleguide/components/ui/icons'
import { apiRoutes } from 'gpApi/routes'
import { clientFetch } from 'gpApi/clientFetch'
import { trackEvent, EVENTS } from 'helpers/analyticsHelper'
import {
  IMAGE_TOO_LARGE_MESSAGE,
  isImageTooLargeError,
  prepareImageForUpload,
} from '@shared/utils/imageUpload'

interface UploadAvatarResponse {
  avatar?: string
}

interface UploadAvatarDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentImage?: string | null
  // Called with the new avatar URL after a successful upload.
  onSave: (avatarUrl: string) => void
}

export default function UploadAvatarDialog({
  open,
  onOpenChange,
  currentImage,
  onSave,
}: UploadAvatarDialogProps): React.JSX.Element {
  const fileRef = useRef<HTMLInputElement>(null)
  // Each selection, removal, or dialog reset invalidates any redraw still in
  // flight so a slow earlier result cannot replace the newer choice.
  const selectionRef = useRef(0)
  const [preview, setPreview] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    selectionRef.current += 1
    setPreparing(false)
    if (open) {
      setPreview(currentImage ?? null)
      setFile(null)
      setError(null)
    }
  }, [open, currentImage])

  const handleSelect = async (f: File): Promise<void> => {
    const requestId = ++selectionRef.current
    setError(null)
    setPreparing(true)
    const prepared = await prepareImageForUpload(f)
    if (requestId !== selectionRef.current) return
    setPreparing(false)
    if (!prepared.ok) {
      setFile(null)
      setPreview(null)
      setError(prepared.message)
      return
    }
    setFile(prepared.file)
    const reader = new FileReader()
    reader.onload = (ev) => {
      if (requestId !== selectionRef.current) return
      setPreview(ev.target?.result as string)
    }
    reader.readAsDataURL(prepared.file)
  }

  const removeImage = (): void => {
    selectionRef.current += 1
    setPreparing(false)
    setPreview(null)
    setFile(null)
  }

  const handleSave = async (): Promise<void> => {
    if (preparing) return
    if (!file) {
      onOpenChange(false)
      return
    }
    trackEvent(EVENTS.Settings.PersonalInfo.ClickUpload)
    setSaving(true)
    setError(null)
    try {
      const formData = new FormData()
      formData.append('file', file, file.name)
      const resp = await clientFetch<UploadAvatarResponse>(
        apiRoutes.user.uploadAvatar,
        formData,
        { revalidate: 3600 },
      )
      if (resp.status === 413) {
        setError(IMAGE_TOO_LARGE_MESSAGE)
      } else if (resp.data?.avatar) {
        onSave(resp.data.avatar)
        onOpenChange(false)
      } else {
        setError('Upload failed. Please try again.')
      }
    } catch (err) {
      setError(
        isImageTooLargeError(err)
          ? IMAGE_TOO_LARGE_MESSAGE
          : 'Upload failed. Please try again.',
      )
    }
    setSaving(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Upload Image</DialogTitle>
          <DialogDescription>
            Accepted file types: JPG, PNG or GIF.
          </DialogDescription>
        </DialogHeader>

        <div className="py-2">
          {preview ? (
            <div className="relative mx-auto w-[200px]">
              <IconButton
                type="button"
                variant="neutral"
                size="small"
                onClick={removeImage}
                aria-label="Remove image"
                className="absolute right-2 top-2 z-10"
              >
                <XMarkIcon className="size-4" />
              </IconButton>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={preview}
                alt="Avatar preview"
                className="h-[200px] w-full rounded-lg object-cover"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex w-full flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-border px-4 py-8 transition-colors hover:bg-muted/30"
            >
              <ImageIcon className="size-6 text-foreground" />
              <p className="m-0 font-medium text-foreground">
                Click to add image
              </p>
              <p className="m-0 text-center text-sm text-muted-foreground">
                We recommend using a photo of yourself for credibility and
                legitimacy.
              </p>
            </button>
          )}
          <HiddenFileUploadInput
            ref={fileRef}
            accept="image/png,image/jpeg,image/gif"
            onChange={(f) => void handleSelect(f)}
          />
        </div>

        {error && <p className="m-0 text-sm text-destructive">{error}</p>}

        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            loading={saving || preparing}
            disabled={saving || preparing}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
