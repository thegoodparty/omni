import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  EMAIL_CLASSIC_THEMES,
  EMAIL_LAYOUTS,
  EMAIL_LETTER_THEMES,
  EMAIL_TAILWIND_COLORS,
  EMAIL_THEMES,
  EmailLayoutKeySchema,
  EmailThemeKeySchema,
} from './EmailTemplate.const'

const tokens = readFileSync(
  path.join(__dirname, '../../../styleguide/src/design-tokens.css'),
  'utf8',
)

describe('email template registry', () => {
  it('keeps the key schemas in step with the registries', () => {
    expect([...EmailThemeKeySchema.options].sort()).toEqual(
      Object.keys(EMAIL_THEMES).sort(),
    )
    expect([...EmailLayoutKeySchema.options].sort()).toEqual(
      Object.keys(EMAIL_LAYOUTS).sort(),
    )
  })

  it('gives every layout a default theme that exists', () => {
    for (const layout of Object.values(EMAIL_LAYOUTS)) {
      expect(EMAIL_THEMES).toHaveProperty(layout.defaultTheme)
    }
  })

  it('offers only themes that exist, each in one picker', () => {
    const offered = [...EMAIL_CLASSIC_THEMES, ...EMAIL_LETTER_THEMES]
    expect(new Set(offered).size).toBe(offered.length)
    for (const key of offered) expect(EMAIL_THEMES).toHaveProperty(key)
  })

  it('uses six-digit hex for every color', () => {
    for (const theme of Object.values(EMAIL_THEMES)) {
      for (const color of Object.values(theme.colors)) {
        expect(color).toMatch(/^#[0-9A-F]{6}$/)
      }
    }
  })
})

describe('letter colors', () => {
  it.each(Object.entries(EMAIL_TAILWIND_COLORS))(
    '%s matches its design token',
    (name, hex) => {
      const token = new RegExp(`--tw-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(
        tokens,
      )
      expect(token?.[1].toUpperCase()).toBe(hex)
    },
  )

  it('draws every picker color from the Tailwind palette', () => {
    const palette = new Set<string>(Object.values(EMAIL_TAILWIND_COLORS))
    for (const key of EMAIL_LETTER_THEMES)
      expect(palette).toContain(EMAIL_THEMES[key].colors.cta)
  })
})
