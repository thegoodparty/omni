import type { PlaceBubble } from '@goodparty_org/contracts'
import type { PriorityGroupRead as GroupRead } from '../../src/priorities/util/priorityGroupRead.util'

export {}

declare global {
  export namespace PrismaJson {
    // Null when the district could not be read.
    export type PriorityGroupRead = GroupRead
    // One cell of the read's values and how many of each theme's people sit
    // in it, by theme id. Null when the warehouse could not count them.
    export type PriorityThemeCells = Array<{
      values: Record<string, string | null>
      people: Record<string, number>
    }>
    // Each area of a district read by areas with its tracts. Null when the
    // district reads by tract or its areas could not be read.
    export type PriorityAreaTracts = Record<string, string[]>
    // Squares of the district and how many of the people mapped live in
    // each, never one with fewer than PLACE_BUBBLE_MIN_PEOPLE. Null when the
    // warehouse could not count them.
    export type PlaceBubbles = PlaceBubble[]
  }
}
