# 运行时机制

> 由 `ssot/gen.ts` 从 `ssot/spec.ts`（SPEC_VERSION 3.0.0）生成，不要手改。
> 源切片：`RECALL_LAYERS`、`QUEUE_*`、`JUDGE_QUESTIONS`、`CONTEXT_PROJECTIONS`、`TOOL_PARAMETERS`、`MODULES`


## 工具参数（TOOL_PARAMETERS）

| 参数名 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `action` | string | 否 | Canonical explicit action ID. When supplied, it takes precedence over intent. |
| `intent` | string | 否 | Legacy natural-language intent; required only when action is omitted. |
| `content` | string | 否 | Optional large text body; isolated from legacy classification. |
| `file` | string | 否 | Optional local file path read directly by the plugin. |
| `target` | string | 否 | Optional bank short name or registered hindsight:// target. |
| `query` | string | 否 | Nonblank retrieval or synthesis query. |
| `id` | string | 否 | Document, node, model, or operation ID. |
| `lookupName` | string | 否 | Exact current node name within the selected bank. |
| `name` | string | 否 | New page, folder, or mental-model name. |
| `sourceQuery` | string | 否 | Source query used to create or refresh an entity. |
| `parentId` | string\|null | 否 | Parent node ID; null moves a page to root. Omission leaves it unchanged. |
| `tags` | string[] | 否 | Tags; an explicit empty array clears tags. |
| `refresh` | boolean | 否 | Refresh the backing model after patching a knowledge page. |

## recall 分层

| 层 | 名称 | 来源 | 触发 | 成本 | 执行预算 |
| --- | --- | --- | --- | --- | --- |
| L1 | 默认被动 | `native-subagent` | `post-compaction` | native-task | `harness-managed` |
| L2 | 可选被动 | `configured-engine` | `context\|turn-end` | configured-engine | `none` |
| L3 | 显式 | `tool-or-command` | `explicit` | configured-engine | `none` |

## 注入围栏

- 角色：`custom`
- 围栏：`<hindsight_memories>` … `</hindsight_memories>`
- 前言键：`recall.preamble`

## 队列

状态：`queued`、`retrying`、`sent`、`failed`

| 起点 | 事件 | 终点 |
| --- | --- | --- |
| `queued` | `submit` | `retrying` |
| `retrying` | `ack` | `sent` |
| `retrying` | `retry` | `queued` |
| `retrying` | `reject` | `failed` |
| `failed` | `manual_retry` | `queued` |

## judge 决策点

Static questions below are pack-required. `candidate_rerank` is dynamic and separate.

| 问题 | 选项来源 | 提问条件 |
| --- | --- | --- |
| `intent_cardinality` | `atomic`<br>`composite` | 总是提问 |
| `action_family` | `memory_query`<br>`memory_retain`<br>`knowledge_base`<br>`mental_model`<br>`operation_view`<br>`none` | 总是提问 |
| `retrieval_depth` | `recall`<br>`reflect` | `action_family` ∈ {memory_query} |
| `retain_source` | `inline`<br>`reference`<br>`session` | `action_family` ∈ {memory_retain} |
| `knowledge_base_action` | `tree`<br>`search`<br>`get`<br>`page_create`<br>`page_update`<br>`page_delete`<br>`folder_create` | `action_family` ∈ {knowledge_base} |
| `mental_model_action` | `list`<br>`get`<br>`create`<br>`refresh`<br>`delete` | `action_family` ∈ {mental_model} |
| `operation_action` | `list`<br>`get`<br>`cancel`<br>`delete_document` | `action_family` ∈ {operation_view} |
| `target_bank` | 配置的 bank 列表 | `action_family` ∈ {memory_query, memory_retain, knowledge_base, mental_model, operation_view} |
| `inject_decision` | `inject`<br>`skip` | 总是提问 |

| 问题 | 选项来源 | 提问条件 |
| --- | --- | --- |
| `candidate_rerank` | dynamic candidate criteria | recall judge lane only |

