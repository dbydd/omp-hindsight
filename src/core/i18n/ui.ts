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
  "ui.status.detail.unconfigured": "Neither config file exists, or the runtime has not been assembled yet",
  "ui.status.detail.notProbed": "not probed yet",
  "ui.status.banks": "Banks: {count}",
  "ui.status.bankNames": " ({names})",
  "ui.status.retainQueue": "Retain Queue: {count}",
  "ui.status.modes": "Modes: {modes}",
  "ui.status.passive": " · Passive: {triggers}",
  "ui.status.explicitOnly": "explicit-only",
  "ui.status.settings": "⚙️ Settings",
  "ui.status.settingsTitle": "Open basic configuration",
  "ui.status.queue": "📋 Queue",
  "ui.status.queueTitle": "View the local retry queue",

  // ── 召回卡片 ──────────────────────────────────────────────
  "ui.message.antiPattern": "Anti-pattern:",
  "ui.message.unknownType": "unknown",
  "ui.message.memoryTitle": "Hindsight memory",
  "ui.message.bankSuffix": " · bank: {banks}",
  "ui.message.query": "Query:",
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
  "ui.sheet.modes.hint":
    "Empty passive set means explicit recall only. Saving atomically patches the project config.",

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
  "ui.command.description": "打开 Hindsight 控制台：连接与召回配置、本地离线重试队列。",
  "ui.command.tab.config": "基础配置",
  "ui.command.tab.queue": "重试队列",
  "ui.command.usage": "用法：/hindsight [config|queue]",
  "ui.command.noUi":
    "这个环境没有可交互界面，Hindsight 控制台打不开。同样的内容可以用 read 打开 hindsight://plugin/config 与 hindsight://queue。",

  // ── 常驻状态条 ────────────────────────────────────────────
  "ui.status.connected": "已连接",
  "ui.status.degraded": "异常降级",
  "ui.status.unconfigured": "未配置",
  "ui.status.detail.unconfigured": "两份配置都不存在，或运行时尚未装配",
  "ui.status.detail.notProbed": "尚未探测",
  "ui.status.banks": "记忆库：{count}",
  "ui.status.bankNames": "（{names}）",
  "ui.status.retainQueue": "待重发：{count}",
  "ui.status.modes": "模式：{modes}",
  "ui.status.passive": " · 被动：{triggers}",
  "ui.status.explicitOnly": "仅显式",
  "ui.status.settings": "⚙️ 设置",
  "ui.status.settingsTitle": "打开基础配置",
  "ui.status.queue": "📋 队列",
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
  "ui.message.disposition.joined": "已加入",
  "ui.message.disposition.reused": "已复用",
  "ui.message.request": " · 请求 {id}",
  "ui.message.banks": "记忆库：{banks}",
  "ui.message.purpose": "目的：{query}",
  "ui.message.steer": "引导：{steer}",
  "ui.message.keepWorking": "继续当前工作；只有记忆结果阻塞你时才调用 wait。",

  // ── 控制台 Sheet ──────────────────────────────────────────
  "ui.sheet.title": "Hindsight 控制台与配置",
  "ui.sheet.tab.config": "配置",
  "ui.sheet.tab.queue": "重试队列",
  "ui.sheet.footer": "Esc 关闭 · Tab 切换字段 · Ctrl+Enter 保存",
  "ui.sheet.openFailed": "打开 Hindsight 控制台失败：{error}",
  "ui.sheet.configIntro": "保存会写入项目的 .omp/omp-hindsight.json，并就地重建运行时。",

  "ui.sheet.field.baseUrl.label": "Hindsight 服务地址 (baseUrl)",
  "ui.sheet.field.baseUrl.hint": "本地容器或云端实例的根地址，例如 http://127.0.0.1:8888",
  "ui.sheet.field.apiKeyEnvVar.label": "API 密钥环境变量 (apiKeyEnvVar)",
  "ui.sheet.field.apiKeyEnvVar.hint": "密钥只从这个变量读取；明文永远不会写入磁盘配置",
  "ui.sheet.field.recallModelRole.label": "召回子代理模型角色 (recallModelRole)",
  "ui.sheet.field.recallModelRole.hint":
    "omp modelRoles 名称（默认 memory，回退 smol 再到父会话）、精确的 provider/model-id，或 inherit",
  "ui.sheet.field.recallEffort.label": "召回子代理推理强度 (recallEffort)",
  "ui.sheet.field.recallEffort.hint": "可选 lo | med | hi；留空则沿用宿主的 task 推理强度设置",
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
  "ui.sheet.modes.cadence": "节奏：",
  "ui.sheet.modes.retainNudge": "沉淀提醒",
  "ui.sheet.modes.hint": "被动触发集合为空时只做显式召回。保存会原子地修补项目配置。",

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
  "ui.sheet.queue.runtimeMissing": "运行时未装配",
  "ui.sheet.queue.noRuntime": "运行时未装配，读不到本地队列：请先填写并保存连接配置。",
  "ui.sheet.queue.emptyTitle": "队列为空",
  "ui.sheet.queue.emptyBody": "所有暂存内容都已异步送达 Hindsight。",
  "ui.sheet.queue.failedHeader": "失败（不会自动重试）",
  "ui.sheet.queue.corruptHeader": "损坏条目（原样保留在 failed/ 下）",
  "ui.sheet.queue.bank": "记忆库 {bank}",
  "ui.sheet.queue.attempts": " · {count} 次尝试",
  "ui.sheet.queue.readFailed": "读取本地重试队列失败：{error}",

  "ui.sheet.error.baseUrl": "服务地址不能为空：请填 http://host:port。",
  "ui.sheet.error.apiKeyEnvVar": "API 密钥环境变量不能为空（即使服务端不校验密钥也要给出变量名）。",
  "ui.sheet.error.recallModelRole": "召回模型角色不能为空：请填角色名、provider/model-id，或 inherit。",
  "ui.sheet.error.recallEffort": "召回推理强度只能是 lo、med、hi 或留空。",
  "ui.sheet.error.recallBudget": "召回预算只能是 low、mid 或 high。",

  "ui.sheet.save.ok": "配置已保存，运行时已重建。",
  "ui.sheet.save.runtimeMissing": "配置已保存，但运行时未加载：请检查配置是否合法以及 enabled 开关。",
  "ui.sheet.save.failed": "保存失败：{error}",

  "ui.sheet.drain.noRuntime": "运行时未装配，队列未重发：请先保存连接配置。",
  "ui.sheet.drain.report": "已重发 {sent} 条，仍在队列 {queued} 条，失败 {failed} 条，损坏 {corrupt} 条。",
  "ui.sheet.drain.failed": "重发失败：{error}",
} satisfies Record<keyof typeof uiEn, string>;
