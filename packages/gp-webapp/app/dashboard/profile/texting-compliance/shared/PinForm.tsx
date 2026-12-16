'use client'

import { FormEvent, useState } from 'react'
import { REGEXP_ONLY_DIGITS } from 'input-otp'
import { Button, InputOTP, InputOTPGroup, InputOTPSlot } from '@styleguide'
import {
  PinChannel,
  formatPinChannels,
} from 'app/dashboard/profile/texting-compliance/shared/pinChannels'

const PIN_LENGTH = 6

const buildHelperText = (channels: PinChannel[]): string => {
  const channelText = formatPinChannels(channels)
  const baseText =
    'To verify your identity you will be sent a PIN within 2-3 business days'
  if (!channelText) {
    return `${baseText} from CampaignVerify.`
  }
  // "either" implies a choice between options, so only use it when there are
  // multiple channels — with a single channel it's misleading.
  const connector = channels.length === 1 ? 'to your' : 'to either your'
  return `${baseText} ${connector} ${channelText} from CampaignVerify.`
}

interface PinFormProps {
  channels: PinChannel[]
  onSubmit: (pin: string) => void | Promise<void>
  loading?: boolean
  error?: string | null
}

export default function PinForm({
  channels,
  onSubmit,
  loading = false,
  error = null,
}: PinFormProps): React.JSX.Element {
  const [pin, setPin] = useState('')
  const isComplete = pin.length === PIN_LENGTH && /^\d{6}$/.test(pin)

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault()
    if (!isComplete || loading) return
    await onSubmit(pin)
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
      <fieldset disabled={loading} className="flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-xs font-medium text-gray-900">PIN</legend>
        <InputOTP
          maxLength={PIN_LENGTH}
          value={pin}
          onChange={setPin}
          disabled={loading}
          autoFocus
          aria-label="PIN"
          pattern={REGEXP_ONLY_DIGITS}
          pasteTransformer={(pasted) =>
            pasted.replace(/\D/g, '').slice(0, PIN_LENGTH)
          }
        >
          <InputOTPGroup>
            {Array.from({ length: PIN_LENGTH }, (_, index) => (
              <InputOTPSlot
                key={index}
                index={index}
                className="size-12"
                aria-invalid={Boolean(error) || undefined}
              />
            ))}
          </InputOTPGroup>
        </InputOTP>
        <p className="text-xs text-gray-500">{buildHelperText(channels)}</p>
        {error && (
          <p role="alert" className="text-xs text-red-600">
            {error}
          </p>
        )}
      </fieldset>
      <div className="flex justify-end">
        <Button
          type="submit"
          size="large"
          disabled={!isComplete || loading}
          loading={loading}
        >
          Submit
        </Button>
      </div>
    </form>
  )
}
