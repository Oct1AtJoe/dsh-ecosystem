/**
 * 针对临时仓库的宿主 git-service 端到端测试。
 * 用 esbuild 打包后由 node 运行——无需 DSH 运行时。
 */
import { spawn } from 'node:child_process'
import { realpath, writeFile } from 'node:fs/promises'
import { GitService, type GitRunner } from '../src/host/git-service.ts'

const runner: GitRunner = {
  run(argv, cwd) {
    return new Promise((resolve) => {
      const child = spawn('git', [...argv], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d: Buffer) => { stdout += d.toString() })
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString() })
      child.on('close', (code) => resolve({ exitCode: code, stdout, stderr }))
    })
  },
}

// 生产环境的工作区门禁返回 realpath 规范化后的路径；这里必须同样规范化，
// 否则正斜杠入参与 resolvePath 产出的反斜杠路径在 inside() 里对不上，
// showHead/showIndex 会误报 outside-workspace。
const service = new GitService(runner, async (path) => ({ ok: true, canonical: await realpath(path) }))

// 路径可由 test-e2e.sh 注入：Windows 上 bash 的 /tmp 与 Node 解析出的 /tmp 不是同一个目录，
// 写死 POSIX 路径会让 spawn 因 cwd 不存在报 ENOENT。
const REPO = process.env.GITPANEL_TEST_REPO ?? '/tmp/gitpanel-test/work'
const NON_REPO = process.env.GITPANEL_TEST_NON_REPO ?? '/tmp/gitpanel-test'

function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) process.exitCode = 1
}

