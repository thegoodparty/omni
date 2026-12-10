import { Module } from '@nestjs/common'
import { AgentsService } from './agents.service'
import { AgentBrowserService } from './tools/agentBrowser.service'
import { AgentWebService } from './tools/agentWeb.service'

@Module({
  providers: [AgentsService, AgentWebService, AgentBrowserService],
  exports: [AgentsService, AgentWebService],
})
export class AgentsModule {}
