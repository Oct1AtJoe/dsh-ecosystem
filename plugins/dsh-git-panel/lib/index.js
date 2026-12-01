// src/index.ts
import { realpath as realpath2 } from "node:fs/promises";

// src/host/git-service.ts
import { spawn } from "node:child_process";
import { readFile as readBytes, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative as relativePath, resolve as resolvePath, sep } from "node:path";
import { existsSync, readFileSync } from "node:fs";
var OUTPUT_CAP_BYTES = 1 << 20;
var DIFF_TEXT_CAP_BYTES = 1 << 21;
var EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
var COMMIT_CACHE_LIMIT = 400;
function safeRelative(name) {
  if (name === "" || name.startsWith("/") || name.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/u.test(name)) return false;
  if (name === ".." || name.startsWith("../") || name.includes("/../") || name.endsWith("/..")) return false;
  return true;
}
function inside(root, absolute) {
  if (absolute === root) return true;
  return absolute.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}
function resolveNumstatRename(path) {
  if (path.includes("{") && path.includes("}")) {
    return path.replace(/\{[^{}]*=>\s*([^{}]*)\}/g, "$1").replace(/\/\//g, "/").trim();
  }
  const parts = path.split("=>");
  if (parts.length === 2) {
    return parts[1].trim();
  }
  return path;
}
function parseNumstat(output) {
  const result = /* @__PURE__ */ Object.create(null);
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = line.split("	");
    if (parts.length < 3) continue;
    const insStr = parts[0].trim();
    const delStr = parts[1].trim();
    const rawPath = parts.slice(2).join("	").trim();
    if (!rawPath) continue;
    const insertions = insStr === "-" ? 0 : parseInt(insStr, 10) || 0;
    const deletions = delStr === "-" ? 0 : parseInt(delStr, 10) || 0;
    const stat2 = { insertions, deletions };
    result[rawPath] = stat2;
    if (rawPath.includes("=>")) {
      const newPath = resolveNumstatRename(rawPath);
      if (newPath && newPath !== rawPath) {
        result[newPath] = stat2;
      }
      const porcelainArrow = rawPath.replace("=>", "->");
      result[porcelainArrow] = stat2;
    }
  }
  return result;
}
async function countFileLines(fullPath) {
  try {
    const s = await stat(fullPath);
    if (!s.isFile() || s.size > 2 * 1024 * 1024) return void 0;
    const buf = await readBytes(fullPath);
    if (buf.includes(0)) return void 0;
    let lines = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 10) lines++;
    }
    if (buf.length > 0 && buf[buf.length - 1] !== 10) lines++;
    return lines;
  } catch {
    return void 0;
  }
}
function subprocessRunner(_ctx) {
  let current = null;
  const MAX_CONCURRENT = 3;
  let active = 0;
  const waiters = [];
  const acquire = async () => {
    while (active >= MAX_CONCURRENT) await new Promise((resolve) => {
      waiters.push(resolve);
    });
    active += 1;
  };
  const release = () => {
    active -= 1;
    waiters.shift()?.();
  };
  return {
    cancel() {
      if (current !== null) {
        current.kill("SIGTERM");
        current = null;
      }
    },
    async run(argv, cwd) {
      const networkOp = argv.includes("pull") || argv.includes("fetch") || argv.includes("push") || argv.includes("clone");
      if (!networkOp) await acquire();
      let released = false;
      const once = () => {
        if (released) return;
        released = true;
        if (!networkOp) release();
      };
      try {
        return await new Promise((resolve) => {
          const isWindows = process.platform === "win32";
          const homeDir = homedir();
          const env = {
            ...process.env,
            ...isWindows ? {
              USERPROFILE: process.env.USERPROFILE || homeDir,
              HOME: process.env.HOME || process.env.USERPROFILE || homeDir,
              APPDATA: process.env.APPDATA || `${homeDir}\\AppData\\Roaming`,
              LOCALAPPDATA: process.env.LOCALAPPDATA || `${homeDir}\\AppData\\Local`
            } : {},
            // 后台进程绝不进入交互式提示：没有 TTY，一旦发问就会挂到超时。
            GIT_TERMINAL_PROMPT: "0",
            // GCM 的 GUI 对话框需要有桌面会话；本进程由 launchd 后台拉起，
            // 弹窗可能无人应答而卡死，因此明确禁掉 GUI，让它直接报错。
            GCM_INTERACTIVE: "never",
            GCM_MODAL_PROMPT: "false",
            // VS Code 同款：强制英文输出 + 不分页。
            LANGUAGE: "en",
            LC_ALL: "en_US.UTF-8",
            LANG: "en_US.UTF-8",
            GIT_PAGER: "cat",
            // 企业内网 GitLab 不走代理，直连更快。
            NO_PROXY: "*sjfood.us,localhost,127.0.0.1",
            no_proxy: "*sjfood.us,localhost,127.0.0.1"
          };
          const isNetworkOp = argv.includes("pull") || argv.includes("fetch") || argv.includes("push") || argv.includes("clone");
          const timeout = isNetworkOp ? 9e4 : 2e4;
          const credPath = join(homeDir, ".git-credentials");
          const credArgPath = credPath.replace(/\\/g, "/");
          const credArgs = existsSync(credPath) ? [
            "-c",
            `credential.helper=store --file=${credArgPath}`,
            // 我们的凭据按主机存（https://user:pass@host）；若开了 useHttpPath，
            // git 会要求按仓库路径精确匹配从而永远取不到，这里显式关闭。
            "-c",
            "credential.useHttpPath=false"
          ] : [];
          const fullArgv = [...credArgs, ...argv];
          let timedOut = false;
          const child = spawn("git", fullArgv, {
            cwd,
            windowsHide: true,
            env,
            stdio: ["ignore", "pipe", "pipe"]
          });
          current = child;
          const MAX = OUTPUT_CAP_BYTES;
          let stdout = "";
          let stderr = "";
          let settled = false;
          child.stdout?.setEncoding("utf8");
          child.stderr?.setEncoding("utf8");
          child.stdout?.on("data", (chunk) => {
            if (stdout.length < MAX) stdout += chunk;
          });
          child.stderr?.on("data", (chunk) => {
            if (stderr.length < MAX) stderr += chunk;
          });
          const timer = setTimeout(() => {
            timedOut = true;
            try {
              child.kill("SIGTERM");
            } catch {
            }
          }, timeout);
          const finish = (exitCode) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            current = null;
            once();
            if (exitCode !== 0) {
              let errMsg = stderr.trim() !== "" ? stderr.trim() : `git exited with code ${exitCode}`;
              if (timedOut) {
                errMsg = "E_TIMEOUT: operation timed out";
              }
              resolve({ exitCode, stdout, stderr: errMsg });
            } else {
              resolve({ exitCode: 0, stdout, stderr });
            }
          };
          child.on("error", (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            current = null;
            once();
            resolve({ exitCode: 1, stdout, stderr: err.message || String(err) });
          });
          child.on("close", (code) => finish(code ?? 1));
        });
      } catch (error) {
        once();
        throw error;
      }
    }
  };
}
var REC = "";
var FIELD = "";
function sanitize(text) {
  return text.replace(/[\u0000-\u001d\u007f]/g, " ");
}
function splitRecords(text) {
  return text.split(REC).map((record) => record.startsWith("\n") ? record.slice(1) : record).filter((record) => record !== "");
}
var GitService = class {
  constructor(runner, gate) {
    this.runner = runner;
    this.gate = gate;
  }
  /**
   * 提交级缓存：提交内容（含父提交 id 与文件内容）一经产生永不改变，
   * 因此可以安全地按 commit sha 长期缓存，避免重复 fork git 进程。
   */
  commitParentCache = /* @__PURE__ */ new Map();
  commitFileDiffCache = /* @__PURE__ */ new Map();
  /**
   * 工作区根与 git 目录：同一工作区的 rev-parse 结果不会变，但每次
   * status/fileStatus 都会重新 fork 一次 git（Windows 约 60ms）。按 canonical
   * 缓存 Promise，顺带合并并发首算。
   */
  roots = /* @__PURE__ */ new Map();
  /** 当前分支短名：一次面板刷新里 branches/graph/current 会各问一遍。 */
  branchCache = /* @__PURE__ */ new Map();
  /** 文件树徽章轮询的短缓存。2 秒内重复询问直接返回，不再 fork git。 */
  fileStatusCache = /* @__PURE__ */ new Map();
  /** 缓存写入：超限时整体清空（提交级缓存无失效语义，粗暴清空即可）。 */
  cacheSet(map, key, value) {
    if (map.size >= COMMIT_CACHE_LIMIT) map.clear();
    map.set(key, value);
  }
  async requireWorkspace(path) {
    const verdict = await this.gate(path);
    if (!verdict.ok) throw Object.assign(new Error(verdict.error.message), { gitError: verdict.error });
    return verdict.canonical;
  }
  /** 解析仓库显示名（顶层目录的基名）。 */
  async repoName(canonical) {
    const { toplevel } = await this.rootsOf(canonical);
    return toplevel.split(/[\\/]/).pop() ?? canonical;
  }
  /** 当前分支短名（HEAD 游离时为空）。1 秒内重复询问复用上一次结果。 */
  async currentBranch(canonical) {
    const cached = this.branchCache.get(canonical);
    const now = Date.now();
    if (cached !== void 0 && now - cached.at < 1e3) return cached.value;
    const run = await this.runner.run(["symbolic-ref", "--quiet", "--short", "HEAD"], canonical);
    const value = run.exitCode === 0 ? run.stdout.trim() : "";
    this.branchCache.set(canonical, { at: now, value });
    return value;
  }
  /** 轻量级当前分支探测（一次或两次 git 调用），用于 chip 标签。 */
  async current(path) {
    const canonical = await this.requireWorkspace(path);
    const [repo, current] = await Promise.all([
      this.repoName(canonical),
      this.currentBranch(canonical)
    ]);
    return { repo, current };
  }
  /** 带 ahead/behind 相对上游的分支列表。 */
  async branches(path) {
    const canonical = await this.requireWorkspace(path);
    const [repo, current] = await Promise.all([
      this.repoName(canonical),
      this.currentBranch(canonical)
    ]);
    const run = await this.runner.run(
      ["for-each-ref", "--sort=-committerdate", `--format=%(refname)${FIELD}%(objectname:short)${FIELD}%(committerdate:iso8601)${FIELD}%(subject)${FIELD}%(authorname)${FIELD}%(upstream:short)${FIELD}%(upstream:track)${REC}`, "refs/heads", "refs/remotes"],
      canonical
    );
    if (run.exitCode !== 0) {
      throw Object.assign(
        new Error(run.stderr.trim() || "not a git repository"),
        { gitError: { code: "not-a-repo", message: run.stderr.trim() || "not a git repository" } }
      );
    }
    const local = [];
    const remote = [];
    for (const record of splitRecords(run.stdout)) {
      const [ref, sha, date, subject, author, upstream, track] = record.split(FIELD);
      if (!ref || !sha) continue;
      const isRemote = ref.startsWith("refs/remotes/");
      const name = isRemote ? ref.slice("refs/remotes/".length) : ref.slice("refs/heads/".length);
      const row = {
        name: sanitize(name),
        sha: sanitize(sha),
        date: sanitize(date),
        subject: sanitize(subject ?? "").slice(0, 80),
        author: sanitize(author ?? "").slice(0, 60),
        current: !isRemote && name === current
      };
      if (!isRemote && upstream) {
        row.ahead = Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0);
        row.behind = Number(/behind (\d+)/.exec(track ?? "")?.[1] ?? 0);
      }
      if (isRemote) {
        remote.push(row);
      } else {
        local.push(row);
      }
    }
    const sortRows = (rows) => {
      rows.sort((x, y) => {
        if (x.name === current) return -1;
        if (y.name === current) return 1;
        const tx = Date.parse(x.date) || 0;
        const ty = Date.parse(y.date) || 0;
        if (ty !== tx) return ty - tx;
        return x.name.localeCompare(y.name);
      });
      return rows;
    };
    return { repo, current, local: sortRows(local), remote: sortRows(remote) };
  }
  /** 切换到已存在的分支（或为远程分支创建本地跟踪分支）。 */
  async switchBranch(path, branch) {
    const canonical = await this.requireWorkspace(path);
    const argv = branch.startsWith("origin/") ? ["switch", "-c", branch.slice("origin/".length), "--track", branch] : ["switch", branch];
    const run = await this.runner.run(argv, canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "switch-failed", message: run.stderr.trim() || `git switch ${branch} failed` } };
    }
    this.branchCache.delete(canonical);
    return { ok: true, output: run.stdout.trim() };
  }
  /** 拉取当前分支（使用其上游）。 */
  async pull(path) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["pull"], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "pull-failed", message: run.stderr.trim() || "git pull failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 拉取所有远程，并执行 prune。 */
  async fetchAll(path) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["fetch", "--all", "--prune"], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "fetch-failed", message: run.stderr.trim() || "git fetch failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 重命名本地分支（git branch -m）。 */
  async renameBranch(path, from, to) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["branch", "-m", from, to], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "rename-failed", message: run.stderr.trim() || "git branch -m failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 强制删除本地分支（git branch -D）。 */
  async deleteBranch(path, branch) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["branch", "-D", branch], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "delete-failed", message: run.stderr.trim() || "git branch -D failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 删除远程分支（git push <remote> --delete <name>）。 */
  async deleteRemoteBranch(path, branch) {
    const canonical = await this.requireWorkspace(path);
    const slash = branch.indexOf("/");
    if (slash <= 0 || slash === branch.length - 1) {
      return { ok: false, output: "", error: { code: "bad-branch", message: `invalid remote branch: ${branch}` } };
    }
    const remote = branch.slice(0, slash);
    const name = branch.slice(slash + 1);
    const run = await this.runner.run(["push", remote, "--delete", name], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "delete-failed", message: run.stderr.trim() || "git push --delete failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 将某分支合入当前分支（git merge --no-edit）。 */
  async mergeBranch(path, branch) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["merge", "--no-edit", branch], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "merge-failed", message: run.stderr.trim() || "git merge failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 工作区状态摘要：变更文件列表（git status --porcelain）、增减行统计，并自动读取 MERGE_MSG。 */
  async status(path) {
    const canonical = await this.requireWorkspace(path);
    const [run, diffRun, cachedDiffRun] = await Promise.all([
      this.runner.run(["status", "--porcelain", "--untracked-files=all"], canonical),
      this.runner.run(["-c", "core.quotepath=false", "diff", "--numstat"], canonical),
      this.runner.run(["-c", "core.quotepath=false", "diff", "--cached", "--numstat"], canonical)
    ]);
    if (run.exitCode !== 0) {
      return { ok: false, output: "", error: { code: "status-failed", message: run.stderr.trim() || "git status failed" } };
    }
    const lines = run.stdout.split("\n").filter((l) => l.trim() !== "");
    const output = lines.join("\n");
    const unstagedStats = diffRun.exitCode === 0 ? parseNumstat(diffRun.stdout) : {};
    const stagedStats = cachedDiffRun.exitCode === 0 ? parseNumstat(cachedDiffRun.stdout) : {};
    const untrackedFiles = [];
    for (const line of lines) {
      if (line.startsWith("?? ")) {
        const file = line.slice(3).trim();
        if (file && safeRelative(file)) untrackedFiles.push(file);
      }
    }
    if (untrackedFiles.length > 0) {
      const batch = untrackedFiles.slice(0, 50);
      await Promise.all(batch.map(async (file) => {
        const full = resolvePath(canonical, file);
        if (!inside(canonical, full)) return;
        const linesCount = await countFileLines(full);
        if (typeof linesCount === "number") {
          unstagedStats[file] = { insertions: linesCount, deletions: 0 };
        }
      }));
    }
    let mergeMsg = "";
    try {
      const { gitDir } = await this.rootsOf(canonical);
      const mergeMsgPath = join(gitDir, "MERGE_MSG");
      if (existsSync(mergeMsgPath)) {
        mergeMsg = readFileSync(mergeMsgPath, "utf8").split("\n")[0].trim();
      }
    } catch {
    }
    return { ok: true, output, mergeMsg, stagedStats, unstagedStats };
  }
  /** 单个文件暂存（git add -- <file>）。 */
  async stageFile(path, file) {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (name === "" || name.startsWith("/") || name === ".." || name.includes("/../")) {
      return { ok: false, output: "", error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const run = await this.runner.run(["add", "--", name], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "stage-failed", message: run.stderr.trim() || "git add failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 取消单个文件暂存（git reset HEAD -- <file> 或 git restore --staged -- <file>）。 */
  async unstageFile(path, file) {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (name === "" || name.startsWith("/") || name === ".." || name.includes("/../")) {
      return { ok: false, output: "", error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const run = await this.runner.run(["reset", "HEAD", "--", name], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "unstage-failed", message: run.stderr.trim() || "git reset failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 放弃工作区未暂存修改（git checkout -- <file> 或 git clean for untracked）。 */
  async discardFile(path, file, untracked) {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (name === "" || name.startsWith("/") || name === ".." || name.includes("/../")) {
      return { ok: false, output: "", error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const argv = untracked ? ["clean", "-fd", "--", name] : ["checkout", "--", name];
    const run = await this.runner.run(argv, canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "discard-failed", message: run.stderr.trim() || "discard failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /**
   * 单个文件的变更 diff。
   *
   * @param scope - `worktree`：HEAD ↔ 工作区（默认，历史行为）；`staged`：HEAD ↔
   *   暂存区（`--cached`）；`unstaged`：暂存区 ↔ 工作区（`git diff`）。
   */
  async diffFile(path, file, scope = "worktree") {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (name === "" || name.startsWith("/") || name === ".." || name.includes("/../")) {
      return { ok: false, output: "", error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const args = scope === "staged" ? ["diff", "--cached", "--", name] : scope === "unstaged" ? ["diff", "--", name] : ["diff", "HEAD", "--", name];
    const run = await this.runner.run(args, canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: "", error: { code: "diff-failed", message: run.stderr.trim() || "git diff failed" } };
    }
    return { ok: true, output: run.stdout };
  }
  /**
   * 单个文件在指定作用域下的增删行数（`git diff --numstat`）。
   *
   * 中间区用 LCS 对齐渲染行，但头部统计统一采用 git 的 numstat：git 的 xdiff 在
   * 重排较多的 hunk 上会比最优 LCS 多计几行「移动」，而右侧面板显示的也是 numstat。
   * 两边同源，才不会出现「头部 +679 / 面板 +691」这种错位。
   */
  async diffStatOf(path, file, scope = "worktree") {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (name === "" || name.startsWith("/") || name === ".." || name.includes("/../")) {
      return { ok: false, error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const args = scope === "staged" ? ["diff", "--cached", "--numstat", "--", name] : scope === "unstaged" ? ["diff", "--numstat", "--", name] : ["diff", "HEAD", "--numstat", "--", name];
    const run = await this.runner.run(args, canonical);
    if (run.exitCode !== 0) {
      return { ok: false, error: { code: "diff-failed", message: run.stderr.trim() || "git diff --numstat failed" } };
    }
    const line = run.stdout.split("\n").find((entry) => entry.trim() !== "") ?? "";
    const [rawAdded, rawRemoved] = line.split("	");
    const toNumber = (raw) => raw !== void 0 && /^\d+$/u.test(raw) ? Number(raw) : null;
    return { ok: true, added: toNumber(rawAdded), removed: toNumber(rawRemoved) };
  }
  /**
   * 暂存区（staged）的变更内容，外加仓库最近的提交主题。
   *
   * 自动生成提交信息只需这两样：`git diff --cached` 说明「改了什么」，
   * 最近的主题说明「这个仓库怎么写提交信息」（语言 / 前缀 / 语气）。
   * 暂存区为空时 diff 为空串，由调用方据此给出提示且不触发生成。
   */
  async stagedContext(path) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["diff", "--cached"], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, error: { code: "diff-failed", message: run.stderr.trim() || "git diff --cached failed" } };
    }
    const log = await this.runner.run(["log", "-5", "--format=%s"], canonical);
    const subjects = log.exitCode === 0 ? log.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "") : [];
    return { ok: true, diff: run.stdout, subjects };
  }
  /** 获取文件 HEAD 版本的内容（git show HEAD:<仓库相对路径>）。 */
  async showHead(path, file) {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (!safeRelative(name)) {
      return { ok: false, output: "", error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const { toplevel } = await this.rootsOf(canonical);
    const absolute = resolvePath(canonical, name);
    if (!inside(canonical, absolute)) {
      return { ok: false, output: "", error: { code: "outside-workspace", message: "\u6587\u4EF6\u4F4D\u4E8E\u5DE5\u4F5C\u533A\u5916" } };
    }
    const tracked = relativePath(toplevel, absolute).split(sep).join("/");
    const run = await this.runner.run(["show", `HEAD:${tracked}`], toplevel);
    if (run.exitCode !== 0) {
      return { ok: false, output: "", error: { code: "show-failed", message: run.stderr.trim() || "git show HEAD failed" } };
    }
    return { ok: true, output: run.stdout };
  }
  /**
   * 获取文件在暂存区（index）中的内容（`git show :<仓库相对路径>`）。
   *
   * HEAD 是最后一次提交的快照，index 是「已暂存但还没提交」的快照；面板的
   * 「已暂存的更改」分组要看 HEAD ↔ index，就必须能单独取到 index 内容。
   *
   * index 中没有这个文件（未跟踪、或已暂存删除）**不是错误**：返回 `not-in-index`，
   * 由调用方按空内容处理，才能正确显示「全新增 / 全删除」，而不是弹一条红字。
   */
  async showIndex(path, file) {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (!safeRelative(name)) {
      return { ok: false, output: "", error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const { toplevel } = await this.rootsOf(canonical);
    const absolute = resolvePath(canonical, name);
    if (!inside(canonical, absolute)) {
      return { ok: false, output: "", error: { code: "outside-workspace", message: "\u6587\u4EF6\u4F4D\u4E8E\u5DE5\u4F5C\u533A\u5916" } };
    }
    const tracked = relativePath(toplevel, absolute).split(sep).join("/");
    const run = await this.runner.run(["show", `:${tracked}`], toplevel);
    if (run.exitCode !== 0) {
      const stderr = run.stderr.trim();
      if (/does not exist|not in the index|exists on disk, but not in/iu.test(stderr)) {
        return { ok: false, output: "", error: { code: "not-in-index", message: stderr || "not in index" } };
      }
      return { ok: false, output: "", error: { code: "show-failed", message: stderr || "git show :file failed" } };
    }
    return { ok: true, output: run.stdout };
  }
  /** 读取工作区文件的当前内容（UTF-8）；二进制与超限文件只回报元数据。 */
  async readFile(path, file) {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (!safeRelative(name)) {
      return { ok: false, text: "", bytes: 0, binary: false, truncated: false, error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const absolute = resolvePath(canonical, name);
    if (!inside(canonical, absolute)) {
      return { ok: false, text: "", bytes: 0, binary: false, truncated: false, error: { code: "outside-workspace", message: "\u6587\u4EF6\u4F4D\u4E8E\u5DE5\u4F5C\u533A\u5916" } };
    }
    try {
      const info = await stat(absolute);
      if (info.isDirectory()) {
        return { ok: false, text: "", bytes: 0, binary: false, truncated: false, error: { code: "not-a-file", message: "\u8FD9\u662F\u4E00\u4E2A\u76EE\u5F55" } };
      }
      const buffer = await readBytes(absolute);
      const binary = buffer.includes(0);
      const truncated = buffer.byteLength > DIFF_TEXT_CAP_BYTES;
      const slice = truncated ? buffer.subarray(0, DIFF_TEXT_CAP_BYTES) : buffer;
      return {
        ok: true,
        text: binary ? "" : slice.toString("utf8"),
        bytes: buffer.byteLength,
        binary,
        truncated
      };
    } catch (error) {
      if (error?.code === "ENOENT") {
        return { ok: true, text: "", bytes: 0, binary: false, truncated: false, missing: true };
      }
      return {
        ok: false,
        text: "",
        bytes: 0,
        binary: false,
        truncated: false,
        error: { code: "read-failed", message: error instanceof Error ? error.message : "\u8BFB\u53D6\u5931\u8D25" }
      };
    }
  }
  /** 保存文件内容（冲突解决或编辑回写）。 */
  async saveFile(path, file, content) {
    const canonical = await this.requireWorkspace(path);
    const name = file.trim();
    if (!safeRelative(name)) {
      return { ok: false, output: "", error: { code: "invalid-file", message: "\u975E\u6CD5\u6587\u4EF6\u8DEF\u5F84" } };
    }
    const absolute = resolvePath(canonical, name);
    if (!inside(canonical, absolute)) {
      return { ok: false, output: "", error: { code: "outside-workspace", message: "\u6587\u4EF6\u4F4D\u4E8E\u5DE5\u4F5C\u533A\u5916" } };
    }
    try {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(absolute, content, "utf8");
      return { ok: true, output: "saved" };
    } catch (error) {
      return { ok: false, output: "", error: { code: "write-failed", message: error instanceof Error ? error.message : "\u5199\u5165\u5931\u8D25" } };
    }
  }
  /**
   * 变更文件清单：以工作区根为基准的相对路径（含未跟踪），供客户端做同步的
   * 「这个文件有没有 git 改动」门禁；同时回报仓库根，便于客户端展示。
   */
  async fileStatus(path) {
    const canonical = await this.requireWorkspace(path);
    const held = this.fileStatusCache.get(canonical);
    if (held !== void 0 && Date.now() - held.at < 2e3) return { ok: true, value: held.value };
    const { toplevel } = await this.rootsOf(canonical);
    const run = await this.runner.run(["status", "--porcelain", "-z", "--untracked-files=normal"], toplevel);
    if (run.exitCode !== 0) {
      return { ok: false, error: { code: "status-failed", message: run.stderr.trim() || "git status failed" } };
    }
    const entries = [];
    const chunks = run.stdout.split("\0");
    for (let index = 0; index < chunks.length; index += 1) {
      const entry = chunks[index];
      if (entry === void 0 || entry.length < 4) continue;
      const code = entry.slice(0, 2);
      const target = entry.slice(3);
      if (code.startsWith("R") || code.startsWith("C")) index += 1;
      const absolute = resolvePath(toplevel, target);
      const local = relativePath(canonical, absolute).split(sep).join("/");
      if (local === "" || local.startsWith("../") || local === "..") continue;
      entries.push({ path: local, code });
    }
    entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    const value = { workspace: canonical, toplevel, entries };
    this.fileStatusCache.set(canonical, { at: Date.now(), value });
    return { ok: true, value };
  }
  /**
   * 仓库根与 git 目录：非 git 目录回退到工作区根与 `.git`。
   * 结果按 canonical 缓存，避免每轮轮询重复 fork rev-parse。
   */
  rootsOf(canonical) {
    const cached = this.roots.get(canonical);
    if (cached !== void 0) return cached;
    const task = (async () => {
      const [top, dir] = await Promise.all([
        this.runner.run(["rev-parse", "--show-toplevel"], canonical),
        this.runner.run(["rev-parse", "--git-dir"], canonical)
      ]);
      const root = top.exitCode === 0 ? top.stdout.trim() : "";
      const rawDir = dir.exitCode === 0 ? dir.stdout.trim() : ".git";
      return {
        toplevel: root === "" ? canonical : root,
        gitDir: rawDir.startsWith("/") || /^[a-zA-Z]:/.test(rawDir) ? rawDir : join(canonical, rawDir)
      };
    })();
    this.roots.set(canonical, task);
    return task;
  }
  /** 摘取一个提交到当前分支（git cherry-pick）。 */
  /**
   * 用操作系统的默认程序打开工作区里的一个文件。
   *
   * 只在浏览器里做不到这件事：调用方在 Node 侧。路径同样受工作区门禁约束——
   * 只能打开工作区根之下的**已存在**文件，杜绝用它去开任意系统路径。
   * @param path - 工作区根。
   * @param file - 工作区相对路径。
   * @returns 打开的成败。
   */
  async openPath(path, file) {
    const root = await this.requireWorkspace(path);
    if (!safeRelative(file)) {
      return { ok: false, output: "", error: { code: "bad-path", message: `\u975E\u6CD5\u8DEF\u5F84\uFF1A${file}` } };
    }
    const absolute = resolvePath(root, file);
    if (!inside(root, absolute) || !existsSync(absolute)) {
      return { ok: false, output: "", error: { code: "not-found", message: `\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${file}` } };
    }
    try {
      const [command, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", absolute]] : [process.platform === "darwin" ? "open" : "xdg-open", [absolute]];
      const child = spawn(command, args, { cwd: root, detached: true, stdio: "ignore" });
      child.unref();
      return { ok: true, output: `\u5DF2\u7528\u7CFB\u7EDF\u9ED8\u8BA4\u7A0B\u5E8F\u6253\u5F00\uFF1A${file}` };
    } catch (error) {
      return { ok: false, output: "", error: { code: "open-failed", message: error.message || "\u6253\u5F00\u5931\u8D25" } };
    }
  }
  async cherryPick(path, sha) {
    const canonical = await this.requireWorkspace(path);
    const clean = sha.trim();
    if (clean === "") return { ok: false, output: "", error: { code: "empty-sha", message: "sha \u4E0D\u80FD\u4E3A\u7A7A" } };
    const run = await this.runner.run(["cherry-pick", clean], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "cherry-pick-failed", message: run.stderr.trim() || "git cherry-pick failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 撤销一个提交（git revert --no-edit）。 */
  async revertCommit(path, sha) {
    const canonical = await this.requireWorkspace(path);
    const clean = sha.trim();
    if (clean === "") return { ok: false, output: "", error: { code: "empty-sha", message: "sha \u4E0D\u80FD\u4E3A\u7A7A" } };
    const run = await this.runner.run(["revert", "--no-edit", clean], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "revert-failed", message: run.stderr.trim() || "git revert failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 一键同步（git pull --rebase + 有超前则 git push）。 */
  async sync(path) {
    const canonical = await this.requireWorkspace(path);
    const pullRun = await this.runner.run(["pull", "--rebase"], canonical);
    if (pullRun.exitCode !== 0) {
      return { ok: false, output: pullRun.stdout, error: { code: "sync-pull-failed", message: pullRun.stderr.trim() || "git pull --rebase failed" } };
    }
    const pushRun = await this.runner.run(["push"], canonical);
    if (pushRun.exitCode !== 0) {
      return { ok: false, output: pushRun.stdout, error: { code: "sync-push-failed", message: pushRun.stderr.trim() || "git push failed" } };
    }
    const out = [pullRun.stdout.trim(), pushRun.stdout.trim()].filter(Boolean).join("\n");
    return { ok: true, output: out || "Sync successful" };
  }
  /**
   * 提交已暂存的变更（git commit -m）。
   * 严格遵循暂存区隔离原则：只提交已暂存（staged）文件，不自动 add -A，
   * 未暂存（unstaged）文件一律保留在工作区。
   * 暂存区为空时返回 empty-stage 错误。
   */
  async commit(path, message) {
    const canonical = await this.requireWorkspace(path);
    const clean = message.trim();
    if (clean === "") {
      return { ok: false, output: "", error: { code: "empty-message", message: "commit message \u4E0D\u80FD\u4E3A\u7A7A" } };
    }
    const commitRun = await this.runner.run(["commit", "-m", clean], canonical);
    if (commitRun.exitCode !== 0) {
      const msg = commitRun.stderr.trim() || commitRun.stdout.trim() || "git commit failed";
      const isNothingStaged = msg.includes("nothing to commit") || msg.includes("no changes added to commit");
      return {
        ok: false,
        output: commitRun.stdout,
        error: {
          code: isNothingStaged ? "empty-stage" : "commit-failed",
          message: isNothingStaged ? "\u6682\u5B58\u533A\u4E3A\u7A7A\uFF0C\u6CA1\u6709\u8981\u63D0\u4EA4\u7684\u6539\u52A8" : msg
        }
      };
    }
    return { ok: true, output: commitRun.stdout.trim() };
  }
  /** 推送当前分支到上游（git push）。 */
  async push(path) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["push"], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "push-failed", message: run.stderr.trim() || "git push failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 暂存列表（git stash list）。 */
  async stashList(path) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["stash", "list"], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: "", error: { code: "stash-list-failed", message: run.stderr.trim() || "git stash list failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /**
   * 抽屉（stash 栈）内容概览：条目数与其中涉及的文件总数。
   *
   * 两个必须注意的点，都是实测确认的：
   *
   * 1. `git stash list` 只给条目，不给文件。要知道「抽屉里有没有东西、多少个
   *    文件」必须对每条 `stash show --name-only`。
   * 2. `stash show --name-only` **默认不列出未跟踪文件**（因为 -u 产生的储藏把
   *    未跟踪部分放在第三个 parent 上），必须显式加 `-u`/`--include-untracked`，
   *    否则「储藏了 5 个文件」会被算成 2 个——数字直接骗人。
   */
  async stashSummary(path) {
    const canonical = await this.requireWorkspace(path);
    const list = await this.runner.run(["stash", "list", "--format=%gd"], canonical);
    if (list.exitCode !== 0) {
      return { ok: false, error: { code: "stash-list-failed", message: list.stderr.trim() || "git stash list failed" } };
    }
    const refs = list.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    let files = 0;
    for (const ref of refs) {
      const show = await this.runner.run(["stash", "show", "--include-untracked", "--name-only", ref], canonical);
      if (show.exitCode !== 0) continue;
      files += show.stdout.split("\n").filter((line) => line.trim() !== "").length;
    }
    return { ok: true, entries: refs.length, files };
  }
  /**
   * 把当前变更收进抽屉（git stash push -u -m）。
   *
   * `-u`（--include-untracked）是必需的：裸 `git stash push` 会收走已暂存的改动
   * 与已跟踪文件的未暂存改动，**但绝不碰未跟踪文件**——于是新建的文件会留在工作区，
   * 用户看到「储藏」之后变更列表里还挂着一堆文件，以为没生效。实测：带 -u 之后
   * 已暂存 / 未暂存已跟踪 / 未跟踪三类一并收走，工作区回到干净状态。
   */
  async stashPush(path, message) {
    const canonical = await this.requireWorkspace(path);
    const argv = ["stash", "push", "-u"];
    if (message !== void 0 && message.trim() !== "") argv.push("-m", message.trim());
    const run = await this.runner.run(argv, canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "stash-failed", message: run.stderr.trim() || "git stash push failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 恢复最新暂存（git stash pop）。 */
  async stashPop(path) {
    const canonical = await this.requireWorkspace(path);
    const run = await this.runner.run(["stash", "pop"], canonical);
    if (run.exitCode !== 0) {
      return { ok: false, output: run.stdout, error: { code: "stash-pop-failed", message: run.stderr.trim() || "git stash pop failed" } };
    }
    return { ok: true, output: run.stdout.trim() };
  }
  /** 用于图视图的提交 DAG（全部引用，按日期排序，有上限）。 */
  async graph(path) {
    const canonical = await this.requireWorkspace(path);
    const [repo, current, logRun, tipRun] = await Promise.all([
      this.repoName(canonical),
      this.currentBranch(canonical),
      this.runner.run(
        [
          "log",
          "--all",
          "--date-order",
          "--max-count=300",
          `--pretty=format:%H${FIELD}%P${FIELD}%an${FIELD}%ai${FIELD}%s${REC}`
        ],
        canonical
      ),
      this.runner.run(
        ["for-each-ref", `--format=%(refname:short)${FIELD}%(objectname)${REC}`, "refs/heads", "refs/remotes"],
        canonical
      )
    ]);
    const commits = [];
    const seen = /* @__PURE__ */ new Set();
    if (logRun.exitCode !== 0) {
      throw Object.assign(
        new Error(logRun.stderr.trim() || "not a git repository"),
        { gitError: { code: "not-a-repo", message: logRun.stderr.trim() || "not a git repository" } }
      );
    }
    for (const record of splitRecords(logRun.stdout)) {
      const [sha, parents, author, date, subject] = record.split(FIELD);
      if (!sha || seen.has(sha)) continue;
      seen.add(sha);
      commits.push({
        sha,
        parents: parents ? parents.split(" ") : [],
        author: sanitize(author ?? ""),
        date: sanitize(date ?? ""),
        subject: sanitize(subject ?? "").slice(0, 100)
      });
    }
    const tips = {};
    for (const record of splitRecords(tipRun.stdout)) {
      const [name, sha] = record.split(FIELD);
      if (name && sha) tips[name] = sha;
    }
    return { repo, current, commits, tips };
  }
  /** 获取提交详情与变动文件统计。 */
  async commitDetail(path, sha) {
    const canonical = await this.requireWorkspace(path);
    const commitSha = sha.trim();
    if (!/^[0-9a-fA-F]{4,40}$/.test(commitSha)) {
      throw Object.assign(new Error("invalid commit sha"), { gitError: { code: "invalid-sha", message: "\u975E\u6CD5\u63D0\u4EA4\u54C8\u5E0C" } });
    }
    const logRun = await this.runner.run(
      ["log", "-1", "--format=%H%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1f%P", commitSha],
      canonical
    );
    if (logRun.exitCode !== 0 || !logRun.stdout.trim()) {
      throw Object.assign(new Error("commit not found"), { gitError: { code: "not-found", message: "\u672A\u627E\u5230\u6307\u5B9A\u63D0\u4EA4" } });
    }
    const [fullSha, subject, body, authorName, authorEmail, date, parentsRaw] = logRun.stdout.trim().split("");
    const parents = (parentsRaw ?? "").split(" ").filter(Boolean);
    const parentRef = parents.length > 0 ? parents[0] : EMPTY_TREE_SHA;
    this.cacheSet(this.commitParentCache, `${canonical}\0${fullSha}`, parentRef);
    const [nameRun, numRun] = await Promise.all([
      this.runner.run(
        ["-c", "core.quotepath=false", "diff", "--name-status", "-M", parentRef, fullSha],
        canonical
      ),
      this.runner.run(
        ["-c", "core.quotepath=false", "diff", "--numstat", "-M", parentRef, fullSha],
        canonical
      )
    ]);
    const numstatMap = parseNumstat(numRun.stdout);
    const files = [];
    let totalAdded = 0;
    let totalDeleted = 0;
    for (const line of nameRun.stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split("	");
      if (parts.length < 2) continue;
      const statusRaw = parts[0] ?? "M";
      const status = statusRaw.slice(0, 1);
      let oldPath;
      let filePath;
      if (parts.length >= 3) {
        oldPath = parts[1];
        filePath = parts[2];
      } else {
        filePath = parts[1];
      }
      const num = numstatMap[filePath];
      const added = num?.insertions ?? 0;
      const deleted = num?.deletions ?? 0;
      totalAdded += added;
      totalDeleted += deleted;
      files.push({
        path: filePath,
        status,
        oldPath,
        added,
        deleted
      });
    }
    return {
      sha: fullSha,
      subject: subject ?? "",
      body: body ?? "",
      authorName: authorName ?? "",
      authorEmail: authorEmail ?? "",
      date: date ?? "",
      parents,
      files,
      totals: {
        added: totalAdded,
        deleted: totalDeleted,
        fileCount: files.length
      }
    };
  }
  /** 获取提交中单个文件的新旧完整内容（前端本地算 LCS，服务端不预生成 diff）。 */
  async commitFileDiff(path, sha, file, oldPath) {
    const canonical = await this.requireWorkspace(path);
    const commitSha = sha.trim();
    const filePath = file.trim();
    if (!/^[0-9a-fA-F]{4,40}$/.test(commitSha) || !filePath) {
      throw Object.assign(new Error("invalid params"), { gitError: { code: "invalid-params", message: "\u53C2\u6570\u975E\u6CD5" } });
    }
    const cacheKey = `${canonical}\0${commitSha}\0${filePath}\0${oldPath ?? ""}`;
    const cached = this.commitFileDiffCache.get(cacheKey);
    if (cached !== void 0) return cached;
    let parentRef = this.commitParentCache.get(`${canonical}\0${commitSha}`);
    if (parentRef === void 0) {
      const parentRun = await this.runner.run(["rev-list", "--parents", "-n", "1", commitSha], canonical);
      const parts = parentRun.stdout.trim().split(" ");
      parentRef = parts.length > 1 && parts[1] !== "" ? parts[1] : EMPTY_TREE_SHA;
      this.cacheSet(this.commitParentCache, `${canonical}\0${commitSha}`, parentRef);
    }
    const oldTarget = oldPath?.trim() || filePath;
    const [oldContentRun, newContentRun] = await Promise.all([
      this.runner.run(["show", `${parentRef}:${oldTarget}`], canonical),
      this.runner.run(["show", `${commitSha}:${filePath}`], canonical)
    ]);
    const oldText = oldContentRun.exitCode === 0 ? oldContentRun.stdout : "";
    const newText = newContentRun.exitCode === 0 ? newContentRun.stdout : "";
    const binary = oldText.includes("\0") || newText.includes("\0");
    const result = {
      path: filePath,
      oldPath: oldPath?.trim(),
      oldContent: binary ? "" : oldText,
      newContent: binary ? "" : newText,
      binary
    };
    this.cacheSet(this.commitFileDiffCache, cacheKey, result);
    return result;
  }
};

// src/host/commit-message.ts
var DIFF_CAP_CHARS = 24e3;
var MESSAGE_CAP_CHARS = 2e3;
var TIMEOUT_MS = 6e4;
var DEFAULT_PROVIDER = "deepseek-official";
var DEFAULT_MODEL = "deepseek-flash";
var DEFAULT_REASONING_EFFORT = "off";
function toCandidate(value) {
  if (value === void 0 || value === null) return void 0;
  if (typeof value.provider === "string" && value.provider && typeof value.model === "string" && value.model) {
    return {
      provider: value.provider,
      model: value.model,
      reasoningEffort: typeof value.reasoningEffort === "string" && value.reasoningEffort !== "" ? value.reasoningEffort : void 0
    };
  }
  return void 0;
}
function readMergedTitleModels(settings) {
  const candidates = [];
  try {
    const list = settings?.describe?.();
    if (!Array.isArray(list)) return candidates;
    const rows = list;
    const isTitleEntry = (row) => {
      const ns = typeof row.ns === "string" ? row.ns : "";
      if (ns === "dsh-session-folders-custom") return true;
      if (/session-folders|session-title/i.test(ns)) return true;
      const value2 = row.value;
      return value2 !== void 0 && value2 !== null && typeof value2 === "object" && Array.isArray(value2.models) && ("maxTitleLength" in value2 || "maxInputChars" in value2);
    };
    const entry = rows.find(isTitleEntry);
    if (entry === void 0) return candidates;
    const value = entry.value;
    if (value === void 0 || value === null || typeof value !== "object") return candidates;
    if (value.enabled === false) return candidates;
    if (Array.isArray(value.models) && value.models.length > 0) {
      for (const m of value.models) {
        const candidate = toCandidate(m);
        if (candidate !== void 0) candidates.push(candidate);
      }
    }
    if (candidates.length === 0) {
      const single = toCandidate(value);
      if (single !== void 0) candidates.push(single);
    }
  } catch {
    return [];
  }
  return candidates;
}
function readDefaultModel(ctx) {
  try {
    const service = ctx.get("agentDefaultModel");
    const selection = service?.currentSelection?.();
    return toCandidate(selection);
  } catch {
    return void 0;
  }
}
function resolveCommitModelChain(ctx) {
  let settings;
  try {
    settings = ctx.get("settings");
  } catch {
    settings = void 0;
  }
  const titleModels = readMergedTitleModels(settings);
  if (titleModels.length > 0) return titleModels;
  const fallback = readDefaultModel(ctx);
  if (fallback !== void 0) return [fallback];
  return [{
    provider: DEFAULT_PROVIDER,
    model: DEFAULT_MODEL,
    reasoningEffort: DEFAULT_REASONING_EFFORT
  }];
}
var SYSTEM = [
  "You write one git commit message for a staged change set.",
  "Match the repository: use the same language, the same prefix convention (e.g. feat/fix/docs/refactor) and the same tone as the recent commit subjects you are given.",
  "Describe what the change actually does, not that files were edited. Never invent work that the diff does not show.",
  "Return ONLY the commit message as plain text: no quotes, no Markdown code fences, no explanation, no trailing commentary.",
  "Use a single line unless the change genuinely needs a body; if it does, separate the subject from the body with one blank line."
].join("\n");
function cleanMessage(raw) {
  let text = raw.trim();
  const fence = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fence !== null) text = fence[1].trim();
  text = text.replace(/^["'“”‘’`]+/u, "").replace(/["'“”‘’`]+$/u, "");
  return text.slice(0, MESSAGE_CAP_CHARS).trim();
}
var REASON_CAP_CHARS = 160;
function isEffortRejection(message) {
  return /reasoning effort|reasoning_effort|thinking level/i.test(message) && /not support|unsupported|invalid/i.test(message);
}
function summarizeFailure(raw) {
  const text = String(raw ?? "").trim();
  if (text === "") return "unknown error";
  const walk = (input, depth) => {
    if (depth > 6) return input;
    let current = input.trim();
    const prefix = current.match(/^(?:https?:\/\/\S+\s*)?(?:[A-Za-z ]*?\b\d{3}\b[:：]\s*)/);
    if (prefix !== null && prefix[0].length < current.length) {
      current = current.slice(prefix[0].length).trim();
    }
    if (current.startsWith("{") || current.startsWith("[")) {
      try {
        const parsed = JSON.parse(current);
        const display = parsed["displayMsg"];
        const ext = parsed["extError"];
        const nested = parsed["error"];
        const candidate = display?.["en"] ?? display?.["zh"] ?? parsed["msg"] ?? parsed["message"] ?? nested?.["message"] ?? ext?.["message"];
        if (typeof candidate === "string" && candidate.trim() !== "") {
          return walk(candidate, depth + 1);
        }
        return current;
      } catch {
      }
    }
    const brace = current.indexOf("{");
    if (brace > 0) {
      const head = current.slice(0, brace).trim();
      const inner = walk(current.slice(brace), depth + 1);
      return head === "" ? inner : inner;
    }
    return current;
  };
  const summary = walk(text, 0).replace(/\s+/g, " ").trim();
  if (summary === "") return "unknown error";
  return summary.length > REASON_CAP_CHARS ? `${summary.slice(0, REASON_CAP_CHARS)}\u2026` : summary;
}
async function generateCommitMessage(ctx, service, root, onEvent) {
  const emit = async (event) => {
    if (onEvent === void 0) return;
    try {
      await onEvent(event);
    } catch {
    }
  };
  const llm = ctx.get("llm");
  if (llm === void 0 || typeof llm.stream !== "function") {
    const error2 = { code: "no-model", message: "LLM service is unavailable" };
    await emit({ type: "result", ok: false, error: error2 });
    return { ok: false, error: error2 };
  }
  const chain = resolveCommitModelChain(ctx);
  if (chain.length === 0) {
    const error2 = { code: "no-model", message: "no model selection" };
    await emit({ type: "result", ok: false, error: error2 });
    return { ok: false, error: error2 };
  }
  const staged = await service.stagedContext(root);
  if (!staged.ok) {
    await emit({ type: "result", ok: false, error: staged.error });
    return { ok: false, error: staged.error };
  }
  if (staged.diff.trim() === "") {
    const error2 = { code: "empty-stage", message: "nothing is staged" };
    await emit({ type: "result", ok: false, error: error2 });
    return { ok: false, error: error2 };
  }
  const diff = staged.diff.length > DIFF_CAP_CHARS ? `${staged.diff.slice(0, DIFF_CAP_CHARS)}
... (diff truncated)` : staged.diff;
  const input = [
    staged.subjects.length > 0 ? `Recent commit subjects in this repository (imitate their language, prefix and tone):
${staged.subjects.map((subject) => `- ${subject}`).join("\n")}` : "This repository has no earlier commits to imitate.",
    "",
    "Staged changes (git diff --cached):",
    diff
  ].join("\n");
  const attempts = [];
  const callOnce = async (candidate, effort) => {
    let text = "";
    let failure = null;
    try {
      const stream = llm.stream({
        provider: candidate.provider,
        model: candidate.model,
        ...effort !== void 0 ? { reasoningEffort: effort } : {},
        system: SYSTEM,
        messages: [{
          id: "dsh-git-panel-commit-message",
          role: "user",
          content: [{ type: "text", text: input }],
          source: { kind: "user" }
        }],
        temperature: 0.2,
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      for await (const chunk of stream) {
        const part = chunk;
        if (part.type === "text-delta" && typeof part.text === "string") {
          text += part.text;
          continue;
        }
        if (part.type === "finish" && part.reason?.kind !== void 0 && part.reason.kind !== "stop") {
          failure = typeof part.reason.failure?.message === "string" ? part.reason.failure.message : String(part.reason.kind);
        }
      }
    } catch (error2) {
      failure = error2 instanceof Error ? error2.message : String(error2);
    }
    return { text, failure };
  };
  for (let i = 0; i < chain.length; i++) {
    const candidate = chain[i];
    const next = i + 1 < chain.length ? chain[i + 1] : void 0;
    await emit({
      type: "attempt",
      index: i + 1,
      total: chain.length,
      provider: candidate.provider,
      model: candidate.model,
      ...candidate.reasoningEffort !== void 0 ? { reasoningEffort: candidate.reasoningEffort } : {}
    });
    let { text, failure } = await callOnce(candidate, candidate.reasoningEffort);
    if (failure !== null && candidate.reasoningEffort !== void 0 && isEffortRejection(failure)) {
      await emit({
        type: "effort-retry",
        index: i + 1,
        provider: candidate.provider,
        model: candidate.model,
        droppedEffort: candidate.reasoningEffort
      });
      const retry = await callOnce(candidate, void 0);
      if (retry.failure === null) {
        text = retry.text;
        failure = null;
      } else {
        const raw = retry.failure;
        const reason2 = summarizeFailure(raw);
        attempts.push(`${candidate.provider}/${candidate.model}: ${reason2}`);
        await emit({
          type: "fallback",
          index: i + 1,
          total: chain.length,
          provider: candidate.provider,
          model: candidate.model,
          reason: reason2,
          detail: raw,
          ...next !== void 0 ? { nextProvider: next.provider, nextModel: next.model } : {}
        });
        continue;
      }
    }
    if (failure !== null) {
      const raw = failure;
      const reason2 = summarizeFailure(raw);
      attempts.push(`${candidate.provider}/${candidate.model}: ${reason2}`);
      await emit({
        type: "fallback",
        index: i + 1,
        total: chain.length,
        provider: candidate.provider,
        model: candidate.model,
        reason: reason2,
        detail: raw,
        ...next !== void 0 ? { nextProvider: next.provider, nextModel: next.model } : {}
      });
      continue;
    }
    const message = cleanMessage(text);
    if (message !== "") {
      await emit({ type: "result", ok: true, message });
      return { ok: true, message };
    }
    const reason = "the model returned an empty message";
    attempts.push(`${candidate.provider}/${candidate.model}: ${reason}`);
    await emit({
      type: "fallback",
      index: i + 1,
      total: chain.length,
      provider: candidate.provider,
      model: candidate.model,
      reason,
      ...next !== void 0 ? { nextProvider: next.provider, nextModel: next.model } : {}
    });
  }
  const error = {
    code: "generate-failed",
    message: attempts.length === 0 ? "all fallback models failed" : onEvent !== void 0 ? `\u6240\u6709\u6258\u5E95\u6A21\u578B\u5747\u5931\u8D25\uFF08\u5171 ${attempts.length} \u4E2A\uFF0C\u8BE6\u89C1\u4E0A\u65B9\u9010\u6761\u8BB0\u5F55\uFF09` : `\u6240\u6709\u6258\u5E95\u6A21\u578B\u5747\u5931\u8D25 \u2192 ${attempts.join(" | ")}`
  };
  await emit({ type: "result", ok: false, error });
  return { ok: false, error };
}

// src/host/routes.ts
var BODY_CAP_BYTES = 1 << 20;
async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const part = chunk;
    total += part.length;
    if (total > BODY_CAP_BYTES) {
      req.destroy();
      return null;
    }
    chunks.push(part);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function json(res, envelope, status = 200) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(envelope));
}
function ndjsonStream(res) {
  res.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
    // 关掉中间层缓冲，确保每帧立刻到达浏览器
    "x-accel-buffering": "no"
  });
  let closed = false;
  return {
    write(event) {
      if (closed) return;
      try {
        res.write(`${JSON.stringify(event)}
`);
      } catch {
        closed = true;
      }
    },
    end() {
      if (closed) return;
      closed = true;
      try {
        res.end();
      } catch {
      }
    },
    isClosed: () => closed || res.writableEnded === true || res.destroyed === true
  };
}
function field(payload, key) {
  if (typeof payload !== "object" || payload === null) return null;
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : null;
}
var BAD_REQUEST = { code: "internal", message: "malformed request" };
function route(service, ctx) {
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://dsh");
    const path = url.pathname;
    if (req.method !== "POST") {
      json(res, { ok: false, error: { code: "internal", message: "method not allowed" } }, 405);
      return;
    }
    const payload = await readJsonBody(req);
    const root = field(payload, "path");
    if (root === null) {
      json(res, { ok: false, error: BAD_REQUEST }, 400);
      return;
    }
    try {
      switch (path) {
        case "/git-panel/current": {
          const value = await service.current(root);
          json(res, { ok: true, value });
          return;
        }
        case "/git-panel/branches": {
          const value = await service.branches(root);
          json(res, { ok: true, value });
          return;
        }
        case "/git-panel/graph": {
          const value = await service.graph(root);
          json(res, { ok: true, value });
          return;
        }
        case "/git-panel/switch": {
          const branch = field(payload, "branch");
          if (branch === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.switchBranch(root, branch);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/pull": {
          const value = await service.pull(root);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/fetch": {
          const value = await service.fetchAll(root);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/rename": {
          const branch = field(payload, "branch");
          const newName = field(payload, "newName");
          if (branch === null || newName === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.renameBranch(root, branch, newName);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/delete": {
          const branch = field(payload, "branch");
          if (branch === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.deleteBranch(root, branch);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/delete-remote": {
          const branch = field(payload, "branch");
          if (branch === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.deleteRemoteBranch(root, branch);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/merge": {
          const branch = field(payload, "branch");
          if (branch === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.mergeBranch(root, branch);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/status": {
          const value = await service.status(root);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/commit": {
          const message = field(payload, "message");
          if (message === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.commit(root, message);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/generate-commit-message": {
          const stream = ndjsonStream(res);
          try {
            const value = await generateCommitMessage(ctx, service, root, (event) => {
              if (!stream.isClosed()) stream.write(event);
            });
            if (!stream.isClosed()) {
              stream.write(value.ok ? { type: "done", value: { message: value.message } } : { type: "done", error: value.error });
            }
          } finally {
            stream.end();
          }
          return;
        }
        case "/git-panel/push": {
          const value = await service.push(root);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/sync": {
          const value = await service.sync(root);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/stash-list": {
          const value = await service.stashList(root);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/stash-summary": {
          const value = await service.stashSummary(root);
          json(res, value.ok ? { ok: true, value: { entries: value.entries, files: value.files } } : { ok: false, error: value.error });
          return;
        }
        case "/git-panel/stash-push": {
          const message = field(payload, "message");
          const value = await service.stashPush(root, message ?? void 0);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/stash-pop": {
          const value = await service.stashPop(root);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/diff": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const rawScope = payload?.scope;
          const scope = rawScope === "staged" || rawScope === "unstaged" ? rawScope : "worktree";
          const value = await service.diffFile(root, file, scope);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/diff-stat": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const rawScope = payload?.scope;
          const scope = rawScope === "staged" || rawScope === "unstaged" ? rawScope : "worktree";
          const value = await service.diffStatOf(root, file, scope);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/show-head": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.showHead(root, file);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/show-index": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.showIndex(root, file);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/save-file": {
          const file = field(payload, "file");
          const content = typeof payload?.content === "string" ? payload.content : null;
          if (file === null || content === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.saveFile(root, file, content);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/read-file": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.readFile(root, file);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/cancel": {
          service.runner?.cancel?.();
          json(res, { ok: true, value: { cancelled: true } });
          return;
        }
        case "/git-panel/set-credential": {
          const host = field(payload, "host");
          const username = field(payload, "username");
          const password = field(payload, "password");
          if (!host || !username || !password) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          try {
            const { homedir: homedir2 } = await import("node:os");
            const { join: join2 } = await import("node:path");
            const { readFileSync: readFileSync2, writeFileSync, existsSync: existsSync2 } = await import("node:fs");
            const credPath = join2(homedir2(), ".git-credentials");
            const encodedUser = encodeURIComponent(username);
            const encodedPass = encodeURIComponent(password);
            let currentContent = existsSync2(credPath) ? readFileSync2(credPath, "utf8") : "";
            const lines = currentContent.split("\n").filter((l) => l.includes(`@${host}`) === false);
            lines.push(`https://${encodedUser}:${encodedPass}@${host}`);
            writeFileSync(credPath, lines.join("\n").trim() + "\n", { encoding: "utf8", mode: 384 });
            await service.runner.run(["config", "--global", `credential.https://${host}.provider`, "generic"], root);
            await service.runner.run(["config", "--global", `credential.https://${host}.modalPrompt`, "false"], root);
            await service.runner.run(["config", "--global", "--replace-all", `credential.https://${host}.helper`, "store"], root);
            json(res, { ok: true, value: "\u51ED\u636E\u5DF2\u5B89\u5168\u7ED1\u5B9A\u81F3\u5F53\u524D\u4ED3\u5E93\uFF01" });
          } catch (e) {
            json(res, { ok: false, error: { code: "credential-failed", message: e?.message || "\u4FDD\u5B58\u51ED\u636E\u5931\u8D25" } });
          }
          return;
        }
        case "/git-panel/file-status": {
          const value = await service.fileStatus(root);
          json(res, value.ok ? { ok: true, value: value.value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/stage": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.stageFile(root, file);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/unstage": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.unstageFile(root, file);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/discard": {
          const file = field(payload, "file");
          const untracked = payload.untracked === true;
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.discardFile(root, file, untracked);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/open-path": {
          const file = field(payload, "file");
          if (file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.openPath(root, file);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/cherry-pick": {
          const sha = field(payload, "sha");
          if (sha === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.cherryPick(root, sha);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/revert": {
          const sha = field(payload, "sha");
          if (sha === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.revertCommit(root, sha);
          json(res, value.ok ? { ok: true, value } : { ok: false, error: value.error ?? BAD_REQUEST });
          return;
        }
        case "/git-panel/commit-detail": {
          const sha = field(payload, "sha");
          if (sha === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.commitDetail(root, sha);
          json(res, { ok: true, value });
          return;
        }
        case "/git-panel/commit-file-diff": {
          const sha = field(payload, "sha");
          const file = field(payload, "file");
          const oldPath = typeof payload.oldPath === "string" ? payload.oldPath : void 0;
          if (sha === null || file === null) {
            json(res, { ok: false, error: BAD_REQUEST }, 400);
            return;
          }
          const value = await service.commitFileDiff(root, sha, file, oldPath);
          json(res, { ok: true, value });
          return;
        }
        default:
          json(res, { ok: false, error: { code: "internal", message: `unknown route ${path}` } }, 404);
      }
    } catch (error) {
      const gitError = error.gitError ?? { code: "internal", message: String(error instanceof Error ? error.message : error) };
      if (res.headersSent) {
        try {
          res.end();
        } catch {
        }
        return;
      }
      json(res, { ok: false, error: gitError });
    }
  };
}
function registerGitPanelRoutes(ctx, service) {
  return ctx.webServer.register({ kind: "prefix", path: "/git-panel", handler: route(service, ctx) });
}

// src/index.ts
var inject = ["webServer", "subprocess", "workspaceRegistry"];
function createWorkspaceGate(ctx) {
  return async (path) => {
    let canonical;
    try {
      canonical = await realpath2(path);
    } catch {
      return { ok: false, error: { code: "workspace-unknown", message: "path does not resolve on disk" } };
    }
    if (ctx.workspaceRegistry.list().some((workspace) => workspace.path === canonical)) {
      return { ok: true, canonical };
    }
    return { ok: false, error: { code: "workspace-unknown", message: "path is not a registered workspace" } };
  };
}
function apply(ctx) {
  const service = new GitService(subprocessRunner(ctx), createWorkspaceGate(ctx));
  ctx.effect(() => registerGitPanelRoutes(ctx, service), "dsh-git-panel: /git-panel routes");
}
var index_default = { apply, inject };
export {
  apply,
  index_default as default,
  inject
};
//# sourceMappingURL=index.js.map