async function main(): Promise<void> {
  // Ahead/behind 是基于本地远程跟踪引用（remote-tracking refs）计算的，
  // 语义与 git status / GitLens 一致：先刷新它们，以便从一开始就能看到
  // “main 领先上游 1 / 落后上游 1”的场景。
  const initFetch = await service.fetchAll(REPO)
  check('初始 fetch 成功', initFetch.ok, initFetch.error?.message)

  // 1) branches
  const branches = await service.branches(REPO)
  console.log('\n== branches ==')
  console.log(`current=${branches.current} repo=${branches.repo}`)
  console.log('local:', branches.local.map((b) => `${b.name}@${b.sha} ahead=${b.ahead} behind=${b.behind} cur=${b.current ?? false}`))
  console.log('remote:', branches.remote.map((b) => b.name))
  check('当前分支 main', branches.current === 'main')
  const main = branches.local.find((b) => b.name === 'main')
  check('本地分支含 main/feature/alpha', branches.local.some((b) => b.name === 'feature/alpha') && !!main)
  check('main 领先上游 1', main?.ahead === 1, `ahead=${main?.ahead}`)
  check('main 作者名非空', !!main?.author, `author=${main?.author}`)
  check('main 落后上游 1', main?.behind === 1, `behind=${main?.behind}`)
  check('远程分支含 origin/main', branches.remote.some((b) => b.name === 'origin/main'))
  check('当前标记正确', branches.local.find((b) => b.name === 'main')?.current === true)

  // 2) graph
  const graph = await service.graph(REPO)
  console.log('\n== graph ==')
  console.log(`commits=${graph.commits.length} tips=${Object.keys(graph.tips).length}`)
  console.log('tips:', graph.tips)
  check('图谱有提交', graph.commits.length >= 4)
  check('tips 含本地+远程分支', !!graph.tips['main'] && !!graph.tips['origin/main'] && !!graph.tips['feature/alpha'])
  check('提交带 parent 关系', graph.commits.some((c) => c.parents.length > 0))
  console.log('首条:', graph.commits[0]?.subject, '| parents:', graph.commits[0]?.parents)

  // 3) switch 到另一分支再切回
  const sw1 = await service.switchBranch(REPO, 'feature/alpha')
  check('切换到 feature/alpha', sw1.ok, sw1.error?.message ?? sw1.output)
  // 走 current()：它内部用门禁规范化后的 canonical 作缓存键，与 switchBranch 的失效键一致。
  const cur1 = (await service.current(REPO)).current
  check('当前分支已变', cur1 === 'feature/alpha', `cur=${cur1}`)
  const sw2 = await service.switchBranch(REPO, 'main')
  check('切回 main', sw2.ok, sw2.error?.message)
  const cur2 = (await service.current(REPO)).current
  check('当前分支已恢复', cur2 === 'main', `cur=${cur2}`)

  // 4) fetch（应把远端 main 的领先提交拉下来）
  const fetchRes = await service.fetchAll(REPO)
  check('fetch --all --prune', fetchRes.ok, fetchRes.error?.message ?? fetchRes.output.slice(0, 80))
  const branches2 = await service.branches(REPO)
  const main2 = branches2.local.find((b) => b.name === 'main')
  check('fetch 后 behind 更新', main2?.behind === 1, `behind=${main2?.behind}`)

  // 5) pull（快进合并）
  const pullRes = await service.pull(REPO)
  check('git pull 成功', pullRes.ok, pullRes.error?.message ?? pullRes.output.slice(0, 80))
  const branches3 = await service.branches(REPO)
  const main3 = branches3.local.find((b) => b.name === 'main')
  check('pull 后 ahead=1 behind=0', main3?.ahead === 1 && main3?.behind === 0, `ahead=${main3?.ahead} behind=${main3?.behind}`)

  // 6) diff 作用域：同一文件同时有已暂存与未暂存改动（porcelain 'MM'）。
  //    这是本次修复的核心场景：三个作用域必须各自只看到自己那一段。
  const scopeFile = `${REPO}/scope.txt`
  const untrackedFile = `${REPO}/untracked.txt`
  await writeFile(scopeFile, 'staged-line\n', 'utf8')
  await writeFile(untrackedFile, 'untracked\n', 'utf8')
  const addRun = await runner.run(['add', 'scope.txt'], REPO)
  check('造出暂存改动', addRun.exitCode === 0, addRun.stderr.slice(0, 80))
  await writeFile(scopeFile, 'staged-line\nworking-line\n', 'utf8')

  const stagedDiff = await service.diffFile(REPO, 'scope.txt', 'staged')
  const unstagedDiff = await service.diffFile(REPO, 'scope.txt', 'unstaged')
  const worktreeDiff = await service.diffFile(REPO, 'scope.txt', 'worktree')
  check('staged diff 成功', stagedDiff.ok, stagedDiff.error?.message)
  check('unstaged diff 成功', unstagedDiff.ok, unstagedDiff.error?.message)
  check('worktree diff 成功', worktreeDiff.ok, worktreeDiff.error?.message)
  check('staged diff 只含已暂存行', stagedDiff.output.includes('+staged-line') && !stagedDiff.output.includes('+working-line'))
  check('unstaged diff 只含未暂存行', unstagedDiff.output.includes('+working-line') && !unstagedDiff.output.includes('+staged-line'))
  check('worktree diff 含两段', worktreeDiff.output.includes('+staged-line') && worktreeDiff.output.includes('+working-line'))

  const indexShow = await service.showIndex(REPO, 'scope.txt')
  check('showIndex 返回暂存区内容', indexShow.ok && indexShow.output.includes('staged-line') && !indexShow.output.includes('working-line'), indexShow.error?.message)
  const notInIndex = await service.showIndex(REPO, 'untracked.txt')
  check('showIndex 对未跟踪文件返回 not-in-index', !notInIndex.ok && notInIndex.error?.code === 'not-in-index', notInIndex.error?.code)
  const stagedStat = await service.diffStatOf(REPO, 'scope.txt', 'staged')
  const unstagedStat = await service.diffStatOf(REPO, 'scope.txt', 'unstaged')
  const worktreeStat = await service.diffStatOf(REPO, 'scope.txt', 'worktree')
  check('diffStatOf staged = 1/0', stagedStat.ok && stagedStat.added === 1 && stagedStat.removed === 0, JSON.stringify(stagedStat))
  check('diffStatOf unstaged = 1/0', unstagedStat.ok && unstagedStat.added === 1 && unstagedStat.removed === 0, JSON.stringify(unstagedStat))
  check('diffStatOf worktree = 2/0', worktreeStat.ok && worktreeStat.added === 2 && worktreeStat.removed === 0, JSON.stringify(worktreeStat))

  const defaultScope = await service.diffFile(REPO, 'scope.txt')
  check('diffFile 缺省作用域等于 worktree', defaultScope.ok && defaultScope.output === worktreeDiff.output)
  const bogusScope = await service.diffFile(REPO, 'scope.txt', 'bogus' as never)
  check('非法作用域回落 worktree', bogusScope.ok && bogusScope.output === worktreeDiff.output)

  // 7) 非 git 目录的错误处理
  let threw = false
  try {
    await service.branches(NON_REPO)
  } catch (e) {
    threw = true
    check('非仓库目录抛错', true, String((e as Error).message).slice(0, 60))
  }
  if (!threw) check('非仓库目录抛错', false, '未抛错')
}

main().catch((e) => {
  console.error('测试失败:', e)
  process.exit(1)
})
