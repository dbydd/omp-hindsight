# omp 适配层对接契约

本文件是 `omp-hindsight` 适配层的**唯一对接契约**：`src/core/**` 与 `ssot/**` 的纯逻辑如何被 omp 宿主装配、调用与约束。任何实现都必须同时满足本文件与 `ssot/spec.ts` 导出的 SSOT 常量。

---

## 一、Core 与适配层的分界（铁律）

- `src/core/**`、`ssot/**`：**零** omp 宿主依赖（INV-9），可以在纯 Node/Bun 环境下确定性测试。
- `src/plugin/**`、`src/index.ts`：唯一的宿主边界；可以 import `@oh-my-pi/pi-coding-agent`。
- 依赖方向 `entry → adapter → core`。core 不反向 import adapter。
- 所有用户可见文案中文优先；英文错误码、动作 ID、路径保持规范拼写。

宿主入口固定为：

```ts
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
export default function hindsightOmp(pi: ExtensionAPI): void { ... }
```

`package.json` 保持：

```json
"main": "./src/index.ts",
"omp": { "extensions": ["./src/index.ts"] },
"files": ["src", "ssot/spec.ts", "hindsight.schema.json", "packs", "README.md", "README.zh-CN.md", "LICENSE"]
```

`src/**` 在运行时会 import `../../ssot/spec.ts`，所以 **`ssot/spec.ts` 必须随 tarball 发布**；`hindsight.schema.json` 供编辑器与 Agent 校验配置。插件不发布 `agents/`：召回直接使用 omp 原生 `task`，没有自定义角色文件。

---

## 二、单工具线协议

工具名固定为 `hindsight`。`parameters` 只允许 SSOT `TOOL_PARAMETERS` 的有限字段：

`action`、`intent`、`target`、`content`、`file`、`query`、`id`、`lookupName`、`name`、`sourceQuery`、`parentId`、`tags`、`refresh`。

- `action` 是 canonical 显式动作 ID；一旦给出，**优先于** `intent`，未知 action 绝不回落 legacy 分支。
- legacy 分支只接受 `intent`（必填非空）以及可选的 `content`、`file`、`target`；出现其它已知字段即拒收。
- `parentId` 的“省略”与显式 `null` 是两种语义；`tags` 的“省略”与 `[]` 也是两种语义。解码时不得合并。
- zod schema 必须 `strict`，未知键直接失败；动作适用字段、必填替代项由 `TOOL_ACTIONS`/`ActionInputFields` 派生，不维护第二份清单。
- `loadMode: "essential"` 保持不变。审批级别由纯规划器 `approvalForPlan` 给出：
  - 确定性 meta/read、声明式综合与内联召回 → `read`；
  - 所有变更动作、可能变更的 legacy 自然语言 → `exec`；
  - `recallMode:"subagent"` 的外层召回会派生原生任务 → 保守 `exec`。
- 审批与执行必须对同一份不可变策略快照（`banks`、`recallMode`、`readOnly`、`generation`）求值。执行时发现配置代际已变，返回 `policy_changed`，不产生副作用。
- 默认路径不加载 judge、不调用解构模型、不读取 judge 提示词；只有计划真的是 legacy 车道时才动态装载 `legacy-judge.ts`。

自然语言路径只做确定性解析：精确的帮助/状态/库/配置/队列问句 → 本地 meta；规范命令 `recall|reflect|knowledge_base.search <query>` → 对应动作；完整 `hindsight://` 门牌 + 明确读取语气 → `read`；显式 `content`/`file` + 兼容 target 的普通沉淀 → `retain`；可识别的其它变更/复合请求 → 给出一条可直接照抄的显式 action 示例。其余自由提问按召回查询原样处理。裸检索动词（“查一下”/“recall”）返回 `missing_query`，不猜测。

---

## 三、`hindsight://` 内部 URL

注册一次 handler：

```ts
const router = InternalUrlRouter.instance();
if (!router.canHandle("hindsight://")) router.register(hindsightProtocolHandler);
```

