import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common'
import { HealthService } from './health.service'
import { PublicAccess } from '../authentication/decorators/PublicAccess.decorator'

@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {
    this.healthService = healthService
  }

  /**
   * Liveness: can this process answer HTTP at all? It deliberately does not
   * touch the database, and it is what the load balancer probes once every
   * task serves it — a follow-up release moves the target group here, because
   * the probe cannot move in the release that first adds this route.
   *
   * It used to be the same handler as `/v1/health`, which runs `SELECT 1`. On
   * 2026-12-11 the prod database restarted and spent about two minutes in
   * startup recovery, and the target group was 54 seconds short of marking all
   * four tasks unhealthy (3 failures at a 60s interval) — which would have
   * taken the whole API out of service, including the routes that never touch
   * the database (ENG-11891). A database outage must not read as a dead
   * process; a process that cannot answer this route at all must.
   */
  @PublicAccess()
  @Get('live')
  getLiveness(): string {
    return 'OK'
  }

  /**
   * Readiness: can this task serve a request that needs the database? This is
   * the signal for "do not route work here yet", and the one the
   * `health-check-probe-failure` synthetic check watches.
   */
  @PublicAccess()
  @Get()
  async getHealth() {
    if (await this.healthService.checkHealth()) {
      return 'OK'
    }
    throw new HttpException(
      'HEALTH CHECK FAILED',
      HttpStatus.SERVICE_UNAVAILABLE,
    )
  }
}
