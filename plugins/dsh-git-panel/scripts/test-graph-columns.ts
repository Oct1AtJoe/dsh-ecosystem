/**
 * 图谱列宽（作者列 + 提交列保底）自检。
 *
 * 锁定不变量：
 * - 宽面板下作者列可见（>=48px）、不超过 96px 且不超过净宽 20%；
 * - 常规作者名完整显示，超长作者名被 fitByWidth 截断为 "…"；
 * - 窄面板下提交列保底 >= 60px，空间不足时作者列整列隐藏（0）；
 * - 空作者集合不抛异常，返回最小宽度；
 * - 不变式：authorWidth > 0 ⇒ commitWidth >= 60。
 *
 * 用真实实现而非复制逻辑，避免自检与实现漂移。
 * 运行：plugins/node_modules/.bin/esbuild scripts/test-graph-columns.ts --bundle --platform=node --format=esm | node --input-type=module
 */
import { authorColumnWidth, computeGraphColumns } from '../src/client/Panel.tsx'

function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) process.exitCode = 1
}

/** 与 Panel.tsx 内 fitByWidth 同一估算规则。 */
function rendered(text: string, maxWidth: number): string {
  let w = 0
  for (let i = 0; i < text.length; i += 1) {
    w += text.charCodeAt(i) > 255 ? 12 : 6.5
    if (w > maxWidth) return `${text.slice(0, i)}…`
  }
  return text
}

const AUTHORS = ['张伟', 'Alex Johnson', '李娜']
const LONG_AUTHOR = 'Christopher Alexander Montgomery'

// ---- 宽面板：作者列可见且受上下限约束 ----
for (const panelWidth of [700, 900, 1100, 1500]) {
  const usable = Math.max(240, panelWidth - 16)
  const aw = authorColumnWidth(AUTHORS, usable)
  check(`面板 ${panelWidth}px：作者列可见 >=48px`, aw >= 48, String(aw))
  check(`面板 ${panelWidth}px：作者列 <=96px`, aw <= 96, String(aw))
  check(`面板 ${panelWidth}px：作者列 <=净宽 20%`, aw <= Math.floor(usable * 0.2), `aw=${aw} cap=${Math.floor(usable * 0.2)}`)
  check(`面板 ${panelWidth}px：常规作者张伟完整显示`, rendered('张伟', aw - 4) === '张伟', rendered('张伟', aw - 4))
}

// ---- 超长作者名必须截断 ----
const longAw = authorColumnWidth([LONG_AUTHOR], 1500)
check('超长作者名被截断为省略号', rendered(LONG_AUTHOR, longAw - 4).endsWith('…'), rendered(LONG_AUTHOR, longAw - 4))

// ---- 窄面板：提交列保底，作者列必要时隐藏 ----
for (const panelWidth of [300, 360, 400]) {
  const usable = Math.max(240, panelWidth - 16)
  const textX = 58
  const branchWidth = 85
  const dateWidth = 72
  const cols = computeGraphColumns({ usableWidth: usable, textX, branchWidth, dateWidth, authors: AUTHORS })
  check(`面板 ${panelWidth}px：提交列保底 >=60px`, cols.commitWidth >= 60, String(cols.commitWidth))
  check(
    `面板 ${panelWidth}px：authorWidth>0 时不变式成立`,
    cols.authorWidth === 0 || cols.commitWidth >= 60,
    `author=${cols.authorWidth} commit=${cols.commitWidth}`,
  )
}
const narrow = computeGraphColumns({ usableWidth: 284, textX: 58, branchWidth: 85, dateWidth: 72, authors: AUTHORS })
check('极窄面板整列隐藏作者墙', narrow.authorWidth === 0, String(narrow.authorWidth))

// ---- 空集合不抛异常 ----
check('空作者集合返回最小宽度 48px', authorColumnWidth([], 1500) === 48, String(authorColumnWidth([], 1500)))

console.log('\n作者列宽自检完成。')
