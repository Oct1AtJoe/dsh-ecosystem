# Changelog

`dsh-git-panel` 的版本变更记录。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.1.36] - 2026-12-01

### Added
- **图谱与分支列表新增「提交人」列**：提交图谱表头改为「线图 / 提交 / 分支 / 提交人 / 日期」五列，每行在分支与日期之间显示作者名（过长以 `…` 截断，悬停给出完整作者）；分支列表每个分支行同时显示该分支顶端提交的作者。作者列宽随最长作者名自适应（48–96px、占净宽 ≤20%），窄面板下自动隐藏以保证提交列保底 60px。宿主 `branches()` 的 `for-each-ref` 增取 `%(authorname)`（一次遍历，无额外 git 调用），`BranchRow` 新增 `author` 字段；图谱数据本已带 `%an`，无需改动。

## [0.1.35] - 2026-11-30

### Fixed
- **变更区已暂存 / 未暂存作用域精准隔离**：点击右侧面板「更改」组仅对比暂存区 ↔ 工作区（`?stage=unstaged`，保留编辑保存与「暂存」按钮）；点击「已暂存的更改」组仅对比 HEAD ↔ 暂存区（`?stage=staged`，隐藏编辑保存并切为「取消暂存」）；从中间审阅 Tab 文件树进入保持工作区总览（HEAD ↔ 工作区）。新增 `diff-scope.ts`、`showIndex`（`git show :path`）及三态 `diffFile` 路由支持。
- **大文件 diff 算法阈值与头部行数统计对齐**：`diff.ts` `LCS_CELL_CAP` 由 4M 提至 32M（`<= 65535` 行改用 `Uint16Array` 省半内存），避免数千行文件退化为全量重写；新增 `/git-panel/diff-stat`（`git diff [--cached] --numstat`），使 `GitDiffView` 头部 `+N −M` 与右侧变更树同源一致。
- **Diff 页面加载后延迟闪烁与下半部分跳动根治**：
  1. 避开 `dsh-perf-boost` 误劫持：`DiffTable` 根元素由 `<div>` 改为 `<article>`，绕过其每 2.5 秒对 `[data-slot="conversation.session"]` 下 `div,ul,ol,section,main` 的长列表扫描（此前会把 `>= 24` 行的 diff 表注入 `.dpb-cv` 与错误的 `48px` 行高占位，导致加载数秒后闪烁及下半部分跳动），并在 `review.css.ts` 追加 `.dsh-review-root .dpb-cv` 强覆盖为 `content-visibility: visible` 兜底。
  2. 静默刷新与防抖：已有 diff 行时不再用「加载中」遮罩替换正文；`setHostStat`/`setFiles`/`setChanges`/`stagedStats`/`unstagedStats` 做值去重、cwd 空值沿用上次有效值、同参 `load()` 800ms 去重；`load()` 内同批同步 `setBaseline` 消除工作区首帧保存按钮脉冲闪烁；`.dsh-review-root`/`.dsh-gd` 加 `contain: layout paint`，`.dsh-gd-scroll`/`.dsh-gp-body` 加 `scrollbar-gutter: stable`。

## [0.1.34] - 2026-11-18

### Fixed
- **图谱 Tab 下滑后视口上方大片空白**：`GraphSvg` 的行窗口虚拟化 `measure()` 混用了两种坐标——`getBoundingClientRect()` 返回被宿主 `body zoom:1.25` 放大后的像素，而 `clientHeight` / `ROW_HEIGHT` / `PAD_TOP` 是未缩放的布局像素，`v0 = srect.top - rect.top` 被放大 1.25 倍，使起始行 `first` 随滚动量线性偏大、视口上方露白（实测 S=1500 时旧 `first=53`、正确≈40；S≈3200 时约 810px 空白）。现抽出纯函数 `visibleRowWindow`（`graph-geometry.ts`）：把 gBCR 差值除以由「gBCR 高 / 未缩放 offsetHeight」推得的 zoom，归一到布局像素后再换算行区间；`zoom<=0` 回退 1，`zoom=1` 行为与旧版一致。新增 6 条纯函数自检（含「未归一化会 first 偏大」回归断言）。

## [0.1.33] - 2026-11-13

### Changed
- **审查图谱连线圆角优化**：审查 Tab / 图形 Tab 共用 `GraphSvg` 的跨泳道连线改为「竖直段 + 小圆角」——`R = min(dy, max(0.6·|dx|, 0.35·行高)) ≈ 10.8px`，去掉旧版「先竖直再急折」的尖锐折角；节点改为空心圆环（背景色填充遮住穿过的连线，分支 tip/HEAD 实心强调），连线 1.8px 圆头、`ROW_HEIGHT 24→28`，并修正长合并边在两端口都在缓冲外时整段漏画的视口裁剪问题。

## [0.1.32] - 2026-11-10

### Fixed
- **提交信息模型来源修复**：旧代码用 `settings.get('session-title')` 读取模型链，而 DSH 0.2.x 的 settings 服务（SettingsForms）已无 `get()`，导致恒用内置默认 `deepseek-official/deepseek-flash/off`。现改为 `settings.describe()` 读取合并插件 `dsh-session-folders`（含原 title-gen）条目 `dsh-session-folders-custom` 的 `models[]`；该插件未安装/未配置/已禁用时回退「对话框当前的默认模型」`agentDefaultModel.currentSelection()`；仍无才用内置默认。

## [0.1.29] - 2026-11-03

### Fixed
- **分支列表与图谱提交右键菜单弹出及高透遮挡修复**
  1. 弹出修复：右侧栏 dockkit 外层容器声明了 `overflow: clip` 与 transform，原内联渲染在 `.dsh-gp` 树内的 fixed 菜单被包含块截断或无法脱离右侧栏；现改用 `createPortal(..., document.body)` 挂载到根节点，并补齐分支行右键 `event.stopPropagation()` 阻止冒泡。
  2. 遮挡与底衬修复：脱离 `.dsh-gp` 树后菜单无法继承局部 CSS 变量（导致 `var(--panel-bg)` 回退为 transparent 出现高透穿底）；现为 `.dsh-gp-menu` 补齐自包含变量映射（与 `BranchChip` 规范对齐），背景采用双层底衬（不透明基色垫底 + 浮层令牌覆盖），彻底消除背后文字与分支项穿透干扰。

## [0.1.28] - 2026-10-30