## 上下文组合与隔离矩阵（CONTEXT_PROJECTIONS）

| 决策点 | 阶段 | 焦点 (Focus) | 事实 (Ground Truth) | 严禁包含 (Forbidden) |
| --- | --- | --- | --- | --- |
| `intent_cardinality` | gatekeeper | `intent`<br>`has_file_or_content` | — | `full_history`<br>`bank_contents`<br>`detailed_schemas` |
| `action_family` | tier1 | `command`<br>`has_payload`<br>`explicit_target` | `available_banks`<br>`environment` | `payload_text`<br>`full_history`<br>`detailed_schemas` |
| `retrieval_depth` | tier2 | `command` | `confirmed_family:memory_query` | `write_options`<br>`bank_secrets`<br>`payload_text` |
| `retain_source` | tier2 | `command`<br>`has_payload`<br>`has_file` | `confirmed_family:memory_retain` | `query_options`<br>`payload_text` |
| `knowledge_base_action` | tier2 | `command`<br>`explicit_target` | `confirmed_family:knowledge_base` | `memory_query_options`<br>`full_history` |
| `mental_model_action` | tier2 | `command` | `confirmed_family:mental_model` | `knowledge_base_options`<br>`memory_query_options` |
| `operation_action` | tier2 | `command` | `confirmed_family:operation_view` | `content_options`<br>`payload_text` |
| `target_bank` | tier3 | `command`<br>`action` | `available_banks` | `read_options`<br>`payload_text` |
| `candidate_rerank` | tier3 | `query`<br>`task_context` | `candidates:index,bank,summary` | `full_document_text`<br>`unretrieved_banks` |
| `inject_decision` | recall | `trigger`<br>`query`<br>`task_context`<br>`injected_this_session` | `candidates`<br>`candidate_scores` | `full_document_text`<br>`full_chat_transcript`<br>`unretrieved_banks` |

## 标准化回执规范（RECEIPT_TEMPLATES）

| 类型 | 摘要说明 | 必需字段 |
| --- | --- | --- |
| `retain` | Asynchronously submitted decision or fact for retention | `bank`<br>`payloadKind`<br>`operationId`<br>`resourcePath` |
| `recall` | Recalled relevant facts and evidence chunks | `matchCount`<br>`facts`<br>`chunkPaths` |
| `knowledge_page` | Knowledge page created or refreshed | `pagePath`<br>`sourceQuery`<br>`tags`<br>`operationId` |
| `delegated_recall` | Native seeker started, joined, or reused | `requestId`<br>`agentId`<br>`jobId`<br>`disposition` |
| `recall_dispatch` | Selected engine and trigger, or a precise skip reason | `engine`<br>`trigger`<br>`code`<br>`reason` |
| `recall_unavailable` | Delegation unavailable before launch; denial and abort never fall back | `reason`<br>`fallback` |
| `recall_disabled` | Recall disabled by config or missing configuration | `code`<br>`reason` |
| `ambiguous_target` | Bank or leaf target is ambiguous or conflicting | `target`<br>`reason` |
| `partial_outcome` | Some requested banks or operations failed | `reached`<br>`failed`<br>`reason` |

## 启发式引导规范（HINT_TEMPLATES）

