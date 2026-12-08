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

  it('declares the Fireworks key once on dev and prod, never on preview', () => {
    for (const environment of ['dev', 'prod'] as const) {
      expect(
        GP_API_SECRET_KEYS[environment].filter(
          (key) => key === 'FIREWORKS_API_KEY',
        ),
      ).toHaveLength(1)
    }
    expect(GP_API_SECRET_KEYS.preview).not.toContain('FIREWORKS_API_KEY')
  })

  it('gives previews every other dev key', () => {
    const notOnPreview = [
      'FIREWORKS_API_KEY',
      'OTEL_EXPORTER_OTLP_HEADERS',
      'S2W_API_KEY_ID',
      'S2W_API_KEY_SECRET',
      'S2W_SUBACCOUNT_ID',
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

  it('declares the Scale to Win keys on dev and prod, never on previews', () => {
    const s2wKeys = [
      'S2W_API_KEY_ID',
      'S2W_API_KEY_SECRET',
      'S2W_SUBACCOUNT_ID',
    ]
    for (const key of s2wKeys) {
      expect(GP_API_SECRET_KEYS.dev).toContain(key)
      expect(GP_API_SECRET_KEYS.prod).toContain(key)
      expect(GP_API_SECRET_KEYS.preview).not.toContain(key)
    }
  })
})
