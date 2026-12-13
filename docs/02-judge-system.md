# 直接规划、legacy 判定系统与提示词资源包

`omp-hindsight` 对外只有一个工具：

```ts
hindsight({
  action?, intent?, target?, content?, file?, query?, id?,
  lookupName?, name?, sourceQuery?, parentId?, tags?, refresh?
})
```

默认路径不调用插件 judge：`action` 由调用模型直接给出，自然语言输入由确定性解析器处理。只有显式选择 `routingMode:"judge"`（或 `recallMode:"judge"`）时，才装载 omp 原生判定模型与提示词包。

本文档说明三件事：直接规划如何工作、自然语言兼容车道如何收敛、legacy judge 的题目与隔离边界。

---

## 一、显式动作优先

`action` 一旦出现：

- 它在所有 `routingMode` 下都绕过分类；
- 未知 action 由有限 schema 直接拒绝，绝不回落 `intent`；
- 只允许该动作在 `TOOL_ACTIONS` 中登记的字段；
- 必填替代项（例如 `retain` 的 `content` XOR `file`、`knowledge_base.page_update` 至少一个补丁字段、`document.delete` 的 `id` 或文档叶子）由 SSOT 派生校验；
- `id` 与 target 叶子同时出现时必须一致；冲突直接给 hint；
- 读/写库授权、`retain.autoTarget`、只读子代理与只读库都在纯规划阶段完成。

直接动作从不进入解构器，也不会被改写为另一套“运行时动作 ID”。`ToolActionId = keyof typeof TOOL_ACTIONS` 是所有可执行动作的唯一身份；HTTP、URL、meta、recall、noop 只是同一动作表上的 disposition 子集。

### 审批

`approvalForPlan` 使用与执行相同的不可变策略快照：

- `read`：元数据、资源读取、声明式综合、programmatic/judge 内联召回；
- `exec`：一切变更动作、可能变更的 legacy 自然语言；
- `recallMode:"subagent"` 的外层召回会派生原生任务，按 `exec` 保守处理。

审批阶段不做网络、模型、文件 stat 或执行。执行时若配置/session generation 已变，返回 `policy_changed`，不产生副作用。

---

## 二、自然语言兼容车道

自然语言不是主要交互方式，但仍然可用。解析顺序是固定且可审计的：

1. **本地 meta 问句**：精确识别帮助、状态、库清单、配置、队列等中英文问句 → 本地读取，不发 HTTP、不调 judge。
2. **规范命令 token**：`recall <q>`、`reflect <q>`、`knowledge_base.search <q>` → 对应动作；缺少 query 返回 `missing_query`。
3. **完整门牌读取**：`hindsight://…` + 明确读取语气 → `read`。
4. **普通沉淀**：显式 `content`/`file` + 兼容 target + 普通写入/未指定意图 → `retain`。正文原样传递，不做解构或脚手架猜测。
5. **可辨识的变更/复合请求**：没有类型化必填槽位时，返回一条可直接照抄的显式 action 示例，而不是猜测执行。
6. **其余自由提问**：按召回查询原样处理。

裸检索动词（“查一下”“帮我找找”“recall”“search”）返回 `missing_query`。本地改写请求（“帮我把这个函数改成异步的”）不会被误判为记忆召回。

### 示例

```json
{"action":"recall","query":"为什么索引迁移需要两遍？","target":"team"}
```

```json
{"action":"retain","target":"vault","file":"papers/结果.pdf"}
```

```json
{"action":"knowledge_base.page_update","target":"team","lookupName":"旧页","name":"新页","parentId":null,"refresh":true}
```

自然语言：

```text
recall 为什么索引迁移需要两遍？
查一下向量索引的编译开关
把这个结论存进 vault：写前必须校验 bank ACL
```

每个显式写入都用独立调用；类型化 payload 绝不被拆到多个操作里。legacy 复合路径若中途取消，会按顺序报告每个成功/失败/未尝试步骤及原因，不自动重放已成功的写入。

---

## 三、模式矩阵

| 输入 | `direct` | `hybrid` | `judge` |
|---|---|---|---|
| 显式 `action`、明确 meta/帮助 | 直接 | 直接 | 直接 |
| 意图 + content/file + 兼容目标 | 确定性 retain | 确定性 retain | 旧分类器 + 共享 ACL |
| 已知读取命令或无前缀检索问句 | 直接路由 | 字面/显式读取直连，模糊文本交分类器 | 旧分类器 |
| 模糊变更/复合输入 | 类型化提示 | 旧分类器/解构器 | 旧分类器/解构器 |
| 已解析 `recall` | 配置的召回引擎 | 同上 | 同上 |

分类只影响自然语言/legacy 输入；显式动作在任何模式下都不分类。

---

## 四、legacy judge 车道

以下内容只在 `routingMode:"judge"` 或 `hybrid` 落到旧分类器时发生。`recallMode:"judge"` 另外启用旧的重排与注入审查。

### 1. 解构器

入口先判定 `intent_cardinality`：

- `atomic` → 直接进入 `action_family`；
- `composite` → 交给 `decomposerRole`（默认 `smol`）输出严格 JSON `{ steps: [{ command, payload, target }] }`，把操作动词与长正文物理分开。

