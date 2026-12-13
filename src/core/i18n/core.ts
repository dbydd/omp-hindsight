/**
 * core 层运行时提示的双语目录（工具回执、错误诊断、守卫提示）。
 *
 * 目录按层拆成三份（core / plugin / ui），每份自带 `En` 与 `Zh`：
 * 键集合由 `coreEn` 推导，`coreZh` 必须逐键齐全，缺一条就是编译错误。
 * 新增文案只改本文件，`../i18n.ts` 负责合并与查找。
 *
 * 注意：输入侧的 NLP 正则（中英双语的动词、命名句式、tag 词表）不在这里，
 * 它们匹配的是用户原话，与输出语言无关。
 */

export const coreEn = {
  // ── paths：资源树 ───────────────────────────────────────────
  "paths.unregistered_route": "Unregistered resource route: {pattern} (paths must come from PATH_ROUTES)",
  "paths.missing_param": "Route {pattern} is missing parameter {name}",

  // ── config：两级配置解析 ────────────────────────────────────
  "config.root_must_be_object": "The configuration root must be an object",
  "config.unknown_key": "Unregistered config key: not present in CONFIG_KEYS; likely a typo or a retired field",
  "config.must_be_object": "Must be an object",
  "config.must_be_type": "Type must be {type}",
  "config.nonempty": "Must not be empty",
  "config.must_match_pattern": "Must match {pattern}",
  "config.must_be_one_of": "Value must be one of {values}",
  "config.value_excluded": "Value must not be {value}",
  "config.must_be_integer": "Must be an integer",
  "config.min": "Must be at least {min}",
  "config.max": "Must be at most {max}",
  "config.array_items_must_be_one_of": "Array items must be one of {values}",
  "config.required_missing": "Missing required config",
  "config.banks_must_be_array": "Must be an array of bank config objects",
  "config.banks_empty": "Configure at least one bank: the resource tree and judge options are derived from it",
  "config.disabled_bank_needs_id": "A disabled bank must still provide a non-empty id",
  "config.bank_id_duplicate": "Duplicate bank short name: {id}",
  "config.role_placeholder_unresolved":
    "Contains {placeholder} but no role name is available: pass role explicitly or configure defaultRole",
  "config.invalid_observation_scopes":
    "Must be observationScopes: a scope pattern name, or a non-empty list of tag groups (INV-10 forbids blanks)",
  "config.legacy_recall_mode": "Legacy value {value} was migrated; canonical recallMode does not store cadence",
  "config.must_be_string_array": "Must be an array of strings",
  "config.legacy_trigger_ignored": "Unrecognized legacy trigger {value} was ignored",
  "config.legacy_triggers_migrated": "Legacy triggers were migrated to passiveTriggers",
  "config.deprecated_key": "Config key {key} is deprecated",
  "config.secret_unset": "<unset>",

  // ── payload：retain 载荷 ────────────────────────────────────
  "payload.supported_forms": "images png/jpg/jpeg/gif/webp/bmp, documents pdf/doc/docx/xls/xlsx/ppt/pptx, or UTF-8 text",
  "payload.unrecognized_text":
    "{path} is not a recognized image or document, nor valid UTF-8 text; supported forms: {forms}.",
  "payload.read_failed": "Failed to read file: {path} ({message})",
  "payload.not_attachment":
    "{path} is neither an image nor a document, so it cannot be uploaded as an attachment; supported forms: {forms}.",
  "payload.reference_unreadable": "Referenced file is missing or unreadable: {path} (from {source}; {message})",
  "payload.inline_source": "inline text",

  // ── queue：本地重试队列 ─────────────────────────────────────
  "queue.no_transition": "No queue transition {from} --{event}--> in the state machine (see QUEUE_TRANSITIONS)",
  "queue.entry_not_object": "Queue entry is not an object",
  "queue.missing_id": "Missing id",
  "queue.unknown_state": "Unregistered state {state}",
  "queue.missing_created_at": "Missing createdAt",
  "queue.missing_attempts": "Missing attempts",
  "queue.missing_bank": "Missing bank",
  "queue.missing_item": "Missing item",
  "queue.invalid_content": "item.content must be a string or an array of content blocks",
  "queue.max_attempts_exceeded": "Unsuccessful after {max} submit attempts",

  // ── pack：提示词资源包 ──────────────────────────────────────
  "pack.missing_instructions": "Prompt pack is missing Instructions in judge/{question}.md",
  "pack.missing_criteria": "Prompt pack judge/{question}.md is missing criteria: {options}",
  "pack.missing_builtin_file": "Built-in prompt pack is missing {file}",
  "pack.judge_missing_instructions": "judge/{question}.md is missing Instructions",
  "pack.judge_missing_criteria": "judge/{question}.md is missing criteria for {option}",

  // ── render：Markdown 视图 ───────────────────────────────────
  "render.bank": "- Bank: `{bank}`",
  "render.path": "- Path: `{path}`",
  "render.unknown": "unknown",
  "render.bank_root": "- Bank root: `{path}`",
  "render.semantic_recall": "- Semantic recall: `{url}`",
  "render.section.continue": "## Continue",
  "render.section.deep_search": "## Deep search",
  "render.section.pagination": "## Pagination",
  "render.section.attachments": "## Attachments",
  "render.pagination.previous": "- [Previous page]({url})",
  "render.pagination.next": "- [Next page]({url})",
  "render.recall.title": "# Recall: {query}",
  "render.recall.hits": "- Hits: {total} (showing {shown}, offset {offset}, limit {limit})",
  "render.recall.note": "- Note: {note}",
  "render.recall.self": "- This page: `{url}`",
  "render.recall.scope": "- Scope: {scope}",
  "render.recall.empty": "_No matching facts._",
  "render.recall.table_header": "| Fact | Type | Date | Evidence |",
  "render.recall.next_query": "- Change keywords: `{url}`",
  "render.recall.observations": "- Observations only: `{url}`",
  "render.recall.documents": "- Browse documents: `{url}`",
  "render.error.target": "- Target: `{path}`",
  "render.error.detail": "- {detail}",
  "render.error.next": "## Next steps",
  "render.gap.title": "# Unavailable: {path}",
  "render.gap.endpoint": "- Server endpoint: `{endpoint}`",
  "render.gap.reason": "- Gap: {gap}",
  "render.gap.alternatives": "- Available alternatives:",
  "render.gap.no_alternatives": "  - No alternative entry point yet.",
  "render.gap.nav": "## Navigation",
  "render.gap.tree": "- Resource tree: `hindsight://`",
  "render.gap.recall_template": "- Recall template: `hindsight://<bank>/recall?query=<query>`",
  "render.example.query": "<query>",
  "render.docs.title": "# Documents: {bank}",
  "render.docs.total": "- Total: {total}",
  "render.docs.showing": "- Showing: {shown} (offset {offset}, limit {limit})",
  "render.docs.query": "- Query: {query}",
  "render.docs.note":
    "- Note: Hindsight does not expose a cross-bank global attachment index; images and attachments are only reachable through in-document placeholders or reference paths.",
  "render.docs.empty": "_No documents found._",
  "render.docs.unit_one": "memory unit",
  "render.docs.unit_other": "memory units",
  "render.docs.meta": "{chars} chars · {units} {unit} · created {created} · updated {updated}",
  "render.docs.anchor": "  - Anchor: `{path}`",
  "render.docs.exact":
    "- Exact document: read the document anchor directly (ids may include directories, e.g. `2026-03/notes.md`).",
  "render.docs.query_url":
    "- With a query: `{url}` (both `q` and `query` spellings are accepted; native `read` passes them through).",
  "render.docs.prev": "- [Previous page]({url}) (offset {offset})",
  "render.docs.next": "- [Next page]({url}) (offset {offset})",
  "render.docs.current": "- Current page: `{url}`",
  "render.doc.local_anchor": "> [Local File Anchor]: {path} (exists: {exists})",
  "render.doc.created": "- Created: {value}",
  "render.doc.updated": "- Updated: {value}",
  "render.doc.memory_units": "- Memory units: {count}",
  "render.doc.tags": "- Tags: {tags}",
  "render.doc.chunks": "- Chunks: `{url}`",
  "render.doc.attachment_named": "- [`{id}`]({url}) ({filename}) — {mediaType} · {bytes} bytes",
  "render.doc.attachment": "- [`{id}`]({url}) — {mediaType} · {bytes} bytes",
  "render.doc.documents_url": "- Document list: `{url}`",
  "render.doc.no_original": "_Original text was not stored for this document._",
  "render.chunk.title": "# Chunk {index} of {document}",
  "render.chunk.chunk": "- Chunk: `{id}`",
  "render.chunk.document": "- Document: `{path}`",
  "render.chunk.document_chunks": "- Document chunks: `{url}`",
  "render.chunk.truncated": "- Truncated: {value}",
  "render.chunk_list.title": "# Chunks of {document}",
  "render.chunk_list.listed": "- Listed: {count}",
  "render.chunk_list.listed_of": "- Listed: {count} of {total}",
  "render.chunk_list.empty": "_No chunks._",
  "render.chunk_list.stable_hint":
    "- Stable chunk anchor: use the `chunks/<n>` anchors above; n is the server's `chunk_index`, not the list offset.",
  "render.memory.title": "# Fact {id}",
  "render.memory.type": "- Type: {type}",
  "render.memory.date": "- Date: {date}",
  "render.memory.context": "- Context: {context}",
  "render.memory.entities": "- Entities: {entities}",
  "render.memory.chunk": "- Chunk: `{path}`",
  "render.memory.evidence_chain":
    "- Evidence chain: `fact` → `chunk` → `document`; follow those three anchors to verify the original text and dates.",
  "render.page.pending":
    "_Content is still being built (operation ID: {id}); the empty body right now does not mean there are no matching facts in scope._",
  "render.page.indexed_empty":
    "_This page has been indexed (at {time}), but contains no content because no matching facts (such as observations) were found in scope._",
  "render.page.empty": "_This page has no content yet; initial build in progress._",
  "render.model.unknown_time": "unknown time",
  "render.model.generated_fresh": "Content generated (last refreshed {time}) — model state is fresh.",
  "render.model.generated_stale":
    "Content generated (last refreshed {time}) — new memories await the next refresh; this is the consolidated version, not a refresh failure.",
  "render.model.pending":
    "Content is still being built (operation ID: {id}); the empty body right now does not mean there is nothing to extract.",
  "render.model.refresh_failed":
    "Refresh failed (at {time}); there is no content right now — trigger a refresh to retry.",
  "render.model.kp_not_built": "The backing model of this knowledge page has not finished building yet.",
  "render.model.built_fresh": "Build completed (last refreshed {time}) — model state is fresh.",
  "render.model.built_stale": "Build completed (last refreshed {time}) — new memories await the next refresh.",
  "render.model.built_empty":
    "Refreshed at {time}, but no usable content was extracted under the current scope and filters.",
  "render.model.empty": "_This mental model has no content yet; no refresh has finished._",
  "render.op.title": "# Operation {id}",
  "render.op.status": "- Status: {status}",
  "render.op.completed": "- Completed: {value}",
  "render.op.retries": "- Retries: {count}",
  "render.op.next_retry": "- Next retry: {time}",
  "render.op.error": "- Error: {message}",
  "render.op.mental_model": "- Mental model: `{path}`",
  "render.op.progress": "## Progress",
  "render.op.stage": "- Stage: {stage} ({at})",
  "render.op.processed_total": "- Processed: {processed} / {total}",
  "render.op.processed": "- Processed: {processed}",
  "render.op.sub_operations": "## Sub-operations",
  "render.op.items": " · {count} items",
  "render.op.child": "- `{path}` — {status}{items}{error}",
  "render.queue.title": "# Retry Queue",
  "render.queue.pending": "- Pending: {count}",
  "render.queue.failed": "- Failed: {count}",
  "render.queue.corrupt": "- Corrupt: {count}",
  "render.queue.failed_section": "## Failed",
  "render.queue.corrupt_section": "## Corrupt",
  "render.queue.corrupt_entry": "- `{name}` — unreadable payload, parked in failed/",
  "render.queue.entry_title": "# Queued Retry {id}",
  "render.queue.state": "- State: {state}",
  "render.queue.attempts": "- Attempts: {count}",
  "render.queue.last_error": "- Last error: {message}",
  "render.queue.payload": "- Payload: {kind}",
  "render.queue.payload_text": "text",
  "render.queue.payload_blocks": "content blocks",
  "render.queue.entry_last_error": " — last error: {message}",
  "render.queue.entry": "- `{path}` — bank `{bank}`, {state}, attempts: {attempts}{error}",

  // ── slots：参数物化 ─────────────────────────────────────────
  "slots.recall_missing_query":
    "Bare recall has no query terms: provide the keywords or question to look up, otherwise you only get an unfocused global recall unrelated to the question",
  "slots.unhandled_adapter_action": "assembleSlots does not handle adapter actions: {action}",
  "slots.schema.operation_id": "async operation id",
  "slots.schema.content": "the original conclusion text in the instruction that should actually be persisted",
  "slots.retain.no_bank_config": "No writable memory bank is configured",
  "slots.retain.no_content":
    "This retain has no body to persist: pass the body in content, or point file at a local file; an empty retain only creates zero-unit junk documents",
  "slots.direct.recall_query": "An explicit recall requires a non-empty query",
  "slots.direct.search_query": "An explicit {action} requires a non-empty query",
  "slots.direct.delete_document_id": "No document id was given to delete",
  "slots.direct.no_bank": "No knowledge bank was determined",
  "slots.direct.page_create_fields": "Creating a knowledge page requires name and sourceQuery",
  "slots.direct.folder_name": "Creating a folder requires a name",
  "slots.direct.model_create_fields": "Creating a mental model requires name and sourceQuery",
  "slots.direct.operation_id": "An explicit {action} requires an operation id",
  "slots.direct.read_target": "read requires a registered resource anchor",
  "slots.retain.no_bank": "No writable memory bank was determined",
  "slots.retain.xor":
    "An explicit retain must receive exactly one of content or file: giving both or neither is not a definite write",
  "slots.retain.blank": "The retain body is empty: an empty write only creates a zero-unit junk document",
  "slots.retain.scaffold":
    "This body is just an instruction phrase (e.g. \"file this paper into the vault\"), not content to persist; put the real body in content or point file at a local file",
  "slots.no_payload_source": "No body source",
  "slots.entity.id_conflict":
    "id \"{id}\" and the name \"{name}\" resolving to \"{resolved}\" are not the same {label}",
  "slots.entity.missing_id": "No {label} id was given and no unique name was named",
  "slots.entity.missing_id_name":
    "No {label} id was given and no {label} name was named; use target with a virtual path, or state a unique name",
  "slots.entity.no_lookup":
    "{label} name \"{name}\" was given, but there is no name-resolution channel right now; provide {slot} or a target anchor instead",
  "slots.entity.no_lookup_target":
    "The user gave the {label} name \"{name}\", but there is no name-resolution channel right now; provide {slot}, or use target with a virtual path",
  "slots.entity.not_found": "No {label} named \"{name}\" was found",
  "slots.entity.not_found_target":
    "No {label} named \"{name}\" was found; list the entries to confirm a unique name, or provide {slot} directly",
  "slots.entity.page_label": "knowledge page",
  "slots.entity.page_id_hint": "knowledge page id (a target path segment, or the id the page itself reports)",
  "slots.entity.update_node_id_hint":
    "id of the knowledge page or folder to update (a target path segment)",
  "slots.entity.model_label": "mental model",
  "slots.entity.model_id_hint": "mental model id (a target path segment, or the id the model itself reports)",
  "slots.schema.entity_name": "name of the {label} the user mentioned (omit when an id is given)",
  "slots.schema.document_id": "id of the ingested document to read or delete (a segment of the document anchor)",
  "slots.document.missing":
    "No document id was given and no document was named; use target: hindsight://<bank>/documents/<document id>, or read hindsight://<bank>/documents first to find it",
  "slots.schema.page_name": "knowledge page title (a short noun phrase, not the whole instruction)",
  "slots.schema.page_source_query": "the question this knowledge page should answer when rebuilt",
  "slots.schema.parent_id": "parent folder id (leave empty when there is none)",
  "slots.schema.page_tags": "tags that narrow the page's source scope",
  "slots.page_name_missing":
    "No knowledge page name was given (use target: hindsight://<bank>/knowledge-base/pages/<page id>)",
  "slots.schema.update_node_id": "id of the knowledge page or folder to update",
  "slots.schema.update_page_name": "name of the knowledge page the user mentioned (not the new title)",
  "slots.schema.new_name": "new title",
  "slots.schema.new_source_query": "new source query",
  "slots.schema.new_parent_id": "new parent folder id",
  "slots.schema.new_tags": "new tag set",
  "slots.page_patch_missing":
    "No fields to update were given (title, source query, parent, tags), and there is no build/refresh instruction",
  "slots.schema.folder_name": "folder name",
  "slots.folder_name_missing": "No folder name was given",
  "slots.schema.model_name": "mental model name (a short noun phrase)",
  "slots.schema.model_source_query": "the question this model should answer over time",
  "slots.schema.model_tags": "tags that narrow the model's source scope",
  "slots.model_name_missing":
    "No mental model name was given (use target: hindsight://<bank>/mental-models/<model id>)",
  "slots.id_missing_with_target": "No {slot} was given (use target to specify a virtual path)",
  "slots.id_missing": "No {slot} was given",

  // ── judge：判定层 ───────────────────────────────────────────
  "judge.unknown_question": "JUDGE_QUESTIONS does not register question {question}",
  "judge.no_options": "Question {question} has no available options",
  "judge.missing_criteria": "Question {question} has no criteria for option {option}",
  "judge.missing_projection": "CONTEXT_PROJECTIONS does not register a projection for {question}",
  "judge.no_answer": "judge did not answer {question}",
  "judge.out_of_options": "judge answered {option}, which is outside the options of {question} (INV-4)",
  "judge.no_action_for_option": "Option {option} of question {question} has no corresponding action",

  // ── client：HTTP 客户端 ─────────────────────────────────────
  "client.request_failed": "{operation} failed ({status}): {detail}",
  "client.request_unavailable": "{operation} unavailable ({status}): {detail}",
  "client.no_status": "no status code",
  "client.timeout": "{operation} timed out: {message}",
  "client.cancelled": "cancelled",
  "client.transport_failed": "{operation} transport failed: {message}",
  "client.failed": "{operation} failed: {detail}",
  "client.no_response": "No HTTP response was received",
  "client.http_status": "HTTP {status}",
  "client.attachment_empty": "The attachment response carried no data payload",

  // ── ops：执行层回执与诊断 ───────────────────────────────────
  "ops.list_separator": ", ",
  "ops.missing_params": "Action {action} is missing parameters: they must be materialized through assembleSlots first",
  "ops.document_deleted":
    "Document {id} was deleted successfully; its extracted memory units and chunks were removed with it.",
  "ops.page_refresh_not_found":
    "Node {id} is not a knowledge page (folders have no backing mental model), or it is not in this knowledge bank; nothing to refresh.",
  "ops.operation_not_found":
    "Operation {id} was not found: the id may be misspelled, or the operation row was cleaned up.",
  "ops.operation_finished":
    "Operation {id} has already finished ({status}); cancel only applies to queued or running work, so there is nothing to abort.",
  "ops.cancel_failed":
    "Operation {id} could not be cancelled: {message}. Cancel only aborts unfinished work; if it already completed, check its status first, then roll back the documents it wrote.",
  "ops.cancelled":
    "Operation {id} was cancelled; cancel only aborts queued or running work, and content already written to the bank is untouched.",
  "ops.unhandled_adapter": "executeAction does not handle adapter actions: {action}",
  "ops.undo_not_retain":
    "Operation {id} already finished ({type}); cancel cannot roll it back, and this kind of operation leaves no writable documents to delete.",
  "ops.unknown_type": "unknown type",
  "ops.undo_no_documents":
    "Operation {id} already finished; the cancel endpoint will not roll back a finished operation, and it left no attributable document ids. Open hindsight://{bank}/documents to find the documents it wrote, or delete them one by one by id.",
  "ops.undo_all_missing":
    "The documents written by operation {id} ({documents}) are all gone from the bank; there is nothing to delete.",
  "ops.undo_some_missing": "Also gone from the bank: {documents}.",
  "ops.undo_deleted":
    "Operation {id} already finished, so cancel cannot roll it back; its written documents were deleted instead: {documents}. The memory units extracted from them were deleted along with the documents. {rest}",
  "ops.offline_queued":
    "Remote Hindsight is unreachable; the content was written to the local queue at {path}: {message}",
  "ops.offline_queue_failed":
    "Remote Hindsight is unreachable and local enqueueing also failed; the content was not staged: {message}",
  "ops.offline_not_submitted": "Remote Hindsight is unreachable; nothing was submitted: {message}",
  "ops.request_rejected": "Hindsight rejected this request: {message}",
  "ops.legacy_not_wired":
    "Legacy judging is not wired: natural-language intent needs a judge port; an explicit action does not.",
  "ops.stale_generation":
    "The plan was generated under config generation {plan}; the current generation is {current}; an old approval cannot be reused on a new policy.",
  "ops.stale_bank":
    "The plan's target bank {bank} is no longer in the current policy; start the call again under the current configuration.",
  "ops.readonly_write": "{action} is a write action, and this session is a read-only subagent.",
  "ops.dispatch_required":
    "Action {action} must be dispatched by the adapter layer: inject the resource view through ToolPorts.dispatch.",
  "ops.missing_slots": "{action}: missing {missing}. {reason}",
  "ops.unhandled_action": "Action {action} has no execution-layer branch",
  "ops.missing_query": "missing_query: recall needs a non-empty query.",
  "ops.no_recall_banks": "No recallable bank: recall will not implicitly enable disabled banks.",
  "ops.standalone_multi_bank":
    "Recall matched {count} banks ({banks}), but there is no recall coordinator; standalone mode can only issue HTTP recall against a single bank.",
  "ops.step_label": "step {index} \"{command}\"",
  "ops.step_diagnosis": "{label}: {reason}",
  "ops.step_readonly_write":
    "{label} is the write action {action}, and this session is a read-only subagent.",
  "ops.step_unknown_bank": "{label}: the judged bank {bank} is not in the current configuration.",
  "ops.step_missing_slots": "{label}: missing {missing}. {reason}",
  "ops.legacy_recall_off": "recallMode=off: judged recall is disabled too, and it will not fall back to any other engine.",
  "ops.legacy_recall_no_query": "Recall is missing a non-empty query.",
  "ops.legacy_recall_no_bank": "Recall has no determined target bank.",
  "ops.no_banks_configured":
    "No memory bank is configured. Register one under `banks` in the plugin configuration first.",
  "ops.bank_target_ambiguous":
    "Cannot determine which memory bank this operation should target. Configured banks: {banks}.",
  "ops.unresolved_intent":
    "Cannot determine a specific operation from the instruction. Please provide a clear action verb and target.",
  "ops.suggest.recall": '{"action":"recall","query":"<question to look up>"}',
  "ops.suggest.enable_recall": "Enable recall.enabled for the banks to recall from in the configuration.",
  "ops.suggest.recall_bank": '{"action":"recall","target":"{bank}","query":"{query}"}',
  "ops.suggest.hand_back": "Hand the conclusion and target bank back to the main session and let it start this write.",

  // ── direct：确定性路由与引导提示 ────────────────────────────
  "direct.list_separator": ", ",
  "direct.unregistered_action": "TOOL_ACTIONS does not register action {action}",
  "direct.unknown_hint": "HINT_TEMPLATES has no {scenario}",
  "direct.unknown_action_diagnosis":
    "Unknown action \"{action}\": action ids must come from TOOL_ACTIONS, and an unknown id never falls back to intent.",
  "direct.unknown_action_example": '{"action":"<action id>"}; available: {catalog}',
  "direct.rejected_fields":
    "Action {action} does not accept fields {fields}; one call expresses exactly one action.",
  "direct.missing_query":
    "missing_query: {action} needs a non-empty query; an empty query does not degrade into an unfocused global recall.",
  "direct.retain_source_required":
    "retain needs exactly one body source: content or file; the direct path never guesses a body from intent.",
  "direct.retain_sources_exclusive":
    "retain's content and file are mutually exclusive: one call may supply only one, and the plugin will not choose for you.",
  "direct.retain_empty": "retain's content is empty: an empty write only creates a zero-unit junk document.",
  "direct.document_delete_needs_id": "Deleting a document needs an id, or a target pointing at documents/<document id>.",
  "direct.page_needs_ref": "{action} needs an id, a lookupName, or a target pointing at a unique knowledge page.",
  "direct.create_needs_name": "{action} needs name (a short title).",
  "direct.create_needs_source_query": "{action} needs sourceQuery (the question this page/model should answer).",
  "direct.folder_create_needs_name": "knowledge_base.folder_create needs name.",
  "direct.page_update_needs_ref":
    "Updating a knowledge page needs an id, a lookupName, or a target pointing at a unique page.",
  "direct.page_update_needs_patch":
    "Updating a knowledge page needs at least one patch: name, sourceQuery, parentId (null moves to root), tags ([] clears), or refresh:true.",
  "direct.model_needs_ref": "{action} needs an id, a lookupName, or a target pointing at a unique mental model.",
  "direct.operation_needs_id": "{action} needs an id, or a target pointing at operations/<operation id>.",
  "direct.read_needs_target": "read needs a registered resource anchor target.",
  "direct.read_needs_target_short": "read needs a registered resource anchor.",
  "direct.conflict_id":
    "The id \"{leaf}\" in target and the id \"{id}\" in the parameters disagree: both anchor spellings must point at the same resource.",
  "direct.create_generated_leaf":
    "create cannot take an existing leaf \"{leaf}\" as a new name; to modify an existing object, use {followup}.",
  "direct.conflict_name":
    "The name \"{leaf}\" in target and name \"{name}\" disagree: both names must agree, or supply only one.",
  "direct.wrong_leaf_type": "target \"{target}\" points at {pattern}, which is not a leaf type {action} can use.",
  "direct.plugin_level_target": "target \"{target}\" is a plugin-level address, but {action} needs a memory bank.",
  "direct.bank_recall_disabled":
    "Bank {bank} has recall.enabled=false; tool recall will not implicitly enable it, and explicit browsing can still read the resource tree.",
  "direct.no_banks_dispatch": "No memory bank is configured, so this action cannot be dispatched.",
  "direct.multiple_banks":
    "{action} needs exactly one bank, but several are configured ({banks}); the direct path will not choose for you.",
  "direct.recall_mode_off":
    "recallMode=off: tool recall and all automatic retrieval are disabled; explicit reflect still works.",
  "direct.no_banks_recall": "No bank is configured, so recall is impossible.",
  "direct.no_enabled_banks":
    "No bank has recall.enabled on: federated recall never implicitly scans disabled banks.",
  "direct.readonly_write":
    "{action} is a write action, and this session is a read-only subagent; writes must happen in the main session.",
  "direct.bank_read_only":
    "Bank {bank} has access={access}, so the write is rejected; the direct path will not try another bank.",
  "direct.bank_retain_off": "Bank {bank} has retain.mode=off and does not accept new memories.",
  "direct.bank_auto_target_false":
    "Bank {bank} sets retain.autoTarget=false: writes are allowed only when the original caller explicitly names this bank, and a classifier-guessed bank does not count.",
  "direct.main_view_readonly":
    "\"{path}\" is a main-only view, and a read-only subagent cannot read it.",
  "direct.missing_query_bare":
    "missing_query: recall needs a non-empty query; a bare recall does not become an unfocused global recall.",
  "direct.mutation_not_hindsight":
    "This sentence is not a Hindsight memory/knowledge-base operation; this tool will not rewrite it into a write. See meta.help for the available actions.",
  "direct.mutation_generic":
    "{label}: the direct route does not guess writes from natural language. To operate on Hindsight, use an explicit action; to see usage, call {\"action\":\"meta.help\"}.",
  "direct.mutation_compound":
    "This sentence contains several things ({label}): one hindsight call performs exactly one action, so split it into separate calls, for example {action}.",
  "direct.mutation_write":
    "\"{label}\" is a write action ({action}); the direct route will not guess a write from topic similarity, so use an explicit action instead.",
  "direct.intent_empty":
    "intent must not be empty: either give an action, or give a memory question to look up.",
  "direct.ambiguous_target":
    "target \"{target}\" is not a recognizable memory anchor. {banks}",
  "direct.no_banks_short": "No bank is configured.",
  "direct.available_banks": "Available short names: {banks}.",
  "direct.unknown_target": "target \"{target}\" is not a registered resource path.",
  "direct.unknown_bank": "The bank \"{bank}\" in target is not in the configuration. {banks}",
  "direct.no_banks_write": "No memory bank is configured, so a write has nowhere to land.",
  "direct.no_write_candidates":
    "{action} has no candidate bank: the configured banks ({banks}) are either read-only, retain.mode=off, or declare autoTarget:false (which requires an explicit target).",
  "direct.multiple_write_banks":
    "Several writable banks ({banks}) can accept this {action}; the direct path will not pick one by topic.",
  "direct.mutation.label.cancel_operation": "cancel async operation",
  "direct.mutation.label.document_delete": "delete document",
  "direct.mutation.label.page_delete": "delete knowledge page",
  "direct.mutation.label.folder_create": "create folder",
  "direct.mutation.label.page_create": "create knowledge page",
  "direct.mutation.label.page_update": "update knowledge page",
  "direct.mutation.label.model_create": "create mental model",
  "direct.mutation.label.model_refresh": "refresh mental model",
  "direct.mutation.label.model_delete": "delete mental model",
  "direct.mutation.label.retain": "retain content",
  "direct.mutation.label.not_hindsight": "not a Hindsight operation",
  "direct.mutation.label.unspecified_write": "write action not specified",
  "direct.suggest.query": '{"action":"{action}","query":"<keywords or question>"}',
  "direct.suggest.retain_content": '{"action":"retain","target":"<bank>","content":"<body>"}',
  "direct.suggest.retain_file": '{"action":"retain","target":"<bank>","file":"<local path>"}',
  "direct.suggest.retain_content_short": '{"action":"retain","content":"<body>"}',
  "direct.suggest.document_delete":
    '{"action":"document.delete","target":"<bank>","id":"<document id>"}',
  "direct.suggest.page_lookup": '{"action":"{action}","target":"<bank>","lookupName":"<page name>"}',
  "direct.suggest.create":
    '{"action":"{action}","target":"<bank>","name":"<name>","sourceQuery":"<source query>"}',
  "direct.suggest.create_named":
    '{"action":"{action}","target":"<bank>","name":"{name}","sourceQuery":"<source query>"}',
  "direct.suggest.folder_create":
    '{"action":"knowledge_base.folder_create","target":"<bank>","name":"<folder name>"}',
  "direct.suggest.page_update":
    '{"action":"knowledge_base.page_update","target":"<bank>","lookupName":"<page name>","name":"<new title>"}',
  "direct.suggest.update_refresh_target":
    '{"action":"knowledge_base.page_update","target":"{target}","refresh":true}',
  "direct.suggest.page_update_refresh":
    '{"action":"knowledge_base.page_update","target":"<bank>","lookupName":"<page name>","refresh":true}',
  "direct.suggest.model_lookup": '{"action":"{action}","target":"<bank>","lookupName":"<model name>"}',
  "direct.suggest.operation": '{"action":"{action}","target":"<bank>","id":"<operation id>"}',
  "direct.suggest.read": '{"action":"read","target":"hindsight://<bank>/…"}',
  "direct.suggest.target_with_example": '{"action":"{action}","target":"{target}"}',
  "direct.suggest.bank_target": '{"action":"{action}","target":"<bank>"}',
  "direct.suggest.read_bank": "read hindsight://{bank}",
  "direct.suggest.reflect": '{"action":"reflect","target":"<bank>","query":"<question>"}',
  "direct.suggest.enable_recall":
    "Enable recall.enabled for the banks to recall from in the configuration, or explicitly name an enabled bank.",
  "direct.suggest.hand_back": "Hand the conclusion and target bank back to the main session and let it start this write.",
  "direct.suggest.writable_bank": '{"action":"{action}","target":"<writable bank>"}',
  "direct.suggest.retain_writable":
    '{"action":"retain","target":"<bank accepting writes>","content":"<body>"}',
  "direct.suggest.explicit_bank": '{"action":"{action}","target":"{bank}"}',
  "direct.suggest.explicit_bank_retain": '{"action":"{action}","target":"{bank}","content":"<body>"}',
  "direct.suggest.main_view":
    "Read this anchor in the main session, or read the bank's public view instead.",
  "direct.suggest.recall_query": '{"action":"recall","query":"<keywords or question to look up>"}',
  "direct.suggest.recall_question": '{"action":"recall","query":"<question>"}',
  "direct.suggest.register_bank": "Register a memory bank in the configuration first.",
  "direct.suggest.recall_bank": '{"action":"recall","target":"{bank}","query":"<question>"}',
  "direct.suggest.register_writable_bank": "Register a writable memory bank in the configuration first.",
  "direct.suggest.write_candidate":
    '{"action":"{action}","target":"<writable bank>","content":"<body>"}',
  "direct.suggest.pick_bank": '{"action":"{action}","target":"{bank}"}',
  "direct.suggest.pick_bank_retain": '{"action":"{action}","target":"{bank}","content":"<body>"}',
  "direct.example.page": "hindsight://{bank}/knowledge-base/pages/<page id>",
  "direct.example.model": "hindsight://{bank}/mental-models/<model id>",
  "direct.example.operation": "hindsight://{bank}/operations/<operation id>",
  "direct.example.document": "hindsight://{bank}/documents/<document id>",
} as const;

