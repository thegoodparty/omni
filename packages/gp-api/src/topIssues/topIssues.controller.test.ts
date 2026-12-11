import { describe, expect, it, vi } from 'vitest'
import { TopIssuesController } from './topIssues.controller'
import { TopIssuesService } from './topIssues.service'

describe('TopIssuesController', () => {
  const topIssuesService = {
    list: vi.fn(),
    getByLocation: vi.fn(),
  } as unknown as TopIssuesService

  const controller = new TopIssuesController(topIssuesService)

  describe('listTopIssues', () => {
    it('returns the service list', async () => {
      const issues = [{ id: 1, name: 'Housing' }]
      topIssuesService.list = vi.fn().mockResolvedValue(issues)

      await expect(controller.listTopIssues()).resolves.toBe(issues)
      expect(topIssuesService.list).toHaveBeenCalledOnce()
    })
  })

  describe('getByLocation', () => {
    it('passes the zip through to the service', async () => {
      const issues = [{ id: 2, name: 'Transit' }]
      topIssuesService.getByLocation = vi.fn().mockResolvedValue(issues)

      await expect(controller.getByLocation('90210')).resolves.toBe(issues)
      expect(topIssuesService.getByLocation).toHaveBeenCalledWith('90210')
    })
  })
})
