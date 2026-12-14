import { describe, expect, it } from 'vitest'
import { sesSendShapes } from '../../src/emailOutreach/services/sesSendPermissions'
import { sesSendStatement } from './email-outreach'

const statement = sesSendStatement([
  'arn:aws:ses:us-west-2:333022194791:template/prod-*',
])

// Dev and preview send through the SES mock, so the task role's grant is never
// exercised before prod. A templated bulk send is authorised under the legacy
// `ses:SendBulkTemplatedEmail`, not only the v2 `ses:SendBulkEmail`, and a role
// holding the v2 names alone refused every templated batch in prod for six
// weeks (ENG-11894).
describe('the SES send statement on the gp-api task role', () => {
  it('grants every action a send shape the app calls is authorised under', () => {
    for (const shape of sesSendShapes) {
      expect(statement.Action, shape.call).toEqual(
        expect.arrayContaining([...shape.actions]),
      )
    }
  })

  it('keeps the legacy action a templated bulk send needs, not just the v2 one', () => {
    const bulkTemplated = sesSendShapes.find((shape) =>
      shape.call.startsWith('SendBulkEmailCommand'),
    )

    expect(bulkTemplated?.actions).toContain('ses:SendBulkTemplatedEmail')
    expect(statement.Action).toContain('ses:SendBulkTemplatedEmail')
  })
})