### Fixed
- **审查视图「顶部像被上一层盖住」再修一步：改为整块视图下移**
  0.1.27 只给 `.dsh-review-header` 加了 `padding-top`，实测那只让**文字**下移，
  审查区的**背景**仍然紧贴 tab 分隔线（间距仅 1px）。用户的判断是对的：
  压迫感来自背景粘连，不是文字位置。
  现新增作用域限定的下移规则，header 内边距回退到 12px：

  ```css
  [data-conversation-content]:has(.dsh-review-root) { margin-top: 8px; }
  ```

  - **锚点必须用 `:has(.dsh-review-root)`，不能用 `[data-conversation-composer-overlay]`**：
    实测「对话」与「轨迹」视图的 `[data-conversation-content]` 同样带该属性，
    按属性写会把它们一起下移（无辜受害）。用 `:has()` 精确锚定审查视图的根节点。
  - 取 **8px**（非 6px）：官方轨迹视图顶部留白约 11px，8px 下移后实测间距 11px，与官方同档。

  实测判据：审查视图 `bodyMargin: 8px`、root y 95→85、与 tab 行间距 1px→9px、
  首行文字距 tab 行 21px→21px（视觉等值）；对话与轨迹视图 `margin: 0px`、y=77 均不受影响。

## [0.1.27] - 2026-10-30

### Fixed
- **审查视图顶部「发虚 / 像被上边元素盖住」**：三个独立成因叠加，全部按实测修掉。
  1. **层色错档**：`.dsh-review-root` / `.dsh-review-header` / `.dsh-review-tree` /
     `.dsh-review-diff-pane` / `.dsh-review-diff-scroll` 五处背景取 `--dsw-alias-bg-layer-1`
     （深色实测 `#212121`），比宿主会话区的 `--dsw-alias-bg-base`（`#191919`）亮一档，
     两档色在 y≈95 直接相接、中间无过渡，人眼读成「上面压着一层纱」。现全部归位到
     `--dsw-alias-bg-base`，与宿主逐字节同色。
  2. **一条亮线压在头顶**：`.dsh-review-header` 的 `border-bottom` 用 `--review-border`
     （`--dsw-alias-border-l2` = `rgba(255,255,255,.18)`），逐像素采样 y=143 为 `(66,66,66)`、
     两侧底色 `(25,25,25)`，亮度跳 +41。而官方在同一位置的会话 header 用
     `--dsw-alias-border-l3` 且本主题下实测为透明。现改为 `border-bottom: none`，
     由留白承接分隔。
  3. **顶部无呼吸**：`.dsh-review-header` 内边距原为 `8px`，紧贴 tab 行分隔线（实测间距仅 1px）。
     现改为 `16px 12px 12px`，首行文字 y 从 105 → 115、距 tab 分隔线 11px → 21px。

- **文件树 +/− 行数与右上角统计徽标样式不一致**：文件树用整段内联样式（`11px / monospace /
  字重 400 / 比例数字 / gap 3px`），顶部 `.dsh-review-stats` 用类（`600 / 主题字体 /
  tabular-nums / gap 6px`），两套写法各写一遍从未对齐。现新增
  `.dsh-review-delta` / `-add` / `-del` 三个类对齐后者，**字号按用户要求保持 11px**。

- **审查图谱页整片「蒙了一层」**：表头、占位符、控件边框三处都用了低一档的令牌，
  实测对比度全部低于 WCAG AA 4.5:1。
  - 四列表头（线图/提交/分支/日期）`--muted`（`#776f71`）**3.6:1** →
    `--dsw-alias-label-tertiary`（`#9c9395`）**5.88:1**；
  - 搜索框占位符浏览器默认 `rgb(117,117,117)` **3.82:1** → 同上 **5.88:1**；
  - 输入框 / 分支下拉框边框 `--border`（`rgba(255,255,255,.09)`）几乎不可见，
    新增 `--control-border` 令牌接 `--dsw-alias-border-l2`（`rgba(255,255,255,.18)`），
    与「分隔线」层级区分开。

## [0.1.26] - 2026-10-28

### Fixed
- **Git 面板不再「无视」自定义主题（dsh-theme-tech 等）变成一块死灰贴纸**：
  症状是右栏 Git 面板与旁边半透明的玻璃侧栏明显割裂，切换 6 套科技主题时面板底色
  纹丝不动。根因是三层叠加，缺一不可：
  1. `Panel.tsx` 自建了一整套局部变量（`--bg:#ffffff`、`--panel-bg:#f6f8fa`…），
     **全文 `var(--dsw-*)` 引用数为 0** —— 面板压根没打算跟主题走；
  2. `.dsh-gp` 又用 `background:var(--bg)` 把这套实色刷满整块，
     而主题在 `[data-sidebar-right-panel]` 上画的玻璃填充/模糊/光斑被它整块盖死；
  3. 即便想接令牌也接不上：3 个令牌名拼错，静默掉进硬编码兜底。
  修法：
  - `--bg / --fg / --muted / --border / --accent / --hover / --danger / --panel-bg`
    全部改为「令牌优先 + 原色兜底」（`var(--dsw-alias-bg-base, #ffffff)` 形态），
    深色分支同步处理。宿主或主题未定义令牌时退回原值，**未启用自定义主题的用户视觉零变化**；
  - 新增 `body[data-ds-custom-theme] .dsh-gp{background:transparent}`，
    露出主题自己的玻璃层。特异性 (0,2,1) 高于 `[data-ds-dark-theme] .dsh-gp` (0,2,0)，
    且只对自定义主题生效，内置 light/dark 完全不受影响；
  - 变更 diff 预览（面板内唯一的大面积阅读块）在自定义主题下改为 55% 半透明底衬，
    否则壳透明后会在玻璃面板里糊出一块死色补丁。

### Added
- `scripts/test-theme-token-check.mjs`：主题令牌门禁，21 条断言锁住
  「核心变量必须令牌优先」「8 个已知错名禁止出现」「壳透明规则不得漏掉主题门控」
  「图谱 lane 调色板必须保持硬编码」四条不变式，含 4 条负向对照。

### Changed
- **修正 8 处从未存在过的令牌名**（接上只会静默掉兜底，等于主题永远不生效）：
  `--dsw-alias-bg-layer2` → `layer-2`、`--dsw-alias-bg-hover` → `interactive-bg-hover`、
  `--dsw-alias-status-danger` → `state-error-primary`、
  `--dsw-alias-color-brand` → `brand-primary`、
  `--dsw-alias-border-secondary` → `border-l2`、
  `--dsw-alias-fill-hover` → `interactive-bg-hover`、
  `--dsw-alias-fill-active` → `interactive-bg-active`；
  `--dsw-font-mono` 宿主本就未定义，直接改用 `ui-monospace` 系统栈。
