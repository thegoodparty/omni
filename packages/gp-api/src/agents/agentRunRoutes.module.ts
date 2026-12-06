import { Module } from '@nestjs/common'
import { AgentsModule } from '@/agents/agents.module'
import { OrganizationsModule } from '@/organizations/organizations.module'
import { AgentRunRoutesController } from './agentRunRoutes.controller'
import { AgentRunRoutesService } from './agentRunRoutes.service'

// The judge's run routes, kept out of AgentsModule so no product request path
// gains them: a caller here starts a paid run of any agent.
@Module({
  imports: [AgentsModule, OrganizationsModule],
  controllers: [AgentRunRoutesController],
  providers: [AgentRunRoutesService],
})
export class AgentRunRoutesModule {}
