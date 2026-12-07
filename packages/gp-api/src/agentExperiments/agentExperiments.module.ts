import { Module } from '@nestjs/common'
import { ExperimentRunsService } from './services/experimentRuns.service'

// The retired engine's run rows, read-only. Kept until the table drops.
@Module({
  imports: [],
  controllers: [],
  providers: [ExperimentRunsService],
  exports: [ExperimentRunsService],
})
export class AgentExperimentsModule {}
