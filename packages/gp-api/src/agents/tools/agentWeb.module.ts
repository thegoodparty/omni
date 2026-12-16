import { Module } from '@nestjs/common'
import { AgentWebService } from './agentWeb.service'

@Module({
  providers: [AgentWebService],
  exports: [AgentWebService],
})
export class AgentWebModule {}
