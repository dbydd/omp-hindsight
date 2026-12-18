/**
 * UI 层（omp 扩展面板与斜杠命令）的双语目录。
 *
 * 键集合由 `uiEn` 推导，`uiZh` 必须逐键齐全；新增文案只改本文件。
 * 插值占位符 `{name}` 在两份目录中必须同名。
 */

export const uiEn = {
  // ── /hindsight 命令 ───────────────────────────────────────
  "ui.command.description":
    "Open the Hindsight console: connection and recall settings, plus the local offline retry queue.",
  "ui.command.tab.config": "Basic configuration",
  "ui.command.tab.queue": "Retry queue",
  "ui.command.usage": "Usage: /hindsight [config|queue]",
  "ui.command.noUi":
    "This environment has no interactive UI, so the Hindsight console cannot open. The same content is available via read at hindsight://plugin/config and hindsight://queue.",

  // ── 常驻状态条 ────────────────────────────────────────────
  "ui.status.connected": "Connected",
  "ui.status.degraded": "Degraded",
  "ui.status.unconfigured": "Unconfigured",
  "ui.status.detail.unconfigured": "Neither config file exists, or the runtime is not initialized yet",
  "ui.status.detail.notProbed": "not probed yet",
  "ui.status.banks": "{count} banks",
  "ui.status.bankNames": "Banks: {names}",
  "ui.status.retainQueue": "pending {count}",
  "ui.status.modes": "{modes}",
  "ui.status.passive": "{triggers}",
  "ui.status.trigger.postCompaction": "post-compact",
  "ui.status.trigger.context": "context",
  "ui.status.trigger.turnEnd": "turn-end",
  "ui.status.explicitOnly": "manual",
  "ui.status.tooltip": "{detail} · Banks: {names} · Modes: {modes} · Passive: {triggers} · Pending: {pending}",
  "ui.status.settings": "⚙️ Settings",
  "ui.status.settingsTitle": "Open basic configuration",
  "ui.status.queue": "📋 Queue",
  "ui.status.queueBadge": "📋 Queue ({count})",
  "ui.status.queueTitle": "View the local retry queue",

  // ── 召回卡片 ──────────────────────────────────────────────
  "ui.message.antiPattern": "Anti-pattern: ",
  "ui.message.unknownType": "unknown",
  "ui.message.memoryTitle": "Hindsight memory",
  "ui.message.bankSuffix": " · bank: {banks}",
  "ui.message.query": "Query: ",
  "ui.message.recallTitle": "Hindsight recall",
  "ui.message.anchorSuffix": " · {anchor}",
  "ui.message.recallFallback": "recall",
  "ui.message.disposition.started": "Started",
  "ui.message.disposition.joined": "Joined",
  "ui.message.disposition.reused": "Reused",
  "ui.message.request": " · request {id}",
  "ui.message.banks": "banks: {banks}",
  "ui.message.purpose": "purpose: {query}",
  "ui.message.steer": "steer: {steer}",
  "ui.message.keepWorking": "Keep working; call wait only if the memory answer blocks you.",

  // ── 控制台 Sheet ──────────────────────────────────────────
  "ui.sheet.title": "Hindsight Console & Configuration",
  "ui.sheet.tab.config": "Configuration",
  "ui.sheet.tab.queue": "Retry Queue",
  "ui.sheet.footer": "Esc closes · Tab switches field · Ctrl+Enter saves",
  "ui.sheet.scroll.range": "{from}-{to} / {total} (↑/↓ scroll)",
  "ui.sheet.scroll.upTitle": "Scroll up",
  "ui.sheet.scroll.downTitle": "Scroll down",
  "ui.sheet.openFailed": "Failed to open the Hindsight console: {error}",
  "ui.sheet.configIntro":
    "Saving writes the project's .omp/omp-hindsight.json and rebuilds the runtime in place.",

  "ui.sheet.field.baseUrl.label": "Hindsight service URL (baseUrl)",
  "ui.sheet.field.baseUrl.hint":
    "Root address of the local container or the cloud instance, e.g. http://127.0.0.1:8888",
  "ui.sheet.field.apiKeyEnvVar.label": "API key environment variable (apiKeyEnvVar)",
  "ui.sheet.field.apiKeyEnvVar.hint":
    "The key is read only from this variable; plaintext never reaches the on-disk config",
  "ui.sheet.field.recallModelRole.label": "Recall subagent model role (recallModelRole)",
  "ui.sheet.field.recallModelRole.hint":
    "omp modelRoles name (default memory, falls back to smol then the parent), an exact provider/model-id, or inherit",
  "ui.sheet.field.recallEffort.label": "Recall subagent effort (recallEffort)",
  "ui.sheet.field.recallEffort.hint":
    "Optional lo | med | hi; blank leaves the host's task effort settings in charge",
  "ui.sheet.field.recallBudget.label": "Recall budget (recallBudget)",
  "ui.sheet.field.recallBudget.hint":
    "low / mid / high: the retrieval budget tier handed to Hindsight",

  "ui.sheet.budget.low": "Low",
  "ui.sheet.budget.mid": "Medium",
  "ui.sheet.budget.high": "High",
  "ui.sheet.empty": "(empty)",
  "ui.sheet.cancel": "Cancel",
  "ui.sheet.save": "Save configuration",
  "ui.sheet.saving": "Saving",
  "ui.sheet.close": "Close",

  "ui.sheet.modes.title": "Active modes",
  "ui.sheet.modes.routing": "Routing: ",
  "ui.sheet.modes.recall": "Recall: ",
  "ui.sheet.modes.passive": "Passive: ",
  "ui.sheet.modes.cadence": "Cadence: ",
  "ui.sheet.modes.retainNudge": "Retain nudge",
  "ui.sheet.modes.hint.off":
    "Recall is off; explicit reflect and read-only hindsight:// browsing remain available.",
  "ui.sheet.modes.hint.explicitOnly":
    "Agent recalls on demand; no automatic background recall triggers are active.",
  "ui.sheet.modes.hint.compactionOnly":
    "Agent recalls on demand during normal turns; automatic recall runs only on compaction.",
  "ui.sheet.modes.hint.turnBased":
    "Automatic turn-level recall is active; cadence controls whether it runs every turn or every N turns.",

  "ui.sheet.locale.title": "Language (locale)",
  "ui.sheet.locale.hint":
    "auto follows OMP_HINDSIGHT_LOCALE / LC_ALL / LC_MESSAGES / LANG and defaults to English; en and zh pin the UI language.",
  "ui.sheet.locale.autoTip": "Follow the environment",
  "ui.sheet.locale.enTip": "English",
  "ui.sheet.locale.zhTip": "Chinese",

  "ui.sheet.paths": "Internal paths (read-only):",

  "ui.sheet.queue.heading": "Local offline retry queue:",
  "ui.sheet.queue.resending": "Resending",
  "ui.sheet.queue.resend": "Resend now",
  "ui.sheet.queue.runtimeMissing": "Runtime not loaded",
  "ui.sheet.queue.noRuntime":
    "Runtime not loaded, so the local queue cannot be read: fill in and save the connection settings first.",
  "ui.sheet.queue.emptyTitle": "Queue is empty",
  "ui.sheet.queue.emptyBody": "Everything staged has been delivered to Hindsight asynchronously.",
  "ui.sheet.queue.failedHeader": "Failed (will not be retried automatically)",
  "ui.sheet.queue.corruptHeader": "Corrupt entries (left as-is under failed/)",
  "ui.sheet.queue.bank": "bank {bank}",
  "ui.sheet.queue.attempts": " · {count} attempt(s)",
  "ui.sheet.queue.readFailed": "Failed to read the local retry queue: {error}",

  "ui.sheet.error.baseUrl": "Service URL must not be empty: use http://host:port.",
  "ui.sheet.error.apiKeyEnvVar":
    "API key environment variable must not be empty (name one even when the server checks no key).",
  "ui.sheet.error.recallModelRole":
    "Recall model role must not be empty: use a role name, provider/model-id, or inherit.",
  "ui.sheet.error.recallEffort": "Recall effort must be lo, med, hi, or blank.",
  "ui.sheet.error.recallBudget": "Recall budget must be low, mid or high.",

  "ui.sheet.save.ok": "Configuration saved; runtime rebuilt.",
  "ui.sheet.save.runtimeMissing":
    "Configuration saved, but runtime not loaded: verify config validity and enabled flag.",
  "ui.sheet.save.failed": "Save failed: {error}",

  "ui.sheet.drain.noRuntime":
    "Runtime not loaded, so the queue was not resent: save the connection configuration first.",
  "ui.sheet.drain.report":
    "Resent {sent}, still queued {queued}, failed {failed}, corrupt {corrupt}.",
  "ui.sheet.drain.failed": "Resend failed: {error}",
} as const;

