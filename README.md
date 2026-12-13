# @dbydd/omp-hindsight

[English](README.md) | [简体中文](README.zh-CN.md)

`omp-hindsight` connects a self-hosted or cloud Hindsight instance to the `oh-my-pi` (omp) coding agent as external long-term memory and a knowledge base. It exposes one typed `hindsight` tool, a read-only `hindsight://` resource tree that native `read`/`grep`/`find` can explore, and native omp `task` recall that forks the live conversation.

The default path is **direct-first and judge-free**: explicit typed actions never call a plugin judge, and the only default passive retrieval point is the main session's next compaction, forked from the live pre-compaction conversation.

---

## What ships

1. **One strict tool, direct actions first**
   `hindsight` accepts exactly the SSOT field set: `action`, `intent`, `target`, `content`, `file`, `query`, `id`, `lookupName`, `name`, `sourceQuery`, `parentId`, `tags`, `refresh`.
   - `action` wins over `intent`; an unknown action never falls back to intent.
   - The four-key legacy form `{ intent, content?, file?, target? }` remains accepted.
   - Approval is derived from the same pure plan that executes: metadata and readers are `read`; mutations and untyped natural language are conservative `exec`.

2. **A virtual, read-only memory tree**
   Native `read`/`grep`/`find` work directly on:
   - `hindsight://` and `hindsight://<bank>` — accessible banks, descriptions and search links;
   - `hindsight://<bank>/recall?query=…` or `facts?q=…` — semantic recall;
   - facts → source documents → chunks → attachments;
   - knowledge-base pages, mental models and build operations;
   - `hindsight://queue`, `hindsight://plugin/config`, `hindsight://plugin/operations` (main session only).

3. **Native recall as an omp task subagent**
   Explicit `hindsight({ action: "recall" })` and the main session's compaction delegate to omp's built-in `task` tool. The child is forked from the live session (`SessionManager.forkFrom`) just before compaction, so it sees the real pre-compaction conversation instead of a hand-built excerpt; it then searches `hindsight://` with the same tools as its parent and returns evidence links as its native task result.
   - Model selection uses omp's `modelRoles` chain: `recallModelRole` (default `memory`) → `smol` → the current model. Optional `recallEffort`, `recallSearchHints` and `recallFallback` tune the child.
   - Full tool parity with the parent: no bespoke role file, no search-call or hop budgets, no custom URL regex firewall. Only a minimal anti-recursion guard keeps a recall child from spawning another recall child.
   - The parent can steer it with `write agent://<childId>`; early findings may come back through `agent://<parentId>`.

4. **Bank-scoped writes and an offline retry queue**
   `banks[].retain.autoTarget:false` keeps autonomous writes out of protected banks. Failed remote writes are staged under `.omp/retry-queue/pending/` and replayed with PID isolation.

---

## Installation

```bash
omp plugin add @dbydd/omp-hindsight
```

Or add it to `.omp/config.yml`:

```yaml
plugins:
  - "@dbydd/omp-hindsight"
```

The extension entrypoint is `src/index.ts`; the package manifest declares `omp.extensions`, and publishes `src/`, `ssot/spec.ts`, `hindsight.schema.json` and `packs/`.

---

## Configuration

### Files and precedence

Each directory is read in this exact order, taking the **first present** file:

1. `omp-hindsight.json`
2. `omp-hindsight.jsonc`
3. `hindsight-omp.json` (legacy name)
4. `hindsight-omp.jsonc` (legacy name)

Directories:

- global: `~/.omp/agent/`
- project: `<cwd>/.omp/`

The two names in one directory are alternatives, not layers. A malformed winning file is a visible configuration error; it never silently falls back. Each layer is normalized independently (canonical key beats its legacy alias inside a layer), project explicit values beat global, banks merge by `id`, ordinary arrays replace, and defaults are applied **once** after merging. Omitting a key, `false`, `0` and `[]` remain distinct. Both files missing means the plugin is inert: no tool, no routes, no error.

> **Do not create a second alias filename in the same directory.** The first present candidate wins and every other name is ignored — an edit to the "other" file appears to do nothing. `read("hindsight://plugin/config")` shows the actual loaded file(s) first.

### Config onboarding

