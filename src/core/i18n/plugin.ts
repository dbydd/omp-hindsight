/**
 * plugin 层的双语目录（生命周期提示、队列与召回编排的用户可见文案）。
 *
 * 键集合由 `pluginEn` 推导，`pluginZh` 必须逐键齐全；新增文案只改本文件。
 */

export const pluginEn = {
  // ── 运行时装配与配置发现 ──────────────────────────────────
  "runtime.config.missing": [
    "The Hindsight plugin is not configured yet: neither config file exists.",
    "- Global: {global}",
    "- Project: {project}",
    "  (cwd = {cwd})",
    'At minimum: { "baseUrl": "http://…", "banks": [{ "id": "…", "bankId": "…", "retain": { "scopes": "per_tag" } }] }.',
  ].join("\n"),
  "runtime.config.invalid_header": "Hindsight config failed validation; the plugin stays idle:",
  "runtime.config.problem": "- `{key}`: {message}",
  "runtime.config.root_key": "<root>",
  "runtime.config.not_assembled": "The Hindsight runtime is not assembled (the session has not started yet).",
  "runtime.config.disabled": "enabled=false in the Hindsight config; the plugin stays idle as configured.",
  "runtime.config.write_failed": "Cannot parse the project config; nothing was written to {project}: {message}",
  "runtime.read_only_queue": "A read-only sub-session cannot enqueue retries.",
  "runtime.status.not_probed": "not probed yet",
  "runtime.status.no_runtime": "runtime not assembled",

  // ── 工具：参数、审批与回执 ────────────────────────────────
  "tool.provide_action": "provide an action or a nonblank intent",
  "tool.invalid_arguments":
    "Invalid arguments: provide `action` with its slots, or a nonblank `intent` with only content/file/target.",
  "tool.policy_changed":
    "This call was approved under config generation {approved}, but the current generation is {current}; a stale approval cannot be reused under a new policy.",
  "tool.legacy_failed": "Legacy routing failed: {error}",
  "tool.legacy_unavailable": "Legacy routing is unavailable: {error}",
  "tool.legacy_use_action":
    'Use an explicit action (for example {"action":"recall","query":"<question>"}); it does not depend on the judge.',
  "tool.dispatch.no_target": "Action {action} has no adapter dispatch target.",
  "tool.dispatch.read_failed": "Failed to read {address}: {error}",
  "tool.unknown": "unknown",

  // 用法指引（只从 SSOT 生成）
  "tool.usage.title": "# Hindsight",
  "tool.usage.intro": [
    "One tool, typed actions. Supply `action` with its slots; `intent` is the optional natural-language",
    "form (legacy parsing, `routingMode: hybrid|judge`). Known keys not applicable to the chosen action",
    "are rejected instead of guessed.",
  ].join("\n"),
  "tool.usage.actions_heading": "## Actions",
  "tool.usage.fields_heading": "## Fields",
  "tool.usage.action_line": "- `{id}` — {summary}",
  "tool.usage.field_line": "- `{name}` ({type}{required}) — {description}",
  "tool.usage.required": ", required",
  "tool.usage.recall_heading": "## Recall",
  "tool.usage.recall_body": [
    "Explicit `recall` forks a native omp subagent from the current conversation when `recallMode: subagent`; the receipt",
    "carries `agent://<agentId>` and `proc://<jobId>`. Keep doing non-blocked work immediately; call `wait`",
    "only if the memory answer blocks you. Steer anytime with",
    '`write({path:"agent://<agentId>",content:"<follow-up>"})`; its native result returns the evidence.',
    "`programmatic`/`judge` return inline facts and canonical links instead.",
  ].join("\n"),
  "tool.usage.explore_heading": "## Explore",
  "tool.usage.explore_body": [
    "`read hindsight://` (banks), `read hindsight://<bank>` (routes), `read hindsight://plugin/config`,",
    "`read hindsight://plugin/status.json`, `read hindsight://plugin/operations`.",
  ].join("\n"),

  // 召回派发回执
  "tool.delegation.started":
    "Recall subagent started from the current conversation: `agent://{agentId}`{job} · request `{requestId}`.",
  "tool.delegation.job": " (job `proc://{jobId}`)",
  "tool.delegation.body": [
    "It searches Hindsight read-only and returns evidence links as its native task result.",
    "Keep doing non-blocked work immediately; call `wait` only if the memory answer blocks you.",
  ].join("\n"),
  "tool.delegation.steer":
    'Steer it anytime with `write({path:"agent://{agentId}",content:"<follow-up>"})` instead of re-querying.',

  // 召回诊断文本
  "tool.diagnostic.repair_recall_disabled": "Enable recall in config or use an explicit `reflect` action.",
  "tool.diagnostic.repair_recursion_guard": "Return evidence to the owning main session instead.",
  "tool.diagnostic.repair_generic": "Inspect `hindsight://plugin/status.json` or retry with a narrower target.",
  "tool.diagnostic.skipped": "Recall skipped ({code}): {reason}.",
  "tool.diagnostic.failed": "Recall failed ({code}): {reason}.",

  // 结果渲染
  "tool.render.no_steps": "No steps executed.",
  "tool.render.completed_before_stop": "Completed {count} step(s) before stopping: {steps}",
  "tool.render.diagnostic": "Diagnostic: {diagnosis}",
  "tool.render.suggested": "Suggested action: {action}",
  "tool.render.completed": "Completed {count} step(s).",
  "tool.render.bank": " · bank `{bank}`",
  "tool.render.paths": "   Paths: {paths}",
  "tool.render.failed_header": "Failed {count} step(s):",
  "tool.render.failure": "- {diagnosis}",
  "tool.render.failure_suggested": "  Suggested action: {action}",

  // 回执行
  "tool.receipt.retain_submitted": ": submitted ({kind})",
  "tool.receipt.retain_operation": ": submitted ({kind}), operation `{operationId}`",
  "tool.receipt.recall": ": {count} match(es){engine}{reached}{failed}{reason}",
  "tool.receipt.recall_engine": " via {engine}",
  "tool.receipt.recall_reached": " · reached {banks}",
  "tool.receipt.recall_failed": " · failed {banks}",
  "tool.receipt.knowledge_page": ": page `{pagePath}` (source query: {sourceQuery})",
  "tool.receipt.delegated": ": {disposition} agent://{agentId}{job} (request {requestId})",
  "tool.receipt.delegated_job": ", proc://{jobId}",
  "tool.receipt.other": ": {kind} {code} — {reason}",

  // 只读子代理守卫
  "tool.readonly_guard.diagnosis":
    "Write action blocked in readonly subagent environment: payload provided but subagents cannot mutate remote state.",
  "tool.readonly_guard.suggested": "Pass conclusions back to main session to execute the write.",

  // ── URL 资源树：通用错误页 ─────────────────────────────────
  "url.none": "(none)",
  "url.list_separator": ", ",
  "url.query_placeholder": "<keywords>",
  "url.error.title_main_only": "Main-session-only view",
  "url.error.main_only_detail":
    "This view is readable only in the main session that assembled the Hindsight runtime; the current call carries no main-session identity.",
  "url.error.main_only_step_banks": "Subagents can read the bank namespaces: `read hindsight://<bank>/`.",
  "url.error.main_only_step_search": "Search with `hindsight://<bank>/recall?query=<keywords>`.",
  "url.error.title_unknown_path": "No such path",
  "url.error.unknown_path_detail":
    "The resource tree root is `{scheme}://` and lists the configured banks; configured: {banks}.",
  "url.error.step_read_root": "Read the root: `read hindsight://`",
  "url.error.step_recall": "Recall: `read hindsight://<bank>/recall?query=<keywords>`",
  "url.error.step_documents": "Documents: `read hindsight://<bank>/documents?query=<keywords>`",
  "url.error.title_unrouted": "Route not wired",
  "url.error.unrouted_detail":
    "This pattern is registered in the SSOT, but the adapter has no dispatcher yet; this is an implementation gap, not a data gap.",
  "url.error.unrouted_step": "Use `read hindsight://` to pick another available entry point from the root.",
  "url.error.gap_detail":
    "The core `HindsightHttpClient` has not wrapped this endpoint yet; the adapter does not build a second transport (contract §1).",
  "url.error.title_unknown_bank": "No such bank",
  "url.error.unknown_bank_detail": "Bank short names in the config: {banks}.",
  "url.error.no_banks_registered": "(none: register banks in the plugin config first)",
  "url.error.step_confirm_shortname": "Read the root to confirm short names: `read hindsight://`",
  "url.error.title_not_found": "Not found",
  "url.error.title_bad_id": "Malformed identifier",
  "url.error.not_found_404": "The server did not find the target entity (404 Not Found): {message}",
  "url.error.not_found_hint":
    "Check that the identifier is correct, or read the relevant list directory to verify valid IDs.",
  "url.error.bad_request_400": "The requested identifier is malformed (400 Bad Request): {message}",
  "url.error.bad_request_hint":
    "Most Hindsight entities use standard UUIDs or well-formed relative paths; confirm the ID fragment in the receipt has no extra characters.",

  // gap 端点
  "url.gap.observations_scopes":
    "Observation scopes are decided by the bank config; see `banks[].retain.scopes` in `hindsight://plugin/config`.",
  "url.gap.entities": "Use `hindsight://<bank>/facts?q=<topic>` to recall; result lines carry the entity name.",
  "url.gap.entities_graph":
    "No replacement entry point yet; wrap `/graph` in the core `HindsightHttpClient` first when a graph view is needed.",
  "url.gap.tags":
    "Use `hindsight://<bank>/observations?q=<topic>` to recall; result lines carry the fact type; the tag set is in `hindsight://plugin/config`.",
  "url.gap.directives":
    "No replacement entry point yet; directives are bank-level long-term rules, and changes must go through the `hindsight` tool's judge lane.",
  "url.gap.directive_id":
    "No replacement entry point yet; read the directory view to see existing directives (that directory view is also not wrapped yet).",
  "url.gap.llm_requests": "Server-side call log; the plugin has no replacement entry point.",
  "url.gap.stats":
    "For bank size use `hindsight://<bank>/operations` to see ingest operations, or `hindsight://plugin/status.json` for connectivity.",
  "url.gap.mental_models_index":
    "Use `hindsight://<bank>/mental-models` to read the model list; `index` is a historical public address with no separate endpoint.",

  // ── URL：根视图 ───────────────────────────────────────────
  "url.root.title": "# Hindsight resource tree",
  "url.root.status_healthy": "- Status: healthy ({version})",
  "url.root.status_degraded": "- Status: degraded ({error})",
  "url.root.version_unknown": "version unknown",
  "url.root.not_probed": "not probed",
  "url.root.base_url": "- baseUrl: {url}",
  "url.root.config_sources": "- Config sources: {paths}",
  "url.root.banks_heading": "## Banks",
  "url.root.no_banks": "_No banks in the config._",
  "url.root.bank_description_missing": "(no responsibility description)",
  "url.root.bank_recall": "  - Semantic recall: `{url}`",
  "url.root.bank_documents": "  - Documents: `{url}`",
  "url.root.bank_observations": "  - Observations: `{url}`",
  "url.root.bank_knowledge_base": "  - Knowledge base: `{path}`",
  "url.root.bank_mental_models": "  - Mental models: `{path}`",
  "url.root.bank_attachments": "  - Attachments: `{path}`",
  "url.root.bank_operations": "  - Async operations: `{path}`",
  "url.root.bank_stats": "  - Stats (gap page): `{path}`",
  "url.root.deep_heading": "## Deep search",
  "url.root.deep_line_1":
    "- Start from the bank root, then use `recall?query=<keywords>` to obtain fact receipts; verify level by level along fact → chunk → document.",
  "url.root.deep_line_2":
    "- `grep` / `find` can enumerate `hindsight://<bank>/` with bounds; switch to a query-scoped directory above 60 entries.",
  "url.root.ops_heading": "## Operations",
  "url.root.ops_queue": "- Retry queue: `{path}`",
  "url.root.ops_journal": "- Plugin operation log: `{path}`",
  "url.root.ops_config": "- Plugin config: `{path}`",
  "url.root.ops_status": "- Status snapshot: `{path}`",

  // ── URL：bank 根 ──────────────────────────────────────────
  "url.bank.title": "# Bank: {bank}",
  "url.bank.access_line": "- Access: {access}; retain: {mode}",
  "url.bank.description_line": "- Responsibility: {description}",
  "url.bank.description_missing":
    "**not set** — used by the main agent and recall subagents to pick a bank; add a sentence to banks[].description",
  "url.bank.bank_id": "- bankId: `{bankId}`",
  "url.bank.children_heading": "## Subresources",
  "url.bank.link_recall": "- Semantic recall: `{url}`",
  "url.bank.link_documents": "- Documents: `{url}`",
  "url.bank.link_attachments": "- Attachments (images and media): `{path}`",
  "url.bank.link_knowledge_base": "- Knowledge base: `{path}`",
  "url.bank.link_mental_models": "- Mental models: `{path}`",
  "url.bank.link_facts": "- Fact search: `{url}` (`?q=` is equivalent)",
  "url.bank.link_observations": "- Observations: `{url}`",
  "url.bank.link_operations": "- Async operations: `{path}`",
  "url.bank.link_stats": "- Stats: `{path}`",
  "url.bank.deep_heading": "## Deep search",
  "url.bank.deep_line_1":
    "- `?query=` and `?q=` are equivalent; native `read` passes both spellings through unchanged.",
  "url.bank.deep_line_2":
    "- A recall directory without a query only gives guidance and never dumps every fact; always pass keywords.",

  // ── URL：文档 / 分块 / 事实 ───────────────────────────────
  "url.document.not_found": "Document `{doc}` is not in bank `{bank}`.",
  "url.document.not_found_hint":
    "Pass the full id (document ids may be relative paths with directories), or recall with `{url}` and find the document from a matching chunk.",
  "url.chunk.index_not_integer": "The chunk index must be an integer.",
  "url.chunk.index_hint": "The form is `…/documents/<id>/chunks/0`.",
  "url.chunk.not_found": "Document `{doc}` has no chunk with index {index} (scanned page by page).",
  "url.chunk.not_found_hint": "Read `{url}` to see the actual indices.",
  "url.chunk.other_bank":
    "Chunk `{chunk}` belongs to another bank (returned `{actual}`, current `{expected}`).",
  "url.chunk.other_bank_hint": "Use the current bank's recall to find chunk receipts in this bank.",
  "url.fact.not_uuid_note": "Relevance-ranked results recalled by keyword `{query}`.",
  "url.fact.not_found": "Fact `{id}` is not in bank `{bank}`.",
  "url.fact.not_found_hint": "Recall with `{url}` and retry from a matching receipt.",

  // ── URL：召回目录 ─────────────────────────────────────────
  "url.recall.note_facts": "Relevance-ranked results from `/memories/recall`.",
  "url.recall.note_index":
    "`:bank/recall` is the query view of `:bank/facts`; it shares the same recall builder with `?q=`.",
  "url.recall.note_observations": "Recall results restricted to `type=observation`.",
  "url.recall.need_query_title": "A query is required",
  "url.recall.need_query_detail":
    "This directory recalls by query and does not provide a full listing (`/memories/list` is not wrapped in the core client yet).",
  "url.recall.need_query_step_1":
    "Pass keywords: `read {path}?query=<keywords>` (the legacy `?q=` spelling also works).",
  "url.recall.need_query_step_2": "Browse documents: `read {url}`",
  "url.recall.need_query_step_3": "You can also use recall through the `hindsight` tool.",

  // ── URL：知识库 ───────────────────────────────────────────
  "url.kb.title": "# Knowledge base: {bank}",
  "url.kb.counts": "- Pages: {pages}, folders: {folders}",
  "url.kb.empty": "_The knowledge base is empty: create pages with the `hindsight` tool's kb.page_create._",
  "url.kb.recall_link": "- Semantic recall: `{url}`",
  "url.kb.row_page": "{indent}- page `{id}` {name}{stale}{description}",
  "url.kb.row_dir": "{indent}- dir `{id}` {name}{stale}{description}",
  "url.kb.row_receipt": "{indent}  Receipt: `{path}`",
  "url.kb.stale": " (stale)",
  "url.kb.row_description": " — {text}",

  // ── URL：心智模型 ─────────────────────────────────────────
  "url.mm.title": "# Mental models: {bank}",
  "url.mm.counts": "- Listed: {normal} standalone mental models / {total} models in total",
  "url.mm.collapsed":
    "- Page-backing models: {count} collapsed (kept apart from standalone mental models; append `?knowledge-pages=1` to view)",
  "url.mm.empty": "_No standalone mental models: create one with the `hindsight` tool's mm.create._",
  "url.mm.page_models_heading": "## Page-backing models (not used as standalone mental models)",
  "url.mm.paging_heading": "## Pages",
  "url.mm.prev": "- [Previous page]({url})",
  "url.mm.next": "- [Next page]({url})",
  "url.mm.link_knowledge_base": "- Knowledge base: `{path}`",
  "url.mm.link_recall": "- Semantic recall: `{url}`",
  "url.mm.entry_stale": " (stale)",
  "url.mm.entry_receipt": "  - Receipt: `{path}`",
  "url.mm.entry_state": "  - State: {state}",
  "url.mm.entry_source_query": "  - Source query: {query}",
  "url.mm.entry_tags": "  - Tags: {tags}",

  // ── URL：异步操作 ─────────────────────────────────────────
  "url.op.title": "# Async operations: {bank}",
  "url.op.counts": "- Listed: {shown} / {total} (offset {offset}, limit {limit})",
  "url.op.empty": "_No ingest operations._",
  "url.op.entry": "- `{id}` · {type} · {status} · {count} items · {createdAt}{error}",
  "url.op.entry_error": " — error: {message}",
  "url.op.entry_receipt": "  - Receipt: `{path}`",
  "url.op.paging_heading": "## Pages",
  "url.op.prev": "- [Previous page]({url})",
  "url.op.next": "- [Next page]({url})",

  // ── URL：附件 ────────────────────────────────────────────
  "url.attachment.title": "# Attachment: {id}",
  "url.attachment.bank": "- Bank: `{bank}`",
  "url.attachment.receipt": "- Receipt: `{path}`",
  "url.attachment.cache_path": "- Local cache: `{path}`",
  "url.attachment.media_type": "- Media Type: `{type}`",
  "url.attachment.cached_note":
    "- Note: the original binary stream was fetched successfully and is exposed to the host read tool as a real image payload through `locate`.",
  "url.attachment.endpoint": "- Server endpoint: `GET /banks/:bank/attachments/:id`",
  "url.attachment.troubleshooting_heading": "## Troubleshooting",
  "url.attachment.troubleshooting_1":
    "1. **Image not ingested**: if images in the source document were not retained together with the text (for example the Markdown lacked standard image syntax `![alt](path)`, or the image file was not uploaded separately), the attachment does not exist on the server. Re-submit the Markdown document containing relative image references, or the corresponding image file, through `retain`.",
  "url.attachment.troubleshooting_2":
    "2. **Image exists but the Q&A is empty**: if the attachment was ingested but image questions (VLM/Vision reflect) return empty, check that the call's intent provides a concrete question, or that the bank is configured with vision multimodal capability.",
  "url.attachment.troubleshooting_3":
    "3. **Reading attachment bytes**: the host `read` reads the bytes written to disk through `locate`; if they still are not on disk, check the bank name, attachment id, and server connectivity.",
  "url.attachments.title": "# Attachments: {bank}",
  "url.attachments.bank": "- Bank: `{bank}`",
  "url.attachments.path": "- Path: `{path}`",
  "url.attachments.empty": "_No image or media attachments found in this bank's documents._",
  "url.attachments.found": "Found {count} attachment(s) (scanned the latest {docs} documents):",
  "url.attachments.open": "  - Open: [`{id}`]({url})",
  "url.attachments.document": "  - Document: [`{doc}`]({url})",
  "url.attachments.properties": "  - Properties: {mediaType} · {size} KB",
  "url.attachments.truncated":
    "_The attachment list is truncated to {limit} entries; narrow the document scope (`?query=<keywords>`) or read the attachment table in a document leaf._",
  "url.attachments.deep_heading": "## Deep search",
  "url.attachments.deep_line_1":
    "- Attachment bytes are read by the host `read` through `locate`; images/PDFs keep the native read path.",
  "url.attachments.deep_line_2": "- Document list: `{url}`",

  // ── URL：队列与操作记录 ───────────────────────────────────
  "url.queue.entry_not_found": "`{id}` is not in the queue.",
  "url.queue.entry_hint": "Read `{path}` to see the current backlog.",
  "url.journal.title": "# Plugin operation log",
  "url.journal.retention": "- Keeping the latest {count} entries (tool-call view)",
  "url.journal.empty": "_No tool calls yet._",
  "url.journal.hint": "hint {hint}",
  "url.journal.no_actions": "no actions",
  "url.journal.entry": "- `{seq}` · {at} · {status} · {detail}",
  "url.journal.entry_receipt": "  - Receipt: `{path}`",
  "url.journal.missing": "No operation record with seq `{seq}`.",
  "url.journal.missing_hint": "Read `{path}` to see all records.",
  "url.journal.detail_title": "# Operation {seq}",
  "url.journal.at": "- Time: {at}",
  "url.journal.status": "- Result: {status}",
  "url.journal.role": "- Session role: {role}",
  "url.journal.actions": "- Actions: {actions}",
  "url.journal.hint_scenario": "- Hint scenario: {hint}",
  "url.journal.path": "- Receipt: `{path}`",
  "url.journal.unknown": "unknown",
  "url.journal.none": "none",

  // ── URL：插件配置视图 ─────────────────────────────────────
  "url.config.title": "# Plugin config",
  "url.config.active_file":
    "- **Active file**: {files} (edit the active file directly; do not create an alias in the same directory to shadow it)",
  "url.config.no_file": "- **Active file**: (no config file found)",
  "url.config.candidates": "- Candidate paths: global `{global}`; project `{project}`",
  "url.config.probe_healthy": "- Probe: healthy ({version})",
  "url.config.probe_degraded": "- Probe: degraded ({error})",
  "url.config.secret": "- Secret: `{env}` = `{masked}`",
  "url.config.banks_heading": "## Banks",
  "url.config.bank_line": "- `{id}` (bankId `{bankId}`, {access})",
  "url.config.bank_description": "  - Responsibility: {description}",
  "url.config.bank_description_missing":
    "**missing** — used by the main agent and recall subagents to pick a bank; add a sentence to banks[].description",
  "url.config.bank_recall":
    "  - recall: {enabled}, maxTokens {maxTokens}, coldStart {coldStart}, tagsMatch {tagsMatch}, tags [{tags}]",
  "url.config.bank_retain": "  - retain: {mode}, scopes {scopes}, constantTags [{tags}]",
  "url.config.bank_retain_excluded":
    "  - retain: {mode}, scopes {scopes}, constantTags [{tags}], **excluded from auto target selection (requires an explicit target)**",
  "url.config.on": "on",
  "url.config.off": "off",
  "url.config.section_active": "## Core and recall config (active)",
  "url.config.section_advanced": "## Advanced config",
  "url.config.section_legacy": "## Legacy / compatibility config",
  "url.config.legacy_collapsed":
    "_Not active under the current mode (routingMode={routing}, recallMode={recall}, passiveTriggers={triggers}); {count} compatibility/legacy keys are silent._",
  "url.config.section_warnings": "## Config migration warnings",
  "url.config.warning_line": "- `{key}`: {message}",

  // ── legacy judge 通道 ────────────────────────────────────
  "legacy.pack_unreadable": "The legacy judge prompt pack is unreadable: {error}",
  "legacy.pack_incomplete": "The legacy judge prompt pack is incomplete: {issues}{more}",
  "legacy.pack_more": " ({count} items in total)",
  "legacy.issue_separator": "; ",
  "legacy.pack_fix":
    "Complete packs/default/judge/*.md or override the pack and retry; explicit actions are unaffected.",
  "legacy.use_action":
    'Use an explicit action (for example {"action":"recall","query":"<question>"}); it does not depend on the judge.',
  "legacy.unavailable": "The legacy judge is unavailable: {error}",
  "legacy.unavailable_fix":
    'Use an explicit action (for example {"action":"recall","query":"<question>"}), or configure a usable model for the judge role.',
  "legacy.judge_no_answer": "Judge did not answer: {ids}",
  "legacy.model_role_missing": "Model role {role} has no available candidate",
  "legacy.decompose_incomplete": "The decomposer model did not return complete output ({stopReason}){detail}",
  "legacy.error_detail": ": {message}",

  // ── 召回编排：原生子代理 ─────────────────────────────────
  "recall.host.fork_notice": [
    "The above is a copy of the parent conversation and is background context only.",
    "Do not continue, modify, or complete the parent agent's coding work; only perform the Hindsight memory retrieval assignment below.",
  ].join("\n"),
  "recall.host.fork_fallback_compaction":
    "The parent session is about to compact its context; from the inherited current conversation, find the long-term memories, confirmed decisions, architectural constraints, and past pitfalls that matter most next, so the post-compaction main agent can continue seamlessly",
  "recall.host.fork_fallback_default":
    "From the current goal in the parent conversation, find the most relevant long-term memories.",
  "recall.host.role": "You are the Hindsight memory retrieval subagent, serving parent agent agent://{parentAgentId}.",
  "recall.host.forked_context":
    "The conversation above is a copy of the parent agent's context and is background only: do not continue, modify, or complete the parent agent's coding work.",
  "recall.host.no_parent_work": "Do not continue, modify, or complete the parent agent's coding work.",
  "recall.host.read_only":
    "Read-only retrieval: do not write to or modify Hindsight, and do not edit repository code.",
  "recall.host.task": "Task ({trigger}): {query}",
  "recall.host.authorized_banks": "Authorized banks:",
  "recall.host.bank_item": "- {id}",
  "recall.host.bank_item_described": "- {id} — {description}",
  "recall.host.browse": "Browse the native resource tree directly with read / grep / find:",
  "recall.host.route_memories": "- hindsight://{bank}/recall?query=... · hindsight://{bank}/facts?q=...",
  "recall.host.route_documents":
    "- hindsight://{bank}/documents/... · hindsight://{bank}/knowledge-base/... · hindsight://{bank}/attachments/...",
  "recall.host.hints": "Retrieval hints:",
  "recall.host.hint_item": "- {hint}",
  "recall.host.steer":
    'Only write({ path: "agent://{parentAgentId}", content: "..." }) ahead of time when you find an urgent conclusion that would change the parent agent\'s next step.',
  "recall.host.final_report":
    "Return the verified report (with hindsight:// receipts) once as the native task result; do not send it twice.",
  "recall.host.solution_space": "bounded memory retrieval across configured Hindsight banks",
  "recall.host.fault.owner_unavailable": "Cannot find the local session matching the caller identity",
  "recall.host.fault.job_manager_unavailable": "This session has no native background job manager",
  "recall.host.fault.plan_mode": "Plan mode does not support recall subagents",
  "recall.host.fault.native_task_unavailable": "The native task tool is unavailable",
  "recall.host.fault.dispatch_uncertain": "The native recall task was not confirmed as accepted",

  // ── 召回编排：服务与回执 ─────────────────────────────────
  "recall.service.handle_started": "Memory recall started in the background: {agent}{job}",
  "recall.service.handle_job": " · proc://{jobId}",
  "recall.service.handle_banks": "Banks: {banks}",
  "recall.service.handle_purpose": "Purpose: {purpose}",
  "recall.service.handle_continue":
    "Keep going with unblocked work immediately; call wait only when the memory answer actually blocks you.",
  "recall.service.handle_steer": "Use {steer} at any time to add clues or narrow the scope.",
  "recall.service.purpose_compaction": "pre-compaction context bridging",
  "recall.service.skip.recursion_guard": "A recall subagent only performs read-only retrieval",
  "recall.service.skip.recall_disabled": "Recall is disabled in the config",
  "recall.service.skip.passive_trigger": "This passive trigger is not enabled for this session",
  "recall.service.skip.subagent_explicit": "Subagents may only recall explicitly",
  "recall.service.skip.identity": "Permissions and host identity do not match",
  "recall.service.skip.policy_changed": "The recall policy or owning session has changed",
  "recall.service.skip.aborted": "The recall request was cancelled",
  "recall.service.skip.bank_disabled": "The target banks are outside the authorized recall set",
  "recall.service.skip.owner_unknown": "Cannot determine the owning session",
  "recall.service.skip.already_requested": "Recall was already triggered for this compaction boundary",

  // ── 召回内联结果 ─────────────────────────────────────────
  "recall.reason.recall_disabled": "recall is disabled in the config",
  "recall.reason.aborted": "recall was cancelled",
  "recall.reason.missing_query": "the retrieval question is empty",
  "recall.reason.bank_disabled": "the target banks cannot be recalled",
  "recall.reason.no_bank": "no recallable bank",
  "recall.reason.all_banks_unavailable": "no memory bank is available",
  "recall.reason.no_matches": "no memory matched the anchors and budget",
  "recall.reason.judge_suppressed": "the injection check rejected ({confidence})",
  "recall.rerank.no_answer": "judge did not answer candidate_rerank",
  "recall.rerank.out_of_set": "judge answered {choice}, outside the candidate_rerank option set (INV-4)",
  "recall.render.anti_pattern": "anti-pattern · past failed attempt, do not retry",
  "recall.render.unknown": "unknown",
} as const;