- `tsconfig.json` 补 `typeRoots`：原先 `types:["node"]` 但本目录没有
  `node_modules/@types`，`tsc` 直接以 `TS2688` 退出，类型门禁形同虚设。

### Unchanged（刻意不动）
- 提交图谱的 12 色 lane 调色板。那是数据可视化色，跟主题走反而会降低分支辨识度。

## [0.1.25] - 2026-10-26

### Changed
- **新会话输入框上方的分支胶囊对齐官方下拉控件样式**：原先是一枚独立药丸
  （实心背景 + 1px 描边 + 999px 全圆角 + 12px 字号），与同一行前置的「工作区选择器」
  「智能体预设选择器」并排时明显是另一种控件语言。现改为与官方两者逐项对齐：
  - 背景 `transparent`、边框 `none`，与输入框上方底色完全融合；
  - 圆角 `var(--dsw-radius-sm, 6px)`、`min-height: 28px`、`padding: 0 8px`
    （与 `HeroShell.module.css` 的 `.workspace` / `AgentPresetSeat.module.css` 的 `.seat` 同规格）；
  - 字号 13px / 行高 20px / 字重 500，与前两者一致；
  - 悬浮与展开态统一走 `var(--dsw-alias-interactive-bg-hover)`，
    补 `[aria-expanded='true']` 判据，展开下拉时保持高亮；
  - 分支图标 12px → 14px，下拉箭头补独立类名并取 `label-caption` 辅助色，
    与前两者的箭头同色。

（弹层本身未改动：分支列表、当前项勾选、ahead/behind 计数、上下自动翻转都照旧。）

## [0.1.23] - 2026-10-23

### Fixed
- **Windows 上凭据存了也不生效，每次 pull/fetch 都重新要求输入账号密码**：
  - 根因：面板保存凭据后，运行时以 `-c credential.helper=store --file=<路径>` 注入助手；
    而 git 对 `-c key=value` 的值会做一层**转义解析**，Windows 下 `join(homedir(),'.git-credentials')`
    得到的是反斜杠路径（`C:\Users\<user>\.git-credentials`），反斜杠被吃掉后 store 助手指向一个
    不存在的文件 —— 于是凭据明明写进了 `~/.git-credentials`，读取端永远命中不了，
    面板只能反复弹自己的「填账号密码」表单，形成死循环。
  - 修复：注入前把路径归一化成正斜杠。Node 的 `fs` 在 Windows 上同样接受正斜杠，
    `existsSync` 判断不受影响；写入端（`routes.ts` 走 `fs.writeFileSync`）无需改动。
  - 实测对照（同一份凭据文件、同一台机器）：
    反斜杠 `--file` → `exit=128`，`could not read Username for 'https://github.com'`；
    正斜杠 `--file` → `exit=0`，正确返回 username/password。

## [Unreleased]

### Fixed
- **「分支」标签页整块变白（分支搜索框与全部分支列表消失，点「图谱」再切回才恢复）**：
  - 根因定位：外层 `.dsh-gp` 的 `has-diff` 类原先只看 `diffState !== null`，而该类名唯一的
    用途是 `.dsh-gp.has-diff .dsh-gp-body { display:none }`——把整个分支区隐藏掉；同时内联
    diff 的容器 `.dsh-gp-changes` 只在 `changes.length > 0` 时才渲染。两条规则叠加后，
    只要出现「diff 已打开、变更清单随后被刷成空」的时序，界面就既没有 diff、也没有分支列表，
    形成纯白屏；
  - 触发时序（用户实测）：打开某个文件的 diff → 提交暂存区（或储藏/取消暂存到工作区干净）→
    `refreshStatus()` 把 `changes` 刷成空，而 `runWrite` 成功分支只刷新状态、不清 `diffState`；
  - 彻底修复：
    1. `has-diff` 判据收紧为 `diffState !== null && changes.length > 0`，渲染模式只由
       「真的有 diff 可看」决定，任何路径下的 `diffState` 残留都不再能把 body 隐藏成空屏；
    2. `refreshStatus()` 在变更清单刷成空时同步 `setDiffState(null)`，消除 diff 卡片状态
       跨提交存活的陈旧残留（此前 `confirmDiscardAll` 已局部单独补过同一清理，现收口到唯一
       的公共刷新出口）；
  - 新增 `scripts/test-panel-invariants.ts` 两条源文件不变量断言，锁住上述判据与清理逻辑，
    防止后续调整布局时悄悄推翻。

- **Git 提交流程暂存区隔离缺陷（部分暂存时未暂存文件被一并强制提交）**：
  - 根因定位：原先在 `src/host/git-service.ts` 的 `commit()` 方法中，粗暴执行了 `git add -A`，
    把工作区里所有未暂存的修改和未跟踪文件一网打尽强行加入了暂存区后再执行 `git commit`；
    导致用户在界面上手动精细挑选暂存部分文件后，点击提交时未暂存的文件依然被强制打包入库，暂存区边界彻底失效；
  - 彻底修复：
    1. 宿主侧彻底移除 `commit()` 中的 `['add', '-A']` 动作，严格还原 Git 原生暂存区隔离契约：
       仅提交已暂存（staged）文件，未暂存（unstaged）文件 100% 完好保留在工作区；
    2. 当暂存区为空时，Git 原生会拒绝提交；后端将此情况识别为明确的 `empty-stage` 错误码；
    3. 前端在回车提交与点击提交按钮入口处增加双重守卫，暂存区为空时直接给出醒目的红色错误提示
       “暂存区为空，无法提交：请先暂存要提交的文件”，绝不盲目提交；
    4. 同步更新三语 README 描述，消除过时的 `git add -A` 行为说明；
  - 新增 `scripts/test-commit-staged.ts` 专项测试套件（24 项断言），覆盖“部分暂存提交、未暂存保留工作区、空暂存拒绝”全流程。

