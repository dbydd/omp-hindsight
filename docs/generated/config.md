# 配置键

> 由 `ssot/gen.ts` 从 `ssot/spec.ts`（SPEC_VERSION 3.0.0）生成，不要手改。
> 源切片：`CONFIG_KEYS`


日常配置只需看「核心配置」与「Bank 配置」；其余均可选，旧版键仅在显式切回 legacy 模式时生效。

## Precedence

Normalize each layer independently, canonical key wins within a layer, project normalized explicit values win over global, merge keyed banks and objects, replace ordinary arrays, then apply defaults once to the merged result.

## 核心配置

| 键 | 作用域 | 类型 | 必填 | 默认值 | 取值约束 | appliesTo | deprecated | migration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `$schema` | global | string | 可选 | — | 可选 JSON Schema 路径或 URL，供编辑器与 Agent 补全校验 | editor | — | — |
| `baseUrl` | global | string | 必填 | — | — | connection | — | — |
| `apiKeyEnvVar` | global | string | 可选 | HINDSIGHT_API_KEY | — | connection | — | — |
| `enabled` | global | boolean | 可选 | true | false 时插件静止，不注册工具与路由 | plugin | — | — |
| `routingMode` | global | string | 可选 | direct | Typed actions always bypass classification.<br>direct \| hybrid \| judge | legacy-intent | — | — |
| `recallMode` | global | string | 可选 | subagent | subagent \| programmatic \| judge \| off | recall-engine | — | Legacy cadence values migrate to passiveCadence/passiveTriggers and never become normalized engines. |
| `passiveTriggers` | global | string[] | 可选 | `post-compaction` | Empty means explicit-only.<br>post-compaction \| context \| turn-end | passive | — | — |
| `passiveCadence` | global | string | 可选 | every-turn | every-turn \| every-n-turns | context/turn-end | — | — |
| `retainNudge` | global | boolean | 可选 | false | — | main-only-reminder | — | — |

## Recall 子代理

| 键 | 作用域 | 类型 | 必填 | 默认值 | 取值约束 | appliesTo | deprecated | migration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `recallModelRole` | global | string | 可选 | memory | omp modelRoles 角色名（默认 memory → smol → 继承当前模型）、"inherit"，或精确 provider/model-id | subagent | — | — |
| `recallEffort` | global | string | 可选 | — | lo \| med \| hi；宿主开启 task.enableEffort 时透传 | subagent | — | — |
| `recallSearchHints` | global | string[] | 可选 | — | 可选检索提示词，随任务说明传给寻记忆子代理 | subagent | — | — |
| `recallFallback` | global | string | 可选 | programmatic | 原生子代理不可用时的回退策略（绝不回落到 judge）<br>programmatic \| diagnostic | subagent | — | — |
| `recallBudget` | global | string | 可选 | mid | low \| mid \| high | recall | — | — |

## Bank 配置

| 键 | 作用域 | 类型 | 必填 | 默认值 | 取值约束 | appliesTo | deprecated | migration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `banks` | global | json | 必填 | — | — | bank-list | — | — |
| `banks[].id` | bank | string | 必填 | — | 唯一短名，资源树与 judge 选项都用它 | bank | — | — |
| `banks[].enabled` | bank | boolean | 可选 | true | false 时该库完全不被加载：不建、不查、不写，资源树里也看不到 | bank | — | — |
| `banks[].bankId` | bank | string | 必填 | — | 支持 ${ROLE} 占位符 | bank | — | — |
| `banks[].description` | bank | string | 可选 | — | 业务职责描述，供主代理与检索子代理选库时作为证据 | bank | — | — |
| `banks[].access` | bank | string | 可选 | read-write | read \| read-write | bank | — | — |
| `banks[].recall.enabled` | bank | boolean | 可选 | true | — | bank | — | — |
| `banks[].recall.maxTokens` | bank | number | 可选 | 1200 | — | bank | — | — |
| `banks[].recall.coldStart` | bank | string | 可选 | recall | mental-models \| recall \| off | bank | — | — |
| `banks[].recall.tags` | bank | string[] | 可选 | — | — | bank | — | — |
| `banks[].recall.tagsMatch` | bank | string | 可选 | any_strict | any \| any_strict \| all \| all_strict \| exact | bank | — | — |
| `banks[].retain.mode` | bank | string | 可选 | manual | manual \| decision \| auto \| off | bank | — | — |
| `banks[].retain.scopes` | bank | json | 必填 | — | observationScopes，不允许留空：常用 "per_tag" \| "combined" \| "all_tags" \| "all_tags_strict"，或非空标签组列表 string[][] | bank | — | — |
| `banks[].retain.constantTags` | bank | string[] | 可选 | `harness:omp` | — | bank | — | — |
| `banks[].retain.autoTarget` | bank | boolean | 可选 | true | false 时该库不作为写操作的自动选库候选，仅在显式给出 target 时允许写入 | bank | — | — |

## 高级配置