export const pluginZh = {
  // ── 运行时装配与配置发现 ──────────────────────────────────
  "runtime.config.missing": [
    "Hindsight 插件尚未配置：两份配置都不存在。",
    "- 全局：{global}",
    "- 项目：{project}",
    "  （cwd = {cwd}）",
    '至少需要 { "baseUrl": "http://…", "banks": [{ "id": "…", "bankId": "…", "retain": { "scopes": "per_tag" } }] }。',
  ].join("\n"),
  "runtime.config.invalid_header": "Hindsight 配置未通过校验，插件静止：",
  "runtime.config.problem": "- `{key}`：{message}",
  "runtime.config.root_key": "<root>",
  "runtime.config.not_assembled": "Hindsight 运行时未装配（会话尚未开始）。",
  "runtime.config.disabled": "Hindsight 配置里 enabled=false，插件按配置静止。",
  "runtime.config.write_failed": "项目配置无法解析，未写入 {project}：{message}",
  "runtime.read_only_queue": "只读子会话不能写入重试队列",
  "runtime.status.not_probed": "尚未探测",
  "runtime.status.no_runtime": "运行时未装配",

  // ── 工具：参数、审批与回执 ────────────────────────────────
  "tool.provide_action": "请提供 action，或非空的 intent",
  "tool.invalid_arguments":
    "参数无效：请提供带槽位的 `action`，或只带 content/file/target 的非空 `intent`。",
  "tool.policy_changed":
    "这次调用是在配置代际 {approved} 下通过审批的，当前代际是 {current}；旧审批不能复用到新策略上。",
  "tool.legacy_failed": "legacy 判定失败：{error}",
  "tool.legacy_unavailable": "legacy 路由不可用：{error}",
  "tool.legacy_use_action":
    '改用显式 action（例如 {"action":"recall","query":"<问题>"}），它不依赖 judge。',
  "tool.dispatch.no_target": "动作 {action} 没有适配层派发目标。",
  "tool.dispatch.read_failed": "读取 {address} 失败：{error}",
  "tool.unknown": "未知",

  "tool.usage.title": "# Hindsight",
  "tool.usage.intro": [
    "一个工具，动作有类型。提供 `action` 及其槽位；`intent` 是可选的",
    "自然语言形式（legacy 解析，`routingMode: hybrid|judge`）。已知键若不适用于所选动作，",
    "会被拒绝而不是猜测。",
  ].join("\n"),
  "tool.usage.actions_heading": "## 动作",
  "tool.usage.fields_heading": "## 字段",
  "tool.usage.action_line": "- `{id}` — {summary}",
  "tool.usage.field_line": "- `{name}`（{type}{required}）— {description}",
  "tool.usage.required": "，必填",
  "tool.usage.recall_heading": "## 召回",
  "tool.usage.recall_body": [
    "`recallMode: subagent` 时，显式 `recall` 会从当前对话 fork 一个原生 omp 子代理；回执",
    "带有 `agent://<agentId>` 与 `proc://<jobId>`。立刻继续未被阻塞的工作；只在记忆答案",
    "确实阻塞你时调用 `wait`。随时用",
    '`write({path:"agent://<agentId>",content:"<追问>"})` 追加指引；它的原生结果会带回证据。',
    "`programmatic`/`judge` 则返回内联事实与规范门牌。",
  ].join("\n"),
  "tool.usage.explore_heading": "## 浏览",
  "tool.usage.explore_body": [
    "`read hindsight://`（bank 列表）、`read hindsight://<bank>`（路由）、`read hindsight://plugin/config`、",
    "`read hindsight://plugin/status.json`、`read hindsight://plugin/operations`。",
  ].join("\n"),

  "tool.delegation.started":
    "记忆检索已从当前对话启动子代理：`agent://{agentId}`{job} · request `{requestId}`。",
  "tool.delegation.job": "（job `proc://{jobId}`）",
  "tool.delegation.body": [
    "它只读检索 Hindsight，并把证据门牌作为原生任务结果返回。",
    "可以立刻继续未被阻塞的工作；只在确实被记忆答案阻塞时调用 `wait`。",
  ].join("\n"),
  "tool.delegation.steer":
    '随时用 `write({path:"agent://{agentId}",content:"<追问>"})` 追加线索，不必重新查询。',

  "tool.diagnostic.repair_recall_disabled": "在配置里启用召回，或改用显式 `reflect` 动作。",
  "tool.diagnostic.repair_recursion_guard": "把证据交回所属主会话。",
  "tool.diagnostic.repair_generic": "查看 `hindsight://plugin/status.json`，或用更窄的目标重试。",
  "tool.diagnostic.skipped": "召回已跳过（{code}）：{reason}。",
  "tool.diagnostic.failed": "召回失败（{code}）：{reason}。",

  "tool.render.no_steps": "没有执行任何步骤。",
  "tool.render.completed_before_stop": "停止前已完成 {count} 步：{steps}",
  "tool.render.diagnostic": "诊断：{diagnosis}",
  "tool.render.suggested": "建议动作：{action}",
  "tool.render.completed": "已完成 {count} 步。",
  "tool.render.bank": " · bank `{bank}`",
  "tool.render.paths": "   路径：{paths}",
  "tool.render.failed_header": "{count} 步失败：",
  "tool.render.failure": "- {diagnosis}",
  "tool.render.failure_suggested": "  建议动作：{action}",

  "tool.receipt.retain_submitted": "：已提交（{kind}）",
  "tool.receipt.retain_operation": "：已提交（{kind}），operation `{operationId}`",
  "tool.receipt.recall": "：{count} 条命中{engine}{reached}{failed}{reason}",
  "tool.receipt.recall_engine": "，经由 {engine}",
  "tool.receipt.recall_reached": " · 命中库 {banks}",
  "tool.receipt.recall_failed": " · 失败库 {banks}",
  "tool.receipt.knowledge_page": "：页面 `{pagePath}`（来源查询：{sourceQuery}）",
  "tool.receipt.delegated": "：{disposition} agent://{agentId}{job}（request {requestId}）",
  "tool.receipt.delegated_job": "，proc://{jobId}",
  "tool.receipt.other": "：{kind} {code} — {reason}",

  "tool.readonly_guard.diagnosis": "写动作在只读子代理环境中被阻止：载荷已提供，但子代理不能修改远端状态。",
  "tool.readonly_guard.suggested": "把结论交回主会话执行写入。",

  // ── URL 资源树：通用错误页 ─────────────────────────────────
  "url.none": "（无）",
  "url.list_separator": "、",
  "url.query_placeholder": "<关键词>",
  "url.error.title_main_only": "主会话专属视图",
  "url.error.main_only_detail":
    "该视图只在装配 Hindsight 运行时的主会话里可读；当前调用没有携带主会话身份。",
  "url.error.main_only_step_banks": "子代理可读的部分在 bank 命名空间下：`read hindsight://<bank>/`。",
  "url.error.main_only_step_search": "搜索用 `hindsight://<bank>/recall?query=<关键词>`。",
  "url.error.title_unknown_path": "没有这条路径",
  "url.error.unknown_path_detail":
    "资源树的根是 `{scheme}://`，会列出配置的 bank；已配置：{banks}。",
  "url.error.step_read_root": "读根目录：`read hindsight://`",
  "url.error.step_recall": "召回：`read hindsight://<bank>/recall?query=<关键词>`",
  "url.error.step_documents": "文档：`read hindsight://<bank>/documents?query=<关键词>`",
  "url.error.title_unrouted": "路由未接线",
  "url.error.unrouted_detail": "这条模式在 SSOT 里有登记，但适配层还没有分发器；属于实现缺口，不是数据缺口。",
  "url.error.unrouted_step": "用 `read hindsight://` 从根目录换一条可用入口。",
  "url.error.gap_detail": "core 的 `HindsightHttpClient` 还没有封装这个端点，适配层不另建传输（契约 §一）。",
  "url.error.title_unknown_bank": "没有这个 bank",
  "url.error.unknown_bank_detail": "配置里的 bank 短名：{banks}。",
  "url.error.no_banks_registered": "（一个都没有：先在插件配置的 banks 里登记）",
  "url.error.step_confirm_shortname": "读根目录确认短名：`read hindsight://`",
  "url.error.title_not_found": "不存在",
  "url.error.title_bad_id": "标识符格式不对",
  "url.error.not_found_404": "服务端未找到目标实体（404 Not Found）：{message}",
  "url.error.not_found_hint": "请检查标识符是否正确，或读相关列表目录核对有效 ID。",
  "url.error.bad_request_400": "请求的标识符格式不合法（400 Bad Request）：{message}",
  "url.error.bad_request_hint":
    "Hindsight 的多数实体使用标准 UUID 或合规的相对路径命名，请确认门牌中的 ID 片段无多余字符。",

  "url.gap.observations_scopes":
    "观察的作用域由 bank 配置决定，见 `hindsight://plugin/config` 的 `banks[].retain.scopes`。",
  "url.gap.entities": "用 `hindsight://<bank>/facts?q=<主题>` 召回，结果行里带实体名。",
  "url.gap.entities_graph": "暂无替代入口；需要图视图时先在 core 的 `HindsightHttpClient` 封装 `/graph`。",
  "url.gap.tags":
    "用 `hindsight://<bank>/observations?q=<主题>` 召回，结果行里带 fact 类型；标签集合见 `hindsight://plugin/config`。",
  "url.gap.directives": "暂无替代入口；指令是 bank 级长期准则，改动要经 `hindsight` 工具的 judge 通道。",
  "url.gap.directive_id": "暂无替代入口；先读目录视图看现有指令（目录视图同样待封装）。",
  "url.gap.llm_requests": "服务端侧调用日志，插件侧暂无替代入口。",
  "url.gap.stats":
    "bank 规模改用 `hindsight://<bank>/operations` 看入库任务，或 `hindsight://plugin/status.json` 看连通性。",
  "url.gap.mental_models_index":
    "改用 `hindsight://<bank>/mental-models` 读模型列表；`index` 是历史公开地址，没有独立端点。",

  // ── URL：根视图 ───────────────────────────────────────────
  "url.root.title": "# Hindsight 资源树",
  "url.root.status_healthy": "- 状态：healthy（{version}）",
  "url.root.status_degraded": "- 状态：degraded（{error}）",
  "url.root.version_unknown": "版本未知",
  "url.root.not_probed": "未探测",
  "url.root.base_url": "- baseUrl：{url}",
  "url.root.config_sources": "- 配置来源：{paths}",
  "url.root.banks_heading": "## Bank",
  "url.root.no_banks": "_配置里没有 bank。_",
  "url.root.bank_description_missing": "（未填写职责描述）",
  "url.root.bank_recall": "  - 语义召回：`{url}`",
  "url.root.bank_documents": "  - 文档：`{url}`",
  "url.root.bank_observations": "  - 观测：`{url}`",
  "url.root.bank_knowledge_base": "  - 知识库：`{path}`",
  "url.root.bank_mental_models": "  - 心智模型：`{path}`",
  "url.root.bank_attachments": "  - 附件：`{path}`",
  "url.root.bank_operations": "  - 异步任务：`{path}`",
  "url.root.bank_stats": "  - 统计（缺口页）：`{path}`",
  "url.root.deep_heading": "## 深搜",
  "url.root.deep_line_1": "- 先读 bank 根，再用 `recall?query=<关键词>` 拿到事实门牌；沿 fact → chunk → document 逐级核对。",
  "url.root.deep_line_2":
    "- `grep` / `find` 可直接在 `hindsight://<bank>/` 上做有界枚举；超过 60 条时改用带查询的目录。",
  "url.root.ops_heading": "## 运维",
  "url.root.ops_queue": "- 重试队列：`{path}`",
  "url.root.ops_journal": "- 插件操作记录：`{path}`",
  "url.root.ops_config": "- 插件配置：`{path}`",
  "url.root.ops_status": "- 状态快照：`{path}`",

  // ── URL：bank 根 ──────────────────────────────────────────
  "url.bank.title": "# Bank：{bank}",
  "url.bank.access_line": "- 访问级别：{access}；retain：{mode}",
  "url.bank.description_line": "- 职责描述：{description}",
  "url.bank.description_missing":
    "**未填写** —— 供主代理与检索子代理选库，请在 banks[].description 补一句",
  "url.bank.bank_id": "- bankId：`{bankId}`",
  "url.bank.children_heading": "## 子资源",
  "url.bank.link_recall": "- 语义召回：`{url}`",
  "url.bank.link_documents": "- 文档：`{url}`",
  "url.bank.link_attachments": "- 附件（图片与多媒体）：`{path}`",
  "url.bank.link_knowledge_base": "- 知识库：`{path}`",
  "url.bank.link_mental_models": "- 心智模型：`{path}`",
  "url.bank.link_facts": "- 事实检索：`{url}`（`?q=` 同义）",
  "url.bank.link_observations": "- 观测：`{url}`",
  "url.bank.link_operations": "- 异步任务：`{path}`",
  "url.bank.link_stats": "- 统计：`{path}`",
  "url.bank.deep_heading": "## 深搜",
  "url.bank.deep_line_1": "- `?query=` 与 `?q=` 等价，原生 `read` 原样透传两种拼写。",
  "url.bank.deep_line_2": "- 无查询的召回目录只给引导，不倾倒全量事实；请始终带关键词。",

  // ── URL：文档 / 分块 / 事实 ───────────────────────────────
  "url.document.not_found": "文档 `{doc}` 不在 bank `{bank}` 里。",
  "url.document.not_found_hint":
    "先给足 id（文档 id 可以是带目录的相对路径），或用 `{url}` 召回后从命中的分块找到文档。",
  "url.chunk.index_not_integer": "分块序号必须是整数。",
  "url.chunk.index_hint": "形如 `…/documents/<id>/chunks/0`。",
  "url.chunk.not_found": "文档 `{doc}` 没有序号 {index} 的分块（已按页扫描）。",
  "url.chunk.not_found_hint": "读 `{url}` 看实际序号。",
  "url.chunk.other_bank": "分块 `{chunk}` 属于另一个 bank（返回 `{actual}`，当前 `{expected}`）。",
  "url.chunk.other_bank_hint": "用当前 bank 的召回找到本库分块门牌。",
  "url.fact.not_uuid_note": "按关键词 `{query}` 召回的相关度排序结果。",
  "url.fact.not_found": "事实 `{id}` 不在 bank `{bank}` 里。",
  "url.fact.not_found_hint": "用 `{url}` 召回后从命中的门牌重试。",

  // ── URL：召回目录 ─────────────────────────────────────────
  "url.recall.note_facts": "`/memories/recall` 的相关度排序结果。",
  "url.recall.note_index": "`:bank/recall` 是 `:bank/facts` 的查询视图；与 `?q=` 共用同一套召回构建器。",
  "url.recall.note_observations": "限定 `type=observation` 的召回结果。",
  "url.recall.need_query_title": "需要查询词",
  "url.recall.need_query_detail":
    "这个目录按查询召回，不提供全量清单（`/memories/list` 尚未在 core 客户端封装）。",
  "url.recall.need_query_step_1": "带关键词：`read {path}?query=<关键词>`（旧拼写 `?q=` 也可）。",
  "url.recall.need_query_step_2": "文档浏览：`read {url}`",
  "url.recall.need_query_step_3": "也可以用 `hindsight` 工具的 recall。",

  // ── URL：知识库 ───────────────────────────────────────────
  "url.kb.title": "# 知识库：{bank}",
  "url.kb.counts": "- 页：{pages}，文件夹：{folders}",
  "url.kb.empty": "_知识库是空的：创建知识页用 `hindsight` 工具的 kb.page_create。_",
  "url.kb.recall_link": "- 语义召回：`{url}`",
  "url.kb.row_page": "{indent}- 页面 `{id}` {name}{stale}{description}",
  "url.kb.row_dir": "{indent}- 目录 `{id}` {name}{stale}{description}",
  "url.kb.row_receipt": "{indent}  门牌：`{path}`",
  "url.kb.stale": "（待刷新）",
  "url.kb.row_description": " — {text}",

  // ── URL：心智模型 ─────────────────────────────────────────
  "url.mm.title": "# 心智模型：{bank}",
  "url.mm.counts": "- 列出：{normal} 个独立心智模型 / 总计 {total} 个模型",
  "url.mm.collapsed":
    "- 知识页后台模型：{count} 个已折叠（避免作为普通心智模型混淆；追加 `?knowledge-pages=1` 查看）",
  "url.mm.empty": "_没有独立心智模型：创建用 `hindsight` 工具的 mm.create。_",
  "url.mm.page_models_heading": "## 知识页后台模型（不作为独立心智模型使用）",
  "url.mm.paging_heading": "## 翻页",
  "url.mm.prev": "- [上一页]({url})",
  "url.mm.next": "- [下一页]({url})",
  "url.mm.link_knowledge_base": "- 知识库：`{path}`",
  "url.mm.link_recall": "- 语义召回：`{url}`",
  "url.mm.entry_stale": "（待刷新）",
  "url.mm.entry_receipt": "  - 门牌：`{path}`",
  "url.mm.entry_state": "  - 状态：{state}",
  "url.mm.entry_source_query": "  - 取材问题：{query}",
  "url.mm.entry_tags": "  - 标签：{tags}",

  // ── URL：异步操作 ─────────────────────────────────────────
  "url.op.title": "# 异步操作：{bank}",
  "url.op.counts": "- 列出：{shown} / {total}（offset {offset}，limit {limit}）",
  "url.op.empty": "_没有入库任务。_",
  "url.op.entry": "- `{id}` · {type} · {status} · {count} 项 · {createdAt}{error}",
  "url.op.entry_error": " — 错误：{message}",
  "url.op.entry_receipt": "  - 门牌：`{path}`",
  "url.op.paging_heading": "## 翻页",
  "url.op.prev": "- [上一页]({url})",
  "url.op.next": "- [下一页]({url})",

  // ── URL：附件 ────────────────────────────────────────────
  "url.attachment.title": "# 附件：{id}",
  "url.attachment.bank": "- Bank: `{bank}`",
  "url.attachment.receipt": "- 门牌：`{path}`",
  "url.attachment.cache_path": "- 本地缓存：`{path}`",
  "url.attachment.media_type": "- Media Type: `{type}`",
  "url.attachment.cached_note":
    "- 提示：该附件已成功拉取原始二进制流，已通过 `locate` 提供给宿主 read 工具作为真实图像载荷。",
  "url.attachment.endpoint": "- 服务端端点：`GET /banks/:bank/attachments/:id`",
  "url.attachment.troubleshooting_heading": "## 排查与引导",
  "url.attachment.troubleshooting_1":
    "1. **图像未入库**：如果文档原稿中的图片没有随文本一块 retain（例如原 Markdown 未包含标准图片引用语法 `![alt](path)`，或图片文件未单独上传），则该附件在服务端不存在。请使用 `retain` 重新提交包含相对图片引用的 Markdown 文档或对应图片文件。",
  "url.attachment.troubleshooting_2":
    "2. **图像已存在但问答为空**：若附件确实已入库但针对图像的问答（VLM/Vision reflect）返回空，请检查调用时的 intent 是否提供了具体的提问，或该 bank 是否配置了视觉多模态能力。",
  "url.attachment.troubleshooting_3":
    "3. **附件字节读取**：宿主 `read` 会经 `locate` 读取落盘的原始字节；若仍未落盘，请检查 bank 名、附件 id 与服务端连通性。",
  "url.attachments.title": "# Attachments: {bank}",
  "url.attachments.bank": "- Bank: `{bank}`",
  "url.attachments.path": "- 路径：`{path}`",
  "url.attachments.empty": "_当前库内文档中未发现图片或多媒体附件。_",
  "url.attachments.found": "共发现 {count} 个附件（扫描最近 {docs} 篇文档）：",
  "url.attachments.open": "  - 打开：[`{id}`]({url})",
  "url.attachments.document": "  - 所属文档：[`{doc}`]({url})",
  "url.attachments.properties": "  - 属性：{mediaType} · {size} KB",
  "url.attachments.truncated":
    "_附件清单已截断到 {limit} 条；请缩小文档范围（`?query=<关键词>`）或直接读文档叶的附件表。_",
  "url.attachments.deep_heading": "## 深搜",
  "url.attachments.deep_line_1": "- 附件字节由宿主 `read` 通过 `locate` 读取；图片/PDF 保持原生读取路径。",
  "url.attachments.deep_line_2": "- 文档列表：`{url}`",

  // ── URL：队列与操作记录 ───────────────────────────────────
  "url.queue.entry_not_found": "队列里没有 `{id}`。",
  "url.queue.entry_hint": "读 `{path}` 看当前积压。",
  "url.journal.title": "# 插件操作记录",
  "url.journal.retention": "- 保留最近 {count} 条（工具调用视角）",
  "url.journal.empty": "_还没有工具调用。_",
  "url.journal.hint": "hint {hint}",
  "url.journal.no_actions": "无动作",
  "url.journal.entry": "- `{seq}` · {at} · {status} · {detail}",
  "url.journal.entry_receipt": "  - 门牌：`{path}`",
  "url.journal.missing": "没有序号 `{seq}` 的操作记录。",
  "url.journal.missing_hint": "读 `{path}` 看全部记录。",
  "url.journal.detail_title": "# 操作 {seq}",
  "url.journal.at": "- 时间：{at}",
  "url.journal.status": "- 结果：{status}",
  "url.journal.role": "- 会话角色：{role}",
  "url.journal.actions": "- 动作：{actions}",
  "url.journal.hint_scenario": "- 提示场景：{hint}",
  "url.journal.path": "- 门牌：`{path}`",
  "url.journal.unknown": "未知",
  "url.journal.none": "无",

  // ── URL：插件配置视图 ─────────────────────────────────────
  "url.config.title": "# 插件配置",
  "url.config.active_file":
    "- **当前生效文件**：{files}（修改配置请直接编辑当前生效文件，勿在同目录另建别名覆盖）",
  "url.config.no_file": "- **当前生效文件**：（未发现配置文件）",
  "url.config.candidates": "- 候选路径：全局 `{global}`；项目 `{project}`",
  "url.config.probe_healthy": "- 探测：healthy（{version}）",
  "url.config.probe_degraded": "- 探测：degraded（{error}）",
  "url.config.secret": "- 密钥：`{env}` = `{masked}`",
  "url.config.banks_heading": "## Bank",
  "url.config.bank_line": "- `{id}`（bankId `{bankId}`，{access}）",
  "url.config.bank_description": "  - 职责描述：{description}",
  "url.config.bank_description_missing":
    "**缺失** —— 供主代理与检索子代理选库，请在 banks[].description 补一句",
  "url.config.bank_recall":
    "  - recall：{enabled}，maxTokens {maxTokens}，coldStart {coldStart}，tagsMatch {tagsMatch}，tags [{tags}]",
  "url.config.bank_retain": "  - retain：{mode}，scopes {scopes}，constantTags [{tags}]",
  "url.config.bank_retain_excluded":
    "  - retain：{mode}，scopes {scopes}，constantTags [{tags}]，**自动选库排除（需显式 target）**",
  "url.config.on": "开",
  "url.config.off": "关",
  "url.config.section_active": "## 核心与检索配置（生效中）",
  "url.config.section_advanced": "## 高级配置",
  "url.config.section_legacy": "## 旧版 / 兼容配置",
  "url.config.legacy_collapsed":
    "_当前模式（routingMode={routing}, recallMode={recall}, passiveTriggers={triggers}）下未激活，共 {count} 项兼容/旧版键处于静默状态。_",
  "url.config.section_warnings": "## 配置迁移警告",
  "url.config.warning_line": "- `{key}`：{message}",

  // ── legacy judge 通道 ────────────────────────────────────
  "legacy.pack_unreadable": "legacy judge 提示词包不可读：{error}",
  "legacy.pack_incomplete": "legacy judge 提示词包不完整：{issues}{more}",
  "legacy.pack_more": "（共 {count} 项）",
  "legacy.issue_separator": "；",
  "legacy.pack_fix": "补齐 packs/default/judge/*.md 或覆盖包后重试；显式 action 不受影响。",
  "legacy.use_action":
    '改用显式 action（例如 {"action":"recall","query":"<问题>"}），不依赖 judge 判据。',
  "legacy.unavailable": "legacy judge 不可用：{error}",
  "legacy.unavailable_fix":
    '改用显式 action（例如 {"action":"recall","query":"<问题>"}），或为 judge 角色配置可用模型。',
  "legacy.judge_no_answer": "judge 没有回答：{ids}",
  "legacy.model_role_missing": "模型角色 {role} 没有可用候选",
  "legacy.decompose_incomplete": "解构模型没有给出完整输出（{stopReason}）{detail}",
  "legacy.error_detail": "：{message}",

  // ── 召回编排：原生子代理 ─────────────────────────────────
  "recall.host.fork_notice": [
    "以上是父会话对话的副本，仅作背景上下文。",
    "不要继续、修改或完成父代理的编码任务；只执行下面 Hindsight 记忆检索的分配。",
  ].join("\n"),
  "recall.host.fork_fallback_compaction":
    "父会话即将压缩上下文，请基于继承的当前对话找出接下来最关键的长期记忆、已确认决策、架构约束与历史踩坑，帮压缩后的主代理无缝衔接",
  "recall.host.fork_fallback_default": "基于父对话的当前目标找出最相关的长期记忆。",
  "recall.host.role": "你是 Hindsight 记忆检索子代理，为父代理 agent://{parentAgentId} 服务。",
  "recall.host.forked_context":
    "上面的对话是父代理上下文的副本，仅作背景：不要继续、修改或完成父代理的编码工作。",
  "recall.host.no_parent_work": "不要继续、修改或完成父代理的编码工作。",
  "recall.host.read_only": "只读检索：不要写入或修改 Hindsight，也不要编辑仓库代码。",
  "recall.host.task": "任务（{trigger}）：{query}",
  "recall.host.authorized_banks": "已授权的库：",
  "recall.host.bank_item": "- {id}",
  "recall.host.bank_item_described": "- {id} — {description}",
  "recall.host.browse": "用 read / grep / find 直接浏览原生资源树：",
  "recall.host.route_memories": "- hindsight://{bank}/recall?query=... · hindsight://{bank}/facts?q=...",
  "recall.host.route_documents":
    "- hindsight://{bank}/documents/... · hindsight://{bank}/knowledge-base/... · hindsight://{bank}/attachments/...",
  "recall.host.hints": "检索提示：",
  "recall.host.hint_item": "- {hint}",
  "recall.host.steer":
    '只在发现会改变父代理下一步的紧急结论时，提前 write({ path: "agent://{parentAgentId}", content: "..." })。',
  "recall.host.final_report":
    "最终把核对过的报告（含 hindsight:// 门牌）作为原生任务结果返回一次，不要重复发送。",
  "recall.host.solution_space": "跨已配置 Hindsight bank 的有界记忆检索",
  "recall.host.fault.owner_unavailable": "找不到与调用方身份匹配的本地会话",
  "recall.host.fault.job_manager_unavailable": "当前会话没有原生后台任务管理器",
  "recall.host.fault.plan_mode": "计划模式不支持召回子代理",
  "recall.host.fault.native_task_unavailable": "原生 task 工具不可用",
  "recall.host.fault.dispatch_uncertain": "未确认原生召回任务受理",

  // ── 召回编排：服务与回执 ─────────────────────────────────
  "recall.service.handle_started": "记忆检索已在后台启动：{agent}{job}",
  "recall.service.handle_job": " · proc://{jobId}",
  "recall.service.handle_banks": "库：{banks}",
  "recall.service.handle_purpose": "目的：{purpose}",
  "recall.service.handle_continue": "可以立刻继续未被阻塞的工作；只在确实被记忆答案阻塞时调用 wait。",
  "recall.service.handle_steer": "随时用 {steer} 追加线索或收窄范围。",
  "recall.service.purpose_compaction": "压缩前上下文衔接",
  "recall.service.skip.recursion_guard": "召回子代理只做只读检索",
  "recall.service.skip.recall_disabled": "配置已关闭召回",
  "recall.service.skip.passive_trigger": "该会话未启用此被动触发",
  "recall.service.skip.subagent_explicit": "子代理只允许显式召回",
  "recall.service.skip.identity": "权限和宿主身份不一致",
  "recall.service.skip.policy_changed": "召回策略或所属会话已改变",
  "recall.service.skip.aborted": "召回请求已取消",
  "recall.service.skip.bank_disabled": "目标库不在授权的可召回范围内",
  "recall.service.skip.owner_unknown": "无法确认所属会话",
  "recall.service.skip.already_requested": "该压缩边界已触发过召回",

  // ── 召回内联结果 ─────────────────────────────────────────
  "recall.reason.recall_disabled": "配置已关闭召回",
  "recall.reason.aborted": "召回已取消",
  "recall.reason.missing_query": "检索问题为空",
  "recall.reason.bank_disabled": "目标库不可召回",
  "recall.reason.no_bank": "没有可召回库",
  "recall.reason.all_banks_unavailable": "没有可用记忆库",
  "recall.reason.no_matches": "没有符合锚点与预算的记忆",
  "recall.reason.judge_suppressed": "注入判定未通过（{confidence}）",
  "recall.rerank.no_answer": "judge 没有回答 candidate_rerank",
  "recall.rerank.out_of_set": "judge 答出了 candidate_rerank 选项集之外的 {choice}（INV-4）",
  "recall.render.anti_pattern": "anti-pattern · past failed attempt, do not retry",
  "recall.render.unknown": "未知",
} satisfies Record<keyof typeof pluginEn, string>;
