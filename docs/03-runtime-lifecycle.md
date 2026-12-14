# 运行时生命周期、原生 task 检索与高可靠队列

`omp-hindsight` 在 omp 会话生命周期中只做该做的事：默认在压缩前启动一次记忆检索，其余时间保持静止；显式调用时按配置的引擎执行；任何失败都只留下可见诊断，不打断主任务。

本文档描述 SPEC_VERSION 3.0.0 的运行时契约：触发、owner 门禁、会话分叉、原生 task 交付、内联引擎、队列与降级。

---

## 一、生命周期事件与默认触发

| 事件 | 主会话 | 子会话 |
|---|---|---|
| `session_start` | 读取配置、装配运行时/状态挂件；**不检索**、不注入 | 只读视图；不建库、不对齐、不排空队列 |
| `session_switch` / `session_clear` / `session_branch` | 重绑 owner、重置计数、使旧派发退役 | 不装配主运行时 |
| `before_agent_start` | 维护调用方策略 | 不装配主运行时 |
| `context`（provider 出站） | 仅当 `passiveTriggers` 显式包含 `context` 才检索 | 只有 legacy `recallInSubagents` 允许的显式内联通道 |
| `turn-end` | 仅当显式包含 `turn-end` | 同上 |
| `session_before_compact` | **默认检索点**：在压缩前分叉会话并派发一次检索 | 不触发、不派生任何 agent |
| `session_shutdown` | 退役 owner、取消计时器、detach UI | 清理只读绑定 |
| `tool_execution_end` | `context_notes` 后的一次性 nudge，且 `retainNudge:true` | 不注入 |

没有 L1 冷启动注入，也没有“每次 prompt 重建都载入心智模型”的路径。旧文档中的 L1/L2/L3 命名已废弃；当前真实分层见 `docs/generated/runtime.md`。

`recallMode:"off"` 或配置非法/缺失/`enabled:false` 时，所有自动检索与 task 派发都停止；显式 `reflect` 仍可直接执行，用户仍可浏览资源树。

---

## 二、owner 与代际门禁

派发前，插件先解析**精确的** owning `AgentSession`：

- `AgentRegistry.global().list()` + `isLocalAgentSession`；
- 先比较 `sessionManager` 对象身份，再比较唯一的 session file 与 session ID；
- 绝不取“第一个 main/cwd 匹配”。

派发时冻结 owner session ID、配置 generation 与压缩前锚点；异步交付前重新比较当前身份与代际。新 session、switch、clear、branch、shutdown 或配置变更会使旧派发退役。

显式召回在调用者的工具回合内执行，不受被动触发条件限制。被动路径只分叉会话并交给原生 job manager，插件不另设计时器、冷却或准入队列。

---

## 三、召回请求与调度

- 插件只记录触发点、归一化 query、可见 bank 与 abort signal。
- 调度、去重、并发、parking 与回收全部交给 omp 原生 `task` 与 job manager；插件不维护第二套状态机。
- 压缩请求由宿主压缩事件串行化：同一次提交只派发一次；显式请求各次独立。
- 配置 generation 在执行时复核；已变化则放弃派发并返回 `policy_changed`，不产生副作用。

---

## 四、会话分叉与上下文继承

- 子代理通过 `SessionManager.forkFrom` 从当前会话分叉：既有消息前缀原样复制，不承诺也不使用“人工拼装的有界摘录”。
- 分叉结果暂存为 `<artifactsDir>/<spawnKey>.jsonl`，由 `before_subagent_spawn` 交给宿主。
- `session_before_compact` 触发时抓取的是压缩前状态；父会话随后得到新的摘要，两者互不污染。即使宿主使用不透明的远端压缩，子代理仍拥有完整前缀。
- 模型随 `{ model }` 返回值确定：`recallModelRole`（默认 `memory`）→ `smol` → 当前模型；`recallEffort` 仅在宿主允许 `task.enableEffort` 时透传。
- 子代理从自己的任务系统提示与分叉历史开始；`task` 文本只放用户请求与检索提示，稳定指令不再依赖角色文件。

---

## 五、原生派发与硬边界

### 1. 预检

顺序固定：

1. `session.asyncJobManager` 存在；
2. 未处于 plan mode；
3. 原生 `task` 存在且未被遮蔽；
4. `session.getToolForEvalBridge("task")` 可用；
5. 原生 `write` 与 IRC 可用；
6. 持久 session storage 支持跨 worker 交接；
7. job manager 未满。

任何一项失败都产生具体诊断，不进入猜测或替代执行。没有角色文件可查，也没有角色遮蔽问题。

### 2. 分配

- `toolCallId` 由插件生成且稳定可追踪；任务名在同一会话内唯一。
- 批量模式：`{ context: "Retrieve scoped Hindsight evidence for the parent.", tasks: [{ name, agent, task, isolated: false, ...overrides }] }`。
- 非批量模式：扁平项。
- 单条 `task` 文本；不与 `steps` 混用；不传 `sourceSession`、`solutionSpace`、`fork:self`、额外 checkout 或 `task.tools`。
- 模型与 effort 由 `before_subagent_spawn` 返回的 `{ model }` 与宿主 `task.enableEffort` 决定，工具层不覆盖。

### 3. 句柄验证

只信任原生返回 details：

- 恰好一条 progress 行；
- `details.async.type === "task"`；
- 非空 `jobId`；
- 非空 `progress[0].id`；
- 无 `isError`；
- `manager.getJob(jobId).agentId === progress[0].id`（佐证）。

通过后记录 `DelegatedRecallReceipt`：

