// A create-job reply shaped like the one Peerly returned in prod on
// 2026-12-10 21:07Z (ENG-11883), when omni#4427 first assigned an agent to the
// job: the agent comes back under `agents` as a map from its id to an object.
//
// The shape is taken from the ZodError prod logged for that reply
// (grafanacloud-logs, "create job response validation failed"): path
// ["agents"], keyed by the exact agent id we sent, "expected string, received
// object". Only the key and the fact that the value is an object reached the
// logs, so the value object's own fields are left empty instead of invented,
// and `id` is a stand-in because the reply was thrown away before the job id
// was read.
export const CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS = {
  id: '1098212',
  agents: {
    '7nY5T2voUcPm0v8bAi8ORV06XPT2@11537225': {},
  },
  name: 'example-campaign - 12/12/2026',
  status: 'pending',
  templates: [
    {
      id: '11540495',
      title: 'example template',
      text: 'Hello {first_name}',
      is_default: true,
    },
  ],
}
