import { Module } from '@nestjs/common'
import { AgentsService } from './agents.service'
import { AgentBrowserService } from './tools/agentBrowser.service'
import { AgentWebModule } from './tools/agentWeb.module'

@Module({
  imports: [AgentWebModule],
  providers: [AgentsService, AgentBrowserService],
  exports: [AgentsService],
})
export class AgentsModule {}