export const coreZh = {
  // ── paths：资源树 ───────────────────────────────────────────
  "paths.unregistered_route": "未登记的资源树路由：{pattern}（路径必须来自 PATH_ROUTES）",
  "paths.missing_param": "路由 {pattern} 缺少参数 {name}",

  // ── config：两级配置解析 ────────────────────────────────────
  "config.root_must_be_object": "配置根必须是对象",
  "config.unknown_key": "未登记的配置键：CONFIG_KEYS 里没有这一项，是拼写错误或已废弃的字段",
  "config.must_be_object": "必须是对象",
  "config.must_be_type": "类型必须是 {type}",
  "config.nonempty": "不能为空",
  "config.must_match_pattern": "必须匹配 {pattern}",
  "config.must_be_one_of": "取值必须是 {values}",
  "config.value_excluded": "不得取值 {value}",
  "config.must_be_integer": "必须是整数",
  "config.min": "不得小于 {min}",
  "config.max": "不得大于 {max}",
  "config.array_items_must_be_one_of": "数组成员必须是 {values}",
  "config.required_missing": "缺少必填配置",
  "config.banks_must_be_array": "必须是 bank 配置对象的数组",
  "config.banks_empty": "至少配置一个 bank：资源树与 judge 选项都从它派生",
  "config.disabled_bank_needs_id": "禁用 bank 时必须提供非空 id",
  "config.bank_id_duplicate": "bank 短名 {id} 重复",
  "config.role_placeholder_unresolved":
    "含 {placeholder} 但没有可用的角色名：显式传入 role，或配置 defaultRole",
  "config.invalid_observation_scopes":
    "必须是 observationScopes：scope 模式名，或非空的标签组列表（INV-10 不留空）",
  "config.legacy_recall_mode": "旧值 {value} 已自动迁移；新的 recallMode 只表示召回引擎，不再包含触发频率",
  "config.must_be_string_array": "必须是字符串数组",
  "config.legacy_trigger_ignored": "未识别的旧触发点 {value} 已忽略",
  "config.legacy_triggers_migrated": "旧触发点已迁移为 passiveTriggers",
  "config.deprecated_key": "配置键 {key} 已废弃",
  "config.secret_unset": "<未设置>",

  // ── payload：retain 载荷 ────────────────────────────────────
  "payload.supported_forms": "图片 png/jpg/jpeg/gif/webp/bmp、文档 pdf/doc/docx/xls/xlsx/ppt/pptx、或 UTF-8 文本",
  "payload.unrecognized_text":
    "{path} 不是可识别的图片或文档，也不是合法的 UTF-8 文本；支持的形式：{forms}。",
  "payload.read_failed": "读取文件失败：{path}（{message}）",
  "payload.not_attachment": "{path} 既不是图片也不是文档，无法作为附件上传；支持的形式：{forms}。",
  "payload.reference_unreadable": "引用的文件不存在或不可读：{path}（来自 {source}；{message}）",
  "payload.inline_source": "内联文本",

  // ── queue：本地重试队列 ─────────────────────────────────────
  "queue.no_transition": "队列状态机没有 {from} --{event}--> 的迁移（见 QUEUE_TRANSITIONS）",
  "queue.entry_not_object": "队列条目不是对象",
  "queue.missing_id": "缺少 id",
  "queue.unknown_state": "未登记的状态 {state}",
  "queue.missing_created_at": "缺少 createdAt",
  "queue.missing_attempts": "缺少 attempts",
  "queue.missing_bank": "缺少 bank",
  "queue.missing_item": "缺少 item",
  "queue.invalid_content": "item.content 必须是字符串或内容块数组",
  "queue.max_attempts_exceeded": "超过 {max} 次提交仍未成功",

  // ── pack：提示词资源包 ──────────────────────────────────────
  "pack.missing_instructions": "提示词包缺少 judge/{question}.md 的 Instructions",
  "pack.missing_criteria": "提示词包 judge/{question}.md 缺少判据 {options}",
  "pack.missing_builtin_file": "内置提示词包缺少 {file}",
  "pack.judge_missing_instructions": "judge/{question}.md 缺少 Instructions",
  "pack.judge_missing_criteria": "judge/{question}.md 缺少判据 {option}",

  // ── render：Markdown 视图 ───────────────────────────────────
  "render.bank": "- Bank：`{bank}`",
  "render.path": "- 路径：`{path}`",
  "render.unknown": "未知",
  "render.bank_root": "- Bank 根：`{path}`",
  "render.semantic_recall": "- 语义召回：`{url}`",
  "render.section.continue": "## 继续",
  "render.section.deep_search": "## 深搜",
  "render.section.pagination": "## 翻页",
  "render.section.attachments": "## 附件",
  "render.pagination.previous": "- [上一页]({url})",
  "render.pagination.next": "- [下一页]({url})",
  "render.recall.title": "# 召回：{query}",
  "render.recall.hits": "- 命中：{total} 条（本次显示 {shown} 条，offset {offset}，limit {limit}）",
  "render.recall.note": "- 说明：{note}",
  "render.recall.self": "- 本页：`{url}`",
  "render.recall.scope": "- 范围：{scope}",
  "render.recall.empty": "_没有命中的事实。_",
  "render.recall.table_header": "| 事实 | 类型 | 日期 | 证据链 |",
  "render.recall.next_query": "- 换关键词：`{url}`",
  "render.recall.observations": "- 只看观测：`{url}`",
  "render.recall.documents": "- 浏览文档：`{url}`",
  "render.error.target": "- 目标：`{path}`",
  "render.error.detail": "- {detail}",
  "render.error.next": "## 下一步",
  "render.gap.title": "# 暂不可读：{path}",
  "render.gap.endpoint": "- 服务端端点：`{endpoint}`",
  "render.gap.reason": "- 缺口：{gap}",
  "render.gap.alternatives": "- 可用替代：",
  "render.gap.no_alternatives": "  - 暂无替代入口。",
  "render.gap.nav": "## 导航",
  "render.gap.tree": "- 资源树：`hindsight://`",
  "render.gap.recall_template": "- 召回模板：`hindsight://<bank>/recall?query=<关键词>`",
  "render.example.query": "<关键词>",
  "render.docs.title": "# 文档：{bank}",
  "render.docs.total": "- 总数：{total}",
  "render.docs.showing": "- 显示：{shown} 条（offset {offset}，limit {limit}）",
  "render.docs.query": "- 查询：{query}",
  "render.docs.note":
    "- 说明：Hindsight 服务端目前不提供跨 bank 的附件全局索引；图片与附件需通过文档内的图片占位符或引用路径查看。",
  "render.docs.empty": "_没有找到文档。_",
  "render.docs.unit_one": "个记忆单元",
  "render.docs.unit_other": "个记忆单元",
  "render.docs.meta": "{chars} 字符 · {units} {unit} · 创建 {created} · 更新 {updated}",
  "render.docs.anchor": "  - 门牌：`{path}`",
  "render.docs.exact": "- 精确文档：直接读文档门牌（id 可含目录，例如 `2026-03/notes.md`）。",
  "render.docs.query_url":
    "- 带查询：`{url}`（`q` 与 `query` 两种拼写都接受，原生 `read` 原样透传）。",
  "render.docs.prev": "- [上一页]({url})（offset {offset}）",
  "render.docs.next": "- [下一页]({url})（offset {offset}）",
  "render.docs.current": "- 当前页：`{url}`",
  "render.doc.local_anchor": "> [本地文件锚点]：{path}（存在：{exists}）",
  "render.doc.created": "- 创建：{value}",
  "render.doc.updated": "- 更新：{value}",
  "render.doc.memory_units": "- 记忆单元：{count}",
  "render.doc.tags": "- 标签：{tags}",
  "render.doc.chunks": "- 分块：`{url}`",
  "render.doc.attachment_named": "- [`{id}`]({url})（{filename}）— {mediaType} · {bytes} 字节",
  "render.doc.attachment": "- [`{id}`]({url}) — {mediaType} · {bytes} 字节",
  "render.doc.documents_url": "- 文档列表：`{url}`",
  "render.doc.no_original": "_这份文档没有保留原始正文。_",
  "render.chunk.title": "# 分块 {index} / {document}",
  "render.chunk.chunk": "- 分块：`{id}`",
  "render.chunk.document": "- 文档：`{path}`",
  "render.chunk.document_chunks": "- 文档分块：`{url}`",
  "render.chunk.truncated": "- 已截断：{value}",
  "render.chunk_list.title": "# 分块列表：{document}",
  "render.chunk_list.listed": "- 列出：{count}",
  "render.chunk_list.listed_of": "- 列出：{count} / {total}",
  "render.chunk_list.empty": "_没有分块。_",
  "render.chunk_list.stable_hint":
    "- 稳定分块叶：用上表的 `chunks/<序号>` 门牌；序号是服务端 `chunk_index`，不是列表偏移。",
  "render.memory.title": "# 事实 {id}",
  "render.memory.type": "- 类型：{type}",
  "render.memory.date": "- 日期：{date}",
  "render.memory.context": "- 上下文：{context}",
  "render.memory.entities": "- 实体：{entities}",
  "render.memory.chunk": "- 分块：`{path}`",
  "render.memory.evidence_chain":
    "- 证据链：`fact` → `chunk` → `document`；沿上面三门牌逐级核对原文与日期。",
  "render.page.pending":
    "_内容正在构建中（任务 ID: {id}）；构建还没写完，此刻的空正文不代表作用域内没有匹配事实。_",
  "render.page.indexed_empty":
    "_这篇页面已建立索引（{time}），但作用域内没有匹配的事实（例如观测），因此正文为空。_",
  "render.page.empty": "_这篇页面还没有内容；首次构建正在进行。_",
  "render.model.unknown_time": "未知时间",
  "render.model.generated_fresh": "内容已生成（最近刷新：{time}）— 当前为最新状态。",
  "render.model.generated_stale":
    "内容已生成（最近刷新 {time}）— 库内有新记忆等待下次刷新整合，当前呈现已归纳版本，非刷新失败。",
  "render.model.pending":
    "内容正在构建中（任务 ID: {id}）；构建还没写完，此刻的空正文不代表没有可提取的内容。",
  "render.model.refresh_failed":
    "刷新失败（失败时间 {time}）；当前无内容，可通过 refresh 重新触发。",
  "render.model.kp_not_built": "知识页后台模型尚未完成构建。",
  "render.model.built_fresh": "已完成构建（最近刷新：{time}）— 当前为最新状态。",
  "render.model.built_stale": "已完成构建（最近刷新 {time}）— 库内有新记忆等待下次刷新整合。",
  "render.model.built_empty": "已完成刷新（{time}），但在当前取材范围与过滤条件下未提取到有效内容。",
  "render.model.empty": "_这个心智模型还没有内容；还没有任何一次刷新完成。_",
  "render.op.title": "# 任务 {id}",
  "render.op.status": "- 状态：{status}",
  "render.op.completed": "- 完成：{value}",
  "render.op.retries": "- 重试次数：{count}",
  "render.op.next_retry": "- 下次重试：{time}",
  "render.op.error": "- 错误：{message}",
  "render.op.mental_model": "- 心智模型：`{path}`",
  "render.op.progress": "## 进度",
  "render.op.stage": "- 阶段：{stage}（{at}）",
  "render.op.processed_total": "- 已处理：{processed} / {total}",
  "render.op.processed": "- 已处理：{processed}",
  "render.op.sub_operations": "## 子任务",
  "render.op.items": " · {count} 项",
  "render.op.child": "- `{path}` — {status}{items}{error}",
  "render.queue.title": "# 重试队列",
  "render.queue.pending": "- 待发送：{count}",
  "render.queue.failed": "- 失败：{count}",
  "render.queue.corrupt": "- 损坏：{count}",
  "render.queue.failed_section": "## 失败",
  "render.queue.corrupt_section": "## 损坏",
  "render.queue.corrupt_entry": "- `{name}` — 载荷不可读，已留在 failed/",
  "render.queue.entry_title": "# 待重试条目 {id}",
  "render.queue.state": "- 状态：{state}",
  "render.queue.attempts": "- 尝试次数：{count}",
  "render.queue.last_error": "- 最近错误：{message}",
  "render.queue.payload": "- 载荷：{kind}",
  "render.queue.payload_text": "文本",
  "render.queue.payload_blocks": "内容块",
  "render.queue.entry_last_error": " — 最近错误：{message}",
  "render.queue.entry": "- `{path}` — bank `{bank}`，{state}，尝试 {attempts} 次{error}",

  // ── slots：参数物化 ─────────────────────────────────────────
  "slots.recall_missing_query":
    "裸 recall 没有查询词：请给出要查的关键词或问题，否则只会拿回一次与问题无关的全域宽召回",
  "slots.unhandled_adapter_action": "assembleSlots 不处理适配层动作 {action}",
  "slots.schema.operation_id": "异步操作 id",
  "slots.schema.content": "指令里真正要沉淀的那段结论原文",
  "slots.retain.no_bank_config": "没有可写入的记忆库配置",
  "slots.retain.no_content":
    "这次 retain 没有任何可沉淀的正文：请用 content 传正文，或用 file 指向本地文件；空 retain 只会生成 0 单元的脏文档",
  "slots.direct.recall_query": "显式 recall 需要非空 query",
  "slots.direct.search_query": "显式 {action} 需要非空 query",
  "slots.direct.delete_document_id": "没有给出要删除的文档 id",
  "slots.direct.no_bank": "没有确定的知识库",
  "slots.direct.page_create_fields": "创建知识页需要 name 与 sourceQuery",
  "slots.direct.folder_name": "创建文件夹需要 name",
  "slots.direct.model_create_fields": "创建心智模型需要 name 与 sourceQuery",
  "slots.direct.operation_id": "显式 {action} 需要操作 id",
  "slots.direct.read_target": "read 需要一个已登记的资源门牌",
  "slots.retain.no_bank": "没有确定可写入的记忆库",
  "slots.retain.xor":
    "显式 retain 的 content 与 file 必须恰好给一个：两个都给或都不给都不是一次确定的写入",
  "slots.retain.blank": "retain 的正文为空：空写入只会生成 0 单元的脏文档",
  "slots.retain.scaffold":
    "这段正文只是操作话术（如「把这篇论文收进 vault」），不是要沉淀的内容；请把真正的正文放进 content 或用 file 指向本地文件",
  "slots.no_payload_source": "没有正文来源",
  "slots.entity.id_conflict":
    "id「{id}」与名称「{name}」解析出的「{resolved}」不是同一个{label}",
  "slots.entity.missing_id": "没有给出 {label} id，也没有点名唯一名称",
  "slots.entity.missing_id_name":
    "没有给出 {label} id，也没有点名 {label} 名称；可用 target 指定虚拟路径，或说出唯一名称",
  "slots.entity.no_lookup":
    "给了{label}名称「{name}」，但当前没有按名称解析的通道；请改给 {slot} 或 target 门牌",
  "slots.entity.no_lookup_target":
    "用户给的是{label}名称「{name}」，但当前没有按名称解析的通道；请改给 {slot}，或用 target 指定虚拟路径",
  "slots.entity.not_found": "没有找到名为「{name}」的{label}",
  "slots.entity.not_found_target":
    "没有找到名为「{name}」的{label}；请先列出清单确认唯一名称，或直接给 {slot}",
  "slots.entity.page_label": "知识页",
  "slots.entity.page_id_hint": "知识页 id（target 路径里的一段，或页面自身给出的 id）",
  "slots.entity.update_node_id_hint": "要被更新的知识页或文件夹 id（target 路径里的一段）",
  "slots.entity.model_label": "心智模型",
  "slots.entity.model_id_hint": "心智模型 id（target 路径里的一段，或模型自身给出的 id）",
  "slots.schema.entity_name": "用户点名的{label}名称（给了 id 就不用给名称）",
  "slots.schema.document_id": "要读或要删的那份已入库文档 id（文档门牌里的一段）",
  "slots.document.missing":
    "没有给出文档 id，也没有点名是哪一份文档；可用 target: hindsight://<bank>/documents/<文档 id> 指定，或先读 hindsight://<bank>/documents 找到它",
  "slots.schema.page_name": "知识页标题（简短名词短语，不要整句指令）",
  "slots.schema.page_source_query": "重建这篇知识页要回答的问题",
  "slots.schema.parent_id": "父文件夹 id（没有就给空）",
  "slots.schema.page_tags": "限定页面取材范围的标签",
  "slots.page_name_missing":
    "没有给出知识页名称（可用 target: hindsight://<bank>/knowledge-base/pages/<页面 id> 指定）",
  "slots.schema.update_node_id": "要被更新的知识页或文件夹 id",
  "slots.schema.update_page_name": "用户点名的知识页名称（不是要改成的新名字）",
  "slots.schema.new_name": "更新后的标题",
  "slots.schema.new_source_query": "新的取材问题",
  "slots.schema.new_parent_id": "新的父文件夹 id",
  "slots.schema.new_tags": "新的标签集合",
  "slots.page_patch_missing":
    "没有给出任何要更新的字段（标题、取材问题、归属、标签），也没有构建/刷新指令",
  "slots.schema.folder_name": "文件夹名称",
  "slots.folder_name_missing": "没有给出文件夹名称",
  "slots.schema.model_name": "心智模型名称（简短名词短语）",
  "slots.schema.model_source_query": "这个模型要长期回答的问题",
  "slots.schema.model_tags": "限定模型取材范围的标签",
  "slots.model_name_missing":
    "没有给出心智模型名称（可用 target: hindsight://<bank>/mental-models/<模型 id> 指定）",
  "slots.id_missing_with_target": "没有给出 {slot}（可用 target 指定虚拟路径）",
  "slots.id_missing": "没有给出 {slot}",

  // ── judge：判定层 ───────────────────────────────────────────
  "judge.unknown_question": "JUDGE_QUESTIONS 未登记题目 {question}",
  "judge.no_options": "题目 {question} 没有可用选项",
  "judge.missing_criteria": "题目 {question} 的选项 {option} 没有判据",
  "judge.missing_projection": "CONTEXT_PROJECTIONS 未登记 {question} 的投影",
  "judge.no_answer": "judge 没有回答 {question}",
  "judge.out_of_options": "judge 答出了 {question} 选项集之外的 {option}（INV-4）",
  "judge.no_action_for_option": "题目 {question} 的选项 {option} 没有对应动作",

  // ── client：HTTP 客户端 ─────────────────────────────────────
  "client.request_failed": "{operation} 失败（{status}）：{detail}",
  "client.request_unavailable": "{operation} 不可用（{status}）：{detail}",
  "client.no_status": "无状态码",
  "client.timeout": "{operation} 超时：{message}",
  "client.cancelled": "已取消",
  "client.transport_failed": "{operation} 传输失败：{message}",
  "client.failed": "{operation} 失败：{detail}",
  "client.no_response": "没有得到 HTTP 响应",
  "client.http_status": "HTTP {status}",
  "client.attachment_empty": "附件响应没有数据载荷",

  // ── ops：执行层回执与诊断 ───────────────────────────────────
  "ops.list_separator": "、",
  "ops.missing_params": "动作 {action} 缺少参数：必须先经 assembleSlots 物化",
  "ops.document_deleted": "已成功删除文档 {id}，其抽取出的记忆单元与分块已随之清除。",
  "ops.page_refresh_not_found":
    "节点 {id} 不是知识页（文件夹没有支撑它的心智模型），或不在这个知识库里，没有可刷新的正文。",
  "ops.operation_not_found": "没有找到任务 {id}：id 可能拼错，或者任务行已经被清理。",
  "ops.operation_finished":
    "任务 {id} 已经结束（{status}），取消只对排队中或执行中的任务有效，没有可中止的工作。",
  "ops.cancel_failed":
    "任务 {id} 没有取消成功：{message}。取消只中止还没跑完的工作；如果它已经完成，请先查任务状态确认，再按它写出的文档回滚。",
  "ops.cancelled":
    "已取消任务 {id}；取消只中止还在排队或执行中的工作，已经写入库里的内容不受影响。",
  "ops.unhandled_adapter": "executeAction 不处理适配层动作 {action}",
  "ops.undo_not_retain":
    "任务 {id} 已经完成（{type}），取消不能回滚它；这类任务没有可按文档删除的写入产物。",
  "ops.unknown_type": "类型未知",
  "ops.undo_no_documents":
    "任务 {id} 已经完成，取消接口不会回滚已完成的任务，而它没有留下可归属的文档 id。请打开 hindsight://{bank}/documents 找到它写入的文档，或按文档 id 逐个删除。",
  "ops.undo_all_missing": "任务 {id} 写出的文档（{documents}）都已经不在库里，没有需要删除的内容。",
  "ops.undo_some_missing": "另有 {documents} 已经不在库里。",
  "ops.undo_deleted":
    "任务 {id} 已经完成，取消不能回滚它，改为删除它写出的文档：{documents}。文档抽出的记忆单元随文档一起删除。{rest}",
  "ops.offline_queued": "远端 Hindsight 不可达，内容已写入本地队列 {path}：{message}",
  "ops.offline_queue_failed": "远端 Hindsight 不可达，本地入队也失败，内容没有暂存：{message}",
  "ops.offline_not_submitted": "远端 Hindsight 不可达，本次没有提交：{message}",
  "ops.request_rejected": "Hindsight 拒绝了这次请求：{message}",
  "ops.legacy_not_wired":
    "legacy 判定未装配：自然语言意图需要 judge 端口；显式 action 不需要它。",
  "ops.stale_generation":
    "该执行计划生成于旧配置版本 {plan}，当前配置已更新为 {current}；旧审批不能复用到新配置上。",

  "ops.stale_bank": "计划目标库 {bank} 已不在当前策略里；请在当前配置下重新发起这次调用。",
  "ops.readonly_write": "{action} 是写操作，当前会话处于只读子代理环境。",
  "ops.dispatch_required": "动作 {action} 必须由适配层派发：请通过 ToolPorts.dispatch 注入资源视图。",
  "ops.missing_slots": "{action}：缺少 {missing}。{reason}",
  "ops.unhandled_action": "动作 {action} 没有对应的执行层分支",
  "ops.missing_query": "missing_query: 召回需要一个非空查询词。",
  "ops.no_recall_banks": "没有可召回的库：召回不会隐式启用被关闭的库。",
  "ops.standalone_multi_bank":
    "召回匹配到 {count} 个库（{banks}），但当前没有召回协调器；standalone 只能对单个库发 HTTP recall。",
  "ops.step_label": "第 {index} 步「{command}」",
  "ops.step_diagnosis": "{label}：{reason}",
  "ops.step_readonly_write": "{label} 是写操作 {action}，当前会话处于只读子代理环境。",
  "ops.step_unknown_bank": "{label}：判定的库 {bank} 不在当前配置里。",
  "ops.step_missing_slots": "{label}：缺少 {missing}。{reason}",
  "ops.legacy_recall_off": "recallMode=off：判定出的召回也被关闭，不会改走任何其它引擎。",
  "ops.legacy_recall_no_query": "召回缺少非空查询词。",
  "ops.legacy_recall_no_bank": "召回没有确定目标库。",
  "ops.no_banks_configured":
    "没有配置记忆库。请先在插件配置的 `banks` 下登记一个。",
  "ops.bank_target_ambiguous":
    "无法确定这次操作该落到哪个记忆库。已配置的库：{banks}。",
  "ops.unresolved_intent": "无法从这条指令确定具体操作。请给出明确的动作动词与目标。",
  "ops.suggest.recall": '{"action":"recall","query":"<要查的问题>"}',
  "ops.suggest.enable_recall": "在配置里打开要召回的库的 recall.enabled。",
  "ops.suggest.recall_bank": '{"action":"recall","target":"{bank}","query":"{query}"}',
  "ops.suggest.hand_back": "把结论与目标库交回 main 会话，由它发起这次写入。",

  // ── direct：确定性路由与引导提示 ────────────────────────────
  "direct.list_separator": "、",
  "direct.unregistered_action": "TOOL_ACTIONS 未登记动作 {action}",
  "direct.unknown_hint": "HINT_TEMPLATES 没有 {scenario}",
  "direct.unknown_action_diagnosis":
    "未知的 action「{action}」：动作 ID 必须来自 TOOL_ACTIONS，未知 ID 绝不会回落到 intent。",
  "direct.unknown_action_example": '{"action":"<动作 ID>"}，可用：{catalog}',
  "direct.rejected_fields": "动作 {action} 不接受字段 {fields}；一次调用只表达一个动作。",
  "direct.missing_query":
    "missing_query: {action} 需要一个非空查询词；空查询不会退化成全域宽召回。",
  "direct.retain_source_required":
    "retain 需要恰好一个正文来源：content 或 file；direct 路径不会从 intent 里猜正文。",
  "direct.retain_sources_exclusive":
    "retain 的 content 与 file 是互斥来源：一次调用只能给一个，插件不会替你挑。",
  "direct.retain_empty": "retain 的 content 为空：空写入只会生成 0 单元的脏文档。",
  "direct.document_delete_needs_id": "删除文档需要 id，或 target 指向 documents/<文档 id>。",
  "direct.page_needs_ref": "{action} 需要 id、lookupName，或 target 指向唯一知识页。",
  "direct.create_needs_name": "{action} 需要 name（简短标题）。",
  "direct.create_needs_source_query": "{action} 需要 sourceQuery（这个页面/模型要回答的问题）。",
  "direct.folder_create_needs_name": "knowledge_base.folder_create 需要 name。",
  "direct.page_update_needs_ref": "更新知识页需要 id、lookupName，或 target 指向唯一页面。",
  "direct.page_update_needs_patch":
    "更新知识页至少要给一个补丁：name、sourceQuery、parentId（null 移到根）、tags（[] 清空）或 refresh:true。",
  "direct.model_needs_ref": "{action} 需要 id、lookupName，或 target 指向唯一心智模型。",
  "direct.operation_needs_id": "{action} 需要 id，或 target 指向 operations/<任务 id>。",
  "direct.read_needs_target": "read 需要一个已登记的资源门牌 target。",
  "direct.read_needs_target_short": "read 需要一个已登记的资源门牌。",
  "direct.conflict_id":
    "target 里的 id「{leaf}」与参数 id「{id}」不一致：两种门牌写法必须指向同一份资源。",
  "direct.create_generated_leaf":
    "create 不能拿一个已存在的叶子「{leaf}」当新名称；如果是要改已存在对象，请用 {followup}。",
  "direct.conflict_name":
    "target 里的名称「{leaf}」与 name「{name}」不一致：两个名称必须一致或只给一个。",
  "direct.wrong_leaf_type": "target「{target}」指向 {pattern}，不是 {action} 能用的叶子类型。",
  "direct.plugin_level_target": "target「{target}」是插件级地址，{action} 需要一个记忆库。",
  "direct.bank_recall_disabled":
    "库 {bank} 的 recall.enabled=false，工具召回不会隐式开启它；显式浏览仍可读资源树。",
  "direct.no_banks_dispatch": "没有配置任何记忆库，这个动作无从派发。",
  "direct.multiple_banks":
    "{action} 需要恰好一个库，但当前有多个（{banks}）；direct 路径不会替你挑库。",
  "direct.recall_mode_off":
    "recallMode=off：工具召回与所有自动检索都已关闭；显式 reflect 仍可用。",
  "direct.no_banks_recall": "没有配置记忆库，无法召回。",
  "direct.no_enabled_banks":
    "没有开启 recall.enabled 的记忆库：联邦召回不会隐式扫过被禁用的库。",
  "direct.readonly_write":
    "{action} 是写操作，当前会话处于只读子代理环境；写入必须在 main 会话里发生。",
  "direct.bank_read_only":
    "库 {bank} 的 access={access}，写操作被拒绝；direct 路径不会再试别的库。",
  "direct.bank_retain_off": "库 {bank} 的 retain.mode=off，不接受新记忆。",
  "direct.bank_auto_target_false":
    "库 {bank} 设置了 retain.autoTarget=false：只有原始调用方显式点名这个库才允许写入，分类器猜出来的库不算。",
  "direct.main_view_readonly": "「{path}」是 main 专属视图，只读子代理不能读。",
  "direct.missing_query_bare":
    "missing_query: 召回需要一个非空查询词；裸 recall 不会变成一次全域宽召回。",
  "direct.mutation_not_hindsight":
    "这句话不是 Hindsight 的记忆/知识库操作；本工具不会把它改写成一次写入。可用动作见 meta.help。",
  "direct.mutation_generic":
    "{label}：direct 路由不从自然语言猜写入。要操作 Hindsight，请用显式 action；要查看用法，调用 {\"action\":\"meta.help\"}。",
  "direct.mutation_compound":
    "这句话里有多件事（{label}）：单次 hindsight 调用只做一个动作，请拆成独立调用，例如 {action}。",
  "direct.mutation_write":
    "「{label}」是写操作（{action}）；direct 路由不会按话题相似度猜一次写入，请改用显式 action。",
  "direct.intent_empty": "intent 不能为空：要么给 action，要么给一句要查的记忆问题。",
  "direct.ambiguous_target": "target「{target}」不是一个可识别的记忆门牌。{banks}",
  "direct.no_banks_short": "当前没有配置记忆库。",
  "direct.available_banks": "可用短名：{banks}。",
  "direct.unknown_target": "target「{target}」不是已登记的资源路径。",
  "direct.unknown_bank": "target 里的库「{bank}」不在配置里。{banks}",
  "direct.no_banks_write": "没有配置任何记忆库，写操作无处落地。",
  "direct.no_write_candidates":
    "{action} 没有候选库：配置里的库（{banks}）要么只读，要么 retain.mode=off，要么声明了 autoTarget:false（需要显式 target）。",
  "direct.multiple_write_banks":
    "有多个可写库（{banks}）都能接这次 {action}；direct 路径不会按主题替你挑库。",
  "direct.mutation.label.cancel_operation": "取消异步任务",
  "direct.mutation.label.document_delete": "删除文档",
  "direct.mutation.label.page_delete": "删除知识页",
  "direct.mutation.label.folder_create": "新建文件夹",
  "direct.mutation.label.page_create": "新建知识页",
  "direct.mutation.label.page_update": "更新知识页",
  "direct.mutation.label.model_create": "新建心智模型",
  "direct.mutation.label.model_refresh": "刷心智模型",
  "direct.mutation.label.model_delete": "删除心智模型",
  "direct.mutation.label.retain": "沉淀正文",
  "direct.mutation.label.not_hindsight": "非 Hindsight 操作",
  "direct.mutation.label.unspecified_write": "未指定具体写入动作",
  "direct.suggest.query": '{"action":"{action}","query":"<关键词或问题>"}',
  "direct.suggest.retain_content": '{"action":"retain","target":"<bank>","content":"<正文>"}',
  "direct.suggest.retain_file": '{"action":"retain","target":"<bank>","file":"<本地路径>"}',
  "direct.suggest.retain_content_short": '{"action":"retain","content":"<正文>"}',
  "direct.suggest.document_delete": '{"action":"document.delete","target":"<bank>","id":"<文档 id>"}',
  "direct.suggest.page_lookup": '{"action":"{action}","target":"<bank>","lookupName":"<页名>"}',
  "direct.suggest.create":
    '{"action":"{action}","target":"<bank>","name":"<名称>","sourceQuery":"<取材问题>"}',
  "direct.suggest.create_named":
    '{"action":"{action}","target":"<bank>","name":"{name}","sourceQuery":"<取材问题>"}',
  "direct.suggest.folder_create":
    '{"action":"knowledge_base.folder_create","target":"<bank>","name":"<文件夹名>"}',
  "direct.suggest.page_update":
    '{"action":"knowledge_base.page_update","target":"<bank>","lookupName":"<页名>","name":"<新标题>"}',
  "direct.suggest.update_refresh_target":
    '{"action":"knowledge_base.page_update","target":"{target}","refresh":true}',
  "direct.suggest.page_update_refresh":
    '{"action":"knowledge_base.page_update","target":"<bank>","lookupName":"<页名>","refresh":true}',
  "direct.suggest.model_lookup": '{"action":"{action}","target":"<bank>","lookupName":"<模型名>"}',
  "direct.suggest.operation": '{"action":"{action}","target":"<bank>","id":"<任务 id>"}',
  "direct.suggest.read": '{"action":"read","target":"hindsight://<bank>/…"}',
  "direct.suggest.target_with_example": '{"action":"{action}","target":"{target}"}',
  "direct.suggest.bank_target": '{"action":"{action}","target":"<bank>"}',
  "direct.suggest.read_bank": "读 hindsight://{bank}",
  "direct.suggest.reflect": '{"action":"reflect","target":"<bank>","query":"<问题>"}',
  "direct.suggest.enable_recall": "在配置里为要召回的库打开 recall.enabled，或显式指定一个开启的库。",
  "direct.suggest.hand_back": "把结论与目标库交回 main 会话，由它发起这次写入。",
  "direct.suggest.writable_bank": '{"action":"{action}","target":"<可写 bank>"}',
  "direct.suggest.retain_writable":
    '{"action":"retain","target":"<接受写入的 bank>","content":"<正文>"}',
  "direct.suggest.explicit_bank": '{"action":"{action}","target":"{bank}"}',
  "direct.suggest.explicit_bank_retain": '{"action":"{action}","target":"{bank}","content":"<正文>"}',
  "direct.suggest.main_view": "在 main 会话里读这个门牌，或改读该库的公开视图。",
  "direct.suggest.recall_query": '{"action":"recall","query":"<要查的关键词或问题>"}',
  "direct.suggest.recall_question": '{"action":"recall","query":"<问题>"}',
  "direct.suggest.register_bank": "先在配置里登记记忆库。",
  "direct.suggest.recall_bank": '{"action":"recall","target":"{bank}","query":"<问题>"}',
  "direct.suggest.register_writable_bank": "先在配置里登记一个可写记忆库。",
  "direct.suggest.write_candidate":
    '{"action":"{action}","target":"<可写 bank>","content":"<正文>"}',
  "direct.suggest.pick_bank": '{"action":"{action}","target":"{bank}"}',
  "direct.suggest.pick_bank_retain": '{"action":"{action}","target":"{bank}","content":"<正文>"}',
  "direct.example.page": "hindsight://{bank}/knowledge-base/pages/<页面 id>",
  "direct.example.model": "hindsight://{bank}/mental-models/<模型 id>",
  "direct.example.operation": "hindsight://{bank}/operations/<任务 id>",
  "direct.example.document": "hindsight://{bank}/documents/<文档 id>",
} satisfies Record<keyof typeof coreEn, string>;