| 键 | 作用域 | 类型 | 必填 | 默认值 | 取值约束 | appliesTo | deprecated | migration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `timeoutMs` | global | number | 可选 | 30000 | 毫秒，HTTP 单次请求上限；0 为无限等 | client | — | — |
| `promptPack` | global | string | 可选 | default | 提示词资源包名称或本地相对/绝对路径 | prompt-pack | — | — |
| `autoRecallTypes` | global | string[] | 可选 | `world`<br>`experience`<br>`observation` | 自动召回的事实类型清单：world \| experience \| observation | recall | — | — |
| `recallPreferObservations` | global | boolean | 可选 | true | — | recall | — | — |
| `recallQueryPreamble` | global | string | 可选 | omp coding task memory lookup. | — | recall | — | — |
| `retryQueueMaxAttempts` | global | number | 可选 | 5 | 离线重试上限，超限移入 failed | retry-queue | — | — |
| `defaultRole` | global | string | 可选 | — | — | bank-template | — | — |
| `logLevel` | global | string | 可选 | info | debug \| info \| warn \| error | diagnostics | — | — |
| `locale` | global | string | 可选 | auto | UI 与运行时提示语言（auto 按 OMP_HINDSIGHT_LOCALE / LC_ALL / LC_MESSAGES / LANG 自动检测，默认英文）<br>auto \| en \| zh | i18n | — | — |

## 旧版兼容配置

| 键 | 作用域 | 类型 | 必填 | 默认值 | 取值约束 | appliesTo | deprecated | migration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `retainContent` | global | json | 可选 | — | Reserved; accepted without implementing content shaping. | reserved-inert | — | — |
| `toolFilter` | global | json | 可选 | — | Reserved; accepted without implementing content shaping. | reserved-inert | — | — |
| `strip` | global | json | 可选 | — | Reserved; accepted without implementing content shaping. | reserved-inert | — | — |
| `recallTriggers` | global | string[] | 可选 | — | Legacy trigger spellings migrate to passiveTriggers. | deprecated | 是 | — |
| `recallInSubagents` | global | boolean | 可选 | false | Only legacy context/turn-end inline programmatic retrieval in ordinary children; never seeker injection, child compaction, or spawning. | legacy-inline | — | — |
| `recallContextTurns` | global | number | 可选 | 4 | 取样最近几轮对话作为任务上下文；每轮每种已配置角色各取最新一条 | legacy-inline | — | — |
| `recallContextRoles` | global | string[] | 可选 | `user`<br>`assistant`<br>`tool` | 任务上下文取样哪些角色：user \| assistant \| tool \| toolResult | legacy-inline | — | — |
| `recallContextStrategy` | global | string | 可选 | adaptive | adaptive \| user_only | legacy-inline | — | — |
| `recallDebounceTurns` | global | number | 可选 | 3 | 连续无焦点位移跳过刷库的轮数，0为不防抖 | legacy-inline | — | — |
| `recallMaxQueryChars` | global | number | 可选 | 2000 | — | legacy-inline | — | — |
| `recallIntentMaxChars` | global | number | 可选 | 800 | 意图句进查询前的截断长度 | legacy-inline | — | — |
| `recallSignatureMaxChars` | global | number | 可选 | 600 | 报错指纹进查询前的截断长度 | legacy-inline | — | — |
| `recallTurnSampleChars` | global | number | 可选 | 12000 | 每轮消息取样尾段字符数 | legacy-inline | — | — |
| `recallTopK` | global | number | 可选 | 8 | 每轮最多召回条数 | legacy-inline | — | — |
| `recallRerankCandidateLimit` | global | number | 可选 | 20 | 送进 judge 重排的候选上限；判定答案空间随候选数线性变大 | legacy-judge | — | — |
| `recallAntiPatternLimit` | global | number | 可选 | 5 | 反向踩坑通道最多注入条数 | legacy-inline | — | — |
| `recallPreviewChars` | global | number | 可选 | 600 | 候选与命中事实的摘要长度 | legacy-inline | — | — |
| `recallTimeoutMs` | global | number | 可选 | 10000 | 自动召回单次检索超时毫秒；0 为无限等 | legacy-inline | — | — |
| `recallEveryNTurns` | global | number | 可选 | 5 | passiveCadence=every-n-turns 时生效 | context/turn-end | — | — |
| `recallMinIntervalMs` | global | number | 可选 | 10000 | 两次 recall 的最小间隔毫秒 | context/turn-end | — | — |
| `injectTimeoutMs` | global | number | 可选 | 15000 | 异步 recall 路径的总超时毫秒，超时放弃本轮注入；0 为无限等 | context/turn-end | — | — |
| `recallAntiPatternGuard` | global | boolean | 可选 | true | true 时启用反向踩坑熔断通道 | legacy-inline | — | — |
| `recallRerankJudge` | global | boolean | 可选 | true | 候选重排时使用 judge 打分；关掉则直接按各库检索得分取前 K 条 | legacy-judge | — | — |
| `recallInjectJudge` | global | boolean | 可选 | true | 注入前先判一次 inject_decision；关掉即任何非空召回都注入 | legacy-judge | — | — |
| `recallProgrammaticMinSharedTerms` | global | number | 可选 | 0 | 无 judge 注入审查时，候选必须与查询共享的实词锚点个数；0 为不过滤 | legacy-inline | — | — |
| `recallInjectMinConfidence` | global | number | 可选 | 0.55 | judge 认为该注入的置信度下限；低于它不是改判跳过，而是回落按重排分数决定 | legacy-judge | — | — |
| `recallInjectPosition` | global | string | 可选 | append | append \| prepend；注入消息在待发送序列里的位置 | legacy-inline | — | — |
| `persistDisplay` | global | boolean | 可选 | true | prompt 触发的召回是否作为持久消息留在会话里；false 则只进模型上下文 | legacy-inline | — | — |
| `judgeAmbiguousConfidence` | global | number | 可选 | 0.35 | 判定答案低于此置信度视为歧义，按 FAILURE_MODES 降级而不是硬猜 | legacy-judge | — | — |
| `decomposerRole` | global | string | 可选 | smol | 用于入口长意图解构与切分的 omp 模型角色 | legacy-judge | — | — |