- Add `"$schema": "./node_modules/@dbydd/omp-hindsight/hindsight.schema.json"` (or the URL form) for editor and agent validation.
- The ~10 core keys are `baseUrl`, `apiKeyEnvVar`, `enabled`, `routingMode`, `recallMode`, `passiveTriggers`, `passiveCadence`, `retainNudge`, `recallModelRole` and `recallEffort`.
- `banks[].retain.scopes` is required and never empty. Common values are `"per_tag"`, `"combined"`, `"all_tags"` and `"all_tags_strict"`; a non-empty tag-group list is also accepted.
- `recallFallback` defaults to `"programmatic"` and `"diagnostic"` is the only alternative; it never falls back to a judge.

Saving writes only a project patch; it seeds the preferred JSON from the active project file (including legacy/JSONC and disabled-bank tombstones) and leaves the old file intact.

### Minimal example

```json
{
  "baseUrl": "http://127.0.0.1:8888",
  "apiKeyEnvVar": "HINDSIGHT_API_KEY",
  "banks": [
    {
      "id": "vault",
      "bankId": "project-vault",
      "access": "read-write",
      "description": "Primary project knowledge and verified decisions",
      "retain": {
        "mode": "manual",
        "scopes": "per_tag",
        "autoTarget": true
      }
    }
  ]
}
```

### Sample profiles

**Direct default — typed calls, post-compaction retrieval only**

```json
{
  "routingMode": "direct",
  "recallMode": "subagent",
  "passiveTriggers": ["post-compaction"],
  "retainNudge": false,
  "recallModelRole": "memory",
  "recallFallback": "programmatic"
}
```

**Explicit-only — no automatic retrieval at all**

```json
{
  "recallMode": "subagent",
  "passiveTriggers": [],
  "retainNudge": false
}
```

**Legacy behavior, deliberately opted in**

```json
{
  "routingMode": "judge",
  "recallMode": "judge",
  "passiveTriggers": ["context"],
  "passiveCadence": "every-turn",
  "recallInSubagents": true,
  "retainNudge": true
}
```

This restores the old retrieval algorithm on the main session. It still does not enable recall-child injection, child compaction retrieval or recursive spawning. Tuning values such as `recallInjectJudge`/`recallRerankJudge` matter only inside this lane; their presence alone never opts a user into paid judge calls.

**Programmatic inline retrieval**

```json
{
  "recallMode": "programmatic",
  "passiveTriggers": ["post-compaction", "turn-end"],
  "passiveCadence": "every-n-turns",
  "recallEveryNTurns": 5
}
```

### Mode matrix

| Resolved input | `direct` | `hybrid` | `judge` |
|---|---|---|---|
| Explicit `action`, unambiguous meta/help | Validated direct path | Same | Same |
| Intent + content/file with a bank/path or unique writable target | Deterministic retain | Same | Legacy classifier with shared ACL checks |
| Known read command or unprefixed search question | Direct route | Literal/explicit reads direct; ambiguous free text to classifier | Legacy classifier |
| Ambiguous mutating/composite input | Typed hint with independent calls | Legacy classifier/decomposer | Legacy classifier/decomposer |
| Resolved `recall` | Configured recall engine (`subagent`/`programmatic`/`judge`/`off`) | Same | Same |

`recallMode` applies to every resolved recall and every passive retrieval:

- `subagent` → a native task child forked from the live conversation, with later native findings;
- `programmatic` → inline scoped facts, paths and reached/failed banks;
- `judge` → inline legacy ranked/gated candidates;
- `off` → `recall_disabled`; no agent, no programmatic run, no judge, no automatic search.

`reflect` remains an explicit direct HTTP synthesis in every mode. Cross-bank reflect issues one independent read per explicitly requested bank so provenance stays per-bank.

### Key configuration switches

