// whale-girl Node half：积累型账本宿主 + assets 静态服务 + 活动/事件推导 + 状态持久化。
// 契约：官方 bundle 插件的 Node half（完整 Cordis 插件，仓库根 package.json 的 dsh.bundle/dsh.client）；交互经 webServer 路由；
// 路由端点单一来源 src/routes.mjs（verify-routes-sync 门禁守护，改前缀只改那里）；
// activity 是派生字段，不写入账本（账本保持纯函数积累，见 src/pet-state.mjs）。
// 事件机制（v2，零负反馈）：任务完成 → 资历 +XP/称号/回忆 + celebrate；失败 → 只计数 +
// error(4s) → disappointed(6s) 瞬发（任务失败与请求错误同一负面窗口，总 10s）；新会话 → welcome；
// 工作态累加活跃时长。
// 安全：/interact 校验跨源（CSRF）；body 上限 1KB；assets 路径净化拒绝 `\` 段（Windows 穿越）。
// 持久化：状态存 <dshHome>/data/whale-girl/state.json（.tmp + rename 原子写，1s 防抖，
// 事件记账时落盘；disable 时末次落盘）。
import { readFileSync, writeFileSync, mkdirSync, renameSync, appendFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import {
  INITIAL_STATE, recordTaskCompleted, recordFailure, recordSession, recordSessionResume, recordActive,
} from './src/pet-state.mjs'
import { deriveActivity, mergeCelebrate } from './src/activity.mjs'
import { sanitizeAssetPath, contentTypeFor, cacheControlFor, ASSETS_PATH } from './src/assets.mjs'
import { applyAction, isCrossOrigin } from './src/interact.mjs'
import { parseTurnEvent } from './src/session-events.mjs'
import { createSessionView, applySessionView, titleFromLog } from './src/sessions.mjs'
import { normalizeState, serializeState } from './src/persistence.mjs'
import { createSignals } from './src/signals.mjs'
import { DEFAULTS, Config } from './src/config.mjs'
import { SNAPSHOT_API_VERSION, TURN_COMPLETED_MS, turnCompletionSnapshot } from './src/snapshot.mjs'
import { PRESENCE_TTL_MS, pokePresence, companionOnline } from './src/presence.mjs'

export const name = 'kanye-pet'
export const inject = ['jobs', 'agents', 'sessions', 'webServer']
// 设置页 schema：宿主 loader 读本导出（0.2.1 起设置页 = loader 条目 id + 本 Config）。
export { Config }
// 路由端点 re-export（来源 src/routes.mjs；保持既有导出面）。
import { STATE_PATH, INTERACT_PATH, CONFIG_PATH, ROUTE_PREFIX, EVENTS_PATH, PRESENCE_PATH, SESSIONS_PATH, WINDOW_PATH } from './src/routes.mjs'
export { STATE_PATH, INTERACT_PATH, CONFIG_PATH, ROUTE_PREFIX, EVENTS_PATH, PRESENCE_PATH, SESSIONS_PATH, WINDOW_PATH }
/** /interact 请求体大小上限（动作只需几字节）。 */
export const BODY_LIMIT = 1024

// 瞬发窗口时长现由配置（L1 体验层）提供：errorMs/disappointedMs/welcomeMs/celebrateMs，
// 见 src/config.mjs 的 DEFAULTS。消费处统一经 cfg() 读（volatile ref 每次 .get()），不再用模块级常量（防双源漂移）。
// 默认值：error 4s → disappointed 6s（总负面 10s，任务失败与请求错误统一）；欢迎 6s；庆祝 6s
// （与 deriveActivity 的 BURST_MS 同长：事件路径与轮询路径取 max 不叠加延长）。
/** 状态文件：<dshHome>/data/whale-girl/state.json（不放插件目录——uninstall 会删）。 */
const DSH_HOME = process.env.DSH_HOME ?? resolve(import.meta.dirname, '../../..')
const STATE_FILE = join(DSH_HOME, 'data', 'kanye-pet', 'state.json')

/** 读取并归一化已保存状态；缺失/损坏返回 null。 */
function loadState() {
  try {
    return normalizeState(JSON.parse(readFileSync(STATE_FILE, 'utf8')))
  } catch {
    return null
  }
}

/** 原子写：同目录 .tmp + rename；失败不阻塞插件（状态仅本次运行有效）。 */
function saveState(next) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true })
    const tmp = `${STATE_FILE}.tmp`
    writeFileSync(tmp, serializeState(next))
    renameSync(tmp, STATE_FILE)
  } catch {
    // 持久化失败不阻塞插件：状态仅本次运行内有效
      }
}

/**
 * 收集宿主全部任务：owned（按 agent 遍历，绕过 owner fence）+ unowned，按 id 去重。
 * `subagent` 标记该 job 是否由子代理会话发起（`ownerSession` 命中 subagentSessions），
 * 供调用方把子代理自有的完成从庆祝里排除（`deriveActivity` 只读 id/status，多带字段无副作用）。
 * @param {object} ctx 宿主上下文（用 ctx.jobs / ctx.agents）
 * @param {Set<string>} subagentSessions 子代理会话 id 集合
 */
function collectTasks(ctx, subagentSessions = new Set()) {
  const jobs = ctx.jobs
  const seen = new Set()
  const out = []
  const tag = (snapshot) => ({
    id: snapshot.id,
    status: snapshot.status,
    label: snapshot.label,
    subagent: typeof snapshot.ownerSession === 'string' && subagentSessions.has(snapshot.ownerSession),
  })
  for (const agent of ctx.agents.list()) {
    for (const snapshot of jobs.list(agent)) {
      if (seen.has(snapshot.id)) continue
      seen.add(snapshot.id)
      out.push(tag(snapshot))
    }
  }
  for (const snapshot of jobs.list()) {
    if (seen.has(snapshot.id)) continue
    seen.add(snapshot.id)
    out.push(tag(snapshot))
  }
  return out
}

