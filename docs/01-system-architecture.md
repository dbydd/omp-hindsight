# Hindsight-OMP 插件架构与系统设计全景

`omp-hindsight` 是面向 `oh-my-pi`（omp）编码助手的长程记忆与知识库集成插件。它把自托管或云端的 Hindsight 记忆服务接入 Agent 工作流，但不把聊天流水账倾倒进记忆库：会话过程归 omp 的 `history://`，Hindsight 只保存提炼后的、可复用的知识与可核验的事实。

本文档描述 SPEC_VERSION 3.0.0 的实际架构：一个强类型工具、一棵只读资源树、一条基于原生 omp `task` 的检索链路，以及它们之间的生命周期与证据契约。

---

## 一、系统解决的两个问题

1. **跨会话知识无法稳定沉淀与查阅**
   Agent 在会话 A 中读论文、推导架构约束、确认回滚条件；会话 B 中如果这些结论只散落在本地 Markdown，模型无法以语义化、可引用的方式重新找到它们。

2. **记忆工具面膨胀导致决策瘫痪**
   平铺十几个 `hindsight_recall`、`hindsight_reflect`、`hindsight_kb_*` 工具会吞掉大量上下文，并让模型在编码任务中避开记忆工具。本插件把操作面收敛为一个 `hindsight` 工具，同时保留完整的底层能力。

核心手段：

- **资源虚拟文件化**：事实、文档、分块、附件、知识页、心智模型、运维任务都映射为 `hindsight://` 只读路径，Agent 用原生 `read`/`grep`/`find` 探索。
- **直接动作优先**：显式 `action` 不经过任何分类器；自然语言只走确定性解析或显式选择的 legacy 车道。
- **原生 task 检索委派**：真正需要多跳检索时，把任务交给一个从当前会话分叉的 omp 子代理；它拥有独立工具回合与父代理可见的库范围，父代理继续工作。

---

## 二、端到端交互

### 场景 1：直接类型化召回（默认路径，零 judge）

```text
Agent: hindsight({ action: "recall", query: "为什么索引迁移需要两遍？", target: "team" })
```

执行链：

1. wire 输入按有限 schema 解码为 `ExplicitActionInput`；
2. 纯规划器校验字段适用性、目标库与审批级别（subagent 模式下外层按 `exec` 保守处理）；
3. `recallMode:"subagent"` 时解析 owner session 与配置代际，通过 `SessionManager.forkFrom` 分叉当前会话，并预检原生 task/job manager；
4. `before_subagent_spawn` 返回 `{ model }`（`recallModelRole` → `smol` → 当前模型），启动一条 `task` 项，返回 `agent://<childId>` 与可选 `proc://<jobId>`；
5. 子代理在可见库内检索，最终以原生任务结果返回带 `hindsight://` 门牌的答案。

显式召回在调用者的工具回合内执行，不受被动空闲门禁限制。

### 场景 2：压缩前被动检索（默认唯一自动触发点）

```text
主会话即将压缩
  → session_before_compact（压缩前锚点）
  → SessionManager.forkFrom 分叉当前会话并落盘
  → before_subagent_spawn 解析模型并交给原生 task
  → 父会话压缩完成，得到新的摘要
  → 父代理收到一条 role:"custom"、attribution:"agent" 的句柄通知
  → 子代理完成后，终稿只作为原生任务结果交付一次
```

压缩前分叉让子代理看到压缩前的完整对话；即使宿主使用不透明的远端压缩，子代理也不依赖父会话压缩后的摘要。

启动、会话切换、上下文重建、普通工具结束、`turn-end` 都不会自动检索。需要时通过 `passiveTriggers` 显式开启 `context` 或 `turn-end`。

### 场景 3：父代理中途纠偏

```text
Parent: write({ path: "agent://<childId>", content: "沿着链接的分块看，并核对更新的来源。" })
```

运行中由原生 IRC 在安全边界投递；idle/parked 的非隔离 agent 可按宿主策略唤醒。检索子代理只在信息能改变父代理下一步时，用 `write` 向 `agent://<actualParentId>` 发一条早期证据或范围问题。它不会另发一份重复总结，也不会伪造 `role:"user"`。

### 场景 4：阅读完整知识链

```text
read("hindsight://vault")                                  # 库入口
read("hindsight://vault/recall?query=两遍迁移")             # 语义召回
read("hindsight://vault/facts/<fact-id>")                  # 事实正文
read("hindsight://vault/documents/<doc-id>/chunks/3")      # 来源分块
read("hindsight://vault/knowledge-base/pages/<page-id>")   # 结构化知识页
read("hindsight://vault/attachments/<id>.png")             # 原生图像字节
```

`locate` 只负责附件：按“连接 + 远端 bank + ID”缓存，返回安全本地路径给宿主解码。普通读取不落盘。

### 场景 5：显式沉淀

```text
hindsight({ action: "retain", target: "vault", file: "papers/结果.pdf", tags: ["paper"] })
```

payload 由插件直接读取（类型、magic bytes、Markdown 引用、脚手架拒绝），合并常量标签/前置标签/显式标签，要求配置的 `retain.scopes`，向 Hindsight 异步提交。远端不可达时写入本地队列，工具立即返回可追踪的回执。

---

## 三、模块与依赖

