import { describe, expect, it } from 'vitest'
import { GP_API_SECRET_KEYS } from './gp-api-secret-keys'

const caseScoutWebhookKeys = [
  'CASE_SCOUT_DELEGATE_WEBHOOK_SECRET',
  'CASE_SCOUT_DELEGATE_WEBHOOK_URL',
]

describe('GP_API_SECRET_KEYS', () => {
  it('gives previews no Grafana Cloud token, so they export nothing', () => {
    expect(GP_API_SECRET_KEYS.preview).not.toContain(
      'OTEL_EXPORTER_OTLP_HEADERS',
    )
  })

  it('gives previews no Delegate webhook keys, since previews never send', () => {
    for (const key of caseScoutWebhookKeys) {
      expect(GP_API_SECRET_KEYS.preview).not.toContain(key)
    }
  })

  it('does not inject the direct Anthropic key into any ECS stack', () => {
    for (const keys of Object.values(GP_API_SECRET_KEYS)) {
      expect(keys).not.toContain('ANTHROPIC_API_KEY')
    }
  })

  it('declares the Fireworks key once per environment', () => {
    for (const keys of Object.values(GP_API_SECRET_KEYS)) {
      expect(keys.filter((key) => key === 'FIREWORKS_API_KEY')).toHaveLength(1)
    }
  })

  it('gives previews every other dev key', () => {
    const notOnPreview = [
      'OTEL_EXPORTER_OTLP_HEADERS',
      'S2W_API_KEY_SECRET',
      ...caseScoutWebhookKeys,
    ]
    expect(GP_API_SECRET_KEYS.preview).toEqual(
      GP_API_SECRET_KEYS.dev.filter((key) => !notOnPreview.includes(key)),
    )
  })

  it('declares the Delegate webhook keys on dev and prod', () => {
    for (const key of caseScoutWebhookKeys) {
      expect(GP_API_SECRET_KEYS.dev).toContain(key)
      expect(GP_API_SECRET_KEYS.prod).toContain(key)
    }
  })

  it('keeps the Grafana Cloud token on dev and prod', () => {
    expect(GP_API_SECRET_KEYS.dev).toContain('OTEL_EXPORTER_OTLP_HEADERS')
    expect(GP_API_SECRET_KEYS.prod).toContain('OTEL_EXPORTER_OTLP_HEADERS')
  })

  it('declares the Scale to Win secret on dev and prod, never on previews', () => {
    expect(GP_API_SECRET_KEYS.dev).toContain('S2W_API_KEY_SECRET')
    expect(GP_API_SECRET_KEYS.prod).toContain('S2W_API_KEY_SECRET')
    expect(GP_API_SECRET_KEYS.preview).not.toContain('S2W_API_KEY_SECRET')
  })

  it('holds no non-secret configuration', () => {
    for (const keys of Object.values(GP_API_SECRET_KEYS)) {
      expect(keys).not.toContain('CLERK_PUBLISHABLE_KEY')
      expect(keys).not.toContain('S2W_API_KEY_ID')
      expect(keys).not.toContain('S2W_SUBACCOUNT_ID')
      expect(keys).not.toContain('PUBLIC_API_URL')
    }
  })
})
