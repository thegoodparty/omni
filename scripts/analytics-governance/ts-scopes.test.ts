import { describe, expect, it } from 'vitest'
import {
  blankNonCode,
  bracePairs,
  enclosingScope,
  scopeKind,
  scopeName,
  type Span,
} from './ts-scopes'

const COMPONENT = `import { trackEvent } from 'helpers/analyticsHelper'

const TrackedForm = () => {
  const onSave = () => {
    trackEvent('Saved', {})
  }
  return <form onSubmit={onSave} />
}

const UntrackedForm = () => {
  const onSend = () => {
    void doSomething()
  }
  return <form onSubmit={onSend} />
}
`

const scopeAt = (text: string, needle: string) => {
  const code = blankNonCode(text)
  const pairs = bracePairs(code)
  const span = enclosingScope(code, text.indexOf(needle), pairs) as Span
  return { code, span }
}

describe('blankNonCode', () => {
  it('preserves offsets and newlines', () => {
    const text = "const a = '} not a brace' // } neither\nconst b = 1\n"
    const code = blankNonCode(text)
    expect(code.length).toBe(text.length)
    expect(code.split('\n').length).toBe(text.split('\n').length)
    expect(code).not.toContain('}')
  })

  it('blanks braces inside strings so brace counting stays honest', () => {
    const code = blankNonCode("const f = () => { const s = '}' ; return 1 }\n")
    expect(bracePairs(code)).toHaveLength(1)
  })

  it('keeps a nested template interpolation balanced', () => {
    const text = 'const a = `x ${ `b}` } y`\nconst B = () => { q() }\n'
    const code = blankNonCode(text)
    expect(code.length).toBe(text.length)
    expect(code.split('{').length).toBe(code.split('}').length)
    const span = enclosingScope(
      code,
      text.indexOf('q()'),
      bracePairs(code),
    ) as Span
    expect(scopeName(code, span[0])).toBe('B')
  })

  it('keeps code inside an interpolation visible while blanking template text', () => {
    const code = blankNonCode(
      "const a = `x ${cond ? `inner${val}` : 'no'} y`\n",
    )
    expect(code).toContain('cond')
    expect(code).toContain('val')
    expect(code).not.toContain('inner')
    expect(code.split('{').length).toBe(code.split('}').length)
  })
})

describe('enclosingScope', () => {
  it('resolves the component, not a sibling handler', () => {
    expect(
      scopeName(
        scopeAt(COMPONENT, 'onSubmit={onSave}').code,
        scopeAt(COMPONENT, 'onSubmit={onSave}').span[0],
      ),
    ).toBe('TrackedForm')
    const second = scopeAt(COMPONENT, 'onSubmit={onSend}')
    expect(scopeName(second.code, second.span[0])).toBe('UntrackedForm')
  })

  it('separates a type body from code', () => {
    const text =
      'interface Props {\n  currentStep?: string\n}\nconst C = () => { currentStep }\n'
    const code = blankNonCode(text)
    const pairs = bracePairs(code)
    const inType = enclosingScope(code, text.indexOf('currentStep?'), pairs, {
      decisive: false,
    }) as Span
    const inCode = enclosingScope(
      code,
      text.lastIndexOf('currentStep'),
      pairs,
      {
        decisive: false,
      },
    ) as Span
    expect(scopeKind(code, inType[0])).toBe('type')
    expect(scopeKind(code, inCode[0])).toBe('code')
  })

  it('returns null at top level', () => {
    const code = blankNonCode('const x = 1\n')
    expect(enclosingScope(code, 0, bracePairs(code))).toBeNull()
  })

  it('does not treat a control-flow block as the scope', () => {
    const text =
      'const MyForm = () => {\n  if (ready) {\n    return <form onSubmit={f} />\n  }\n}\n'
    const code = blankNonCode(text)
    const span = enclosingScope(
      code,
      text.indexOf('onSubmit={'),
      bracePairs(code),
    ) as Span
    expect(scopeName(code, span[0])).toBe('MyForm')
  })

  it('does not treat catch or for blocks as scopes', () => {
    const cases: [string, string][] = [
      [
        'const List = () => {\n  for (const x of xs) {\n    render(<form onSubmit={f} />)\n  }\n}\n',
        'List',
      ],
      [
        'const Save = () => {\n  try {\n    doIt()\n  } catch (e) {\n    report(<form onSubmit={f} />)\n  }\n}\n',
        'Save',
      ],
    ]
    for (const [text, expected] of cases) {
      const code = blankNonCode(text)
      const span = enclosingScope(
        code,
        text.indexOf('onSubmit={'),
        bracePairs(code),
      ) as Span
      expect(scopeName(code, span[0])).toBe(expected)
    }
  })

  it('still names a component with destructured props', () => {
    // Guards against over-tightening: `({ a, b }: Props) =>` contains a brace, and a stricter
    // name rule that rejected it dropped named-scope coverage from 81% to 34%.
    const text =
      'const Form = ({ a, b }: Props) => {\n  return <form onSubmit={f} />\n}\n'
    const code = blankNonCode(text)
    const span = enclosingScope(
      code,
      text.indexOf('onSubmit={'),
      bracePairs(code),
    ) as Span
    expect(scopeName(code, span[0])).toBe('Form')
  })

  it('skips a type body only when decisive', () => {
    // Two spanning pairs: the interface body and the component. decisive=true must skip the
    // type body; decisive=false must not. This is the only behavior that distinguishes the
    // decisive loop from "return the innermost pair", so it is what pins it.
    const text =
      'const Registry = () => {\n' +
      '  interface Props {\n' +
      '    currentStep?: string\n' +
      '  }\n' +
      '  return null\n' +
      '}\n'
    const code = blankNonCode(text)
    const pairs = bracePairs(code)
    const pos = text.indexOf('currentStep?')
    const innermost = pairs
      .filter((p) => p[0] <= pos && pos < p[1])
      .sort((a, b) => a[1] - a[0] - (b[1] - b[0]))[0]
    expect(scopeKind(code, innermost[0])).toBe('type')
    const decisive = enclosingScope(code, pos, pairs) as Span
    expect(decisive).not.toEqual(innermost)
    expect(scopeName(code, decisive[0])).toBe('Registry')
    expect(enclosingScope(code, pos, pairs, { decisive: false })).toEqual(
      innermost,
    )
  })
})