```
                 +------------------------------------------+
                 |            omp 宿主 (19.5.x)             |
                 |  tool registry / internal URLs / task    |
                 +-------------------+----------------------+
                                     |
        ┌────────────────────────────┼────────────────────────────┐
        ▼                            ▼                            ▼
  【entry】                    【adapter】                   【core / ssot】
  src/index.ts                 plugin/runtime.ts              core/direct.ts
  plugin/tool.ts               plugin/lifecycle.ts            core/ops.ts
  plugin/url.ts                plugin/recall-service.ts       core/slots.ts
  plugin/ui/**                 plugin/recall-host.ts          core/payload.ts
                                                              core/paths.ts
                               plugin/recall.ts               core/render.ts
                               plugin/legacy-judge.ts         core/client.ts
                                                              core/queue.ts
                                                              core/rank.ts
                                                              core/judge.ts (legacy)
                                                              ssot/spec.ts
```

依赖方向严格为 `entry → adapter → core`。`src/core/**` 与 `ssot/**` 不 import 任何 `@oh-my-pi/*`；适配层只消费 core 导出，不复制动作表或配置表。动作 ID 的唯一来源是 `ssot/spec.ts` 的 `TOOL_ACTIONS`；写入/读取、返回路径、审批与可见性都从它派生。

---

## 四、核心决策

### 1. 为什么单工具，而不是平铺工具？

- 平铺工具占用大量上下文，并让模型在“做正事”和“选记忆工具”之间反复权衡。
- 单工具只暴露有限字段；显式 `action` 让模型直接表达意图，底层不再需要猜测。
- 只有真正模糊的 legacy 输入才进入分类/解构，而这些能力按需动态装载，默认路径不付出 judge 成本。

### 2. 为什么默认零插件 judge？

- 默认 `routingMode:"direct"`、`recallMode:"subagent"`、`passiveTriggers:["post-compaction"]`。显式动作无需分类；压缩委派由原生 task 子代理检索，不需要插件自己的 judge、decomposer、reranker 或“后台助手 LLM”。这带来三个直接收益：

- 默认路径没有额外模型调用、没有提示词装载、没有判定延迟；
- 行为可预测：同样的显式输入在不同宿主模型下走同一条路径；
- 失败可诊断：缺角色、缺 job manager、宿主拒绝都会返回具体原因，而不是被 judge 猜测掩盖。

### 3. 为什么把检索交给原生子代理，而不是在父上下文里内联？

- 多跳检索会读入大量无关文本；放进父上下文会污染主任务与 prompt cache。
- 子代理通过 `SessionManager.forkFrom` 获得真实的既有消息前缀，不需要插件拼装“有界摘录”，也不会把整个 JSONL、凭据或工具元数据塞进新的系统提示。
- 原生 task 自带 job 管理、后台交付、`agent://` 通信与 idle/parked 生命周期；插件不另造轮子。
- 子代理与父代理工具对等；它只看到父代理可见的 bank，唯一的额外约束是防递归保护。没有自定义角色文件、搜索预算或 URL 正则防火墙。

### 4. 为什么写入用 Hindsight 原生异步 + 本地重试，而不是复杂队列？

Hindsight 支持 `async: true`：服务端在数十毫秒内返回 `202 Accepted` 与 `operation_id`，真正的分块、向量化与事实抽取在服务端后台完成。客户端不需要同步等待。本地 `.omp/retry-queue/` 只处理网络中断或远端离线，补发成功后删除；它不是分布式调度器，也不假装解决多进程一致性问题。

### 5. 为什么把会话历史与知识记忆正交切开？

把未清洗的聊天 JSONL 全量写入记忆库会带来“信息回音壁”：过时的错误尝试被反复召回，污染后续推理。omp 已经提供 `history://` 做逐字节回溯；Hindsight 只存论文、确认的架构决策、工程规约、心智模型与可核验事实。这是 INV-14 的一部分。

### 6. 为什么提示词在资源包里？

判据、解构器提示、重排指令与工具文案是调优对象，不是逻辑。它们存放在 `packs/default/`，按“内置 → 用户全局 → 项目 → 显式配置”逐文件合并。直接路径完全不加载 judge 提示词；只有 legacy 车道选择后才检查资源包完整性。

---

## 五、回执、证据与权限

- `DelegatedRecallReceipt` 记录 `requestId`、`agentId`、可选 `jobId` 与 `started|joined|reused`。工具只渲染真实分配的句柄，绝不把请求里的标签当作 ID。
- 内联结果使用真实 recall 回执；跳过/错误使用既有 hint/失败路径。`recall_disabled`、`policy_denied`、`agent_unavailable`、`ambiguous_target`、`partial_outcome` 都有独立诊断与修复建议。
- 显式 target 一旦给出，会贯穿解析、分类、物化、取数、队列与回执；`bank.id` 用于 URI，`bank.bankId` 用于服务端调用。
- 写入仍由核心 ACL 与 `banks[].access` 把关；检索子代理只额外受防递归约束，普通子代理的 native task 活动不被误伤。
- main-only 视图（queue、plugin/config、plugin/operations）在 resolve 时按调用方身份返回 not-found 语义文本，而非泄露内容。

---

## 六、与旧版本的兼容边界

- 四键 legacy 工具输入、旧配置键拼写、两个配置文件名、`banks/`/`vaults/` 别名、`:bank/kb`、附件索引与既有路由全部保留。
- legacy `recallMode` cadence 字符串迁移为 `passiveCadence`/`passiveTriggers`，绝不成为归一化后的引擎值。
- `routingMode:"judge"` 或 `recallMode:"judge"` 显式恢复旧判定/重排/注入行为；仅存在旧调优键不会自动启用付费 judge。
- `pathMapping` 已移除（INV-14），不再复活；会话历史不再导出或同步。