- `scheme: "hindsight"`；`spec.backing: "file"`（附件需要宿主 `locate`）；`spec.selectors: "lines"`；不声明 `imageQuestion`，因此 `read` 原样保留查询串。
- scheme 级 `immutable: false` 作为保守兜底；每个 `InternalResource` 的 `immutable` 来自 SSOT `PATH_ROUTES`：KB、operations、config、queue、列表与语义事实查询可变；文档/分块/附件字节按路由声明。
- `resolve(url, context)`：`matchPath` → 可见性/ACL 检查 → 渲染。`main` 专属视图（queue、plugin/*）对子代理返回 not-found 语义文本，绝不泄露。
- `locate(url, context)`：仅附件；把远端字节拉到按“连接 + 远端 bank + ID”区分的本地缓存，返回绝对路径给宿主 `read`/图像解码。
- `enumerate(url, context)`：目录展开为叶子 URL；有界、公平、稳定排序，遵守共享上限，并透传 `context.signal`。
- 附件缓存必须做路径归一化后的包含性校验；不得把原始 ID 直接拼进路径。
- **查询键兼容**：原生 `read` 原样透传查询串，所有检索视图同时接受 `q` 与 `query`；不需要 `tool_call` 重写钩子。附件由 `locate` 落盘，宿主按媒体类型原生解码图片/PDF。
- 禁止 invent 服务端不存在的端点。已有 `banks/`、`vaults/`、`:bank/kb`、`:bank/recall`、语义 `facts/<non-UUID>`、附件索引、`plugin/queue`、`plugin/status.json`、行选择器与 `locate` 全部保留。

---

## 四、生命周期与召回服务

### 1. 身份与触发

- 每次被动 hook 先做身份门禁：`ctx.agent.kind === "main" && ctx.agent.depth === 0`，且调用方不是检索子代理。
- 默认 `recallMode: "subagent"`、`passiveTriggers: ["post-compaction"]`、`retainNudge: false`。
- `session_before_compact` 是默认唯一的被动检索点：在压缩发生前从当前会话分叉子代理，因此子代理拿到的是压缩前的完整上下文；父会话完成压缩后，已核验的记忆投递进这个新压缩的会话。
- `context`、`turn-end` 只在显式配置后启用。启动、切换、上下文重建、普通工具结束都不检索。
- `recallMode:"off"` 对一切召回返回 `recall_disabled`，不启动 agent、programmatic 或 judge。显式 `reflect` 仍是直接 HTTP 综合；用户仍可浏览资源树。
- 显式 `hindsight({ action: "recall" })` 在调用者的工具回合内执行，不受被动空闲门禁限制。

### 2. 召回请求

- 插件只记录触发点、归一化 query、可见 bank 与 abort signal；调度、去重、冷却、并发与回收全部交给 omp 原生 `task` 与 job manager，不维护第二套状态机。
- 压缩请求由宿主压缩事件串行化：同一次提交只派发一次；显式请求各次独立。
- 配置 generation 在派发时冻结；执行时发现 generation 已变则放弃派发并返回 `policy_changed`。

### 3. 上下文继承

- 子代理通过 `SessionManager.forkFrom` 从当前会话分叉：既有消息前缀原样复制，不再由插件拼装摘录。
- 分叉结果暂存为 `<artifactsDir>/<spawnKey>.jsonl`，由 `before_subagent_spawn` 交给宿主。
- 压缩前触发时抓取压缩前状态；压缩后父会话继续使用新的摘要，两者互不污染。即使宿主使用不透明的远端压缩，子代理仍拥有完整前缀。

### 4. 原生任务派发

- 预检顺序：`session.asyncJobManager` → `hasBuiltInTool("task")` → 启用中的 `getToolForEvalBridge("task")`。缺一即精确诊断。
- 单条任务项，`toolCallId` 由插件生成且稳定可追踪。批量模式用 `{context:"Retrieve scoped Hindsight evidence for the parent.", tasks:[...]}`；非批量用扁平项。`task` 与 `steps` 互斥；不传 `sourceSession`、`solutionSpace`、`fork:self`、额外 checkout 或 `task.tools`。
- 模型由 `before_subagent_spawn` 返回 `{ model }`：按 `recallModelRole`（默认 `memory`）→ `smol` → 当前模型解析；`recallEffort` 仅在宿主允许 `task.enableEffort` 时透传。
- 成功条件来自返回 details：恰好一条 progress 行、`details.async.type === "task"`、非空 jobId、非空 `progress[0].id`、无 `isError`；`manager.getJob(jobId).agentId` 只作佐证。
- 回执：`DelegatedRecallReceipt { kind:"delegated_recall", requestId, agentId, jobId?, disposition:"started"|"joined"|"reused" }`。显式调用直接返回 `agent://<childId>` 与 `proc://<jobId>`；被动路径在 `session_compact` 后且子代理仍在运行时发一条 `role:"custom"`、`attribution:"agent"` 的句柄通知（空闲默认 `triggerTurn:false`、mid-turn 用 `deliverAs:"aside"`、回合收尾用 `excludeFromContext:true`），并写一条 `hindsight://plugin/operations` 记录。

### 5. 双向通信与结果

- 父代理可 `write({ path: "agent://<childId>", content: ... })` 继续纠偏；运行中由原生 IRC 在边界投递，idle/parked 非隔离 agent 按宿主策略唤醒。
- 子代理只在能改变父代理下一步时向 `agent://<actualParentId>` 发一条早期证据/问题；终稿只作为原生任务结果返回一次。
- 禁止：重复总结、`pi.sendUserMessage`、伪造 `role:"user"`、私有轮询循环、替代 owner 的 result sink。
- 若 IRC 禁用、agent 不可恢复或进程重启导致无法唤醒，报告具体原因；不承诺必达。

### 6. 内联与降级

- `programmatic`：按 eligible banks 有界并发，复用现有超时/abort、tags/`tagsMatch`/types/prefer-observations/budgets、RRF、anti-pattern 与 anchor 策略；按 `(bankId, factId)` 去重；区分无匹配、部分库失败、全部不可用与取消。
- `judge`：仅 legacy 车道，使用配置的 eligible banks 做内联排序/门控；显式请求必须区分“判定抑制”与“确实无匹配”。
- 被动成功投递一条 `hindsight.recall` CustomMessage（`role:"custom"`、`attribution:"agent"`），按显示策略可见，进入 owner 会话。
- `recallFallback` 默认 `programmatic`，仅在**派发前**原生 task 不可用时生效；judge 永不作为 fallback。宿主策略拒绝、取消、配置禁用都不得改走其它引擎。
- 失败只记录/日志一次，不打断主回合；活动调用返回 fallback 原因与实际引擎。

---

## 五、检索子代理与硬边界

没有随包角色文件，也没有工具沙箱。`hindsight` 借用 omp 原生 `task` 工具，把 `before_subagent_spawn` 返回的 `{ model }` 与预先落盘的分叉会话交给宿主。

- 子代理拥有与父代理相同的工具集：`read`/`grep`/`find`/`bash`/`write` 等都可以使用；不安装 `tool_call` 白名单，不统计搜索调用次数，也不解析或改写 URL。
- 库可见性由 `hindsight://` 自身的 caller-scoped runtime 决定：子代理只看到父代理可见的 bank，main-only 视图对它返回 not-found 语义文本。
- 写权限仍受核心 ACL 约束：只读库与只读子代理的写入在计划阶段即被拒绝。
- 唯一的自定义约束是防递归：`before_subagent_spawn` 识别调用方是否是检索子代理（由插件记录的 spawn key / agent id），是则立即 `{block:true, reason:"Hindsight retrieval agents cannot spawn children"}`。普通子代理的原生 task 活动不受影响。
- 检索说明由任务文本与原生会话前缀共同提供，不再依赖角色提示词。

---

## 六、配置契约

- 文件发现：每个目录按 `omp-hindsight.json` → `omp-hindsight.jsonc` → `hindsight-omp.json` → `hindsight-omp.jsonc` 取**第一份存在**的文件。全局目录 `~/.omp/agent`，项目目录 `<cwd>/.omp`。坏文件是可见错误，不向后回退；两个旧名是同层替代，不叠加。
- 每层独立归一化：层内 canonical key 覆盖 legacy 别名；项目显式贡献覆盖全局；`banks` 按 id 合并，普通数组替换；合并后**只应用一次**默认值。
- `routingMode` 只影响 legacy/intent 输入；显式动作在三种模式下都直接执行：

| 输入 | `direct` | `hybrid` | `judge` |
|---|---|---|---|
| 显式 action / 明确 meta | 直接 | 直接 | 直接 |
| intent + 兼容 payload/目标 | 确定性 retain | 确定性 retain | 旧分类器 + 共享 ACL |
| 已知读取命令 / 无前缀检索问句 | 直接 | 字面读取直连，模糊文本交分类器 | 旧分类器 |
| 模糊变更/复合输入 | 类型化提示 | 旧分类器/解构器 | 旧分类器/解构器 |

- `recallMode` 默认 `subagent`；`programmatic` 与 `judge` 是内联引擎，`off` 返回 `recall_disabled` 并禁止一切自动检索。`passiveTriggers` 默认只有 `post-compaction`，`[]` 表示仅显式。
- `recallModelRole`（默认 `memory` → `smol` → 继承）、`recallEffort`、`recallSearchHints` 与 `recallFallback` 的默认值以 SSOT 为准；hints 只影响任务说明，不扩大库或权限。
- 区分 omitted / `false` / `0` / `[]`。空 `passiveTriggers: []` 表示仅显式；不得被默认值重新填回。
- legacy `recallMode:"every-turn"|"every-n-turns"` 只贡献 cadence 与历史 context 资格；`explicit-only` 贡献 `passiveTriggers: []`。`recallTriggers` 映射见 SSOT 迁移元数据。
- 配置文件不存在或非法：插件静止（不注册工具/路由），不报崩溃。
- 保存只写项目 **patch**：以当前生效项目文件（可能是旧名/JSONC）的原始对象为种子写首选 `omp-hindsight.json`，保留未知字段与禁用 bank 墓碑；旧文件原样保留。绝不把解析后的全局默认值序列化进项目。
- 密钥只从 `apiKeyEnvVar` 指向的环境变量读取；配置对象与日志绝不保存明文。

---

## 七、消息与 UI

- 召回卡片用 CustomMessagePayload：`customType: "hindsight.recall"`，`role` 实际为 `custom`，`attribution: "agent"`，围栏 `<hindsight_memories>…</hindsight_memories>`，正文只引用 `hindsight://` 门牌。
- 消息渲染器纯展示，不可交互；不得把召回内容写成 provider `user` 消息。
- 状态挂件、配置/队列 Sheet 与 `/hindsight` 命令只作用于主会话；子会话、worker、检索子代理不装配 UI、不排空队列、不对齐 bank、不改变 `mainSessionId`。

---

## 八、模块切分（src/plugin）

1. `runtime.ts`：按 session 绑定的配置发现/合并/校验、运行时注册表、健康探测与运维日志。
2. `tool.ts`：单工具注册、有限 schema、审批、局部 meta 派发、召回 port。
3. `url.ts`：`hindsight://` 协议注册与 caller-scoped resolve/locate/enumerate。
4. `recall-service.ts`：显式/被动召回的派发编排与内联结果。
5. `recall-host.ts`：原生 task/write 预检、分叉会话交接、投递观察与 steering。
6. `lifecycle.ts`：会话生命周期、压缩前锚点、默认被动触发。
7. `recall.ts`：programmatic/judge 内联召回与围栏渲染。
8. `legacy-judge.ts`：仅 legacy 车道使用的 omp judge/decomposer 绑定。
9. `ui/**`：状态、Sheet、消息渲染器。
10. `index.ts`：按序装配；factory 每个会话都会跑，但只注册无状态能力。

---

## 九、验收线

- `bun run verify`：`tsc -p tsconfig.json`、`bun run ssot:verify` 与全部**离线**测试（config、direct、tool、recall-host、recall-service、recall-triggers、url-search、decision-paths、core-foundation、rank、adapter-layer、prompt-pack）。
- `npm pack --dry-run --json` 必须包含 `hindsight.schema.json`、`ssot/spec.ts`、`src/index.ts`、`packs/default/pack.json`，且不包含 `tests/`、`docs/`、`agents/`、`ssot/check.ts`、`ssot/gen.ts`。
- 外部 SystemOne HTTP（`tests/decision-unit.test.ts`）与真实 Hindsight 容器（`tests/container-integration.test.ts`）是显式 opt-in，不进入默认 `verify`。
- 禁止：往 core 传 chat transcript、把召回写成 user role、注册第二把工具、复活 `pathMapping`、用假 judge 替代可用性诊断。
