import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const packages = {
  webapp: {
    root: 'packages/gp-webapp/',
    registry: 'packages/gp-webapp/helpers/analyticsHelper.ts',
  },
  api: {
    root: 'packages/gp-api/src/',
    registry: 'packages/gp-api/src/vendors/segment/segment.types.ts',
  },
} as const

type Surface = keyof typeof packages
type Change = {
  surface: Surface
  event: string
  changes: ('definition' | 'call-sites' | 'references')[]
}

const parse = (path: string, source: string) =>
  ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)

const staticText = (node: ts.Node) =>
  ts.isStringLiteralLike(node) || ts.isIdentifier(node) ? node.text : undefined

export const readEventRegistry = (path: string, text: string) => {
  const source = parse(path, text)
  const events = new Map<string, string>()
  const collect = (node: ts.Expression, keys: string[]) => {
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
      collect(node.expression, keys)
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue
        const key = staticText(property.name)
        if (key !== undefined) collect(property.initializer, [...keys, key])
      }
    } else if (ts.isStringLiteralLike(node)) {
      events.set(keys.join('.'), node.text)
    }
  }
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (
        staticText(declaration.name) === 'EVENTS' &&
        declaration.initializer
      ) {
        collect(declaration.initializer, ['EVENTS'])
      }
    }
  }
  return events
}

const eventKey = (node: ts.Expression): string | undefined => {
  if (ts.isIdentifier(node)) return node.text
  if (node.kind === ts.SyntaxKind.ThisKeyword) return 'this'
  if (ts.isPropertyAccessExpression(node)) {
    const parent = eventKey(node.expression)
    if (parent) return `${parent}.${node.name.text}`
  }
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
  ) {
    const parent = eventKey(node.expression)
    if (parent) return `${parent}.${node.argumentExpression.text}`
  }
}

type Syntax = [ts.SyntaxKind, string | Syntax[]]

const syntax = (node: ts.Node): Syntax => {
  const children: Syntax[] = []
  node.forEachChild((child) => {
    children.push(syntax(child))
  })
  const value =
    ts.isLiteralExpression(node) || ts.isTemplateLiteralToken(node)
      ? node.getText()
      : ''
  return [node.kind, children.length ? children : (staticText(node) ?? value)]
}

const readCalls = (
  source: ts.SourceFile,
  surface: Surface,
  registry: Map<string, string>,
) => {
  const calls = new Map<string, string[]>()
  const references = new Map<string, number>()
  const directArgs = new Set<ts.Node>()
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const target = node.expression
      const name = ts.isPropertyAccessExpression(target)
        ? target.name.text
        : staticText(target)
      const index =
        surface === 'webapp' && name === 'trackEvent'
          ? 0
          : surface === 'api' &&
              (name === 'track' || name === 'trackEvent') &&
              ts.isPropertyAccessExpression(target) &&
              (/^(analytics(Service)?|segment(Service)?)$/i.test(
                eventKey(target.expression)?.split('.').at(-1) ?? '',
              ) ||
                (source.fileName.endsWith('/analytics/analytics.service.ts') &&
                  target.expression.kind === ts.SyntaxKind.ThisKeyword))
            ? 1
            : -1
      const arg = node.arguments[index]
      if (arg) {
        const event = ts.isStringLiteralLike(arg)
          ? arg.text
          : registry.get(eventKey(arg) ?? '')
        if (event) {
          const signature = JSON.stringify(
            node.arguments.map((value, i) =>
              i === index ? event : syntax(value),
            ),
          )
          calls.set(event, [...(calls.get(event) ?? []), signature])
          directArgs.add(arg)
        }
      }
    }
    if (
      !directArgs.has(node) &&
      (ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node))
    ) {
      const event = registry.get(eventKey(node) ?? '')
      if (event) references.set(event, (references.get(event) ?? 0) + 1)
    }
    node.forEachChild(visit)
  }
  visit(source)
  return { calls, references }
}

export const diffAnalyticsEvents = (
  baseRef: string,
  headRef: string,
  cwd = process.cwd(),
): Change[] => {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    })
  const base = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${baseRef}^{commit}`,
  ).trimEnd()
  const head = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${headRef}^{commit}`,
  ).trimEnd()
  const paths = git(
    'diff',
    '--name-status',
    '--no-renames',
    '-z',
    base,
    head,
    '--',
    packages.webapp.root,
    packages.api.root,
  ).split('\0')
  const changed: Change[] = []
  for (const surface of ['webapp', 'api'] as const) {
    const { root, registry } = packages[surface]
    const definitions = [base, head].map((ref) => {
      const files = git('ls-tree', '--name-only', ref, '--', registry)
      return readEventRegistry(
        registry,
        files ? git('show', `${ref}:${registry}`) : '',
      )
    })
    const [before, after] = definitions
    const changes = new Map<string, Change['changes']>()
    const mark = (event: string, kind: Change['changes'][number]) => {
      const kinds = changes.get(event) ?? []
      if (!kinds.includes(kind)) changes.set(event, [...kinds, kind])
    }
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const oldEvent = before.get(key)
      const newEvent = after.get(key)
      if (oldEvent === newEvent) continue
      if (oldEvent) mark(oldEvent, 'definition')
      if (newEvent) mark(newEvent, 'definition')
    }
    for (let i = 0; i + 1 < paths.length; i += 2) {
      const [status, path] = [paths[i], paths[i + 1]]
      if (
        !path.startsWith(root) ||
        !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) ||
        /\.(test|spec|d)\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) ||
        path.includes('/e2e-tests/')
      )
        continue
      const oldUsage = readCalls(
        parse(path, status === 'A' ? '' : git('show', `${base}:${path}`)),
        surface,
        before,
      )
      const newUsage = readCalls(
        parse(path, status === 'D' ? '' : git('show', `${head}:${path}`)),
        surface,
        after,
      )
      for (const event of new Set([
        ...oldUsage.calls.keys(),
        ...newUsage.calls.keys(),
      ])) {
        if (
          JSON.stringify(oldUsage.calls.get(event)?.sort()) !==
          JSON.stringify(newUsage.calls.get(event)?.sort())
        ) {
          mark(event, 'call-sites')
        }
      }
      for (const event of new Set([
        ...oldUsage.references.keys(),
        ...newUsage.references.keys(),
      ])) {
        if (oldUsage.references.get(event) !== newUsage.references.get(event)) {
          mark(event, 'references')
        }
      }
    }
    for (const [event, kinds] of changes) {
      changed.push({ surface, event, changes: kinds.sort() })
    }
  }
  return changed.sort((a, b) => {
    if (a.surface !== b.surface) return a.surface < b.surface ? -1 : 1
    return a.event < b.event ? -1 : a.event > b.event ? 1 : 0
  })
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , base, head, ...extra] = process.argv
  if (!base || !head || extra.length) {
    console.error('Usage: tsx scripts/analytics-event-diff.ts <base> <head>')
    process.exitCode = 1
  } else {
    console.log(JSON.stringify(diffAnalyticsEvents(base, head), null, 2))
  }
}