- **点击对话中文件误被当成 Diff 对比、且 Diff 页面点击「官方文本预览」按钮无响应**：
  - 深度根因排查：原先在 `src/client/index.ts` 中存在两重致命劫持：
    1. 误以为 `documentPreviews.register` 中的 `priority: 'extension'` 低于 `builtin`，
       实测官方优先级为 `extension (1) > builtin (0)`，导致插件将所有常见代码后缀（ts, js, py, md 等）
       的**默认首选渲染器（candidates[0]）全部强占篡改为「Git 变更对比」**，哪怕进入官方预览器也会默认呈现 Diff；
    2. 在 `sidebarRightTabs` 中声明了 `patterns: ['dsh-resource://file/**']` 且优先级同样为 `extension`，
       劫持了所有未带 kind 的打开请求；而在 `GitDiffView` 中点击「官方文本预览」时，由于底层 `tabActions.openResource`
       未透传 `kind: 'text'` 导致退化空转；
  - 彻底拔除两重劫持：
    1. 彻底移除 `documentPreviews.register` 的注册，官方文档预览器（代码/Markdown/纯文本）**100% 恢复纯净与首选地位**，
       对话框点击文件绝不再被任何插件篡改；
    2. 清空 `sidebarRightTabs` 的 `patterns: []`，Diff 视图仅在 Git 面板内主动点击变更文件时（携带 `{ kind: 'git-diff' }`）打开；
    3. 为 `GitDiffView` 注入全局 `sidebarRight` 控制器，重写 `openSource` 逻辑，调用
       `sidebarRight.openResource(address, { kind: 'text', replaceTab: tab?.id })`，点击即就地平滑切回官方代码预览；
  - 新增 `scripts/test-diff-routing.ts` 自动化单元自检，88 项测试全绿。

- **图谱分支列被挤出默认视口、提交文本截断缺少完整内容查看途径**：
  - 根因：原先分支列写死 `BRANCH_COL_WIDTH = 240`，且提交列宽度 `autoCommit` 贪婪膨胀至
    全量提交中最长条目的像素宽度，两者相加导致默认图谱宽度 `graphWidth` 达 600px~800px+，
    而分支列绝对定位在最右侧，在默认宽度约 300px 的侧边栏视口下完全被挤出屏幕盲区；同时被截断文本缺少悬停展示；
  - 现将分支列调整为紧凑合理的 96px，未拖拽时提交列自动弹性填满视口剩余空间，
    使线图、提交信息与分支列**默认 100% 完整可见，无横向滚动条**；侧边栏拖宽时提交列自动响应式展宽；
    手动拖拽分隔线仍可自定义列宽并持久化；
  - 为提交节点 `<g>` 与分支文本标签注入原生 SVG `<title>` 悬停提示，鼠标 hover 即可即时查看完整
    提交主题、SHA、作者与提交时间；点击节点时底部详情卡片支持多行完整换行展示。

- **`AU` / `UA` / `DD` 三种冲突码同时漏进两个分组**（上游既有缺陷，非本次引入）：
  - `classifyChanges()` 只认 4 个冲突码（`UU` `AA` `UD` `DU`），但 git 的冲突码共 **7 个**；
    `statusLetter()` 早已把 `AU` / `UA` / `DD` 也判为 `C`，两处口径不一致；
  - 后果（实测复现）：同一个未解决的冲突文件**同时出现在「已暂存的更改」和「更改」两组**，
    而「冲突文件」组里反而没有它——用户看不到提示，甚至能对它点批量暂存，
    把没解决的冲突塞进 index；
  - 现统一收敛到唯一真相源 `statusLetter(code) === 'C'`，不再维护第二份码表。
    7 个码混排的回归自检已证明：回退成 4 码写法时 4 项断言失败且输出直接复现泄漏，修复后 32/32 通过。

- **「储藏改动」没有把未跟踪文件收进抽屉**：
  - 根因：`stashPush()` 用的是裸 `git stash push`。实测确认它的收纳范围是
    **已暂存的改动 + 已跟踪文件的未暂存改动**，但**绝不碰未跟踪文件**——
    于是点完「储藏改动」，新建的文件仍挂在变更列表里，用户以为没生效；
  - 现改为 `git stash push -u`（`--include-untracked`）。实测：已暂存 / 未暂存已跟踪 /
    未跟踪三类一共 5 个文件全部收走，工作区回到干净状态；`pop` 后 5 个又全部回来。

- **状态行显示的文件数量文案冗余，改为显示抽屉内容**：
  - 原先状态行显示 `N 个文件已改动 · A 已暂存 · B 未暂存`，但这是**冗余信息**——
    下方变更列表已按「已暂存的更改 / 更改」两组把每个文件逐条列出，再报一遍数字
    没有增量；而抽屉（stash 栈）里的内容**不在变更列表里**，用户无从判断
    「到底储藏进去没有、里面有几个文件」；
  - 现改为显示 **`已储藏 N 个文件`**，抽屉为空时不显示任何文案。新增宿主路由
    `POST /git-panel/stash-summary` 提供条目数与文件总数。
  - 统计时踩到并规避了一个坑：`git stash show --name-only` **默认不列出未跟踪文件**
    （`-u` 产生的储藏把未跟踪部分挂在第三个 parent 上），必须显式加
    `--include-untracked`，否则「储藏了 5 个文件」会被算成 2 个——数字直接骗人。
  - 顺带移除因此失效的 `statusText` / `statusLoaded` 状态与 `.dsh-gp-write-stash` 样式
    （后者是上游遗留的死代码：`setStashText` 从未被调用）。

### Fixed
- **变更列表把整个未跟踪目录显示成一行**（上游既有缺陷，非本次引入）：
  - 根因：插件里有**两条** git status 路径，参数不一致——`status()`（面板变更列表 +
    状态栏）用的是 `git status --porcelain`，而 git 默认的 `--untracked-files=normal`
    会把整个未跟踪目录**折叠成一行** `?? dir/`；`fileStatus()`（文件树装饰、`canOpen`
    门禁）则一直带着 `--untracked-files=all`；
  - 后果：未跟踪目录里有多少文件完全看不到。实测本机仓库中一个有 11 个文件的未跟踪
    目录，面板只显示 1 行；且该折叠行的路径带**尾部斜杠**，行内动作（内嵌 diff /
    复制路径）拿到的是目录而非文件路径，行为不正确。两条路径结论不一致，也让状态栏
    计数与文件树标记互相打架；
  - 现让 `status()` 与 `fileStatus()` 使用同一组参数（`--untracked-files=all`）。
    实测同一仓库由 1 行变为 11 行，且与 `fileStatus()` 的文件集合完全一致。
    该参数本就是 `fileStatus()` 4 秒轮询在用的，因此不新增性能风险。

