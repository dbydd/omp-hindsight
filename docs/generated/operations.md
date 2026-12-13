# 操作目录

> 由 `ssot/gen.ts` 从 `ssot/spec.ts`（SPEC_VERSION 3.0.0）生成，不要手改。
> 源切片：`TOOL_ACTIONS` (executable) and historical `OPERATIONS`


## Executable TOOL_ACTIONS

| 操作 | effect | disposition | 目标 | 字段 | required alternatives | 成功返回的路径 | 说明 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `recall` | read | recall | bank | `query` | — | `:bank/facts/:id`<br>`:bank/chunks/:id` | Federated evidence retrieval. |
| `reflect` | read | http | bank | `query` | — | `:bank/facts/:id` | Synthesize an answer with fact links. |
| `knowledge_base.search` | read | http | bank | `query` | — | `:bank/knowledge-base/pages/:id` | Search knowledge-base pages. |
| `retain` | write | http | bank | `content`<br>`file`<br>`id`<br>`tags` | `content` \| `file` | `:bank/documents/:doc`<br>`:bank/operations/:id` | Retain exactly one typed payload source. |
| `document.delete` | write | http | bank | `id` | `id` \| `target` | `:bank/documents` | Delete a document by ID or document leaf. |
| `knowledge_base.tree` | read | http | bank | — | — | `:bank/knowledge-base` | Read a bank's knowledge-base tree. |
| `mental_model.list` | read | http | bank | — | — | `:bank/mental-models` | List user-visible mental models. |
| `operation.list` | read | http | bank | — | — | `:bank/operations` | List bank operations. |
| `knowledge_base.get` | read | http | bank | `id`<br>`lookupName` | `id` \| `lookupName` \| `target` | `:bank/knowledge-base/pages/:id` | Read a knowledge page. |
| `knowledge_base.page_delete` | write | http | bank | `id`<br>`lookupName` | `id` \| `lookupName` \| `target` | `:bank/knowledge-base` | Delete a knowledge page. |
| `knowledge_base.page_create` | write | http | bank | `name`<br>`sourceQuery`<br>`parentId`<br>`tags` | — | `:bank/knowledge-base/pages/:id`<br>`:bank/operations/:id` | Create a knowledge page and optional build operation. |
| `knowledge_base.folder_create` | write | http | bank | `name`<br>`parentId` | — | `:bank/knowledge-base` | Create a knowledge-base folder. |
| `knowledge_base.page_update` | write | http | bank | `id`<br>`lookupName`<br>`name`<br>`sourceQuery`<br>`parentId`<br>`tags`<br>`refresh` | `id` \| `lookupName` \| `target`<br>`name` \| `sourceQuery` \| `parentId` \| `tags` \| `refresh` | `:bank/knowledge-base/pages/:id`<br>`:bank/operations/:id` | Patch an existing page; refresh-only is valid. |
| `mental_model.get` | read | http | bank | `id`<br>`lookupName` | `id` \| `lookupName` \| `target` | `:bank/mental-models/:id` | Read a mental model. |
| `mental_model.refresh` | write | http | bank | `id`<br>`lookupName` | `id` \| `lookupName` \| `target` | `:bank/mental-models/:id`<br>`:bank/operations/:id` | Refresh a mental model. |
| `mental_model.delete` | write | http | bank | `id`<br>`lookupName` | `id` \| `lookupName` \| `target` | `:bank/mental-models` | Delete a mental model. |
| `mental_model.create` | write | http | bank | `name`<br>`sourceQuery`<br>`tags` | — | `:bank/mental-models/:id`<br>`:bank/operations/:id` | Create a mental model. |
| `operation.get` | read | http | bank | `id` | `id` \| `target` | `:bank/operations/:id` | Read an operation. |
| `operation.cancel` | write | http | bank | `id` | `id` \| `target` | `:bank/operations/:id`<br>`:bank/documents` | Cancel an operation, including completed-retain rollback semantics. |
| `read` | read | url | bank | `target` | `target` | `:bank` | Read any registered hindsight:// resource as the caller. |
| `meta.status` | read | meta | plugin | — | — | `plugin/status.json` | Cached runtime status; no HTTP. |
| `meta.config` | read | meta | plugin | — | — | `plugin/config` | Masked configuration; no HTTP. |
| `meta.banks` | read | meta | plugin | — | — | `` | Configured accessible bank inventory. |
| `meta.queue` | read | meta | plugin | — | — | `queue` | Local retry queue. |
| `meta.help` | read | meta | plugin | — | — | `plugin/operations` | Generated usage guidance. |
| `nothing` | read | noop | none | — | — | — | Explicit no-op. |

## Historical OPERATIONS

| 操作 | 读写 | 目标 | 成功返回的路径 | judge 判据键 | 命令别名 |
| --- | --- | --- | --- | --- | --- |
| `recall` | 读 | bank | `hindsight://{bank}/facts/{id}` | `op.recall` | `/recall` |
| `reflect` | 读 | bank | `hindsight://{bank}/facts/{id}` | `op.reflect` | `/reflect` |
| `read` | 读 | bank | — | `op.read` | — |
| `retain` | 写 | bank | `hindsight://{bank}/documents/{id}`<br>`hindsight://{bank}/operations/{id}` | `op.retain` | `/retain` |
| `document` | 读 | bank | `hindsight://{bank}/documents/{id}` | `op.document` | `/document` |
| `document.delete` | 写 | bank | `hindsight://{bank}/documents` | `op.document.delete` | — |
| `entities` | 读 | bank | `hindsight://{bank}/entities?q=` | `op.entities` | `/entities` |
| `knowledge_base` | 写 | bank | `hindsight://{bank}/knowledge-base/pages/{id}` | `op.knowledge_base` | `/knowledge-base` |
| `mental_model` | 写 | bank | `hindsight://{bank}/mental-models/{id}` | `op.mental_model` | `/mental-models` |
| `bank` | 写 | bank | `hindsight://{bank}/stats` | `op.bank` | `/status` |
| `attachment` | 读 | bank | `hindsight://{bank}/attachments/{id}` | `op.attachment` | `/attachment` |
| `nothing` | 读 | none | — | `op.nothing` | — |
