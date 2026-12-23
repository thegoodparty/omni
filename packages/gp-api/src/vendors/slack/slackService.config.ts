import { SlackChannel } from './slackService.types'

export const SLACK_CHANNEL_IDS = {
  [SlackChannel.botDev]: {
    apiChannelId: process.env.SLACK_BOT_DEV_CHANNEL_ID,
  },
  [SlackChannel.userFeedback]: {
    apiChannelId: process.env.SLACK_USER_FEEDBACK_CHANNEL_ID,
  },
  [SlackChannel.botPolitics]: {
    apiChannelId: process.env.SLACK_BOT_POLITICS_CHANNEL_ID,
  },
  [SlackChannel.botFeedback]: {
    apiChannelId: process.env.SLACK_BOT_FEEDBACK_CHANNEL_ID,
  },
  [SlackChannel.bot10DlcCompliance]: {
    apiChannelId: process.env.SLACK_BOT_10DLC_COMPLIANCE_CHANNEL_ID,
  },
  [SlackChannel.botTevynApi]: {
    // The bot Web API, which the hand-off posts' file uploads already use, so
    // the goodparty app is a member of this channel.
    apiChannelId: process.env.SLACK_BOT_TEVYN_API_CHANNEL_ID,
  },
  [SlackChannel.casClickupTasks]: {
    apiChannelId: process.env.SLACK_CAS_CLICKUP_TASKS_CHANNEL_ID,
  },
  [SlackChannel.sharedGoodpartyPeerly10Dlc]: {
    // Slack Connect channel owned by Peerly. The env var must hold the real
    // channel ID (C…), and the goodparty app must be a member of the channel
    // for chat.postMessage to land.
    apiChannelId: process.env.SLACK_SHARED_PEERLY_10DLC_CHANNEL_ID,
  },
  [SlackChannel.productChatsDigest]: {
    // Private, so the goodparty app must be a member. Not a secret: the case
    // scout's prod note goes here.
    apiChannelId: 'C0C626B0ZJN',
  },
}
