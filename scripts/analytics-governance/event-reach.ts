import type { FileRefs } from './guard-refs'

export const APP = 'packages/gp-webapp/app/'
export const WEB = 'packages/gp-webapp/'
export const PRODUCT_MAP =
  'packages/gp-api/src/chats/general/product-knowledge/productMap.ts'

const PAGE_STEMS = new Set(['page'])
const LAYOUT_STEMS = new Set(['layout', 'template'])
const OTHER_STEMS = new Set([
  'error',
  'loading',
  'not-found',
  'default',
  'global-error',
])
const MAP_ENTRY = /name:\s*'([^']+)',\s*\n\s*path:\s*'(\/[^']*)'/g
const TITLE = /\btitle:\s*(['"`])([\s\S]*?)\1/
const REDIRECT = /\b(?:redirect|permanentRedirect)\s*\(/
// JSX is a `<Tag` right after `return` or an arrow. A bare `<` would also match the
// return type `Promise<React.JSX.Element>` and call every redirect page live.
const JSX = /(?:\breturn|=>)\s*\(?\s*<[A-Za-z]/
const IMPORT_LINE = /^\s*import\b[^\n]*\n/gm

export const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const stem = (path: string) =>
  path
    .split('/')
    .at(-1)!
    .replace(/\.[^.]*$/, '')

export type RouteKind = 'page' | 'layout' | 'other' | 'api'

export const routeKind = (path: string): RouteKind | null => {
  if (!path.startsWith(APP)) return null
  const name = stem(path)
  if (PAGE_STEMS.has(name)) return 'page'
  if (LAYOUT_STEMS.has(name)) return 'layout'
  if (OTHER_STEMS.has(name)) return 'other'
  if (name === 'route') return 'api'
  return null
}

export const routeOf = (path: string) =>
  '/' +
  path
    .slice(APP.length)
    .split('/')
    .slice(0, -1)
    .filter((part) => !/^\(.*\)$/.test(part) && !part.startsWith('@'))
    .join('/')

export const isBareRedirect = (text: string) => {
  const body = text.replace(IMPORT_LINE, '')
  return REDIRECT.test(body) && !JSX.test(body)
}

export const pageTitle = (text: string): string | null => {
  const match = TITLE.exec(text)
  if (!match) return null
  const raw = match[2]
  if (raw.includes('${')) return null
  const title = (raw.split('|')[0] ?? '').trim()
  if (!title || title.toLowerCase() === 'goodparty.org') return null
  return title
}

export type Area = { key: string; label: string; names: ReadonlySet<string> }

const routeRegex = (route: string) => {
  let out = ''
  for (const seg of route.split('/').slice(1)) {
    if (seg.startsWith('[[...')) {
      // Optional catch-all: Next serves the bare parent path from this page too.
      out += '(?:/.+)?'
    } else if (seg.startsWith('[...')) out += '/.+'
    else if (seg.startsWith('[')) out += '/[^/]+'
    else out += '/' + seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out || '/'}$`)
}

export class AreaIndex {
  readonly product = new Map<string, Area>()
  private readonly byLength: string[]
  private readonly titles = new Map<string, string>()
  readonly pageRoutes: string[]
  private readonly patterns: [string, RegExp][]

  constructor(productMapText: string, pageTexts: Map<string, string>) {
    for (const [, name, path] of productMapText.matchAll(MAP_ENTRY)) {
      const prev = this.product.get(path)
      const names = new Set([slug(name), ...(prev ? prev.names : [])])
      this.product.set(path, {
        key: path,
        label: prev ? prev.label : name,
        names,
      })
    }
    this.byLength = [...this.product.keys()].sort((a, b) => b.length - a.length)
    for (const [route, text] of pageTexts) {
      const title = pageTitle(text)
      if (title) this.titles.set(route, title)
    }
    this.pageRoutes = [...pageTexts.keys()].sort()
    this.patterns = this.pageRoutes.map((route) => [route, routeRegex(route)])
  }

  area(route: string): Area {
    const exact = this.product.get(route)
    if (exact) return exact
    for (const path of this.byLength) {
      // Only a specific area claims its subroutes. '/dashboard' is the Campaign Manager
      // home; letting it claim every unmapped dashboard page would file Additional
      // Questions and Election Result under it.
      if (path.split('/').length - 1 >= 2 && route.startsWith(path + '/')) {
        return this.product.get(path)!
      }
    }
    let r = route
    for (;;) {
      const title = this.titles.get(r)
      if (title) return { key: r, label: title, names: new Set([slug(title)]) }
      if (r === '/') break
      r = r.split('/').slice(0, -1).join('/') || '/'
    }
    // The last literal segment names the page; the first is usually just 'dashboard'.
    const seg =
      [...route.split('/')]
        .reverse()
        .find((part) => part && !part.startsWith('[')) ?? 'root'
    return { key: route, label: seg, names: new Set([slug(seg)]) }
  }

  areaForPath(urlPath: string): Area | null {
    const path =
      urlPath.split('?')[0]!.split('#')[0]!.replace(/\/+$/, '') || '/'
    let best: [number, string] | null = null
    for (const [route, pattern] of this.patterns) {
      if (!pattern.test(path)) continue
      const literal = route
        .split('/')
        .filter((seg) => seg && !seg.startsWith('[')).length
      if (best === null || literal > best[0]) best = [literal, route]
    }
    return best ? this.area(best[1]) : null
  }

  allAreas(): Area[] {
    const found = new Map<string, Area>()
    for (const area of this.product.values()) found.set(area.key, area)
    for (const route of this.pageRoutes) {
      const area = this.area(route)
      if (!found.has(area.key)) found.set(area.key, area)
    }
    return [...found.values()].sort((a, b) => (a.key < b.key ? -1 : 1))
  }
}

export const DASHBOARD_WIDE_AREAS = 5
export const WIDE_LAYOUT_ROUTES = new Set(['/', '/dashboard'])
export const EXCLUDED_ROUTE_PREFIXES = ['/dev']

export type Resolve = (
  importer: string,
  spec: string,
  paths: Set<string>,
) => string | null

export type SnapshotLike = {
  files: Map<string, FileRefs>
  allPaths: Set<string>
  routeTexts: Map<string, string>
  productMap: string
  registries: Record<string, Map<string, string>>
  filesFor: (name: string) => Map<string, number>
}

export type Reach = {
  areas: readonly Area[]
  liveRoutes: ReadonlySet<string>
  deadRoutes: ReadonlySet<string>
  gapFiles: ReadonlySet<string>
  dashboardWide: boolean
  visited: ReadonlySet<string>
}

export const areaKeys = (reach: Reach) =>
  new Set(reach.areas.map((area) => area.key))

const excluded = (route: string) =>
  EXCLUDED_ROUTE_PREFIXES.some(
    (prefix) => route === prefix || route.startsWith(prefix + '/'),
  )

export class ReachIndex {
  private readonly snap: SnapshotLike
  private readonly rev = new Map<string, Set<string>>()
  readonly areas: AreaIndex

  constructor(snap: SnapshotLike, resolve: Resolve) {
    this.snap = snap
    for (const [path, refs] of snap.files) {
      if (!path.startsWith(WEB)) continue
      for (const spec of refs.imports) {
        const target = resolve(path, spec, snap.allPaths)
        if (target && target !== path) {
          const importers = this.rev.get(target) ?? new Set()
          importers.add(path)
          this.rev.set(target, importers)
        }
      }
    }
    const pages = new Map<string, string>()
    for (const [path, text] of snap.routeTexts) {
      if (routeKind(path) === 'page') pages.set(routeOf(path), text)
    }
    this.areas = new AreaIndex(snap.productMap, pages)
  }

  reach(event: string): Reach | null {
    const sites = [...this.snap.filesFor(event).keys()]
      .filter((path) => path.startsWith(WEB))
      .sort()
    if (!sites.length) return null
    const live = new Set<string>()
    const dead = new Set<string>()
    const layouts = new Set<string>()
    const gaps = new Set<string>()
    const seen = new Set(sites)
    const queue = [...sites]
    while (queue.length) {
      const file = queue.shift()!
      const kind = routeKind(file)
      if (kind) {
        const route = routeOf(file)
        if (kind === 'api' || excluded(route)) continue
        if (kind === 'page') {
          if (isBareRedirect(this.snap.routeTexts.get(file) ?? ''))
            dead.add(route)
          else live.add(route)
        } else if (kind === 'layout') layouts.add(route)
        else live.add(route)
        continue
      }
      const ups = this.rev.get(file)
      if (!ups) {
        gaps.add(file)
        continue
      }
      for (const up of [...ups].filter((name) => !seen.has(name)).sort()) {
        seen.add(up)
        queue.push(up)
      }
    }
    const areaNames = new Set<string>([...live])
    for (const route of layouts)
      if (!WIDE_LAYOUT_ROUTES.has(route)) areaNames.add(route)
    const areas = new Map<string, Area>()
    for (const route of areaNames) {
      const area = this.areas.area(route)
      areas.set(area.key, area)
    }
    const sorted = [...areas.values()].sort((a, b) => (a.key < b.key ? -1 : 1))
    return {
      areas: sorted,
      liveRoutes: live,
      deadRoutes: dead,
      gapFiles: gaps,
      dashboardWide:
        [...layouts].some((route) => WIDE_LAYOUT_ROUTES.has(route)) ||
        sorted.length >= DASHBOARD_WIDE_AREAS,
      visited: seen,
    }
  }

  reachAll(): Map<string, Reach> {
    const out = new Map<string, Reach>()
    for (const name of [...this.snap.registries.web!.keys()].sort()) {
      const reach = this.reach(name)
      if (reach) out.set(name, reach)
    }
    return out
  }
}
