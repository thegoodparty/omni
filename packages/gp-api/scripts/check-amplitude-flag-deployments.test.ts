import { describe, expect, it } from 'vitest'
import {
  findActiveFlagsMissingDeployment,
  findGpApiDeploymentId,
  type Deployment,
  type Flag,
} from './check-amplitude-flag-deployments'

const deployment = (
  id: string,
  label: string,
  projectId: string,
  deleted = false,
): Deployment => ({ id, label, projectId, deleted })

const flag = (overrides: Partial<Flag>): Flag => ({
  id: 'flag-1',
  key: 'serve-email-outreach',
  projectId: '694490',
  enabled: true,
  deleted: false,
  deployments: [],
  ...overrides,
})

describe('findGpApiDeploymentId', () => {
  it('picks the active gp-api deployment in the project', () => {
    const deployments = [
      deployment('new-api', 'gp-api', '694490'),
      deployment('old-api', 'gp-api-old', '694490'),
      deployment('marketing', 'gp-marketing', '694490'),
      deployment('dev-api', 'gp-api', '703396'),
      deployment('deleted-api', 'gp-api', '694490', true),
    ]

    expect(findGpApiDeploymentId(deployments, '694490')).toBe('new-api')
  })

  it('returns undefined when the project has no active gp-api deployment', () => {
    const deployments = [
      deployment('old-api', 'gp-api-old', '694490'),
      deployment('deleted-api', 'gp-api', '694490', true),
    ]

    expect(findGpApiDeploymentId(deployments, '694490')).toBeUndefined()
  })

  it('throws when the project has more than one active gp-api deployment', () => {
    const deployments = [
      deployment('api-1', 'gp-api', '694490'),
      deployment('api-2', 'gp-api', '694490'),
    ]

    expect(() => findGpApiDeploymentId(deployments, '694490')).toThrow(
      'expected exactly one',
    )
  })
})

describe('findActiveFlagsMissingDeployment', () => {
  it('names active flags attached only to retired or other deployments', () => {
    const flags = [
      flag({
        id: '1',
        key: 'serve-email-outreach',
        deployments: ['old-api', 'marketing'],
      }),
      flag({
        id: '2',
        key: 'win-email-outreach',
        deployments: ['new-api', 'marketing'],
      }),
      flag({
        id: '3',
        key: 'inactive-missing',
        enabled: false,
        deployments: ['marketing'],
      }),
      flag({
        id: '4',
        key: 'deleted-missing',
        deleted: true,
        deployments: ['marketing'],
      }),
      flag({
        id: '5',
        key: 'other-project',
        projectId: '703396',
        deployments: ['marketing'],
      }),
    ]

    expect(
      findActiveFlagsMissingDeployment(flags, '694490', 'new-api').map(
        (missing) => missing.key,
      ),
    ).toEqual(['serve-email-outreach'])
  })
})
