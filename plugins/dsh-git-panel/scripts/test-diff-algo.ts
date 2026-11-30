/**
 * 行级 diff 算法自检：小用例、大文件精确改动、整块移动、与 git 对照、超限退化。
 *
 * 运行（从插件根目录）：node scripts/test-diff-algo.ts
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diffRows, diffStat } from '../src/client/diff.ts'

function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) process.exitCode = 1
}

/** 每行唯一，保证 LCS 能识别块移动。 */
function makeLines(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `const value_${i} = compute(${i}) // line ${i}`)
}

function main(): void {
  // 1) 小用例
  const r1 = diffStat(diffRows('a\nb\nc\n', 'a\nB\nc\n'))
  check('小用例 1 增 1 删', r1.added === 1 && r1.removed === 1, JSON.stringify(r1))

  // 2) 5000 行、30 处替换：必须精确 30/30（旧 4M 上限下会退化）
  const base = makeLines(5000)
  const changed = base.slice()
  for (let i = 0; i < 30; i += 1) changed[100 + i * 100] = `replaced_${i}`
  const r2 = diffStat(diffRows(base.join('\n'), changed.join('\n')))
  check('5000 行 30 处替换 = 30/30', r2.added === 30 && r2.removed === 30, JSON.stringify(r2))

  // 3) 5000 行整块移动 50 行：LCS 应识别为 50 删 + 50 增
  const moved = base.slice(10, 60)
  const reordered = base.slice(0, 10).concat(base.slice(60), moved)
  const r3 = diffStat(diffRows(base.join('\n'), reordered.join('\n')))
  check('5000 行整块移动 = 50/50', r3.added === 50 && r3.removed === 50, JSON.stringify(r3))

  // 4) 与 git 对照：40 处替换 + 30 行块移动
  const dir = mkdtempSync(join(tmpdir(), 'dsh-diff-algo-'))
  const file = join(dir, 'big.ts')
  const git = (args: string[]): string => execFileSync('git', args, { cwd: dir, maxBuffer: 64 * 1024 * 1024 }).toString()
  git(['init', '-q'])
  git(['config', 'user.email', 'a@b.c'])
  git(['config', 'user.name', 't'])
  writeFileSync(file, `${base.join('\n')}\n`)
  git(['add', '.'])
  git(['commit', '-qm', 'v1'])
  const v2 = base.slice()
  for (let i = 0; i < 40; i += 1) v2[50 + i * 7] = `edited_${i}`
  const block = v2.splice(300, 30)
  v2.splice(1200, 0, ...block)
  writeFileSync(file, `${v2.join('\n')}\n`)
  const numstat = git(['diff', '--numstat', '--', 'big.ts']).trim()
  const [gitAdded, gitRemoved] = numstat.split(/\s+/u).map(Number)
  const r4 = diffStat(diffRows(base.join('\n'), v2.join('\n')))
  check('git 对照：新增行数一致', r4.added === gitAdded, `git=${gitAdded} ours=${r4.added}`)
  check('git 对照：删除行数一致', r4.removed === gitRemoved, `git=${gitRemoved} ours=${r4.removed}`)

  // 5) 超过 32M 格（6000×6000=36M）走退化路径：不抛错、有结果
  const huge = makeLines(6000)
  const huge2 = huge.slice()
  for (let i = 0; i < 100; i += 1) huge2[i * 13] = `x_${i}`
  const started = Date.now()
  const r5 = diffStat(diffRows(huge.join('\n'), huge2.join('\n')))
  check('超限（6000 行）退化不抛错', Number.isFinite(r5.added) && Number.isFinite(r5.removed), `${JSON.stringify(r5)} ${Date.now() - started}ms`)
}

main()
