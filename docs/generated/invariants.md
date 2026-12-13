# 不变量

> 由 `ssot/gen.ts` 从 `ssot/spec.ts`（SPEC_VERSION 3.0.0）生成，不要手改。
> 源切片：`INVARIANTS`


| 编号 | 约束 | 检查方式 |
| --- | --- | --- |
| INV-1 | Every executable action has one typed identity, slots, effect, disposition and return route | TOOL_ACTIONS is total and legacy judge IDs map into it |
| INV-2 | Every tool-returned artifact has a registered canonical route | Each TOOL_ACTIONS return normalizes to PATH_ROUTES |
| INV-3 | Every write is bound to one explicitly resolved eligible bank and target | Write planner/executor rechecks bank, leaf, access and retain policy before effects |
| INV-4 | Legacy judges choose only declared options; default routes invoke no plugin judge | Decision validation uses JUDGE_QUESTIONS; default import/runtime tests forbid judge initialization |
| INV-5 | All config keys, enum values, array items, ranges and migrations are registered | Parser derives validation from CONFIG_KEYS and merges normalized layers before defaults |
| INV-6 | Every subagent is write-denied and recall children are anti-recursion guarded | Subagent guard precedes payload IO; before_subagent_spawn blocks recall descendants from spawning more recall tasks |
| INV-7 | Passive failures are visible diagnostics and never interrupt the main turn; denial/abort never bypass policy | Lifecycle/dispatch journals one precise outcome and does not fall back after denial or cancellation |
| INV-8 | Route metadata declares actual visibility and mutability; scheme default is conservatively mutable | Every resolved InternalResource carries PATH_ROUTES immutable/scope; host presentation semantics only |
| INV-9 | Dependencies flow entry → adapter → core; core imports no omp host API | MODULES and implementation import graph contain no reverse edge |
| INV-10 | Observation scopes are required and never silently defaulted | Merged config validation rejects missing banks[].retain.scopes |
| INV-11 | One strict finite wire shape decodes to explicit actions or the four-key legacy form | TOOL_PARAMETERS is finite; ActionInputFields enforces required alternatives and rejects inapplicable fields |
| INV-12 | Long payload text, file bytes and chat transcripts never enter legacy judge context | All legacy projections forbid payload_text/full_chat_transcript; direct payloads bypass classification |
| INV-13 | Failures provide meaningful diagnosis and a directly usable repair action | Every HINT_TEMPLATES entry has scenario, diagnosis and suggestedAction |
| INV-14 | No chat transcript export, history synchronization, or pathMapping revival | Retain never writes intent/transcript/instructions; no file watcher or pathMapping implementation |
| INV-15 | Defaults perform zero plugin judge and zero startup memory retrieval | routingMode=direct, recallMode=subagent, passiveTriggers=[post-compaction], retainNudge=false |
| INV-16 | Only configured post-compaction is passive by default; optional lanes are explicit opt-ins | No startup/switch/context/turn-end retrieval without matching passiveTriggers |
| INV-17 | Reservations are synchronous and idempotent per owner, branch and compaction anchor | Request key includes owner/boundary/generation; compaction key includes exact committed event ID |
| INV-18 | Passive recall delivery is custom-attributed to the agent in its owning session | RECALL_FENCE.role=custom; no synthetic user messages or duplicate summaries |
| INV-19 | Delegation uses a true conversation fork, including after compaction, and the native omp modelRoles chain | before_subagent_spawn stages SessionManager.forkFrom; recallModelRole resolves memory then smol then inherited model |
| INV-20 | recallMode=off, invalid config, disabled banks and policy denial dominate every engine fallback | Recall disabled returns recall_disabled without agent, programmatic or judge execution |
