import type { LocalNewsOutlet } from '@goodparty_org/contracts'

declare global {
  export namespace PrismaJson {
    export type LocalMediaOutlet = LocalNewsOutlet
  }
}