解构失败回退本地切分；任何载荷只附加到最后一个步骤。长代码/正文从不进入 judge 状态。

### 2. 题目与选项

静态题目与选项由 `JUDGE_QUESTIONS` 登记，题面与判据在 `packs/default/judge/<question>.md`：

| 题目 | 选项 | 条件 |
|---|---|---|
| `intent_cardinality` | `atomic` / `composite` | 总是 |
| `action_family` | `memory_query` / `memory_retain` / `knowledge_base` / `mental_model` / `operation_view` / `none` | 总是 |
| `retrieval_depth` | `recall` / `reflect` | `memory_query` |
| `retain_source` | `inline` / `reference` / `session` | `memory_retain` |
| `knowledge_base_action` | `tree` / `search` / `get` / `page_create` / `page_update` / `page_delete` / `folder_create` | `knowledge_base` |
| `mental_model_action` | `list` / `get` / `create` / `refresh` / `delete` | `mental_model` |
| `operation_action` | `list` / `get` / `cancel` / `delete_document` | `operation_view` |
| `target_bank` | 配置的库列表 | 需要选库且多于一个候选 |
| `inject_decision` | `inject` / `skip` | legacy 被动注入 |

`candidate_rerank` 是动态题：候选本身构成选项，只存在于 legacy judge 召回车道，不属于静态包完整性检查。

### 3. 状态投影与隔离

每个判定点只看到完成该判定所需的最小状态：

- `action_family`：纯净命令、是否带 payload/file、显式 target、库摘要（id/access/retain mode/description）、运行环境；
- 特化题：命令 + 已确认族系 + 必要 target；
- `target_bank`：命令、已锁定写动作、候选库摘要；
- `candidate_rerank`：查询、任务上下文、候选的 `index/bank/summary`；
- `inject_decision`：触发、查询、任务上下文、本会话已注入状态、候选摘要与分数。

严禁包含：长代码/文档全文、完整聊天历史、未召回库内容、密钥、无关族系选项。完整矩阵由 `CONTEXT_PROJECTIONS` 生成在 `docs/generated/runtime.md`。

### 4. 模型绑定

legacy 绑定与 omp 原生 judge 一致：

```ts
const judge = resolveJudge({
  settings,
  registry: ctx.modelRegistry,
  sessionModel: ctx.model,
  sessionId: ctx.sessionManager.getSessionId(),
  purpose: "hindsight",
  onUsage: journalJudgmentUsage(ctx.sessionManager),
});
const result = await judge.judge({ state, questions });
```

它使用宿主配置的 `modelRoles.judge`（System One 决策模型），不自行发起 `systemone` HTTP，也不保存密钥。判定模型对结构化选项打分，不逐字生成，因此没有自回归意义上的“首尾偏好”。

### 5. 选择失败与降级

- 低于 `judgeAmbiguousConfidence` → 视为歧义，返回 `unresolved_intent` 或 `ambiguous_bank`，不硬猜。
- 选项不在登记范围 → 直接报错（INV-4），不把模型输出当作新动作。
- 缺答案、超时、judge 不可用 → 工具返回明确诊断；默认路径不会悄悄退回猜测。
- `recallMode:"off"`、配置非法、库禁用、宿主策略拒绝都支配任何 fallback；不会为了“完成任务”改走另一个引擎。

---

## 五、提示词资源包

legacy judge 的题面、判据、解构器系统提示、重排说明与工具文案都在 Markdown 中：

| 层级 | 路径 | 作用域 |
|---|---|---|
| 内置 | `packs/default/` | 随包分发 |
| 用户全局 | `~/.omp/agent/hindsight-prompts/` | 机器级共享 |
| 项目 | `<cwd>/.omp/prompts/hindsight/` | 当前工作区 |
| 显式 | `promptPack` 配置 | 指定路径或包名 |

合并按文件进行：项目只覆盖要改的文件，其余回退内置。内置包在加载期自检：SSOT 登记的静态题目必须有题面，静态选项必须有判据；缺题直接报错，不会带着半套判据上线。

直接路径不读这些文件；`guidance/tool_description.md` 与 `guidance/retain_nudge.md` 可以独立加载，不触发 judge 完整性检查。

---

## 六、动作与返回路径

完整动作表、字段适用性、必填替代项与成功返回路径由 SSOT 生成在：

- [`docs/generated/operations.md`](generated/operations.md)
- [`docs/generated/runtime.md`](generated/runtime.md)

几个关键约定：

- `recall`/`reflect`/`knowledge_base.search` 的显式形式要求非空 `query`；
- `retain` 恰好一个非空 `content` 或 `file`，可选 document `id` 与 `tags`；
- `document.delete`、`operation.get/cancel` 接受 ID 或对应叶子；
- `knowledge_base.get/page_delete/page_update`、`mental_model.*` 接受 ID、叶子或精确 `lookupName`；
- `read` 接受任意已登记门牌；
- `meta.*` 与 `nothing` 不产生 HTTP。

每个返回门牌都必须能归一化回注册路由（INV-2）；没有注册路由的“成功”视为缺陷。
