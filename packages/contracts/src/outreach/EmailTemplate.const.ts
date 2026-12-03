import { z } from 'zod'

// The postal address every email's footer carries. The editor draws the
// footer too, so it lives here rather than only in gp-api's renderer.
export const EMAIL_POSTAL_ADDRESS =
  '916 Silver Spur Rd #310, Rolling Hills Estates, CA 90274'

// Colors come from the designer's "E-mail colors" file, which maps the
// GoodParty palette onto the same roles in every theme so any layout can take
// any theme. A shipped theme key is never edited in place: sends store only
// the key, so a changed theme gets a new key.
export interface EmailThemeColors {
  bg: string
  card: string
  header: string
  headerText: string
  // The line under a light header. Themes with a solid header use the
  // header color. Also the strip at the top of a short email.
  rule: string
  // The band behind a short email's button, when it isn't the rule color.
  band?: string
  // Subheading text, when it isn't the rule color: a theme with no visible
  // lines sets rule to its card color and keeps subheadings readable here.
  subheading?: string
  headline: string
  body: string
  meta: string
  cta: string
  ctaText: string
  accent: string
  accentText: string
  divider: string
}

const WHITE = '#FFFFFF'

// The photo_letter themes: one color tints the button and the profile link,
// text stays neutral, and the page around the card is the color at 9% on
// white (CSS color-mix, precomputed since email clients can't mix). The band
// is that tint too, so short_cta's button never sits on its own color.
// Design-token colors from packages/styleguide/src/design-tokens.css, by
// variable name (Tailwind palette and brand). Email clients don't read CSS variables, so an email needs the hex
// itself; EmailTemplate.const.test.ts checks each one against its token.
export const EMAIL_TAILWIND_COLORS = {
  'tw-zinc-100': '#F4F4F5',
  'tw-zinc-800': '#27272A',
  'tw-slate-700': '#334155',
  'tw-teal-700': '#0F766E',
  'tw-emerald-700': '#047857',
  'tw-orange-700': '#C2410C',
  'tw-rose-800': '#9F1239',
  'tw-violet-900': '#4C1D95',
  'tw-indigo-900': '#312E81',
  'tw-pink-800': '#9D174D',
  'tw-cyan-700': '#0E7490',
  'goodparty-red-800': '#70091B',
  'color-halo-green-700': '#257F68',
  'color-lavender-900': '#441E9F',
} as const

// The page behind a letter: 9% of its color on white, the mix the earlier
// letter colors were picked with.
const letterTint = (hex: string): string =>
  '#' +
  [1, 3, 5]
    .map((i) =>
      Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.09 + 255 * 0.91)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
    .toUpperCase()

const letterTheme = (label: string, color: string, tint: string) => ({
  label,
  colors: {
    bg: tint,
    card: WHITE,
    header: color,
    headerText: WHITE,
    rule: color,
    band: tint,
    headline: '#1E1F20',
    body: '#3E4042',
    meta: '#595C5F',
    cta: color,
    ctaText: WHITE,
    accent: color,
    accentText: WHITE,
    divider: '#E4E4E7',
  },
})