### Added
- **自动生成提交信息**（写操作条 · 提交信息输入框右端内部新增图标按钮）：
  - 按钮图标取自插件统一的 `icon()` 图标库，语义为 Lucide「sparkles」（四角星 + 霰点，
    读作「由模型生成」，而不是容易被读成收藏 / 星标的通用五角星），16×16 网格、线宽 1.5、
    `currentColor` 着色，深浅主题与悬停态自动继承；
  - 点击后读取**暂存区（`git diff --cached`）**的变更内容，连同仓库最近 5 条提交的主题
    一起交给当前默认模型（`agentDefaultModel.currentSelection()` 选定的 provider/model），
    生成一条符合本仓库语言与提交前缀习惯的信息并回填输入框；
  - 输入框已有文字时，生成结果直接覆盖；
  - **异常处理**：暂存区为空时返回 `empty-stage`，界面给出「请先暂存改动」的明确提示，
    不触发生成、不改动输入框内容；生成失败（无默认模型 / 模型报错 / 空输出）时给出失败
    提示，**输入框里已有的输入原样保留**，绝不因一次失败抹掉手写内容；
  - 生成期间按钮转为转圈 spinner 并禁用，与其它写操作一样防重入。

- **提交信息输入框改为自适应多行（textarea）**：
  - 生成的信息常带正文（subject + blank line + body），单行 input 会让长文本横向滚动；
    改为 `textarea` 按 `scrollHeight` 自动撑高，长信息换行显示；
  - 内容多长都不会出现纵向滚动条：高度按 `scrollHeight` 自适应（**含边框补偿**），
    需要时把框拖高即可；
  - 右下角保留浏览器原生的拖拽把手（`resize:vertical`）——**用户拖过高度后自适应即停手**，
    不会在下次输入或回填时把用户设定的高度冲掉（输入框清空时交还自适应）；
  - 安全网 `max-height:40vh`：异常长的模型输出在框内滚动，不会把整行按钮挤出面板；
  - `Enter` 仍是提交、`Shift+Enter` 换行，多行信息的正文可以正常书写。

- **修复：提交信息框的滚动条一直挂着**（连同上一版一起修）：
  - 根因两处叠加：`.dsh-gp *` 的 `box-sizing:border-box` 下 `height = scrollHeight`
    少了 2px 边框，内容区恒短于内容 → 连**一行短文本**都持续溢出；再叠上
    `max-height:132px` 封顶，长信息必然出现滚动条。
  - 现已按 `scrollHeight + (offsetHeight - clientHeight)` 补偿边框，并把封顶放宽到
    `max-height:40vh`；实测单行 / 三行 / 六行内容均无滚动条。

- **变更文件列表新增批量暂存操作**：
  - 「已暂存的更改」分组头右侧新增**取消全部暂存**按钮，「更改」分组头右侧新增**全部暂存**按钮；
    放在各自分组头内，语义与作用范围一目了然，且不额外占用一行高度；
  - 复用既有的单文件接口（`stageFile` / `unstageFile`）**串行**执行——git 的 index 自带锁，
    并发 `git add` 会互相争锁报错；串行既正确，又不需要新增宿主批量路由或任何依赖；
  - 失败即停并**如实报告已完成的数量**（区分「部分成功」与「全部成功」），且失败时同样刷新
    变更列表，因为前面已成功的部分已经改动了 index。

### Changed
- **提交图谱改为时间降序排列（最新提交在顶部，历史向下滑动）**：
  - 原先在 `layoutGraph()` 实现中错误使用了 `row = commits.length - 1 - index`，
    强行将最新提交（index 0）映射到底部最大行号，最旧的初始化提交反而占了顶部的 `row: 0`；
    用户打开图谱第一眼看到的是远古提交，想看最新提交必须滚到最底端；
  - 现修正为 `row = index`，恢复接口设计契约（`row: 0 = 最新/顶部`），与 GitLens、
    Sourcetree、VS Code 等主流 Git 客户端习惯完全一致；
  - 贝塞尔曲线连线的控制点公式 `dy = Math.min(12, (py - y) / 2)` 正向契合从子提交（上方 y）
    垂直向下平滑弯曲进入父提交（下方 py）的流向；各分支 tip 胶囊标签自然对齐在顶部各分支最新提交旁；
  - 新增 `scripts/test-graph.ts`（11 项），严密覆盖单链历史、分叉合并 DAG、父子垂直拓扑约束与边界情况。

- **变更列表行首改用语义字母徽章，未跟踪与已修改一眼可分**：
  - 原先三组行首一律显示 porcelain 原始码（`??` / ` M` / `UU`），其中 ` M` 的**前导空格
    在界面上完全不可见**，`??` 也不说明「这是新文件、且尚未纳入 git」——用户无法直观
    分辨哪些是已更改、哪些是未跟踪；
  - 现改为单个语义字母 + 配色，**词汇复用文件树装饰已有的 `statusLetter()`**，
    因此同一个文件在面板与右侧「文件」树里是同一个字母（不引入第二套说法）：
    `U` 未跟踪 / `M` 已修改 / `A` 新增 / `D` 删除 / `R` 重命名 / `C` 冲突；
    悬停给出本地化解释，冲突类附原始码（`UD` / `UA` / `DD` 决定先取哪一侧，单靠 `C` 会丢信息）；
  - **未跟踪 ≠ 新增**：`??` 不暂存就不会进提交，`A` 表示已在 index，两者词汇与配色分开表达；
  - 三组（冲突 / 已暂存 / 更改）**词汇统一**，不再出现两组字母、一组原始码的割裂；
  - 配色走 `--dsh-gp-*` 主题令牌而非文件树那组 hex：`STATUS_COLORS` 是 VS Code **深色**主题色，
    实测白底对比度 `M` 1.73:1、`U` 2.00:1、`C` 3.20:1，**均不达 WCAG AA**；
    现方案深浅两色全部过 AA（4.87:1–8.12:1），以 computed style 探针与 PNG 像素解码双重核验。
  - 顺带移除上一版遗留的死测试：`test-status-summary.ts` 仍在复刻 Panel 已删除的
    `statusSummary` 算法（该位置现显示抽屉摘要），共 5 项断言验证的是不存在的代码。

