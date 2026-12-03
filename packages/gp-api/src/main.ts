import { Logger } from '@nestjs/common'
import { bootstrap } from './app'
import {
  IS_PROD,
  LIVE_VENDORS,
  OTEL_SERVICE_ENVIRONMENT,
  VENDOR_MODE,
  assertVendorModeBoot,
} from './shared/util/appEnvironment.util'

assertVendorModeBoot({
  // IS_PROD is NODE_ENV=production, which every Docker build pins and a local
  // process does not (see its caution in appEnvironment.util.ts).
  isDeployed: IS_PROD,
  otelServiceEnvironment: OTEL_SERVICE_ENVIRONMENT,
  vendorMode: VENDOR_MODE,
  liveVendors: LIVE_VENDORS,
})

const APP_LISTEN_CONFIG = {
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || 'localhost',
}

bootstrap({ loggingEnabled: true })
  .then(async (app) => {
    await app.listen(APP_LISTEN_CONFIG)
    const logger = new Logger('bootstrap')
    logger.log(
      `App bootstrap successful => ${APP_LISTEN_CONFIG.host}:${APP_LISTEN_CONFIG.port}`,
    )
  })
  .catch((error) => {
    const logger = new Logger('bootstrap')
    logger.error('App bootstrap failed', error)
    process.exit(1)
  })
