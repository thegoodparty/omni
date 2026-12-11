import { describe, expect, it } from 'vitest'
import { LOKI_EXPORT_BUCKET_NAME } from './loki-export-bucket'

// The bucket name is duplicated in the Grafana Cloud Logs Export wizard, which
// is a UI-only configuration. Renaming it here without renaming it there is a
// silent break: the archiver's writes start failing and no test here would
// notice, so the name is a constant with one spelling rather than an
// interpolated string.
describe('the Loki export bucket', () => {
  it('is named so a person can find it in the console', () => {
    expect(LOKI_EXPORT_BUCKET_NAME).toBe('goodparty-grafana-logs-archive')
  })

  it('is a valid S3 bucket name', () => {
    expect(LOKI_EXPORT_BUCKET_NAME).toMatch(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/)
  })
})