- **写操作条的三个按钮改名，消除与 `git add` 的术语冲突**：
  - 原先的「暂存 / 恢复暂存」实际执行的是 `git stash push` / `git stash pop`，
    与「暂存」（`git add`，本插件里另有每行 `+` 与分组头「全部暂存」）完全不是一回事，
    极易误操作。现改为 **「储藏改动 / 恢复储藏」**；
  - 用词依据 git 官方 `po/zh_CN.po` 术语表：`stage | n. 暂存区（即索引）; v. 暂存`，
    `stash | n. 储藏区; v. 储藏`——「储藏」是官方译法，不是自造词；
  - 英文由 `Stash / Pop stash` 改为 `Stash changes / Restore stash`（`Pop` 是 git 子命令名，
    对不熟 git 的用户没有信息量），西语同步改为 `Guardar cambios / Restaurar guardado`；
  - 三个按钮都补上即时 tooltip（复用插件自绘的 `showTip`，非原生 `title`），
    其中「储藏改动」的提示明确写出「这与暂存（git add）不是一回事」。

- **状态栏文案由 porcelain 机器格式改为一句人话**：
  - 原先直接把 `git status --porcelain` 的**首行**显示出来（形如 ` M src/a.ts`），
    那是给程序读的格式（前导空格 + 两位状态码），用户基本读不懂；且只取首行时
    多个文件只能看到一个，信息量与下方变更列表重复；
  - 现改为 `工作区干净` / `N 个文件已改动 · A 已暂存 · B 未暂存`（含冲突时附
    `（含 C 个冲突）`），复用已解析好的变更清单，不重复跑 git。完整的 porcelain
    原文仍保留在 `title` 上供悬停查看；
  - 由此修掉两个会被误读的分支：**状态请求失败**时不显示任何结论（原先与「无改动」
    同样是空数组，会被误判成「工作区干净」）；**切换仓库**的瞬间先清空上一个仓库的
    变更结论，否则摘要会拿旧仓库的数据描述新仓库；
  - 该摘要元素原先带 `text-overflow:ellipsis`，会把「12 个文件已改动 · 4 已暂存 ·
    8 未暂存」截断成「12 个文件已改动 · 4 已暂…」，正好吃掉关键数字，现改为换行显示。

### Notes
- 模型路由通过 `ctx.get('llm')` 与 `ctx.get('agentDefaultModel')` **按需获取**，两者都不是
  本插件的必需依赖：缺少它们的部署仍能正常加载，只是这个按钮会返回 `no-model` 并提示
  去设置里选默认模型。
- 新增宿主路由 `POST /git-panel/generate-commit-message`，与其它路由一样受工作区门禁约束。
- 新增 `src/client/batch-stage.ts`（批量执行序，独立成模块以便在无 React 环境自检）
  与两个自检脚本 `scripts/test-generate.ts`、`scripts/test-batch-stage.ts`。

## [0.1.19] - 2026-09-16

### Fixed
- **工作区启动卡与官方卡片样式不一致**：
  - 根因：`sidebarRightTabs.register` 的 `guide` 只提供了 `title`（3 个字段），
    而官方 provider（`sidebar-files` / `sidebar-terminal`）使用的是
    `id` + `order` + `title` + `description` + `icon` 五件套；
  - 缺少 `description` 导致卡片只剩一行标题、主副行距与整体留白都与官方卡片对不齐；
  - 缺少 `icon` 导致左侧图标位空缺，卡片视觉重心偏移；
  - 现按官方契约补齐五件套，并新增 26px 的 `GitGuideIcon`（`{ size, className }` 契约，
    尺寸由官方卡片注入、颜色继承 `currentColor` 以跟随主题与悬停态）；
  - 新增三语副标题文案 `guide.gitDescription`（中/英/西）。
- 修复后「Git 版本控制与提交图谱」卡片与「工作区文件」「新建终端」在宽度、高度、
  圆角、边框、内间距、图标尺寸、主副标题字号与行高上完全一致。

> 说明：终端卡右侧的 `▾` 展开箭头是该 provider 独有的 shell 选择功能（可选 bash/zsh/fish），
> 本插件没有对应能力，因此不提供该箭头——这是功能差异，非样式差异。

## [0.1.18] - 2026-09-16

### Security
- **移除文档截图中的真实仓库信息**（0.1.17 的截图直接取自真实项目，泄露了内部项目名、分支名与提交信息）：
  - 重写 `docs/preview.html` 为全虚构示例（示例仓库 `example-shop`、虚构分支与提交、虚构代码文件）；
  - 新增 conflict / diff / tree 三个渲染场景，用 Chrome headless 渲染该页面重截全部 7 张功能图；
  - 三语 README 截图引用统一追加 `?v=0.1.18`；
  - 已验证 docs 与 README 中不含任何真实仓库/分支/账号信息。
- 建议安装 `>=0.1.18`；`0.1.17` 已在 npm 标记为 deprecated。

## [0.1.17] - 2026-09-16

### Added
- **统一图标系统 `src/client/icons.tsx`**：
  - 新增全插件唯一的图标库，统一 16×16 网格、线宽 1.5、圆角端点/连接、`currentColor` 着色；
  - 覆盖刷新、文件、双栏/单栏、编辑、冲突、换行、折叠、代码、加减、保存、勾选、关闭、复制、对话、撤销、上下箭头、同步、抓取、删除、钥匙、灯泡、分支、双保留、信息、列表、外链等 29 个图标；
  - 根除此前 **emoji（📋💬↩）／字符字形（≡ + − ✓ ↑↓）／手写 SVG 三种风格混用** 导致的视觉割裂与跨平台字宽错位。
- **即时 tooltip `src/client/tooltip.ts`**：
  - 自绘浮层替代原生 `title`（原生有约 1 秒延迟且样式不可控，在窄侧栏里用户根本来不及看到）；
  - 挂到 `document.body` 固定定位，永不被列表 `overflow:auto` 裁切，自动避让视口边缘；
  - 变更行操作按钮改为统一图标按钮 + 悬停即时提示。
- **操作进行中的 loading 反馈**：
  - 顶部不确定进度条（`dsh-gp-progress`）+ 转圈图标（`dsh-gp-spinner`）；
  - 新增 `pendingOp` 状态，精确只在被触发的入口上转圈（拉取/推送/同步/抓取/提交互不干扰）；
  - 状态跨面板实例保持在 `GLOBAL_GIT_BUSY_MAP`，切换会话再回来仍显示进行中。
