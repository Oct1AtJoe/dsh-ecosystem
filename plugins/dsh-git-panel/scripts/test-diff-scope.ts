/**
 * diff 作用域纯函数自检：地址 query 往返、三种作用域的取数映射与按钮语义。
 *
 * 运行（从插件根目录）：
 *   npx esbuild scripts/test-diff-scope.ts --bundle --format=cjs --platform=node \
 *     --target=node20 --outfile=/tmp/test-diff-scope.cjs && node /tmp/test-diff-scope.cjs
 */
import { addressOf, parseFileAddress } from '../src/client/refs.ts'
import {
  DEFAULT_DIFF_SCOPE,
  needsHead,
  needsIndex,
  parseScope,
  resolveScopeSources,
  rightIsWorking,
  scopeQuery,
} from '../src/client/diff-scope.ts'

function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) process.exitCode = 1
}

const SID = 'sess-abc'

function roundTrip(relative: string, scope: 'worktree' | 'staged' | 'unstaged'): boolean {
  const address = addressOf(SID, relative, scope)
  const parsed = parseFileAddress(address)
  return parsed !== undefined && parsed.sessionId === SID && parsed.path === relative && parsed.scope === scope
}

function main(): void {
  // 1. 作用域归一
  check('缺省回落默认作用域', parseScope(undefined) === DEFAULT_DIFF_SCOPE)
  check('null 回落默认作用域', parseScope(null) === DEFAULT_DIFF_SCOPE)
  check('空串回落默认作用域', parseScope('') === DEFAULT_DIFF_SCOPE)
  check('未知值回落默认作用域', parseScope('index') === DEFAULT_DIFF_SCOPE)
  check('大小写不匹配回落默认作用域', parseScope('Staged') === DEFAULT_DIFF_SCOPE)
  check('staged 原样保留', parseScope('staged') === 'staged')
  check('unstaged 原样保留', parseScope('unstaged') === 'unstaged')
  check('worktree 原样保留', parseScope('worktree') === 'worktree')

  // 2. query 编码
  check('默认作用域不拼 query', scopeQuery('worktree') === '')
  check('staged 拼 ?stage=staged', scopeQuery('staged') === '?stage=staged')
  check('unstaged 拼 ?stage=unstaged', scopeQuery('unstaged') === '?stage=unstaged')

  // 3. 取数需求
  check('worktree 不需要 index', needsIndex('worktree') === false)
  check('staged 需要 index', needsIndex('staged') === true)
  check('unstaged 需要 index', needsIndex('unstaged') === true)
  check('unstaged 不需要 HEAD', needsHead('unstaged') === false)
  check('staged 需要 HEAD', needsHead('staged') === true)
  check('staged 右栏不是工作区', rightIsWorking('staged') === false)
  check('unstaged 右栏是工作区', rightIsWorking('unstaged') === true)

  // 4. 左右取数
  const head = 'HEAD'
  const index = 'INDEX'
  const working = 'WORK'

  const staged = resolveScopeSources({ scope: 'staged', head, index, working, statusCode: 'MM' })
  check('staged: 左 HEAD 右 index', staged.left === head && staged.right === index)
  check('staged: 不可编辑', staged.editable === false)
  check('staged: 按钮取消暂存', staged.toggle === 'unstage')

  const unstaged = resolveScopeSources({ scope: 'unstaged', head, index, working, statusCode: 'MM' })
  check('unstaged: 左 index 右工作区', unstaged.left === index && unstaged.right === working)
  check('unstaged: 可编辑', unstaged.editable === true)
  check('unstaged: 按钮暂存（即使 statusCode 为 MM）', unstaged.toggle === 'stage')

  const wt = resolveScopeSources({ scope: 'worktree', head, index, working, statusCode: 'MM' })
  check('worktree: 左 HEAD 右工作区', wt.left === head && wt.right === working)
  check('worktree: 可编辑', wt.editable === true)
  check('worktree: MM 判为取消暂存', wt.toggle === 'unstage')

  const wtClean = resolveScopeSources({ scope: 'worktree', head, index, working, statusCode: ' M' })
  check('worktree: 仅工作区改动判为暂存', wtClean.toggle === 'stage')
  const wtNew = resolveScopeSources({ scope: 'worktree', head, index, working, statusCode: '??' })
  check('worktree: 未跟踪判为暂存', wtNew.toggle === 'stage')
  const wtNoCode = resolveScopeSources({ scope: 'worktree', head, index, working })
  check('worktree: 无状态码判为暂存', wtNoCode.toggle === 'stage')

  // 5. 地址往返
  check('默认地址往返', roundTrip('src/index.ts', 'worktree'))
  check('staged 地址往返', roundTrip('src/index.ts', 'staged'))
  check('unstaged 地址往返', roundTrip('src/index.ts', 'unstaged'))
  check('中文路径往返', roundTrip('src/中文目录/文件.ts', 'unstaged'))
  check('含 ? 的文件名往返', roundTrip('src/a?b.ts', 'staged'))
  check('含 # 的文件名往返', roundTrip('src/a#b.ts', 'staged'))
  check('含空格与 % 的路径往返', roundTrip('src/a b%c.ts', 'unstaged'))

  const legacy = parseFileAddress('dsh-resource://file/session/sess-abc/src%2Findex.ts')
  check('旧地址无 query 回落 worktree', legacy !== undefined && legacy.scope === 'worktree' && legacy.path === 'src/index.ts')
  check('默认地址不包含 stage query', !addressOf(SID, 'src/index.ts').includes('?'))

  // 6. 非文件地址
  check('拒绝非 file 协议', parseFileAddress('dsh-resource://other/session/x/y.ts') === undefined)
  check('拒绝非 session 作用域', parseFileAddress('dsh-resource://file/project/x/y.ts') === undefined)
  check('拒绝缺少路径', parseFileAddress('dsh-resource://file/session/sess-abc') === undefined)
}

main()
