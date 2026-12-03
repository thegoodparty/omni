import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const hook = resolve('.claude/hooks/analytics-guard-check.sh')
const registry = 'packages/gp-webapp/helpers/analyticsHelper.ts'

const run = (file: string, code: number, status: string, output = 'Report') => {
  const cwd = mkdtempSync(join(tmpdir(), 'analytics-hook-'))
  try {
    execFileSync('git', ['init', '-q', cwd])
    const edited = join(cwd, file)
    mkdirSync(dirname(edited), { recursive: true })
    writeFileSync(edited, 'export const thing = 1\n')
    return spawnSync('bash', [hook], {
      encoding: 'utf8',
      input: JSON.stringify({ tool_input: { file_path: edited } }),
      env: {
        ...process.env,
        ANALYTICS_GUARD_CMD: `printf '%s\n' '${output}'; printf '%s\n' '{"status":"${status}"}' > "$ANALYTICS_GUARD_JSON"; exit ${code}`,
      },
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

describe('analytics edit hook', () => {
  it('blocks an edit in another checkout only for a confirmed blocking verdict', () => {
    const result = run(registry, 2, 'block')
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('Report')
  })

  it.each([1, 2])(
    'reports a mechanical exit %s without blocking an edit',
    (code) => {
      const result = run(registry, code, 'error')
      expect(result.status).toBe(0)
      expect(
        JSON.parse(result.stdout).hookSpecificOutput.additionalContext,
      ).toContain('could not run')
    },
  )

  it('runs for a page without a tracking call and surfaces warnings', () => {
    const result = run(
      'packages/gp-webapp/app/new/page.tsx',
      0,
      'clean',
      '**Warnings**',
    )
    expect(result.status).toBe(0)
    expect(
      JSON.parse(result.stdout).hookSpecificOutput.additionalContext,
    ).toContain('Warnings')
  })

  it('does not run for unrelated files or components with no tracking', () => {
    for (const path of ['README.md', 'packages/gp-webapp/app/new/Card.tsx']) {
      const result = run(path, 2, 'block')
      expect([result.status, result.stdout, result.stderr]).toEqual([0, '', ''])
    }
  })
})
