'use client'

import * as React from 'react'
import * as AvatarPrimitive from '@radix-ui/react-avatar'

import { cn } from '@styleguide/lib/utils'
import { GoodPartyOrgLogo } from './good-party-org-logo'

type AiAvatarSize =
  | 'xSmall'
  | 'small'
  | 'medium'
  | 'large'
  | 'xLarge'
  | 'xxLarge'

// The same steps as Avatar, 24 to 64px.
const rootSize: Record<AiAvatarSize, string> = {
  xSmall: 'size-6',
  small: 'size-8',
  medium: 'size-10',
  large: 'size-12',
  xLarge: 'size-14',
  xxLarge: 'size-16',
}

// The heart keeps about half the circle at every size.
const logoSize: Record<AiAvatarSize, string> = {
  xSmall: 'h-3 w-3.5',
  small: 'h-3.5 w-4',
  medium: 'h-4 w-5',
  large: 'h-5 w-6',
  xLarge: 'h-6 w-7',
  xxLarge: 'h-7 w-8',
}

const GRADIENT_STYLE = {
  background:
    'linear-gradient(to bottom right, var(--ai-avatar-gradient-from), var(--ai-avatar-gradient-to))',
}

type AiAvatarBackground = 'gradient' | 'muted' | 'card' | 'blue' | 'red'

const backgroundClass: Record<AiAvatarBackground, string> = {
  // Drawn from --ai-avatar-gradient-* (inline style below), set once in the
  // theme so every chat's avatar matches.
  gradient: '',
  muted: 'bg-muted',
  card: 'bg-card',
  blue: 'bg-brand-blue-100',
  red: 'bg-brand-red-100',
}

interface AiAvatarProps extends Omit<
  React.ComponentProps<typeof AvatarPrimitive.Root>,
  'children'
> {
  size?: AiAvatarSize
  /** What sits behind the logo: the light brand gradient or one flat color. */
  background?: AiAvatarBackground
  /** Black and white, for an assistant that can't answer now (no connection). */
  grayscale?: boolean
  /** A picture for the assistant, such as a character. Falls back to the logo. */
  src?: string
  alt?: string
}

/**
 * Shows the GoodParty heart on a light brand gradient by default, or on one
 * flat color with `background`. Pass `src`
 * to show a picture instead; the logo stays as the fallback while it loads or
 * if it fails.
 *
 * @summary Use for an AI assistant's face, like the chat drawer header or the
 * mark beside each reply. For a person, use Avatar.
 */
function AiAvatar({
  className,
  size = 'small',
  background = 'gradient',
  grayscale = false,
  src,
  alt = '',
  ...props
}: AiAvatarProps) {
  return (
    <AvatarPrimitive.Root
      data-slot="ai-avatar"
      className={cn(
        'relative flex shrink-0 overflow-hidden rounded-full',
        rootSize[size],
        grayscale && 'opacity-50 grayscale',
        className,
      )}
      {...props}
    >
      {src ? (
        <AvatarPrimitive.Image
          src={src}
          alt={alt}
          className="aspect-square size-full object-cover"
        />
      ) : null}
      <AvatarPrimitive.Fallback
        className={cn(
          'flex size-full items-center justify-center rounded-full',
          backgroundClass[background],
        )}
        style={background === 'gradient' ? GRADIENT_STYLE : undefined}
      >
        <GoodPartyOrgLogo className={logoSize[size]} />
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  )
}

export { AiAvatar }
export type { AiAvatarBackground, AiAvatarSize }
