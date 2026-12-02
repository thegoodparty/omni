import { CAMPAIGN_TASK_CATALOG } from '@goodparty_org/contracts'
import { describe, expect, it } from 'vitest'
import { CAMPAIGN_TRACKER_TASKS_PROMPT } from './campaignTrackerTasks.prompt'

// The menu the model copies from. It has to be the same filtered set the PMF
// Engine ships as the experiment attachment
// (scripts/generate-tracker-catalog.ts), or the two engines select from
// different catalogs.
const menu = CAMPAIGN_TASK_CATALOG.filter(
  (task) =>
    task.type === 'dynamic' &&
    task.channel !== 'text' &&
    task.channel !== 'robocall',
)

describe('campaign_tracker_tasks prompt', () => {
  it('carries every dynamic task and no deterministic outreach send', () => {
    const listed = [
      ...CAMPAIGN_TRACKER_TASKS_PROMPT.matchAll(/^- `([^`]+)` — /gm),
    ]
      .map((match) => match[1])
      .sort()
    expect(listed).toEqual(menu.map((task) => task.id).sort())
    expect(listed.length).toBeGreaterThan(0)
    const excluded = CAMPAIGN_TASK_CATALOG.filter(
      (task) => task.channel === 'text' || task.channel === 'robocall',
    )
    for (const task of excluded) {
      expect(listed).not.toContain(task.id)
    }
  })
})