| Key | Default | Meaning |
|---|---|---|
| `routingMode` | `direct` | `direct`, `hybrid`, `judge`; only affects the legacy/intent form. |
| `recallMode` | `subagent` | `subagent`, `programmatic`, `judge`, `off`. |
| `passiveTriggers` | `["post-compaction"]` | `post-compaction`, `context`, `turn-end`; `[]` is explicit-only. |
| `passiveCadence` | `every-turn` | `every-turn` or `every-n-turns`; applies only to optional context/turn-end lanes. |
| `retainNudge` | `false` | Opt-in once-per-main-session/compaction `context_notes` reminder. |
| `recallModelRole` | `memory` | omp `modelRoles` name; falls back to `smol`, then the current model. An exact `provider/model-id` or `inherit` also works. |
| `recallEffort` | omitted | `lo`, `med`, `hi`; forwarded when the host enables `task.enableEffort`. |
| `recallSearchHints` | `[]` | Optional retrieval guidance passed with the task brief. |
| `recallFallback` | `programmatic` | Used only when the native task subagent is unavailable before launch; never a judge fallback. |
| `locale` | `auto` | `auto`, `en`, `zh`. `auto` resolves `OMP_HINDSIGHT_LOCALE` → `LC_ALL` → `LC_MESSAGES` → `LANG`, then defaults to `en`; also switchable in `/hindsight`. |

The complete, generated key list lives in [`docs/generated/config.md`](docs/generated/config.md).

---

## Everyday usage

Typed calls are preferred because the model chooses the operation explicitly:

```json
{"action":"recall","query":"Why did the index migration require two passes?","target":"team"}
```

```json
{"action":"retain","target":"vault","file":"papers/result.pdf","tags":["paper"]}
```

```json
{"action":"knowledge_base.page_update","target":"team","lookupName":"旧页","name":"新页","parentId":null,"refresh":true}
```

```json
{"action":"mental_model.create","target":"team","name":"索引重建","sourceQuery":"索引重建回滚条件"}
```

```json
{"action":"meta.queue"}
```

Natural language remains available as a compatibility lane:

```text
recall 为什么索引迁移需要两遍？
```

```text
查一下向量索引的编译开关
```

```text
把这个结论存进 vault：写前必须校验 bank ACL
```

A bare retrieval verb such as `查一下` or `recall` returns `missing_query`; it does not guess.

### Reading the memory tree

```text
read("hindsight://")
read("hindsight://vault")
read("hindsight://vault/recall?query=两遍迁移")
read("hindsight://vault/facts/<fact-id>")
read("hindsight://vault/documents/<doc-id>/chunks/3")
read("hindsight://vault/knowledge-base/pages/<page-id>")
read("hindsight://vault/attachments/<attachment-id>.png")
```

`grep` and `find` work on the same tree, bounded by the caller's visible banks. Attachments are fetched through `locate` so native image/PDF handling can decode the bytes.

### Steering a recall child

An explicit recall returns `agent://<childId>` and, when asynchronous, `proc://<jobId>`. Continue the conversation with:

```text
write({ path: "agent://<childId>", content: "Follow the linked chunk and check the newer source." })
```

The final answer arrives once as the child's native task result. There is no duplicate synthetic summary and no user-role injection.

---

## Prompt packs

Only the legacy judge lane uses judge prompts. They are Markdown files layered in this order:

| Layer | Path |
|---|---|
| Bundled | `packs/default/` |
| User global | `~/.omp/agent/hindsight-prompts/` |
| Workspace | `<cwd>/.omp/prompts/hindsight/` |
| Explicit | the `promptPack` config value |

Direct routes never initialize judge prompts. A project can override a single file; the rest falls back to the bundled pack.

---

## Quality gates

```bash
bun run verify
```

This runs:

- `tsc -p tsconfig.json`
- `bun run ssot:verify`
- all offline suites: config modes, direct routing, tool modes, recall host/service/triggers, URL search, decision paths, core foundation, rank, adapter layer, prompt packs and i18n.

Explicit opt-ins:

```bash
bun run test:judge        # external SystemOne HTTP
bun run test:container    # live Hindsight container
```

`npm pack --dry-run --json` must include `hindsight.schema.json`, `ssot/spec.ts`, `src/index.ts` and `packs/default/pack.json`, and must not include tests, docs or SSOT generator sources.

---

## Documentation

- [docs/01-system-architecture.md](docs/01-system-architecture.md) — architecture and end-to-end contracts.
- [docs/02-judge-system.md](docs/02-judge-system.md) — direct planning, the legacy lane and prompt packs.
- [docs/03-runtime-lifecycle.md](docs/03-runtime-lifecycle.md) — lifecycle, native task recall and queues.
- [docs/generated/](docs/generated/) — SSOT-generated routes, actions, configuration and invariants.
- [ADAPTER-CONTRACT.md](ADAPTER-CONTRACT.md) — the adapter boundary every module must satisfy.

---

## License

[MIT License](LICENSE) © 2026 dbydd
