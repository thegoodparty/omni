import { describe, expect, it } from 'vitest'
import {
  buildReverseIndex,
  isHookName,
  parseRelativeImports,
  resolveImport,
} from './ts-imports'

const existsIn = (known: Iterable<string>) => {
  const set = new Set(known)
  return (rel: string) => set.has(rel)
}

describe('parseRelativeImports', () => {
  it('parses named, default and aliased relative imports', () => {
    const text =
      "import { useThing, other as renamed } from './hooks/useThing'\n" +
      "import Default from '../shared/Default'\n" +
      "import type { OnlyType } from './types'\n" +
      "import 'side-effect-only'\n" +
      "import { NotRelative } from '@goodparty_org/sdk'\n"
    const pairs = parseRelativeImports(text)
    expect(pairs).toContainEqual(['useThing', './hooks/useThing'])
    // an aliased import binds the alias, so that is the name a caller would reference
    expect(pairs).toContainEqual(['renamed', './hooks/useThing'])
    expect(pairs).toContainEqual(['Default', '../shared/Default'])
    expect(pairs).toContainEqual(['OnlyType', './types'])
    // bare and package imports carry no local name / no relative path
    expect(pairs.every(([, spec]) => spec.startsWith('.'))).toBe(true)
    expect(pairs.some(([name]) => name === 'NotRelative')).toBe(false)
  })

  it('binds both names in a combined default and named import', () => {
    // `import Default, { useHook }` — without the optional default arm in the named-import
    // pattern the default pattern swallows the statement and useHook is lost, so a surface
    // whose handler lives in that hook reads as uninstrumented and false-alarms.
    const pairs = parseRelativeImports(
      "import Default, { useHook } from './x'\n",
    )
    expect(pairs).toContainEqual(['useHook', './x'])
    expect(pairs).toContainEqual(['Default', './x'])
  })
})

describe('resolveImport', () => {
  it('walks the bundler suffix ladder', () => {
    const exists = existsIn(['app/a/useThing.ts', 'app/a/widget/index.tsx'])
    expect(resolveImport('app/a/Comp.tsx', './useThing', exists)).toBe(
      'app/a/useThing.ts',
    )
    expect(resolveImport('app/a/Comp.tsx', './widget', exists)).toBe(
      'app/a/widget/index.tsx',
    )
    expect(resolveImport('app/a/Comp.tsx', './missing', exists)).toBeNull()
  })

  it('refuses to escape the repo root', () => {
    // A traversing spec must not resolve to something outside the tree. exists() returns true
    // for everything, so this passes ONLY because of the `..` guard — delete the guard and the
    // test fails, which is the point of the test.
    expect(
      resolveImport('app/a/Comp.tsx', '../../../../etc/passwd', () => true),
    ).toBeNull()
  })
})

describe('isHookName', () => {
  it('follows the useX convention', () => {
    expect(isHookName('useCandidateProfileForm')).toBe(true)
    expect(isHookName('useless')).toBe(false) // lowercase after "use" is not a hook
    expect(isHookName('Component')).toBe(false)
    expect(isHookName('use')).toBe(false)
  })
})

describe('buildReverseIndex', () => {
  it('maps imported files to their importers', () => {
    const texts = {
      'app/Parent.tsx': "import { Child } from './Child'\n",
      'app/Other.tsx': "import { Child } from './Child'\n",
      'app/Child.tsx': 'export const Child = () => null\n',
    }
    const index = buildReverseIndex(texts, existsIn(Object.keys(texts)))
    expect(index['app/Child.tsx']).toEqual(['app/Other.tsx', 'app/Parent.tsx'])
  })
})