| 异常场景 | 诊断原因 | 建议引导动作 |
| --- | --- | --- |
| `unresolved_intent` | Missing required action verb or ambiguous intent. | Provide an explicit intent with browse/search/create/retain keywords. |
| `ambiguous_bank` | Multiple banks configured but write operation did not specify target bank. | Specify target bank using `target: '<bank>'`. |
| `not_found` | Target resource or operation was not found. | Check existing resources with directory read or verify the resource ID. |
| `readonly_subagent_guard` | Write operation blocked in readonly subagent environment. | Pass content or findings back to main session to execute the write. |
| `offline_queued` | Remote Hindsight instance temporarily offline; payload saved to local retry queue. | Payload is queued in local filesystem and will automatically retry in background. |
| `recall_disabled` | Recall is disabled; no engine or fallback may run. | Enable recall in config or explicitly reflect instead. |
| `agent_unavailable` | Native seeker delegation is unavailable before launch. | Inspect role discovery/job-manager diagnostics; use the configured programmatic fallback only when permitted. |
| `policy_denied` | Host policy denied recall or task admission. | Ask the operator to grant the required task policy; do not retry through another engine. |
| `ambiguous_target` | The target does not identify exactly one eligible bank and leaf. | Supply a canonical bank short name and exact leaf or ID. |
| `partial_outcome` | Some banks or operations did not complete. | Inspect reached/failed banks and retry only the failed scope. |
| `recursion_guard` | A Hindsight seeker cannot spawn children. | Return evidence to the owning main session instead. |
| `policy_changed` | The configuration or caller scope changed after planning. | Issue a fresh hindsight call under the current policy. |

## 失败模式

| 场景 | 行为 | 可见位置 |
| --- | --- | --- |
| `hindsight-unreachable` | recall 跳过；retain 只入队 | hindsight://plugin/config + 状态条 |
| `reflect-timeout-or-5xx` | 页搜索 → observations recall，共用 injectTimeoutMs | hindsight://plugin/operations |
| `judge-unavailable` | 工具报错，不降级猜测 | 工具返回值 |
| `queue-corrupt-entry` | 跳过该条并记失败，不阻塞其他 | hindsight://plugin/queue |
| `retry-timeout` | 离线重试超限移至 failed 目录，不阻塞新任务 | hindsight://plugin/queue |
| `config-invalid` | 插件静止，不注册工具与路由 | 状态条 unhealthy |
| `path-mapping-miss` | 叶只渲染库内信息，不报错 | 文档叶正文 |

## 模块

| 模块 | 层 | 职责 |
| --- | --- | --- |
| `spec` | core | 本文件；一切常量的唯一来源 |
| `config` | core | 两级配置合并、按 CONFIG_KEYS 校验、密钥打码 |
| `client` | core | Hindsight HTTP 客户端：超时、重试、取消 |
| `paths` | core | PATH_ROUTES 路由匹配、参数解码、pathMapping 反解本地路径 |
| `render` | core | 各路由的文档渲染（列表分页、叶正文、引用行） |
| `queue` | core | QUEUE_* 状态机、原子 rename claim、恢复 |
| `shaping` | core | Reserved content-shaping compatibility knobs; inert |
| `judge` | core | Legacy lazy judgment only; no plugin judge on default routes |
| `direct` | core | Pure typed/intent planning, target provenance, and conservative approval |
| `ops` | core | Execute ToolActionId HTTP dispositions and return typed receipts |
| `slots` | core | Materialize ActionInputFields for typed and legacy requests |
| `decomposer` | core | Legacy-only decomposition behind an explicit port |
| `payload` | core | Exact typed retain payload loading and magic/file semantics |
| `plugin/runtime` | adapter | Caller-scoped runtime binding, immutable config generation, and journal |
| `recall-service` | adapter | Async native delegation and owner-scoped dispatch without scheduler state |
| `recall-host` | adapter | Native task/spawn hooks with true SessionManager.forkFrom conversation forks |
| `legacy-judge` | adapter | Lazy omp judge/decomposer host bindings for legacy lanes |
| `retain` | adapter | flush 时机表、pending 标记、tool entry 入队 |
| `delivery` | adapter | Hindsight HTTP 异步提交端，离线时写入本地 retry-queue 并在后台重试 |
| `tool` | entry | 单工具注册、审批级别、子代理只读 |
| `url` | entry | internal url handler 注册，委托 paths+render |
| `commands` | entry | slash 子命令（人用） |
| `ui` | entry | 状态条、recall 展示渲染 |
| `index` | entry | 扩展入口：装配上述模块（runtime 装配发生在这里） |
