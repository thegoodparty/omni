import { opportunitiesAndChallengesAgent } from '@/campaignStrategy/opportunitiesAndChallengesAgent/opportunitiesAndChallenges.agent'
import { oppositionResearchAgent } from '@/campaignStrategy/oppositionResearch/oppositionResearch.agent'
import { campaignTrackerTasksAgent } from '@/campaigns/campaignTracker/campaignTrackerTasksAgent/campaignTrackerTasks.agent'
import { complianceSetupAgent } from '@/campaigns/tcrCompliance/complianceSetupAgent/complianceSetup.agent'
import { topCommunityIssuesAgent } from '@/communityIssues/topCommunityIssuesAgent/topCommunityIssues.agent'
import { trendingIssuesAgent } from '@/communityIssues/trendingIssuesAgent/trendingIssues.agent'
import { meetingBriefingAgent } from '@/meetings/meetingBriefingAgent/meetingBriefing.agent'
import { meetingScheduleAgent } from '@/meetings/meetingScheduleAgent/meetingSchedule.agent'
import { findExistingOrdinancesAgent } from '@/ordinances/findExistingOrdinancesAgent/findExistingOrdinances.agent'
import { raceOpponentActionsAgent } from '@/raceOpponent/raceOpponentActionsAgent/race_opponent_actions.agent'
import { raceOpponentCollectionAgent } from '@/raceOpponent/raceOpponentCollectionAgent/race_opponent_collection.agent'
import { raceOpponentSummaryAgent } from '@/raceOpponent/raceOpponentSummaryAgent/race_opponent_summary.agent'
import { opponentResearchAgent } from '@/raceOpponent/opponentResearchAgent/opponentResearch.agent'
import { selfResearchAgent } from '@/raceOpponent/selfResearchAgent/selfResearch.agent'
import type { AgentDefinition } from './defineAgent'

// Every gp-api agent, by name. The name is the run's AgentRun.agentName, and it
// is the same id the agent had as an experiment, so staff history and every
// reader of a run keep the one string. Start one with AgentsService.run(name,
// input).
export const AGENTS: Record<string, AgentDefinition> = {
  campaign_tracker_tasks: campaignTrackerTasksAgent,
  compliance_setup: complianceSetupAgent,
  find_existing_ordinances: findExistingOrdinancesAgent,
  meeting_briefing: meetingBriefingAgent,
  meeting_schedule: meetingScheduleAgent,
  opportunities_and_challenges: opportunitiesAndChallengesAgent,
  opponent_research: opponentResearchAgent,
  opposition_research: oppositionResearchAgent,
  race_opponent_actions: raceOpponentActionsAgent,
  race_opponent_collection: raceOpponentCollectionAgent,
  race_opponent_summary: raceOpponentSummaryAgent,
  self_research: selfResearchAgent,
  top_community_issues: topCommunityIssuesAgent,
  trending_issues: trendingIssuesAgent,
}