```ts
{ kind: "delegated_recall", requestId, agentId, jobId?, disposition: "started" | "joined" | "reused" }
```

显式调用直接返回 `agent://<childId>` 与 `proc://<jobId>`；被动路径在 `session_before_compact` 暂存句柄、待 `session_compact` 落盘且子代理仍在运行时发**一条** `role:"custom"`、`attribution:"agent"` 的句柄通知（空闲压缩用默认投递 `triggerTurn:false`、mid-turn 流式压缩用 `deliverAs:"aside"`、回合收尾阶段用 `excludeFromContext:true` 且 `triggerTurn:false`，避免 `nextTurn` 滞留到下轮用户消息），并写一条 `hindsight://plugin/operations`。绝不把请求里的标签当作分配 ID。

### 4. 工具对等与防递归

- 子代理拥有与父代理相同的工具集；不安装 `tool_call` 白名单，不统计搜索调用次数，也不解析或改写 URL。
- 可见库由 `hindsight://` 的 caller-scoped runtime 决定；main-only 视图对子代理返回 not-found 语义文本。
- 写操作仍受核心 ACL 与 `banks[].access` 约束。
- 唯一的自定义约束是防递归：`before_subagent_spawn` 识别调用方是否是检索子代理（由插件记录的 spawn key / agent id），是则立即 `{ block: true, reason: "Hindsight retrieval agents cannot spawn children" }`。普通子代理不受影响。

### 5. 双向通信与终态

- 父代理用 `write({ path: "agent://<childId>", content })` 纠偏；运行中由 IRC 在边界交付，idle/parked 非隔离 agent 按宿主策略唤醒。
- 子代理仅在信息能改变父代理下一步时，向 `agent://<actualParentId>` 发一条早期证据/问题。
- 终稿只作为原生任务结果返回一次；禁止重复总结、`pi.sendUserMessage`、伪造 `role:"user"`、私有轮询或替代 owner sink。
- 若 IRC 禁用、agent 不可恢复或进程重启导致无法唤醒，报告具体原因；不承诺必达。

---

## 六、内联引擎与结果

### programmatic

- 只使用 recall-enabled 的 eligible banks；
- 有界并发，复用现有 timeout/abort、per-bank tags/`tagsMatch`/types/prefer-observations/budgets；
- 稳定 RRF、anti-pattern/anchor 策略；
- 按 `(bankId, factId)` 去重；
- 明确区分：无匹配、部分库不可用、全部不可用、取消。

显式调用同步返回工具内容/路径；被动成功投递一条 `hindsight.recall` CustomMessage（`role:"custom"`、`attribution:"agent"`），按显示策略可见，进入 owner 会话。

### judge

仅 legacy 车道。使用配置的 eligible banks 做内联排序与 `inject_decision` 门控；显式请求必须区分“判定抑制”与“确实无匹配”。注入门控只影响被动可见性，不改变显式结果。

### fallback

`recallFallback` 默认 `programmatic`，仅在**派发前**原生 task 不可用（缺 manager、缺原生 task、无持久存储、宿主无 IRC 等）时生效。以下情况不得 fallback：

- 宿主策略拒绝或取消；
- 配置非法/禁用、库禁用、`recallMode:"off"`；
- judge 被禁止；
- 任何已经开始的 native job 失败（失败走该 job 自身的交付）。

被动失败只记录/日志一次，不打断主回合；活动调用返回 fallback 原因与实际引擎。

---

## 七、写入管道：原生异步 + 离线重试

Hindsight 的分块、向量化与事实抽取需要数秒到数十秒。插件对写入使用 `async: true`：

1. 客户端提交 payload；
2. 服务端快速返回 `202 Accepted` 与 `operation_id`；
3. 工具立即返回回执与 `hindsight://<bank>/operations/<id>`；
4. 网络中断或远端离线时，payload 序列化到 `.omp/retry-queue/pending/`；
5. 后台按 PID 隔离重放，成功后删除本地条目；超过 `retryQueueMaxAttempts` 移入 `failed/`。

队列使用原子 rename claim，避免半写文件；损坏条目单独跳过并记录，不阻塞其它条目。队列状态：

`queued → retrying → sent | failed`，`failed` 可手动重试回 `queued`。

主会话负责建库、对齐、队列排空与 UI；子会话/worker/检索子代理只初始化自己的只读客户端，不设置 `mainSessionId`、不排空队列、不 patch 服务端配置、不重置主会话计数。

---

## 八、失败模式与诊断

| 场景 | 行为 | 可见位置 |
|---|---|---|
| Hindsight 不可达 | 召回跳过；retain 只入队 | `hindsight://plugin/config`、状态条 |
| `reflect` 超时/5xx | 明确失败，不伪装成功 | 工具返回值 / `plugin/operations` |
| judge 不可用（legacy） | 工具报错，不降级猜测 | 工具返回值 |
| 队列条目损坏 | 跳过该条并记录失败 | `hindsight://plugin/queue` |
| 重试超限 | 移入 `failed/`，不阻塞新任务 | `hindsight://plugin/queue` |
| 配置非法 | 插件静止，不注册工具/路由 | 状态条 unhealthy / 发现说明 |
| 原生 task/job manager/IRC 不可用 | `agent_unavailable` + 实际 fallback 引擎或诊断 | 工具返回值 |
| 检索子代理尝试再派生 | `block`，返回固定 reason | 子代理工具结果 |
| 分叉会话不可用 | 精确诊断，不拼装替代摘录 | 工具返回值 / 日志 |

核心铁律：记忆系统的故障绝不中断 Agent 的主线任务；但**拒绝、取消与非法配置也不会通过另一个引擎绕过**。