- **「取消」按钮真正中止后台 git 进程**：
  - 新增宿主 `/git-panel/cancel` 路由与 `GitRunner.cancel()`，以及客户端 `api.cancel()`；
  - 此前点击「取消」只清界面状态，git 进程仍在后台跑到超时，表现为「一直卡住」。
- **宿主错误码翻译层 `tError()`**：
  - 宿主返回的 `error.code` 映射为本地化文案（中/英/西），未收录的 code 与 git 自身 stderr 原文保留；
  - 超时改用稳定机器可读标记 `E_TIMEOUT`，不再依赖中/英文案匹配。

### Changed
- **全插件文案多语言化**：移除所有硬编码中文与文案内装饰性 emoji，新增/迁移约 100 条 i18n 键（中 / 英 / 西三语齐全），
  涉及 `Panel.tsx`、`GitDiffView.tsx`、`index.ts`、`BranchChip.tsx`，以及宿主错误的界面呈现。
- **git 执行方式对齐 VS Code**（`extensions/git/src/git.ts`）：
  - 改用 `spawn` 且 `stdio[0]='ignore'`——git 拿不到 stdin，**永远无法交互式提问**，不会再卡在凭据提示；
  - 环境变量强制 `LANGUAGE/LC_ALL/LANG=en_US.UTF-8` 与 `GIT_PAGER=cat`，输出稳定可被程序解析；
  - 凭据**不再由插件接管**：默认完全交给系统凭据助手（macOS 上的 GCM），仅在用户主动保存过 `~/.git-credentials` 时才额外挂 git 原生 `store` 助手；
  - `HOME` 不再被硬编码为 Windows 路径（此前导致 macOS 上读不到 `~/.gitconfig`、`~/.ssh` 与凭据文件）。

### Fixed
- **macOS 上每次拉取都弹出钥匙串对话框并卡死**：根因是插件调用 git 时继承了全局 Git Credential Manager，
  且 `HOME` 被写成 Windows 路径使 git 读不到真实配置。现已彻底修掉（详见 Changed 中的执行方式对齐）。
- **凭据以明文写入仓库配置**：`set-credential` 曾把带密码的 URL 写进 `.git/config` 的 `remote.origin.url`
  与分支 `remote` 字段，`git remote -v` 即可看到明文。现已删除该行为，并收紧 `~/.git-credentials` 为 `0600`。
- **变更列表丢失「仅工作区修改」的文件**：客户端用 `/^(\S+)\s+/` 解析 porcelain，
  未暂存行的 X 位本身是空格（`" M path"`）导致整行被丢弃。现按 porcelain 固定宽度（XY + 空格 + 路径）解析。
- **「同步」按钮误触发放弃更改**：`runWrite('sync')` 缺少 sync 分支，会掉进最后的 `discardFile` 兜底（等同误删改动），已补上并移除 `as any`。
- **忙碌提示条内取消按钮样式错乱**：图标被强制 `display:block` 把文字挤到下一行，已改为行内并重构为紧凑按钮。
- **非交互凭据匹配失败**：显式关闭 `credential.useHttpPath`，避免按仓库路径精确匹配导致永远取不到凭据。

## [0.1.16] - 2026-09-12

### Fixed
- **彻底同步所有功能至 \src/\ TypeScript/TSX 源码中**：
  - 修复此前仅在 \lib/\ 产物热修而导致 \src/\ 源码缺失新特性的问题；
  - 源码现已完整包含：
    - \src/client/Panel.tsx\：分支右键菜单「⬇️ 拉取更新 (Pull)」与「🔄 抓取全部 (Fetch all)」、分支落后胶囊点击直接拉取、全局防重入锁 \GLOBAL_GIT_BUSY_MAP\、GitLab 凭据免终端原位保存弹窗表单；
    - \src/client/GitDiffView.tsx\：全景行号上下文冲突合并视图、未冲突区域折叠与展开、冲突卡片置顶首屏；
    - \src/host/git-service.ts\：原生子进程执行模式 \execFileNative\、环境变量完整注入、90秒超时兜底与 \.git/MERGE_MSG\ 自动读取；
    - \src/host/routes.ts\ & \src/client/api.ts\：\/git-panel/set-credential\ 原位凭据配置路由；
  - 源码支持使用 \
ode scripts/build.mjs\ 重新打包出 100% 对应的一致产物。
## [0.1.15] - 2026-09-12

### Docs
- **重绘 `docs/git-conflict-resolve.png`**（纯文档版本，无代码改动）：
  - 旧图仍是 0.1.13 时期的 `DSH_CONFLICT_DEMO.txt` 示例，**未反映** 0.1.14 推出的「全景行号上下文冲突合并视图」；
  - 新图按 0.1.14 的真实 UI 结构渲染：官方标签页 → 文件头（红色 `C` 标记 + 路径 + 编辑/官方预览/暂存/已同步）→ 折叠条 → 带上行号的上下文代码 → 红框冲突卡片（含三个一键动作 + 左右双栏）→ 下方上下文 → 折叠条；
  - 示例内容为虚构的 `src/utils/pricing/calculateTax.ts`（`feature/vat-v2` 分支），**不含任何真实业务代码**。
- **三语 README 补齐与更新**：
  - 西班牙语版本此前**缺失 3 张截图**（文件树改动标记、对比视图、冲突解决），现已补齐，与中/英文版本对齐；
  - 中/英文的冲突截图说明由旧的「逐块并排展示」更新为实际的全景上下文行为；
  - 冲突截图引用追加 `?v=0.1.15`，避免 GitHub Camo 继续返回旧图。
- 渲染方式：Chrome headless 加载插件真实 UI 结构与配色绘制（图标为矢量，示例为虚构代码）。

## [0.1.14] - 2026-09-12

### Added
- **免终端原位凭据保存（像 VS Code 一样傻瓜式配置）**：
  - 遇到私有企业 GitLab 缺少凭据或认证失败时，不再抛出冰冷终端指令，而是直接在面板内原位弹出优雅的账号密码配置卡片
  - 一键自动将已认证的 Basic Auth 嵌入至 remote url 并安全写入 `~/.git-credentials`，自动规避 GCM 的 OAuth 弹窗死锁
- **全景行号上下文冲突合并视图（首屏即是靶心）**：
  - 冲突卡片与紧邻前后 8 行完整代码直接坐落首屏正中央，无需手动滚动
  - 远端无关代码自动折叠为可展开条，行号精准无缝连贯
  - 优化每块冲突顶部的「✔ 采用当前更改」「✔ 采用传入更改」「✔ 两者都保留」操作，解决完一键保存写回磁盘
