import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import {
  Cropper,
  SimpleLine,
  type CropperRef,
  type CropperState,
} from 'react-advanced-cropper'
import 'react-advanced-cropper/dist/style.css'
import 'react-advanced-cropper/dist/themes/corners.css'
import {
  EMAIL_BLOCK_BUTTON_LABEL_MAX_LENGTH,
  EMAIL_URL_MAX_LENGTH,
} from '@goodparty_org/contracts'
import {
  AspectRatio,
  Badge,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@styleguide'
import { RefreshIcon, Trash2Icon } from '@styleguide/components/ui/icons'
import { useIsMobile } from '@styleguide/hooks/use-mobile'
import {
  defaultLetterCrop,
  fitEmailImage,
  LETTER_PHOTO_RATIO,
  loadImage,
  type CropBox,
} from './emailLetterImage.util'

// The door knocking step drawers' height: the styleguide caps a bottom drawer
// at 80vh through a direction-scoped variant, so the cap is restated there.
const TALL_DRAWER_CLASSNAME =
  'h-[92dvh] data-[vaul-drawer-direction=bottom]:max-h-[92dvh]'

// The emoji the subject offers, as the prototype picked them.
export const LETTER_EMOJI = ['👋', '🗳️', '🏡', '🌳', '📣', '🙌', '❤️', '✅']

// A Drawer below the styleguide's mobile line, a Dialog above it, as
// SharePlanModal does. `returnFocus` puts focus back on the email part that
// opened it, which may have been swapped (Add photo becomes the photo).
const LetterOverlay = ({
  open,
  onOpenChange,
  title,
  children,
  footer,
  tall = false,
  returnFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
  footer?: ReactNode
  tall?: boolean
  returnFocus?: () => void
}) => {
  const isMobile = useIsMobile()
  const onCloseAutoFocus = returnFocus
    ? (event: Event) => {
        event.preventDefault()
        returnFocus()
      }
    : undefined
  return isMobile ? (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        className={tall ? TALL_DRAWER_CLASSNAME : undefined}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
        </DrawerHeader>
        <DrawerBody>{children}</DrawerBody>
        {footer && <DrawerFooter>{footer}</DrawerFooter>}
      </DrawerContent>
    </Drawer>
  ) : (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {children}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}

const isHttpsUrl = (value: string): boolean => {
  try {
    return new URL(value.trim()).protocol === 'https:'
  } catch {
    return false
  }
}

interface LetterButtonDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  label: string
  url: string
  onSave: (label: string, url: string) => void
  onRemove: () => void
  returnFocus?: () => void
}

// The button's words and link. Save needs both; Remove takes it off the
// email.
export const LetterButtonDialog = ({
  open,
  onOpenChange,
  label,
  url,
  onSave,
  onRemove,
  returnFocus,
}: LetterButtonDialogProps) => {
  const [text, setText] = useState(label)
  const [link, setLink] = useState(url)
  const [tried, setTried] = useState(false)
  useEffect(() => {
    if (!open) return
    setText(label)
    setLink(url)
    setTried(false)
  }, [open, label, url])

  const textError = tried && !text.trim() ? 'Add the words on your button.' : ''
  const linkError = !tried
    ? ''
    : !link.trim()
      ? 'Add the link this button opens.'
      : !isHttpsUrl(link)
        ? 'Links must start with https://.'
        : ''
  const hasButton = Boolean(label.trim() || url.trim())

  return (
    <LetterOverlay
      open={open}
      onOpenChange={onOpenChange}
      title="Button"
      tall
      returnFocus={returnFocus}
      footer={
        <div className="flex w-full flex-col gap-2">
          <Button
            type="button"
            size="large"
            className="w-full"
            onClick={() => {
              setTried(true)
              if (!text.trim() || !isHttpsUrl(link)) return
              onSave(text.trim(), link.trim())
            }}
          >
            Save button
          </Button>
          {hasButton && (
            <Button
              type="button"
              size="large"
              variant="ghostDestructive"
              className="w-full"
              icon={<Trash2Icon aria-hidden />}
              onClick={onRemove}
            >
              Remove button
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="email-letter-button-label">Button text</Label>
          <Input
            id="email-letter-button-label"
            value={text}
            placeholder="Learn more"
            maxLength={EMAIL_BLOCK_BUTTON_LABEL_MAX_LENGTH}
            aria-invalid={Boolean(textError)}
            onChange={(e) => setText(e.target.value)}
          />
          {textError && <p className="text-xs text-destructive">{textError}</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="email-letter-button-url">Link</Label>
          <Input
            id="email-letter-button-url"
            type="url"
            placeholder="https://"
            value={link}
            maxLength={EMAIL_URL_MAX_LENGTH}
            aria-invalid={Boolean(linkError)}
            onChange={(e) => setLink(e.target.value)}
          />
          {linkError && <p className="text-xs text-destructive">{linkError}</p>}
        </div>
      </div>
    </LetterOverlay>
  )
}

// The crop frame, styled through the cropper's own class props: a 2px
// primary frame with small white square corners edged in primary. The
// important marks beat the corners theme, which SMS's crop loads globally.
const CROP_STENCIL_CLASSES = {
  lineClassNames: {
    default: 'border-primary!',
    hover: 'border-primary!',
    north: 'border-t-2!',
    south: 'border-b-2!',
    east: 'border-r-2!',
    west: 'border-l-2!',
  },
  handlerWrapperClassNames: {
    default: 'size-7.5! transform-none! -translate-1/2!',
  },
  handlerClassNames: {
    default:
      'size-3! rounded-xs! border-2! border-solid! border-primary! bg-background! opacity-100!',
  },
}

// The top edge also carries the 3:2 badge, so it sits inside the frame's
// top-left corner and moves with it.
const LetterCropLine = (props: ComponentProps<typeof SimpleLine>) => (
  <>
    <SimpleLine {...props} />
    {props.position === 'north' && (
      <div className="pointer-events-none absolute top-2 left-2">
        <Badge>3:2</Badge>
      </div>
    )}
  </>
)

const FRAME_CORNERS = [
  '-top-1.5 -left-1.5',
  '-top-1.5 -right-1.5',
  '-bottom-1.5 -left-1.5',
  '-bottom-1.5 -right-1.5',
] as const

const CORNER_HANDLERS = {
  westNorth: true,
  eastNorth: true,
  westSouth: true,
  eastSouth: true,
  north: false,
  south: false,
  west: false,
  east: false,
}

type PhotoShape = 'crop' | 'whole'

interface LetterPhotoDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  // The file just picked, or the one this photo was cut from this session.
  // Null for a photo saved before, which can only be replaced or removed.
  file: File | null
  url: string
  // Uploads the cut and answers its link, or throws with the reason.
  upload: (file: File) => Promise<string>
  onSaved: (url: string) => void
  onReplace: () => void
  onRemove: () => void
  uploadError: (error: unknown) => string
  returnFocus?: () => void
}

// Crop first, at 3:2, the shape the email shows a photo in; Show whole image
// keeps a flyer or poster as it is, and a tall image opens on it.
export const LetterPhotoDialog = ({
  open,
  onOpenChange,
  file,
  url,
  upload,
  onSaved,
  onReplace,
  onRemove,
  uploadError,
  returnFocus,
}: LetterPhotoDialogProps) => {
  const [shape, setShape] = useState<PhotoShape>('crop')
  const [fileUrl, setFileUrl] = useState<string | null>(null)
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cropFailed, setCropFailed] = useState(false)
  const cropperRef = useRef<CropperRef>(null)

  useEffect(() => {
    if (!file) {
      setFileUrl(null)
      setImage(null)
      return
    }
    let gone = false
    const objectUrl = URL.createObjectURL(file)
    setFileUrl(objectUrl)
    setShape('crop')
    setError(null)
    setCropFailed(false)
    setImage(null)
    setReading(true)
    void loadImage(file)
      .then((loaded) => {
        if (gone) return
        setImage(loaded ?? null)
        if (loaded && loaded.naturalHeight > loaded.naturalWidth) {
          setShape('whole')
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!gone) setReading(false)
      })
    return () => {
      gone = true
      URL.revokeObjectURL(objectUrl)
    }
  }, [file])

  const fail = () => {
    setCropFailed(true)
    setError("We couldn't crop that image. Choose another.")
  }

  const save = async () => {
    if (!file) {
      onOpenChange(false)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const loaded = image ?? (await loadImage(file))
      const coordinates = cropperRef.current?.getCoordinates()
      const crop: CropBox | null =
        shape === 'whole' || !coordinates
          ? null
          : {
              x: coordinates.left,
              y: coordinates.top,
              width: coordinates.width,
              height: coordinates.height,
            }
      const fitted = loaded ? await fitEmailImage(file, loaded, crop) : null
      if (!fitted) {
        fail()
        return
      }
      onSaved(await upload(fitted))
    } catch (e) {
      setError(uploadError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <LetterOverlay
      open={open}
      onOpenChange={onOpenChange}
      title="Crop photo"
      tall
      returnFocus={returnFocus}
      footer={
        reading ? undefined : (
          <div className="flex w-full flex-col gap-2">
            {cropFailed ? (
              <Button
                type="button"
                size="large"
                className="w-full"
                onClick={onReplace}
              >
                Choose another photo
              </Button>
            ) : (
              <Button
                type="button"
                size="large"
                className="w-full"
                loading={saving}
                onClick={() => {
                  void save()
                }}
              >
                Save
              </Button>
            )}
            <Button
              type="button"
              size="large"
              variant="ghostDestructive"
              className="w-full"
              icon={<Trash2Icon aria-hidden />}
              disabled={saving}
              onClick={onRemove}
            >
              Remove photo
            </Button>
          </div>
        )
      }
    >
      {file && reading ? (
        <div
          className="flex flex-col items-center gap-3 py-10"
          role="status"
          aria-live="polite"
        >
          <Spinner />
          <p className="text-sm text-foreground">Uploading {file.name}…</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {file && fileUrl ? (
            <Tabs
              value={shape}
              onValueChange={(next) =>
                setShape(next === 'whole' ? 'whole' : 'crop')
              }
              className="gap-2"
            >
              <TabsList aria-label="Photo shape">
                <TabsTrigger value="crop">Crop to 3:2</TabsTrigger>
                <TabsTrigger value="whole">Show whole image</TabsTrigger>
              </TabsList>
              <TabsContent value="crop">
                <div className="relative">
                  <Cropper
                    ref={cropperRef}
                    src={fileUrl}
                    className="h-80 max-h-[60vh] rounded-xl bg-muted!"
                    stencilProps={{
                      aspectRatio: LETTER_PHOTO_RATIO,
                      handlers: CORNER_HANDLERS,
                      lineComponent: LetterCropLine,
                      ...CROP_STENCIL_CLASSES,
                    }}
                    backgroundWrapperProps={{
                      scaleImage: false,
                      moveImage: false,
                    }}
                    defaultCoordinates={({ imageSize }: CropperState) => {
                      const box = defaultLetterCrop(
                        imageSize.width,
                        imageSize.height,
                      )
                      return {
                        left: box.x,
                        top: box.y,
                        width: box.width,
                        height: box.height,
                      }
                    }}
                  />
                </div>
              </TabsContent>
              <TabsContent value="whole">
                {/* The same frame, on the whole image's own edges: fixed,
                    nothing dimmed, no ratio. */}
                <div className="relative mx-auto w-fit">
                  {/* eslint-disable-next-line @next/next/no-img-element -- a local file's object URL */}
                  <img
                    src={fileUrl}
                    alt="Your photo, whole"
                    className="block max-h-80 w-auto object-contain"
                  />
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0 rounded-sm border-2 border-primary"
                  >
                    {FRAME_CORNERS.map((corner) => (
                      <span
                        key={corner}
                        className={cn(
                          'absolute size-3 rounded-xs border-2 border-primary bg-background',
                          corner,
                        )}
                      />
                    ))}
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          ) : (
            url && (
              <AspectRatio ratio={LETTER_PHOTO_RATIO}>
                {/* eslint-disable-next-line @next/next/no-img-element -- the upload's S3 host is not in next.config's image domains */}
                <img
                  src={url}
                  alt="Your photo"
                  className="size-full object-cover"
                />
              </AspectRatio>
            )
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              icon={<RefreshIcon aria-hidden />}
              disabled={saving}
              onClick={onReplace}
            >
              Replace
            </Button>
          </div>
          {file && (
            <p className="text-xs text-muted-foreground">
              {shape === 'whole'
                ? 'Your image keeps its shape. Good for flyers and posters.'
                : 'Photos are cropped to 3:2 so they fit your email.'}
            </p>
          )}
          {error && (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </LetterOverlay>
  )
}

interface LetterSignatureDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  url: string
  onReplace: () => void
  onRemove: () => void
  returnFocus?: () => void
}

// A set signature image: Replace, then Done and a red Remove signature image.
export const LetterSignatureDialog = ({
  open,
  onOpenChange,
  url,
  onReplace,
  onRemove,
  returnFocus,
}: LetterSignatureDialogProps) => (
  <LetterOverlay
    open={open}
    onOpenChange={onOpenChange}
    title="Signature image"
    returnFocus={returnFocus}
    footer={
      <div className="flex w-full flex-col gap-2">
        <Button
          type="button"
          size="large"
          className="w-full"
          onClick={() => onOpenChange(false)}
        >
          Done
        </Button>
        <Button
          type="button"
          size="large"
          variant="ghostDestructive"
          className="w-full"
          icon={<Trash2Icon aria-hidden />}
          onClick={onRemove}
        >
          Remove signature image
        </Button>
      </div>
    }
  >
    <div className="space-y-4">
      {url && (
        // eslint-disable-next-line @next/next/no-img-element -- the upload's S3 host is not in next.config's image domains
        <img
          src={url}
          alt="Your signature"
          className="block h-16 w-auto max-w-full object-contain object-left"
        />
      )}
      <Button
        type="button"
        variant="ghost"
        icon={<RefreshIcon aria-hidden />}
        onClick={onReplace}
      >
        Replace
      </Button>
    </div>
  </LetterOverlay>
)

interface LetterEmojiDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (emoji: string) => void
  returnFocus?: () => void
}

// A fixed set of emoji for the subject, as the SMS format bar offers them.
export const LetterEmojiDialog = ({
  open,
  onOpenChange,
  onPick,
  returnFocus,
}: LetterEmojiDialogProps) => (
  <LetterOverlay
    open={open}
    onOpenChange={onOpenChange}
    title="Add an emoji"
    returnFocus={returnFocus}
  >
    <div className="grid grid-cols-4 gap-2">
      {LETTER_EMOJI.map((emoji) => (
        <Button
          key={emoji}
          type="button"
          variant="ghost"
          aria-label={`Add ${emoji}`}
          onClick={() => onPick(emoji)}
        >
          {emoji}
        </Button>
      ))}
    </div>
  </LetterOverlay>
)
