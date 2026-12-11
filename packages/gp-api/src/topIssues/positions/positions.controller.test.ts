import { describe, expect, it, vi } from 'vitest'
import { PositionsController } from './positions.controller'
import { PositionsService } from './positions.service'

describe('PositionsController', () => {
  const positionsService = {
    findAll: vi.fn(),
  } as unknown as PositionsService

  const controller = new PositionsController(positionsService)

  describe('list', () => {
    it('returns every position', async () => {
      const positions = [{ id: 1, name: 'Mayor' }]
      positionsService.findAll = vi.fn().mockResolvedValue(positions)

      await expect(controller.list()).resolves.toBe(positions)
      expect(positionsService.findAll).toHaveBeenCalledOnce()
    })
  })
})