- **多语言情境感知 Prompt 智能引擎**：
  - 检测到冲突时，按钮自动切换为「💬 将冲突分析带入对话」，一键注入专业的冲突排查与保留分析指令
  - 无冲突时生成代码审查与规范 Commit Message 提示；全面自适应中文、英文、西班牙语三语
- **多处极速操作直达**：
  - 本地分支右侧的落后（`↓101`）胶囊徽章支持直接鼠标点击，一键快速拉取更新
  - 右键菜单新增「⬇️ 拉取更新 (Pull)」与「🔄 抓取全部 (Fetch all)」，支持严格的并发防重入锁与「✕ 取消」操作

### Fixed
- **彻底根除 Windows 下 `subprocess-local: Windows Job runner exited with exit code 1` 异常**：
  - 放弃脆弱的 DSH `ctx.subprocess.spawn` Job Object 驱动层，改用 Node.js 官方原生的 `child_process.execFile` 直连调度 git，性能与稳定性大幅提升
- **修复一键同步（Sync）强制带 `--rebase` 导致的人工变基冲突**：
  - 对标 VS Code 官方标准同步策略：仅超前时直接快速 push，有落后时才执行安全 pull，绝不使用 `--rebase`，从源头杜绝逐个 commit 重放造出的虚假冲突
  - 自动检测并脱离历史残留的变基中间态（自动 `rebase --abort` 救援）
- **全面适配最新 DSH Web Lexical 富文本编辑器**：
  - 解决「💬 将改动带入对话输入框」在最新版本 DSH 下点击无反应的问题，支持基于 `contenteditable` 的标准文本注入

## [0.1.13] - 2026-09-11

### Added（VS Code 式改动感知）

- **工作区文件树改动标记**：右侧栏「文件」树里，有 git 改动的文件在文件名后显示状态字母并给名字上色（`M` 修改 / `A` 新增 / `U` 未跟踪 / `D` 删除 / `R` 重命名 / `C` 冲突），包含改动的目录显示一个圆点——与 VS Code 资源管理器同一观感
  - 装饰层只读取官方文件树已经给出的稳定 DOM 契约（`[data-files-state="tree"][data-files-root]` 与 `li[data-files-entry][data-files-path]`），不改动官方渲染逻辑
  - 清单来自宿主新增的 `/git-panel/file-status` 路由（以仓库根为 cwd 运行 `git status --porcelain -z`，再解析回工作区相对路径），客户端按 TTL 缓存，页面不可见时不轮询
- **Git 变更对比标签（`kind: 'git-diff'`）**：VS Code 风格的双栏 Diff
  - 只有「此刻确有 git 改动」的文件才由本类型接手（同步的 `canOpen` 门禁），未改动文件仍然走官方预览；视图右上角的「源码」按钮用显式 kind 回到官方文本预览，两条路互不干扰
  - 行级 LCS 差异算法（公共前后缀裁剪 + 动态规划，超大文件退化为顺序配对），左右行号严格对齐；新增 / 删除 / 修改行分别着色
  - 支持**单栏**与**双栏**两种布局、**折叠未改动区域**（默认保留 3 行上下文，点击展开）、**自动换行**开关、**字号缩放**
  - **手动编辑**模式：直接修改工作区内容
  - 头部显示文件状态字母与 `+新增 / −删除` 统计；「暂存」按钮一键 `git add`
- **合并冲突一键解决**：
  - 自动识别 `<<<<<<<` / `=======` / `>>>>>>>` 冲突块（可同时处理多块）
  - 每块提供「保留当前更改」「保留传入更改（分支名）」「两者都保留」三个动作，并排展示两侧内容
  - 处理完点「保存」写回工作区文件；检测到冲突时自动切到冲突面板
- 宿主新增路由：`/git-panel/show-head`（`git show HEAD:<仓库相对路径>`，以仓库根解析，工作区为子目录时同样正确）、`/git-panel/read-file`（工作区文件内容，含二进制与超限判定）、`/git-panel/save-file`（冲突解决 / 编辑回写，含工作区边界校验）、`/git-panel/file-status`（变更清单）
- Git 面板与对比标签联动：在变更文件列表里点击任意文件，直接在右侧栏以完整对比视图打开；写操作（暂存 / 取消暂存 / 放弃）后立即刷新文件树标记

## [0.1.12] - 2026-09-10

### Changed（重大变更 · 需 DSH 0.1.5-alpha.1+）

- **Git 面板融合为官方右侧栏的原生 Tab**：
  - 面板不再外挂独立的右侧列，改为通过官方 `sidebarRightTabs` 注册为右侧栏的一等公民标签页（`kind: "git"`，标签标题 `🌿 Git`），与官方「文件」标签并列
  - 注册契约：类型进 `ctx.sidebarRightTabs`，内容体进 `sidebar.right.pane.tab`，标签标题进 `sidebar.right.pane.tab.title`，全部以本插件的 `id` 作为 key
  - 展开、收起、宽度拖拽、多标签切换现在完全由官方右侧栏接管

### Fixed

- **修复收起官方侧边栏后 Git 面板被挤成空白窄条的问题**：
  - 根因：旧实现直接改写页面根容器的 `gridTemplateColumns`，并硬编码假设布局「恒为 3 列」。DSH 引入官方右侧栏后列数会在展开/收起时动态增减，该假设失效，导致面板所在列被压缩到接近 0px，必须手动折叠再展开 Git 面板才能恢复
  - 现已彻底删除该布局改写逻辑（移除 `src/client/frame.ts` 整个模块），打包产物中不再包含任何 `gridTemplateColumns` 写入、列宽手柄或折叠箭头

- **修复切换会话后 Git 面板路径不跟随的问题**：
  - 新增 `GitTab.tsx`，订阅 sessions 列表把「当前活动会话 → 工作区 cwd」映射为 React 状态，切换会话时面板自动重指向新仓库

### Removed

- 移除右侧悬浮的折叠箭头与外挂面板列（已被官方右侧栏 Tab 完全取代）
- 移除 `src/client/frame.ts`（页面网格布局改写模块）

### Requirements

- 需要 DSH `>=0.1.5-alpha.1`（该版本起提供 `@deepseek-ai/dsh-client-ui-sidebar-right` 右侧栏多标签框架）

## [0.1.11] - 2026-09-08

- 文件级复制路径、向 Agent 提问按钮、丢弃改动二次确认