function json(res, status, body, extra = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    // 桌宠窗口（Tauri WebView2）从 http://tauri.localhost 跨源请求，需 CORS *
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    ...extra,
  })
  res.end(JSON.stringify(body))
}

/** 读取请求体（超 BODY_LIMIT 返回 null，由调用方回 413）。 */
async function readBody(req, limit = BODY_LIMIT) {
  let data = ''
  for await (const chunk of req) {
    data += chunk
    if (data.length > limit) return null
  }
  return data
}

/** loader 交给 apply 的 Config 是 volatile 包装（取值要 `.get()`）；展开成普通对象。 */
function unwrapConfig(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    return unwrapConfig(value.get())
  }
  if (Array.isArray(value)) return value.map(unwrapConfig)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, unwrapConfig(child)]))
  }
  return value
}

export function apply(ctx, config) {
  let state = loadState() ?? { ...INITIAL_STATE, updatedAt: Date.now() }
  // 配置（L1 体验层）：0.2.1 起宿主不再有 settings.register，配置由 loader 按本插件的
  // Config schema 解析后作为 apply 的第二参数给出；未配置的字段走 schema 默认值。
  // ⚠️ 热更新语义：cordis 的 volatile 字段是**稳定引用**（createVolatile/updateVolatile），
  // 设置写入时只改 ref 的值、**不重跑 apply**。所以每次读取都必须重新 `.get()`；
  // 在 apply 里快照成普通对象会永远停在启动时的值（实测量：设置页改完、patch 写对、
  // /config 仍返回旧值 —— 2026-10-18 踩坑）。
  const cfg = () => ({ ...DEFAULTS, ...unwrapConfig(config) })
  // 通知开关：桌宠开 或 桌面端通知开，都要生成通知（否则关桌宠时整条通知链不跑）。
  const notificationsEnabled = () =>
    cfg().desktopPetEnabled !== false || cfg().desktopNotificationEnabled !== false
  // 点击跳转由宠物窗口原生通知负责；host PowerShell Toast 仅作无宠物窗时的回退，默认关闭以免双弹。
  const HOST_TOAST_FALLBACK = false
  // 桌面端系统通知：宿主侧直接发 Windows Toast（确定性，绕过渲染进程权限/隐藏窗口限制）。
  const TOAST_PS = `$ErrorActionPreference='SilentlyContinue'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null
$t=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$n=$t.GetElementsByTagName('text')
$n.Item(0).AppendChild($t.CreateTextNode($env:DSH_TOAST_TITLE)) | Out-Null
$n.Item(1).AppendChild($t.CreateTextNode($env:DSH_TOAST_BODY)) | Out-Null
$toast=[Windows.UI.Notifications.ToastNotification]::new($t)
if ($env:DSH_TOAST_TAG) { $toast.Tag = $env:DSH_TOAST_TAG }
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('electron.app.DeepSeek Harness').Show($toast)`
  // powershell 全路径（不依赖 PATH）；detached:true 会导致 WinRT Toast 根本不投递（实测），故不用 detached。
  const POWERSHELL = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const toastLog = (msg) => {
    try { appendFileSync(join(process.env.USERPROFILE || '.', '.dsh', 'logs', 'kanye-toast.log'), `[${new Date().toISOString()}] ${msg}\n`) } catch {}
  }
  const showWindowsToast = (title, body, tag) => {
    try {
      const child = spawn(POWERSHELL, [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', Buffer.from(TOAST_PS, 'utf16le').toString('base64'),
      ], {
        windowsHide: true, stdio: 'ignore',
        env: {
          ...process.env,
          DSH_TOAST_TITLE: String(title ?? ''),
          DSH_TOAST_BODY: String(body ?? ''),
          DSH_TOAST_TAG: String(tag ?? '').slice(-16) || 'kanye',
        },
      })
      child.on('error', (e) => toastLog('spawn error: ' + (e?.message || e)))
      child.on('exit', (code) => toastLog('exit=' + code + ' title=' + title))
    } catch (e) {
      toastLog('throw: ' + (e?.message || e))
    }
  }
  // /state 下发的版本号：配置内容哈希，客户端据此判断是否需要重应用（ref 变化无事件）。
  const revisionOf = (value) => {
    const text = JSON.stringify(value)
    let hash = 0
    for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0
    return hash
  }
  // 设置页已自带自定义卡片：抑制宿主为同一 loader 条目自动生成的通用表单，
  // 否则「插件列表」里会出现第二份编辑同一配置的面。
  ctx.inject?.(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  // 落盘防抖：事件记账时触发（任务完成/失败/会话/活跃时长）。
  let saveTimer = null
  const scheduleSave = () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => saveState(state), 1000)
  }
  // ---- SSE 即时事件（v9：事件 → 宠物反应的延迟从 pollMs 轮询降到单次 /state 往返）----
  // 事件（turn 边沿/会话启动/任务终态/请求错误）发生时广播，client 收到立即 refresh()
  // 拉最新 /state——回合完成庆祝/欢迎/思考陪伴不再等下一个轮询周期（默认 3s）。
  // 轮询保留兜底（SSE 断线/不可用时宠物照常跑，EventSource 内建自动重连）。
  // 连接管理：res 写入失败（断连）即从集合移除；close 时清理（心跳一并停）。
  const sseClients = new Set()
  const broadcastEvent = () => {
    const line = 'data: {"type":"event"}\n\n'
    for (const res of sseClients) {
      try { res.write(line) } catch { sseClients.delete(res) }
    }
  }
  // 活动推导记账（跨轮询保持；与账本分离，见 src/activity.mjs 契约）
  const known = new Map()
  let wasWorking = false
  let lastActiveCheck = Date.now()
  // 瞬发窗口（welcome > error > disappointed；celebrate 由任务派生——事件 + 轮询两源）。
  let errorUntil = 0
  let disappointedUntil = 0
  let welcomeUntil = 0
  let celebrateUntil = 0
  // 桌面伴侣在场窗口（心跳写面，见 src/presence.mjs）：在场时网页端宠物隐藏。
  let companionUntil = 0
  // ---- 桌宠气泡通知队列（单槽：只保留最新一条）----
  let petNotification = null   // { tag, title, body, sessionId, expiresAt }
  const NOTIFY_TTL_MS = 60_000
  /** 每个 session 最后通知过的 turn/end 的 seq（未通知过的 turn/end 才发通知） */
  const lastTurnEndNotif = new Map()   // sessionId → seq
  /** 已完成首次事件处理的 session（防事件重放期间误发通知） */
  const sessionInitialized = new Set()   // sessionId
  /**
   * 子代理子会话 id 集合（`header.origin === 'subagent'`，事件流首见时登记）。
   * 用途：job 侧庆祝归属——`JobSnapshot` 只带 `ownerSession` 拿不到 header，
   * 靠本集合判断该 job 是否子代理自有。与 `lastTurnEndNotif` 同为每会话一条，
   * 不回收（同一量级；子代理场次极多时再谈按会话终态清理）。
   */
  const subagentSessions = new Set()   // sessionId
  /** 事件路径的权威判据：会话 header 分类（见 src/… 宿主 SessionHeader.origin）。 */
  const isSubagentSession = (session) => session?.header?.origin === 'subagent'

  // ---- 会话状态聚合（v8：官方自渲染 client 无 ctx.sessions——Node half 聚合进 /state）----
  // client 自执行脚本 `apply({})` 拿不到宿主 sessions 服务（官方注入面只给 __DSH_BOOT__），
  // 会话感知（think 陪伴/等待批准/回合完成）改由 Node half 经 `ctx.sessions` 推导后随 /state
  // 轮询下发。信号源：
  // - 思考中（sessionThink）：任一会话处于 turn 之间（有 turn/start 未 turn/end）或已开始未结束
  // - 等待批准（sessionWait）：turn/end 的 reason.kind === 'blocked'（等待用户批准/权限）
  // - 回合完成（turnCompleted）：turn/end 边沿后的共享时间窗（每个消费者均可观察）
  const sessionsSvc = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  // 会话标题权威源（dsh-session-title）：重启后历史 session/title 事件不可见，
  // 靠该服务补全（get(session)?.title）。缺席时退回事件日志标题
  const sessionTitleSvc = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined
  let sessionThink = false
  let sessionWait = false
  let turnCompletedUntil = 0
  const activeTurns = new Map() // sessionId → turn/start 未 turn/end 计数
  // 每会话活动账本（/sessions 端点）：sessionId → { id, title, activity, since }。
  // 事件驱动更新（session/event 回调）；sessions 服务缺席时降级为仅事件视图。
  const sessionViews = new Map()
  // 标题解析：事件日志（titleFromLog）优先，sessionTitle 服务兜底（重启后补历史标题）
  const resolveSessionTitle = (s) => {
    // rc.1 Session 的日志已私有化，公开读法是 snapshotEvents()（session.events 恒 undefined）
    const fromLog = titleFromLog(typeof s?.snapshotEvents === 'function' ? s.snapshotEvents() : [])
    if (fromLog !== null) return fromLog
    try {
      const snapshot = sessionTitleSvc?.get?.(s)
      return typeof snapshot?.title === 'string' && snapshot.title !== '' ? snapshot.title : null
    } catch {
      return null
    }
  }
  // ---- 通知辅助（标题映射 + 设通知 + 广播）----
  /** turn/end reason kind → 通知标题 */
  const TITLE_MAP = {
    completed: '任务完成',
    error: '任务出错',
    aborted: '任务中止',
    interrupted: '任务中止',
    blocked: '等待你的操作',
    'max-tokens': 'Token 已超限',
  }
  /** pending interaction kind → 通知标题 */
  const PENDING_TITLE_MAP = {
    question: '需要你的选择',
    'plan-review': '请评审计划',
    approval: '等待你的审批',
  }
  /**
   * 设通知并广播。reasonOrPending 优先查 TITLE_MAP，再查 PENDING_TITLE_MAP，
   * 都不命中则用 '任务完成' 兜底。
   * 三条检测路径（turn/end 扫描 / approval·tool 快速路径 / /state 轮询兜底）唯一汇聚点：
   * 子代理会话（header.origin === 'subagent'）在此统一拦截——子任务完成不出气泡、不报警。
   * @param {string} id session id
   * @param {string} reasonOrPending turn/end reason kind 或 pending interaction kind
   * @param {object} session 会话对象（取标题用）
   * @param {string} [tagPrefix='notif'] 通知 tag 前缀
   */
  const setPetNotification = (id, reasonOrPending, session, tagPrefix = 'notif') => {
    // 子代理子会话不通知：一个对话任务内的子任务完成/审批不打扰用户（父会话 turn/end 仍照常通知）
    if (isSubagentSession(session)) return
    const title = TITLE_MAP[reasonOrPending] ?? PENDING_TITLE_MAP[reasonOrPending] ?? (
      (console.warn(`[kanye-pet] unknown notification reason "${reasonOrPending}" for ${id}, using fallback`),
      '任务完成')
    )
    const body = resolveSessionTitle(session) ?? (typeof session?.label === 'string' ? session.label : null) ?? id
    petNotification = {
      tag: `${tagPrefix}-${id}-${Date.now()}`,
      title,
      body,
      sessionId: id,
      reason: reasonOrPending,
      expiresAt: Date.now() + NOTIFY_TTL_MS,
    }
    console.log(`[kanye-pet] notify ${id}: "${title}" (reason: ${reasonOrPending})`)
    broadcastEvent()
    if (HOST_TOAST_FALLBACK && cfg().desktopPetEnabled === false && cfg().desktopNotificationEnabled !== false) {
      // 内容加时间后缀：Windows 会把“标题+正文完全相同”的重复通知合并、不再弹横幅；
      // 唯一化后每次回合结束都能弹出。
      const toastBody = `${body} · ${new Date().toTimeString().slice(0, 8)}`
      showWindowsToast(title, toastBody, petNotification.tag)
    }
  }
  const sessionUpdate = () => {
    // 从当前会话列表与 turn 边沿聚合（sessions 服务缺席时保持上次值——宠物照常跑）
  if (sessionsSvc === undefined || typeof sessionsSvc.list !== 'function') return
    try {
      const sessions = sessionsSvc.list()
      let thinking = false
      for (const s of sessions) {
        if (s === null || typeof s !== 'object') continue
        const id = typeof s.id === 'string' ? s.id : null
        if (id !== null && (activeTurns.get(id) ?? 0) > 0) thinking = true
      }
      sessionThink = thinking
    } catch {
      // 列表异常：保留上次
      }
  }
  // 每会话活动快照（/sessions 端点）：事件视图为主，sessions 列表兜底——
  // 未在事件流出现的会话（如插件加载前已存在）用列表事件日志补标题、
  // header.createdAt 补 since；列表缺席时只返回事件视图（宠物照常跑）。
  // 列表可用时清理由已结束会话（不再出现在列表）的视图——"会话结束后框消失"。
  const sessionsSnapshot = () => {
    if (sessionsSvc !== undefined && typeof sessionsSvc.list === 'function') {
      try {
        const live = new Set()
        for (const s of sessionsSvc.list()) {
          if (s === null || typeof s !== 'object') continue
          const id = typeof s.id === 'string' ? s.id : null
          if (id === null) continue
          live.add(id)
          const since = typeof s.header?.createdAt === 'number' ? s.header.createdAt : Date.now()
          const title = resolveSessionTitle(s)
          const known = sessionViews.get(id)
          if (known === undefined) {
            sessionViews.set(id, { id, title, activity: 'done', since })
          } else if (known.title === null && title !== null) {
            // 已知会话也补标题（重启后标题服务能拿到、事件流看不到的场景）
    sessionViews.set(id, { ...known, title })
          }
        }
        for (const id of sessionViews.keys()) {
          if (!live.has(id)) sessionViews.delete(id)
        }
      } catch {
        // 列表异常：保持事件视
      }
    }
    return [...sessionViews.values()]
  }

  // ---- pet 服务信号（开放性窄缝，供其他插件 ctx.pet.onSignal 订阅）----
  // 账本信号：celebrate（任务完成/升级）、levelUp（升级）、failure（失败）、session（新会话/续接）。
  // 订阅者回调 (signal, payload)；订阅者异常隔离（不影响宠物本体）。
  const signals = createSignals()
  const emitSignal = signals.emit

  // 派生活动 + 事件记账（积累）：完成 +XP/称号/回忆；失败计数；工作态累加活跃时长。
  const activity = () => {
    const now = Date.now()
    const tasks = collectTasks(ctx, subagentSessions)
    const derived = deriveActivity({ tasks, nowMs: now, known, wasWorking, errorMs: cfg().errorMs })
    wasWorking = derived.wasWorking
    // 子代理自有 job 的完成不庆祝（§5.1「子代理不触发」，与 turn/end 窗口同规则）：
    // 翻转的 job 全是子代理自有时抑制 celebrate burst；混合/无法归属时照旧庆祝（不误杀用户自己的活）。
    const subagentJobIds = new Set(tasks.filter((t) => t.subagent === true).map((t) => t.id))
    const derivedBurst = derived.burst?.name === 'celebrate' && derived.completed.length > 0
      && derived.completed.every((id) => subagentJobIds.has(id))
      ? null
      : derived.burst
    // 账本记账（+XP/失败计数/回忆）已迁入 ctx.jobs.onJobDone 事件驱动——
    // 页面关闭/轮询缺席时任务终态不漏记；此处只保留展示（working/burst）与活跃时长。
  if (derived.working) {
      state = recordActive(state, now - lastActiveCheck, now).state
      scheduleSave()
    }
    lastActiveCheck = now
    // 任务失败与请求错误同一负面窗口：error(ERROR_MS) → disappointed(尾段 DISAPPOINTED_MS)。
    // 窗口取 max：同一窗口内多次失败/错误只延长不缩短（越挫越勇不因并发被吞）。
  if (derived.burst?.name === 'error') {
      errorUntil = Math.max(errorUntil, derived.burst.until)
      disappointedUntil = Math.max(disappointedUntil, derived.burst.until + cfg().disappointedMs)
    }
    // burst 级联：welcome > error > disappointed > celebrate > working > idle。
    // welcome 不打断进行中的 error/disappointed 尾段（失败失落不该被新会话欢迎盖掉）。
    // celebrate 双源同窗：轮询翻转（derivedBurst）与事件记账（celebrateUntil，F3）
    // 由 mergeCelebrate 取 max——页面关闭期间完成的任务（轮询缺席）重开后同样庆祝；
    // error burst 优先，并发完成不盖掉失败
  let name = derived.working ? 'working' : 'idle'
    let until = 0
    const burst = mergeCelebrate(derivedBurst, celebrateUntil, now)
    if (burst !== null && burst.until > now) {
      name = burst.name
      until = burst.until
    }
    if (disappointedUntil > now) {
      name = 'disappointed'
      until = disappointedUntil
    }
    if (errorUntil > now) {
      name = 'error'
      until = errorUntil
    }
    if (welcomeUntil > now && errorUntil <= now && disappointedUntil <= now) {
      name = 'welcome'
      until = welcomeUntil
    }
    // 绝对截止时间使 /state 成为非消费式快照：Web 与外部伴侣可同时观察同一回合完成。
    return {
      name,
      until,
      sessionThink,
      sessionWait,
      ...turnCompletionSnapshot(turnCompletedUntil, now),
    }
  }

  // webServer 可选（headless 无 web 服务器）：有则注册 state/interact/config/assets/events
  // 路由，无则降级为无 UI 工具插件。client 经官方 client-modules 挂载（__ModuleLoader__
  // 通道），不再由 entry 注入页面（0811 bundle 形态）。
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  ctx.effect(() => {
    // 事件驱动记账（F1）：任务终态恰回调一次，与浏览器轮询解耦——
    // GUI 关闭期间完成/失败的任务也入账（此前靠轮询观察 running 翻转，漏记窗口大）。
    // killed（用户取消）中性：不计 XP、不记失败、不写回忆（F4 语义）。
    // 0.2.1 起 `ctx.jobs.onJobDone` 已移除，终态改由会话日志的 `job/settled`
    // 事件承载（见下方 session/event 分支），这里保留同一份记账逻辑。
    const recordJobOutcome = (snapshot) => {
      const now = Date.now()
      if (snapshot.status === 'completed') {
        const result = recordTaskCompleted(state, snapshot.label ?? '未命名任务', now)
        state = result.state
        // 子代理自有 job：账本照记（XP/称号/回忆——活确实干完了），但不开庆祝窗口、
        // 不发 celebrate 信号（§5.1「子代理不触发」，与 turn/end 窗口同一规则）。
        const fromSubagent = typeof snapshot.ownerSession === 'string' && subagentSessions.has(snapshot.ownerSession)
        // F3：账本与庆祝同源——记账即开庆祝窗口。页面关闭期间完成任务（轮询缺席、
        // deriveActivity 看不到翻转）时，重开后首次轮询仍能看到本窗口，同样庆祝；
        // 与轮询翻转的 celebrate 取 max 不叠加（CELEBRATE_MS 同 BURST_MS）。
        if (!fromSubagent) {
  celebrateUntil = Math.max(celebrateUntil, now + cfg().celebrateMs)
          emitSignal('celebrate', { label: snapshot.label ?? '未命名任务', level: state.level })
        }
        scheduleSave()
        if (result.leveledUp) emitSignal('levelUp', { level: state.level })
      } else if (snapshot.status === 'failed') {
        state = recordFailure(state, now).state
        scheduleSave()
        emitSignal('failure', { level: state.level })
      }
      broadcastEvent() // 任务终态 → 即时告知 client（庆祝/失落的窗口即刻生效）
    }

    const disposers = [
      // pet 服务（开放性窄缝）：只读快照 + 信号订阅。其他插件 inject ['whale-girl.pet']
      // 消费；服务缺席时消费方应容忍（whale-girl 自己处理 sessions 缺席即先例）。
      // 命名带 whale-girl 前缀避免与第三方插件的通用服务名（如 'pet'）撞名——
      // cordis 同 scope 同名服务直接抛 "service ... has been registered"（见
      // 2026-08-15-pet-service-namespace 决策记录）。
      // 不暴露任何写面（账本语义由 whale-girl 独占，防第三方破坏积累不变量）。
  ctx.provide('kanye-pet.pet', {
        snapshot: () => ({ pet: state, activity: activity() }),
        onSignal: (fn) => signals.subscribe(fn),
      }),
      ctx.on('agent/request-error', () => {
        // 请求错误（LLM API 抖动，重试后可能成功）只触发 error/disappointed 情绪，
        // 不记入 stats.failures / 回忆——「任务失败」计数只认任务状态翻转（deriveActivity），
        // 避免一次坏任务多次请求错误刷出「越挫越勇」称号、回忆里出现虚假的「任务失败」。
        // 窗口与任务失败统一：error(ERROR_MS) → disappointed(尾段)。
  const now = Date.now()
        errorUntil = Math.max(errorUntil, now + cfg().errorMs)
        disappointedUntil = Math.max(disappointedUntil, now + cfg().errorMs + cfg().disappointedMs)
        broadcastEvent() // 请求错误 → 惊吓窗口即刻生效
      }),
      ctx.on('agent/session-start', (payload) => {
        const now = Date.now()
        // source 区分新会话（startup）与续接/延续（resume/compact/clear）——XP 不同：
        // 新会话 +5 + 计数 + welcome；续接 +2 不计数不 welcome（避免切换即欢迎的噪音）。
  if (payload.source === 'startup') {
          state = recordSession(state, now).state
          welcomeUntil = now + cfg().welcomeMs
          emitSignal('session', { kind: 'new', level: state.level })
        } else {
          state = recordSessionResume(state, now).state
          emitSignal('session', { kind: 'resume', level: state.level })
        }
        scheduleSave()
        broadcastEvent() // 会话启动/续接 → welcome 或账本更新即刻下发
      }),
      // 会话事件（v8 会话感知）：跟踪 turn/start · turn/end 边沿驱动 think 陪伴与回合完成庆祝。
      // 无条件注册（不随 sessionsSvc 缺席而丢）：回合完成窗口只依赖事件本身；
      // sessionThink 聚合（sessionUpdate）在 sessions 服务缺席时降级保持上次值（宠物照常跑）
  ctx.on('session/event', (session, event) => {
        const id = typeof session?.id === 'string' ? session.id : null
        if (id === null) return
        // 任务终态 → 记账（宿主 0.2.1 的 job/settled 事件替代了已移除的 jobs.onJobDone）
        if (event?.type === 'job/settled') {
          const data = event.data ?? {}
          recordJobOutcome({ status: data.status, label: data.label, ownerSession: data.owner })
        }
        // 子代理子会话登记（job 侧庆祝归属用；事件流首见即登记，早于该会话发起的 job 终态）
        if (isSubagentSession(session)) subagentSessions.add(id)
        // 每会话活动账本（/sessions 端点数据源）：turn/start → thinking、
        // tool/call → tool:<name>、turn/end（blocked → waiting / 其余 → done）、
        // session/title → 标题。会话未出现在事件流时在 /sessions 兜底
        // （titleFromLog 从列表 meta/事件日志取标题，since 取 header.createdAt）。
  const known = sessionViews.get(id)
        const since = known?.since ?? (typeof session?.header?.createdAt === 'number' ? session.header.createdAt : Date.now())
        const base = known ?? { ...createSessionView(id, since), title: resolveSessionTitle(session) }
        const view = applySessionView(base, event)
        if (known === undefined || view !== known) sessionViews.set(id, view)
        // ---- 扫描 event log 中未通知过的 turn/end ----
        if (notificationsEnabled()) {
          const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
          if (!lastTurnEndNotif.has(id)) {
            let lastSeq = -1
            for (const e of events) {
              if (e?.type === 'turn/end' && (e.seq ?? 0) > lastSeq) lastSeq = e.seq
            }
            // 无条件记录（含 -1）：否则新会话首个 turn/end 会重进 seed 分支被当历史回合抑制
            lastTurnEndNotif.set(id, lastSeq)
            sessionInitialized.add(id)
          } else {
            const lastSeq = lastTurnEndNotif.get(id) ?? -1
            for (const e of events) {
              if (e?.type === 'turn/end' && e?.data?.turn != null && (e.seq ?? 0) > lastSeq) {
                const reason = e.data.reason?.kind ?? 'completed'
                setPetNotification(id, reason, session, `turn-${e.data.turn}`)
                lastTurnEndNotif.set(id, e.seq)
              }
            }
          }
        }
        // ---- 检测 pending interaction 事件（这些不产生 turn/end blocked）----
        // 仅在会话初始化完成后处理，防事件重放期间误发通知
        if (notificationsEnabled() && sessionInitialized.has(id)) {
          // 审批请求（工具扩权等）
          if (event?.type === 'approval/asked') {
            setPetNotification(id, 'approval', session, 'approval')
          }
          // ask_user_question / exit_plan_mode（已有快速路径）。
          // 只认「调用」事件：PTC 下一问产生两条同名事件——tool/ptc-dispatch-start 是
          // 提问开始（气泡该弹），tool/ptc-dispatch 是用户答完的结果回执（同名字段，
          // 误命中会重复弹一次）。精确匹配 tool/call 亦须放行：非 PTC 宿主只发这一条。
          const isToolInvocation = event?.type === 'tool/ptc-dispatch-start' || event?.type === 'tool/call'
          const toolName = isToolInvocation ? event?.data?.name : undefined
          if (toolName === 'ask_user_question') {
            setPetNotification(id, 'question', session, 'ask')
          } else if (toolName === 'exit_plan_mode') {
            setPetNotification(id, 'plan-review', session, 'review')
          }
        }
        const parsed = parseTurnEvent(event)
        if (parsed === null) return
        if (parsed.kind === 'start') {
          activeTurns.set(id, (activeTurns.get(id) ?? 0) + 1)
          sessionWait = false // 新回合开始，不再处于等待批准
          sessionUpdate()
        } else {
          const n = (activeTurns.get(id) ?? 0) - 1
          if (n <= 0) activeTurns.delete(id)
          else activeTurns.set(id, n)
          // 子代理回合结束不开庆祝窗口（§5.1「子代理不触发」）：一个对话任务里跑子代理时
          // 宠物不再反复庆祝；think 陪伴（sessionThink）与账本不受影响。
          if (!isSubagentSession(session)) {
            turnCompletedUntil = Math.max(turnCompletedUntil, Date.now() + TURN_COMPLETED_MS)
          }
          sessionWait = parsed.blocked // turn/end 的 reason 属等待用户（approval 等）
          sessionUpdate()
        }
        broadcastEvent() // turn 边沿 → think 陪伴/回合完成庆祝即刻下发（不等 pollMs 轮询）
      }),



      // webServer 服务存在时（web 模式）：注册 state/interact/config/assets/ui 路由 + 页面注入
      ...(webServer !== undefined ? [
      webServer.register({
        kind: 'exact',
        path: STATE_PATH,
        handler: async (req, res) => {
          try {
            if (req.method !== 'GET') {
              json(res, 405, { error: 'method not allowed; use GET' }, { allow: 'GET' })
              return
            }
            // 轮询端点：禁缓存，防止启发式缓存读到冻结状态。
            // 先跑 activity()（有记账副作用），再读 state——响应里的 pet 才是记账后的值。
  const currentConfig = cfg()
  // 桌宠关闭时 Tauri 的 pet.js 依旧每 2 秒轮询（为了让重新打开开关能恢复，不能挂起
  // WebView）。此时没有任何可见消费者：跳过 jobs 遍历与活跃时长写盘，只回空活动态。
  const act = currentConfig.desktopPetEnabled === false
    ? { working: false, burst: null, completed: [], failed: [], known: null, wasWorking: false }
    : activity()
            // 过期清理通知
            if (petNotification !== null && petNotification.expiresAt < Date.now()) {
              console.log(`[kanye-pet] /state: petNotification expired, clearing`)
              petNotification = null
            }
            // ---- 调试：打印当前状态 ----
            // ---- 轮询兜底：扫描所有会话中未通知的 blocked turn/end ----
            // 仅扫已初始化的会话（sessionInitialized），防事件重放前的误判
            if (petNotification === null && notificationsEnabled()
              && sessionsSvc !== undefined && typeof sessionsSvc.list === 'function') {
              try {
                for (const s of sessionsSvc.list()) {
                  if (s === null || typeof s !== 'object') continue
                  const sid = typeof s.id === 'string' ? s.id : null
                  if (sid === null || !sessionInitialized.has(sid)) continue
                  const events = typeof s.snapshotEvents === 'function' ? s.snapshotEvents() : []
                  let lastTurnEnd = null
                  for (const e of events) {
                    if (e?.type === 'turn/end' && e?.data?.turn != null) lastTurnEnd = e
                  }
                  if (lastTurnEnd !== null) {
                    const lastNotifSeq = lastTurnEndNotif.get(sid) ?? -1
                    if ((lastTurnEnd.seq ?? 0) > lastNotifSeq) {
                      const reason = lastTurnEnd.data.reason?.kind ?? 'completed'
                      setPetNotification(sid, reason, s, 'poll')
                      lastTurnEndNotif.set(sid, lastTurnEnd.seq)
                      console.log(`[kanye-pet] /state poll fallback: notified ${sid} reason=${reason}`)
                    }
                  }
                }
              } catch {
                // 扫描失败不阻塞 state 响应
              }
            }
            const notifPayload = petNotification === null ? null : {
              tag: petNotification.tag,
              title: petNotification.title,
              body: petNotification.body,
              sessionId: petNotification.sessionId,
              reason: petNotification.reason,
            }
            json(res, 200, {
              apiVersion: SNAPSHOT_API_VERSION,
              pet: state,
              activity: act,
              notification: notifPayload,
              configRevision: revisionOf(currentConfig),
              companionOnline: companionOnline(companionUntil, Date.now()),
              _debug: {
                desktopPetEnabled: currentConfig.desktopPetEnabled,
                hasNotification: petNotification !== null,
                notifTitle: petNotification?.title ?? null,
                sessionsSvc: typeof sessionsSvc?.list === 'function' ? 'available' : 'unavailable',
              },
            }, { 'cache-control': 'no-store' })
          } catch (error) {
            json(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
      webServer.register({
        kind: 'exact',
        path: CONFIG_PATH,
        handler: async (req, res) => {
          try {
            if (req.method !== 'GET') {
              json(res, 405, { error: 'method not allowed; use GET' }, { allow: 'GET' })
              return
            }
            // 只读配置端点：返回解析后的体验层配置（客户端按 configRevision 拉取）。
            // 写路径只有用户设置（settings 服务/文件）——插件不自建写面。
  json(res, 200, { config: cfg(), revision: revisionOf(cfg()) }, { 'cache-control': 'no-store' })
          } catch (error) {
            json(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
      webServer.register({
        kind: 'exact',
        path: INTERACT_PATH,
        handler: async (req, res) => {
          try {
            if (req.method !== 'POST') {
              json(res, 405, { error: 'method not allowed; use POST' }, { allow: 'POST' })
              return
            }
            // CSRF 面：跨源请求拒绝（恶意网页不能喂宠物/刷互动）
  if (isCrossOrigin(req.headers, req.headers.host)) {
              json(res, 403, { error: 'cross-origin request rejected' })
              return
            }
            const raw = await readBody(req)
            if (raw === null) {
              json(res, 413, { error: 'request body too large' })
              return
            }
            let body
            try {
              body = JSON.parse(raw || '{}')
            } catch {
              json(res, 400, { error: 'invalid JSON body' })
              return
            }
            if (typeof body !== 'object' || body === null || Array.isArray(body)) {
              json(res, 400, { error: 'body must be a JSON object' })
              return
            }
            const result = applyAction(state, body.action, cfg().replies)
            json(res, result.status, result.body, { 'cache-control': 'no-store' })
          } catch (error) {
            json(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
      // ---- 桌面伴侣在场心跳（显示层写面）：桌面端周期性续命，退出/崩溃后 TTL 过期 ----
      // 在场期间网页端宠物隐藏（/state 的 companionOnline），避免双宠物；无账本语义，
      // 与 /interact 同级安全面（跨源校验 + body 上限）。见 src/presence.mjs 契约。
  webServer.register({
        kind: 'exact',
        path: PRESENCE_PATH,
        handler: async (req, res) => {
          try {
            if (req.method !== 'POST') {
              json(res, 405, { error: 'method not allowed; use POST' }, { allow: 'POST' })
              return
            }
            if (isCrossOrigin(req.headers, req.headers.host)) {
              json(res, 403, { error: 'cross-origin request rejected' })
              return
            }
            const raw = await readBody(req)
            if (raw === null) {
              json(res, 413, { error: 'request body too large' })
              return
            }
            let body
            try {
              body = JSON.parse(raw || '{}')
            } catch {
              json(res, 400, { error: 'invalid JSON body' })
              return
            }
            if (body === null || typeof body !== 'object' || Array.isArray(body)) {
              json(res, 400, { error: 'body must be a JSON object' })
              return
            }
            // online 缺省视为上线（裸 {} 即可续命）；false 显式下线（桌面端退出时即时恢复网页端）
  const online = body.online !== false
            companionUntil = pokePresence(companionUntil, Date.now(), online)
            json(res, 200, { online: companionOnline(companionUntil, Date.now()) }, { 'cache-control': 'no-store' })
          } catch (error) {
            json(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
      // ---- 每会话活动（/sessions 端点）----
      // 外部消费者（桌面伴侣的消息框）按会话读取活动：thinking / tool:<name> /
      // waiting / done。数据源是 session/event 事件流（sessionViews 账本），
      // sessions 列表兜底补标题与开始时间；禁缓存（活动随事件实时变化）
  webServer.register({
        kind: 'exact',
        path: SESSIONS_PATH,
        handler: async (req, res) => {
          try {
            if (req.method !== 'GET') {
              json(res, 405, { error: 'method not allowed; use GET' }, { allow: 'GET' })
              return
            }
            json(res, 200, sessionsSnapshot(), { 'cache-control': 'no-store' })
          } catch (error) {
            json(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
      // ---- 桌面宠物窗口页（Electron 壳用）----
      // 壳以 dsh-app://app/kanye-pet/window 加载本页，经主进程转发到 Host，故与本插件的
      // /state /config /assets 同源：页面里的相对路径请求不需要 CORS，也不需要知道端口。
      // 因此前端页随插件版本走，改 pet.js 只需重启 Host，不必重打壳补丁。
      webServer.register({
        kind: 'exact',
        path: WINDOW_PATH,
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          try {
            const html = readFileSync(join(import.meta.dirname, 'assets', 'pet', 'pet.html'))
            res.writeHead(200, {
              'content-type': 'text/html; charset=utf-8',
              // 窗口页必须每次重取：改完前端重启 Host 就直接生效，不被强缓存滞留。
              'cache-control': 'no-store',
            })
            res.end(req.method === 'HEAD' ? undefined : html)
          } catch {
            res.writeHead(404)
            res.end()
          }
        },
      }),
      webServer.register({
        kind: 'prefix',
        path: ASSETS_PATH,
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { 'access-control-allow-origin': '*' })
            res.end()
            return
          }
          let pathname
          try {
            pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://dsh.internal').pathname)
          } catch {
            res.writeHead(400, { 'access-control-allow-origin': '*' })
            res.end()
            return
          }
          const rel = sanitizeAssetPath(pathname)
          if (rel === null) {
            res.writeHead(403, { 'access-control-allow-origin': '*' })
            res.end()
            return
          }
          try {
            const data = readFileSync(join(import.meta.dirname, 'assets', rel))
            // 缓存策略单一来源 src/assets.mjs 的 cacheControlFor：
            // manifest.json 与 sounds/ 走 no-cache（manifest 是客户端首个请求且清单会变；
            // sounds/ 是用户可替换的通知音效，下发 immutable 会让「放好文件重启即可」静默失效）。
            // 其余随包素材（characters/…）immutable 一年：改素材必须改文件名或角色 id。
            res.writeHead(200, { 'content-type': contentTypeFor(rel), 'cache-control': cacheControlFor(rel), 'access-control-allow-origin': '*' })
            res.end(data)
          } catch {
            res.writeHead(404, { 'access-control-allow-origin': '*' })
            res.end()
          }
        },
      }),
      // ---- SSE 事件流（v9）：事件即时下发通道 ----
      // client 用 EventSource 订阅；收到事件即 refresh() 拉最新 /state（延迟从 pollMs
      // 降到单次往返）。心跳 25s 注释行防代理/网关空闲断开；close 清理连接与心跳。
      // 广播失败（断连）由 broadcastEvent 的 try/catch 移除连接，不阻塞事件处理。
  webServer.register({
        kind: 'exact',
        path: EVENTS_PATH,
        handler: async (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405)
            res.end()
            return
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          })
          if (typeof res.flushHeaders === 'function') res.flushHeaders()
          res.write('retry: 3000\n\n')
          sseClients.add(res)
          let heartbeat = null
          if (typeof res.on === 'function') {
            res.on('close', () => {
              clearInterval(heartbeat)
              sseClients.delete(res)
            })
          }
          heartbeat = setInterval(() => {
            try { res.write(': ping\n\n') } catch { /* 断连由 close 清理 */ }
          }, 25000)
        },
      }),
      ] : []),
    ]
    return () => {
      clearTimeout(saveTimer)
      saveState(state) // 末次落盘：disable/卸载前保留最终状
  for (const dispose of disposers) dispose()
    }
  }, 'whale-girl: state/interact/config/assets/ui routes + events')
}
