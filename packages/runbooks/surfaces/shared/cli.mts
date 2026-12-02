import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const kilobyte = (size: number): string => {
  const value = size / 1024
  const floor = Math.floor(value)
  const rest = value - floor
  if (rest > 0.5) return String(floor + 1)
  if (rest < 0.5) return String(floor)
  return floor % 2 === 0 ? String(floor) : String(floor + 1)
}

export const isEntry = (url: string): boolean =>
  Boolean(process.argv[1]) &&
  url === pathToFileURL(resolve(process.argv[1])).href