export const EMAIL_THEMES = {
  // The default: black text on white with blue links, for an email whose
  // author hasn't picked colors.
  neutral: {
    label: 'Neutral',
    colors: {
      bg: '#F4F4F5',
      card: WHITE,
      header: WHITE,
      headerText: '#111111',
      rule: WHITE,
      subheading: '#111111',
      band: '#FAFAFA',
      headline: '#111111',
      body: '#111111',
      meta: '#5F6368',
      cta: '#1E63EC',
      ctaText: WHITE,
      accent: '#1E63EC',
      accentText: WHITE,
      divider: '#E4E4E7',
    },
  },
  classic_blue: {
    label: 'Classic blue',
    colors: {
      bg: '#EFF5FF',
      card: WHITE,
      header: '#1E63EC',
      headerText: WHITE,
      rule: '#1E63EC',
      headline: '#0B1529',
      body: '#1D305C',
      meta: '#1D305C',
      cta: '#1E63EC',
      ctaText: WHITE,
      accent: '#DC1438',
      accentText: WHITE,
      divider: '#D6E7FF',
    },
  },
  fresh_green: {
    label: 'Fresh green',
    colors: {
      bg: '#DDF2E8',
      card: WHITE,
      header: '#16695C',
      headerText: WHITE,
      rule: '#16695C',
      headline: '#043630',
      body: '#115449',
      meta: '#115449',
      cta: '#257F68',
      ctaText: WHITE,
      accent: '#FFE06C',
      accentText: '#043630',
      divider: '#B2E1CC',
    },
  },
  warm_sunset: {
    label: 'Warm sunset',
    colors: {
      bg: '#FFEBD8',
      card: WHITE,
      header: '#B74932',
      headerText: WHITE,
      rule: '#B74932',
      headline: '#2E030A',
      body: '#511508',
      meta: '#511508',
      cta: '#B80F2E',
      ctaText: WHITE,
      accent: '#FFE291',
      accentText: '#511508',
      divider: '#FFCAA2',
    },
  },
  bold_red: {
    label: 'Bold red',
    colors: {
      bg: '#FFF1F2',
      card: WHITE,
      header: '#DC1438',
      headerText: WHITE,
      rule: '#DC1438',
      headline: '#0B1529',
      body: '#1D305C',
      meta: '#1D305C',
      cta: '#0048C2',
      ctaText: WHITE,
      accent: '#FFC523',
      accentText: '#060B17',
      divider: '#FFD9DC',
    },
  },
  cream_and_forest: {
    label: 'Cream and forest',
    colors: {
      bg: '#FCF8F3',
      card: WHITE,
      header: WHITE,
      headerText: '#115449',
      rule: '#16695C',
      headline: '#1E1F20',
      body: '#595C5F',
      meta: '#70757A',
      cta: '#16695C',
      ctaText: WHITE,
      accent: '#DDF2E8',
      accentText: '#115449',
      divider: '#E0E6EC',
    },
  },
  slate: letterTheme('Slate', EMAIL_TAILWIND_COLORS['tw-slate-700'], '#EDEEF0'),
  burgundy: letterTheme(
    'Burgundy',
    EMAIL_TAILWIND_COLORS['goodparty-red-800'],
    '#F2E9EA',
  ),
  pink: letterTheme('Pink', EMAIL_TAILWIND_COLORS['tw-pink-800'], '#F6EAEF'),
  orange: letterTheme(
    'Rust orange',
    EMAIL_TAILWIND_COLORS['tw-orange-700'],
    '#FAEEE9',
  ),
  indigo: letterTheme(
    'Indigo',
    EMAIL_TAILWIND_COLORS['tw-indigo-900'],
    '#ECECF4',
  ),
  halo_green: letterTheme(
    'Halo green',
    EMAIL_TAILWIND_COLORS['color-halo-green-700'],
    '#EBF3F1',
  ),
  cyan: letterTheme('Cyan', EMAIL_TAILWIND_COLORS['tw-cyan-700'], '#E9F2F5'),
  lavender: letterTheme(
    'Lavender',
    EMAIL_TAILWIND_COLORS['color-lavender-900'],
    '#EEEBF6',
  ),
  graphite: letterTheme(
    'Neutral',
    EMAIL_TAILWIND_COLORS['tw-zinc-800'],
    EMAIL_TAILWIND_COLORS['tw-zinc-100'],
  ),
  teal: letterTheme(
    'Teal',
    EMAIL_TAILWIND_COLORS['tw-teal-700'],
    letterTint(EMAIL_TAILWIND_COLORS['tw-teal-700']),
  ),
  emerald: letterTheme(
    'Emerald',
    EMAIL_TAILWIND_COLORS['tw-emerald-700'],
    letterTint(EMAIL_TAILWIND_COLORS['tw-emerald-700']),
  ),
  cranberry: letterTheme(
    'Cranberry',
    EMAIL_TAILWIND_COLORS['tw-rose-800'],
    letterTint(EMAIL_TAILWIND_COLORS['tw-rose-800']),
  ),
  deep_purple: letterTheme(
    'Deep purple',
    EMAIL_TAILWIND_COLORS['tw-violet-900'],
    letterTint(EMAIL_TAILWIND_COLORS['tw-violet-900']),
  ),
} as const satisfies Record<string, { label: string; colors: EmailThemeColors }>

export type EmailThemeKey = keyof typeof EMAIL_THEMES

export const EmailThemeKeySchema = z.enum([
  'neutral',
  'classic_blue',
  'fresh_green',
  'warm_sunset',
  'bold_red',
  'cream_and_forest',
  'slate',
  'burgundy',
  'pink',
  'orange',
  'indigo',
  'halo_green',
  'cyan',
  'lavender',
  'graphite',
  'teal',
  'emerald',
  'cranberry',
  'deep_purple',
]) satisfies z.ZodType<EmailThemeKey>

// The themes the original three-preset editor offers. Saved emails may carry
// any key; this only keeps the shipped picker as it was.
export const EMAIL_CLASSIC_THEMES = [
  'neutral',
  'classic_blue',
  'fresh_green',
  'warm_sunset',
  'bold_red',
  'cream_and_forest',
] as const satisfies readonly EmailThemeKey[]

// The template colors of the fixed photo_letter email, in picker order: the
// palette picked 2026-11-25, each a design token and dark enough for mail
// clients' dark modes. Saved emails may carry an earlier letter color
// (graphite, teal, emerald, cranberry, deep_purple); they still render, the
// picker just no longer offers them.
export const EMAIL_LETTER_THEMES = [
  'slate',
  'burgundy',
  'pink',
  'orange',
  'indigo',
  'halo_green',
  'cyan',
  'lavender',
] as const satisfies readonly EmailThemeKey[]

export const EMAIL_LAYOUTS = {
  newsletter: {
    label: 'Newsletter',
    defaultTheme: 'classic_blue',
    requiresButton: false,
  },
  reminder: {
    label: 'Reminder',
    defaultTheme: 'fresh_green',
    requiresButton: false,
  },
  call_to_action: {
    label: 'Call to action',
    defaultTheme: 'cream_and_forest',
    requiresButton: true,
  },
} as const satisfies Record<
  string,
  { label: string; defaultTheme: EmailThemeKey; requiresButton: boolean }
>

export type EmailLayoutKey = keyof typeof EMAIL_LAYOUTS

export const EmailLayoutKeySchema = z.enum([
  'newsletter',
  'reminder',
  'call_to_action',
]) satisfies z.ZodType<EmailLayoutKey>