export const uiZh = {
  // ── /hindsight 命令 ───────────────────────────────────────
  "ui.command.description": "打开 Hindsight 控制台：管理连接、召回配置与本地离线重试队列。",
  "ui.command.tab.config": "基础配置",
  "ui.command.tab.queue": "重试队列",
  "ui.command.usage": "用法：/hindsight [config|queue]",
  "ui.command.noUi":
    "当前环境没有交互界面，无法打开 Hindsight 控制台；同样内容可直接 read hindsight://plugin/config 与 hindsight://queue。",

  // ── 常驻状态条 ────────────────────────────────────────────
  "ui.status.connected": "已连接",
  "ui.status.degraded": "异常",
  "ui.status.unconfigured": "未配置",
  "ui.status.detail.unconfigured": "未找到全局或项目配置文件，插件尚未启动",
  "ui.status.detail.notProbed": "尚未探测",
  "ui.status.banks": "{count} 库",
  "ui.status.bankNames": "记忆库：{names}",
  "ui.status.retainQueue": "待发 {count}",
  "ui.status.modes": "{modes}",
  "ui.status.passive": "{triggers}",
  "ui.status.trigger.postCompaction": "压缩后召回",
  "ui.status.trigger.context": "每轮前",
  "ui.status.trigger.turnEnd": "回合末",
  "ui.status.explicitOnly": "手动",
  "ui.status.tooltip": "{detail} · 记忆库：{names} · 模式：{modes} · 被动：{triggers} · 待发：{pending}",
  "ui.status.settings": "⚙️ 设置",
  "ui.status.settingsTitle": "打开基础配置",
  "ui.status.queue": "📋 队列",
  "ui.status.queueBadge": "📋 队列 ({count})",
  "ui.status.queueTitle": "查看本地重试队列",


  // ── 召回卡片 ──────────────────────────────────────────────
  "ui.message.antiPattern": "反模式：",
  "ui.message.unknownType": "未知",
  "ui.message.memoryTitle": "Hindsight 记忆",
  "ui.message.bankSuffix": " · 记忆库：{banks}",
  "ui.message.query": "查询：",
  "ui.message.recallTitle": "Hindsight 召回",
  "ui.message.anchorSuffix": " · {anchor}",
  "ui.message.recallFallback": "召回",
  "ui.message.disposition.started": "已启动",
  "ui.message.disposition.joined": "已并入",
  "ui.message.disposition.reused": "已复用",
  "ui.message.request": " · 请求 {id}",
  "ui.message.banks": "记忆库：{banks}",
  "ui.message.purpose": "目的：{query}",
  "ui.message.steer": "追问 / 纠偏：{steer}",
  "ui.message.keepWorking": "先继续手里不依赖这项记忆的工作，需要结果时再调 wait。",

  // ── 控制台 Sheet ──────────────────────────────────────────
  "ui.sheet.title": "Hindsight 控制台与配置",
  "ui.sheet.tab.config": "配置",
  "ui.sheet.tab.queue": "重试队列",
  "ui.sheet.footer": "Esc 关闭 · Tab 切换字段 · Ctrl+Enter 保存",
  "ui.sheet.scroll.range": "第 {from}-{to} / {total} 项（↑/↓ 滚动）",
  "ui.sheet.scroll.upTitle": "向上滚动",
  "ui.sheet.scroll.downTitle": "向下滚动",
  "ui.sheet.openFailed": "打开 Hindsight 控制台失败：{error}",
  "ui.sheet.configIntro": "保存后会写入项目配置 .omp/omp-hindsight.json 并立即生效。",

  "ui.sheet.field.baseUrl.label": "Hindsight 服务地址 (baseUrl)",
  "ui.sheet.field.baseUrl.hint": "本地容器或云端实例的根地址，例如 http://127.0.0.1:8888",
  "ui.sheet.field.apiKeyEnvVar.label": "API 密钥环境变量 (apiKeyEnvVar)",
  "ui.sheet.field.apiKeyEnvVar.hint": "只从这个环境变量读取密钥，配置里绝不落明文",
  "ui.sheet.field.recallModelRole.label": "召回子代理模型角色 (recallModelRole)",
  "ui.sheet.field.recallModelRole.hint":
    "omp modelRoles 角色名（默认 memory，依次回退到 smol 和当前模型），或直接填 provider/model-id / inherit",
  "ui.sheet.field.recallEffort.label": "召回子代理推理强度 (recallEffort)",
  "ui.sheet.field.recallEffort.hint": "可选 lo | med | hi；留空则沿用 omp 默认设置",
  "ui.sheet.field.recallBudget.label": "召回预算 (recallBudget)",
  "ui.sheet.field.recallBudget.hint": "low / mid / high：交给 Hindsight 的检索预算档位",

  "ui.sheet.budget.low": "低",
  "ui.sheet.budget.mid": "中",
  "ui.sheet.budget.high": "高",
  "ui.sheet.empty": "（空）",
  "ui.sheet.cancel": "取消",
  "ui.sheet.save": "保存配置",
  "ui.sheet.saving": "保存中",
  "ui.sheet.close": "关闭",

  "ui.sheet.modes.title": "当前模式",
  "ui.sheet.modes.routing": "路由：",
  "ui.sheet.modes.recall": "召回：",
  "ui.sheet.modes.passive": "被动：",
  "ui.sheet.modes.cadence": "频率：",
  "ui.sheet.modes.retainNudge": "沉淀提醒",
  "ui.sheet.modes.hint.off": "已关闭召回（显式 reflect 与只读 hindsight:// 浏览仍可用）。",
  "ui.sheet.modes.hint.explicitOnly": "平时完全由 Agent 按需主动召回，不启用任何自动触发。",
  "ui.sheet.modes.hint.compactionOnly": "平时由 Agent 主动召回，仅在上下文压缩时自动后台衔接。",
  "ui.sheet.modes.hint.turnBased": "已开启按轮自动召回；「频率」控制每轮触发还是每 N 轮触发。",



  "ui.sheet.locale.title": "界面语言 (locale)",
  "ui.sheet.locale.hint":
    "auto 依次读取 OMP_HINDSIGHT_LOCALE / LC_ALL / LC_MESSAGES / LANG，默认英文；en 与 zh 固定界面语言。",
  "ui.sheet.locale.autoTip": "跟随环境变量",
  "ui.sheet.locale.enTip": "英文",
  "ui.sheet.locale.zhTip": "中文",

  "ui.sheet.paths": "内部路径（只读）：",

  "ui.sheet.queue.heading": "本地离线重试队列：",
  "ui.sheet.queue.resending": "重发中",
  "ui.sheet.queue.resend": "立即重发",
  "ui.sheet.queue.runtimeMissing": "插件尚未就绪",
  "ui.sheet.queue.noRuntime": "插件尚未就绪，暂时读不到本地队列：请先填写并保存连接配置。",
  "ui.sheet.queue.emptyTitle": "队列为空",
  "ui.sheet.queue.emptyBody": "所有待发记录都已同步到 Hindsight。",
  "ui.sheet.queue.failedHeader": "失败（不会自动重试）",
  "ui.sheet.queue.corruptHeader": "损坏条目（原样保留在 failed/ 目录）",
  "ui.sheet.queue.bank": "记忆库 {bank}",
  "ui.sheet.queue.attempts": " · 已尝试 {count} 次",
  "ui.sheet.queue.readFailed": "读取本地重试队列失败：{error}",

  "ui.sheet.error.baseUrl": "服务地址不能为空：请填 http://host:port。",
  "ui.sheet.error.apiKeyEnvVar": "请填写 API 密钥环境变量名（服务端不验密时保留默认值即可）。",
  "ui.sheet.error.recallModelRole": "请填写召回模型角色名、provider/model-id 或 inherit。",
  "ui.sheet.error.recallEffort": "召回推理强度只能是 lo、med、hi 或留空。",
  "ui.sheet.error.recallBudget": "召回预算只能是 low、mid 或 high。",

  "ui.sheet.save.ok": "配置已保存并立即生效。",
  "ui.sheet.save.runtimeMissing": "配置已保存，但插件未启动：请检查配置格式以及 enabled 开关。",
  "ui.sheet.save.failed": "保存失败：{error}",

  "ui.sheet.drain.noRuntime": "插件尚未就绪，未执行重发：请先保存连接配置。",
  "ui.sheet.drain.report": "已重发 {sent} 条，待发 {queued} 条，失败 {failed} 条，损坏 {corrupt} 条。",

  "ui.sheet.drain.failed": "重发失败：{error}",
} satisfies Record<keyof typeof uiEn, string>;
