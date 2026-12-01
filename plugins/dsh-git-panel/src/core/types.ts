/** git 面板共享的封装/错误类型。 */

/** 带稳定错误码的结构化 git 操作错误。 */
export interface GitError {
  code: string
  message: string
}

/**
 * diff 作用域：中间区双栏对比取哪两份内容。
 *
 * - `worktree`：HEAD ↔ 工作区（默认，旧地址无 `stage` query 时的行为）；
 * - `staged`：HEAD ↔ 暂存区（`git diff --cached`）；
 * - `unstaged`：暂存区 ↔ 工作区（`git diff`）。
 */
export type DiffScope = 'worktree' | 'staged' | 'unstaged'

/** 一条分支记录（本地或远程）。 */
export interface BranchRow {
  /** 短引用名（例如 `main`、`origin/feature/x`）。 */
  name: string
  /** 短对象 id（7 个字符）。 */
  sha: string
  /** 提交者日期，ISO 字符串。 */
  date: string
  /** 最后一次提交的主题（截断）。 */
  subject: string
  /** 最后一次提交的作者名（git `%(authorname)`）。 */
  author: string
  /** 是否为当前检出的分支。 */
  current?: boolean
  /** 领先上游的提交数（仅带上游的本地分支）。 */
  ahead?: number
  /** 落后上游的提交数（仅带上游的本地分支）。 */
  behind?: number
}

/** 完整的分支视图。 */
export interface BranchesView {
  /** 相对工作区的仓库显示名（顶层目录的基名）。 */
  repo: string
  /** 当前分支短名（HEAD 游离时为 ''）。 */
  current: string
  local: BranchRow[]
  remote: BranchRow[]
}

/** 图中的单个提交节点。 */
export interface GraphCommit {
  sha: string
  parents: string[]
  author: string
  date: string
  subject: string
}

/** 分支指针映射：短分支名 -> 完整提交 sha。 */
export interface GraphTips {
  [branch: string]: string
}

/** 图视图的载荷。 */
export interface GraphView {
  repo: string
  current: string
  commits: GraphCommit[]
  tips: GraphTips
}

/** 变更性 git 操作的结果。 */
export interface OpResult {
  ok: boolean
  /** 用于展示的截断命令输出。 */
  output: string
  error?: GitError
}

/** 文件的增删行统计。 */
export interface FileNumstat {
  insertions: number
  deletions: number
}

/** 工作区变更清单：路径以工作区根为基准（含未跟踪）。 */
export interface FileStatusView {
  /** 规范化后的工作区根。 */
  workspace: string
  /** 仓库根（git rev-parse --show-toplevel）。 */
  toplevel: string
  /** 有改动的文件与它们的 porcelain 状态码。 */
  entries: Array<{ path: string; code: string }>
}

/** 工作区文件内容读取结果。 */
export interface WorkspaceFileRead {
  ok: boolean
  /** UTF-8 文本；二进制或失败时为空串。 */
  text: string
  /** 文件字节数。 */
  bytes: number
  /** 是否包含 NUL（按二进制处理）。 */
  binary: boolean
  /** 是否因超出上限被截断。 */
  truncated: boolean
  /** 文件不存在（新增/删除场景）。 */
  missing?: boolean
  error?: GitError
}

/** 提交改动文件条目。 */
export interface CommitFileItem {
  path: string
  status: string
  oldPath?: string
  added: number
  deleted: number
}

/** 提交详情载荷。 */
export interface CommitDetail {
  sha: string
  subject: string
  body: string
  authorName: string
  authorEmail: string
  date: string
  parents: string[]
  files: CommitFileItem[]
  totals: {
    added: number
    deleted: number
    fileCount: number
  }
}

/** 提交中单文件的 diff 及新旧内容。 */
export interface CommitFileDiffResult {
  path: string
  oldPath?: string
  oldContent: string
  newContent: string
  /** 二进制文件（无文本 diff）。 */
  binary?: boolean
}

