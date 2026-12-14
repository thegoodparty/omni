import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Button,
  XCircleIcon,
} from '@styleguide'

interface ErrorMessageProps {
  title?: string
  message: string | null
  onDismiss?: () => void
  show?: boolean
}

export const ErrorMessage = ({
  title = 'Error',
  message,
  onDismiss,
  show = false,
}: ErrorMessageProps) => {
  if (!show || !message) return null

  return (
    <Alert variant="destructive" icon={<XCircleIcon />} className="mt-4">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
      {onDismiss && (
        <AlertAction>
          <Button
            type="button"
            variant="alertOutline"
            size="small"
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        </AlertAction>
      )}
    </Alert>
  )
}
