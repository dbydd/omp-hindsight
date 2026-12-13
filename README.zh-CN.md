# @dbydd/omp-hindsight

[English](README.md) | [简体中文](README.zh-CN.md)

`omp-hindsight` 将自托管或云端的 Hindsight 实例接入 `oh-my-pi`（omp）编码助手，作为外接的长期记忆与知识库。它提供一个强类型 `hindsight` 工具、一棵可被原生 `read`/`grep`/`find` 直接浏览的只读 `hindsight://` 资源树，以及基于原生 omp `task`、直接分叉当前会话的记忆检索。

默认路径是**直接动作优先、零插件判定**：显式类型化动作绝不调用插件 judge；默认唯一的被动检索点是主会话下一次压缩，在压缩前从当前会话分叉。

---

## 核心能力

1. **单工具，直接动作优先**
   `hindsight` 只接受 SSOT 规定的有限字段：`action`、`intent`、`target`、`content`、`file`、`query`、`id`、`lookupName`、`name`、`sourceQuery`、`parentId`、`tags`、`refresh`。
   - `action` 优先于 `intent`；未知 action 绝不回落到自然语言分支。
   - 兼容四键 legacy 形式 `{ intent, content?, file?, target? }`。
   - 审批与执行共用同一份纯规划：元数据与读取动作按 `read`，变更动作与未类型化的自然语言按保守 `exec`。

2. **只读虚拟记忆树**
   原生 `read`/`grep`/`find` 可直接操作：
   - `hindsight://` 与 `hindsight://<bank>` —— 可访问的库、描述与检索链接；
   - `hindsight://<bank>/recall?query=…` 或 `facts?q=…` —— 语义召回；
   - 事实 → 来源文档 → 分块 → 附件；
   - 知识页、心智模型与后台构建任务；
   - `hindsight://queue`、`hindsight://plugin/config`、`hindsight://plugin/operations`（仅主会话）。

3. **原生 task 记忆检索子代理**
   显式 `hindsight({ action: "recall" })` 与主会话的压缩都委派给 omp 内置的 `task` 工具。子代理在压缩前通过 `SessionManager.forkFrom` 从**真实会话**分叉，因此能看到压缩前的完整对话，而不是人工拼出的摘录；随后它用与父代理相同的工具检索 `hindsight://`，并把带证据门牌的结果作为原生任务结果返回。
   - 模型选择走 omp 的 `modelRoles` 链：`recallModelRole`（默认 `memory`）→ `smol` → 当前模型；可用 `recallEffort`、`recallSearchHints`、`recallFallback` 微调。
   - 与父代理完全的工具对等：没有自定义角色文件、没有搜索次数/跳数预算、没有自定义 URL 正则防火墙；只有一条最小化的防递归保护，避免检索子代理再派生子代理。
   - 父代理可用 `write agent://<childId>` 持续纠偏；早期发现可通过 `agent://<parentId>` 回传。

4. **库级写入隔离与离线重试队列**
   `banks[].retain.autoTarget:false` 阻止自动写入污染受保护库。远端写入失败时，payload 原子暂存到 `.omp/retry-queue/pending/`，按 PID 隔离重放。

---

## 安装

```bash
omp plugin add @dbydd/omp-hindsight
```

或在 `.omp/config.yml` 中挂载：

```yaml
plugins:
  - "@dbydd/omp-hindsight"
```

扩展入口是 `src/index.ts`；包清单声明 `omp.extensions`，并发布 `src/`、`ssot/spec.ts`、`hindsight.schema.json` 与 `packs/`。

---

## 配置

### 文件与优先级

每个目录严格按以下顺序取**第一份存在**的文件：

1. `omp-hindsight.json`
2. `omp-hindsight.jsonc`
3. `hindsight-omp.json`（旧名）
4. `hindsight-omp.jsonc`（旧名）

目录：

- 全局：`~/.omp/agent/`
- 项目：`<cwd>/.omp/`

同一目录下的两个名字是替代关系，不是叠加层。胜出的文件若解析失败，是可见错误，绝不静默回退。每一层独立归一化（层内 canonical key 覆盖 legacy 别名），项目显式值覆盖全局，`banks` 按 `id` 合并，普通数组整体替换，合并完成后**只应用一次**默认值。省略、`false`、`0` 与 `[]` 始终是不同语义。两份文件都不存在时插件完全静止：不注册工具、不注册路由、不报错。

> **不要在同一目录再建一个别名文件。** 只有第一份存在的候选生效，其它名字会被忽略——改“另一个”文件看起来毫无效果。`read("hindsight://plugin/config")` 会先显示实际生效文件。

### 上手配置

- 加上 `"$schema": "./node_modules/@dbydd/omp-hindsight/hindsight.schema.json"`（或 URL 形式），让编辑器与 Agent 获得补全校验。
- 约 10 个核心键：`baseUrl`、`apiKeyEnvVar`、`enabled`、`routingMode`、`recallMode`、`passiveTriggers`、`passiveCadence`、`retainNudge`、`recallModelRole`、`recallEffort`。
- `banks[].retain.scopes` 必填且不得为空。常用值：`"per_tag"`、`"combined"`、`"all_tags"`、`"all_tags_strict"`；也接受非空标签组列表。
- `recallFallback` 默认 `"programmatic"`，另一选择是 `"diagnostic"`；绝不回落到 judge。

保存只写项目 patch：以当前生效的项目文件（可能是旧名或 JSONC，含禁用 bank 墓碑）为种子写首选 JSON，旧文件原样保留。

### 最小配置

```json
{
  "baseUrl": "http://127.0.0.1:8888",
  "apiKeyEnvVar": "HINDSIGHT_API_KEY",
  "banks": [
    {
      "id": "vault",
      "bankId": "project-vault",
      "access": "read-write",
      "description": "项目主知识与已验证决策",
      "retain": {
        "mode": "manual",
        "scopes": "per_tag",
        "autoTarget": true
      }
    }
  ]
}
```

### 示例配置档案

**直接默认：类型化调用 + 仅压缩后检索**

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

**仅显式：完全关闭自动检索**

```json
{
  "recallMode": "subagent",
  "passiveTriggers": [],
  "retainNudge": false
}
```

**显式恢复旧行为**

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

这会恢复主会话的旧检索算法；仍然不会启用检索子代理注入、子会话压缩检索或递归派生。`recallInjectJudge`/`recallRerankJudge` 等调优值只在这个车道内生效，单独出现绝不会让用户进入付费 judge 调用。

**程序化内联检索**

```json
{
  "recallMode": "programmatic",
  "passiveTriggers": ["post-compaction", "turn-end"],
  "passiveCadence": "every-n-turns",
  "recallEveryNTurns": 5
}
```

### 模式矩阵

| 解析后的输入 | `direct` | `hybrid` | `judge` |
|---|---|---|---|
| 显式 `action`、明确的 meta/帮助 | 校验后的直接路径 | 同上 | 同上 |
| 意图 + content/file，且有库/路径或唯一可写目标 | 确定性 retain | 同上 | 旧分类器，共用 ACL 检查 |
| 可识别的读取命令或无前缀检索问句 | 直接路由 | 字面/显式读取直连，模糊自由文本交旧分类器 | 旧分类器 |
| 模糊的变更/复合输入 | 独立调用的类型化提示 | 旧分类器/解构器 | 旧分类器/解构器 |
| 解析出的 `recall` | 配置的召回引擎（`subagent`/`programmatic`/`judge`/`off`） | 同上 | 同上 |

`recallMode` 作用于所有召回与被动检索：

- `subagent` → 从当前会话分叉的原生 task 子代理，随后以原生任务结果交付发现；
- `programmatic` → 内联返回作用域内的事实、路径与成功/失败库；
- `judge` → 内联旧版排序/门控候选；
- `off` → `recall_disabled`；不启动 agent、不跑 programmatic、不调用 judge、不做任何自动检索。

`reflect` 在所有模式下仍是显式直接 HTTP 综合。跨库 reflect 对每个显式请求的库各发一次独立读取，保留逐库来源。

### 关键开关

| 键 | 默认值 | 含义 |
|---|---|---|
| `routingMode` | `direct` | `direct`、`hybrid`、`judge`；只影响 legacy/intent 形式。 |
| `recallMode` | `subagent` | `subagent`、`programmatic`、`judge`、`off`。 |
| `passiveTriggers` | `["post-compaction"]` | `post-compaction`、`context`、`turn-end`；`[]` 表示仅显式。 |
| `passiveCadence` | `every-turn` | `every-turn` 或 `every-n-turns`；只作用于可选的 context/turn-end 通道。 |
| `retainNudge` | `false` | 可选的主会话/压缩后一次 `context_notes` 提醒。 |
| `recallModelRole` | `memory` | omp `modelRoles` 角色名；依次回退 `smol`、当前模型。也可填精确 `provider/model-id` 或 `inherit`。 |
| `recallEffort` | 省略 | `lo`、`med`、`hi`；宿主开启 `task.enableEffort` 时透传。 |
| `recallSearchHints` | `[]` | 随任务说明传给检索子代理的可选提示。 |
| `recallFallback` | `programmatic` | 仅在原生 task 子代理**派发前**不可用时生效；绝不回落到 judge。 |
| `locale` | `auto` | `auto`、`en`、`zh`。`auto` 依次读取 `OMP_HINDSIGHT_LOCALE` → `LC_ALL` → `LC_MESSAGES` → `LANG`，最终默认 `en`；也可在 `/hindsight` 中切换。 |

完整生成清单见 [`docs/generated/config.md`](docs/generated/config.md)。

---

## 日常用法

优先使用类型化调用，让模型显式选择动作：

```json
{"action":"recall","query":"为什么索引迁移需要两遍？","target":"team"}
```

```json
{"action":"retain","target":"vault","file":"papers/结果.pdf","tags":["paper"]}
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

自然语言仍作为兼容车道：

```text
recall 为什么索引迁移需要两遍？
```

```text
查一下向量索引的编译开关
```

```text
把这个结论存进 vault：写前必须校验 bank ACL
```

裸检索动词（如 `查一下`、`recall`）返回 `missing_query`，不进行猜测。

### 阅读记忆树

```text
read("hindsight://")
read("hindsight://vault")
read("hindsight://vault/recall?query=两遍迁移")
read("hindsight://vault/facts/<fact-id>")
read("hindsight://vault/documents/<doc-id>/chunks/3")
read("hindsight://vault/knowledge-base/pages/<page-id>")
read("hindsight://vault/attachments/<attachment-id>.png")
```

`grep`/`find` 在同一棵树上工作，受调用方可见库范围约束。附件通过 `locate` 拉取，让原生图像/PDF 能力解码字节。

### 指挥检索子代理

显式召回会返回 `agent://<childId>`；异步时还会返回 `proc://<jobId>`。继续对话：

```text
write({ path: "agent://<childId>", content: "沿着链接的分块看，并核对更新的来源。" })
```

终稿只作为子代理的原生任务结果返回一次；没有重复的合成总结，也不会伪造 user 角色消息。

---

## 提示词资源包

只有 legacy judge 车道使用 judge 提示词，按以下层级合并：

| 层级 | 路径 |
|---|---|
| 内置 | `packs/default/` |
| 用户全局 | `~/.omp/agent/hindsight-prompts/` |
| 项目工作区 | `<cwd>/.omp/prompts/hindsight/` |
| 显式配置 | 配置项 `promptPack` 的值 |

直接动作不会初始化 judge 提示词。项目可以只覆盖一个文件，其余自动回退内置包。

---

## 质量门禁

```bash
bun run verify
```

包含：

- `tsc -p tsconfig.json`
- `bun run ssot:verify`
- 全部离线测试：配置模式、直接路由、工具模式、recall host/service/triggers、URL 检索、决策路径、core foundation、rank、适配层、提示词包与 i18n。

显式 opt-in：

```bash
bun run test:judge        # 外部 SystemOne HTTP
bun run test:container    # 真实 Hindsight 容器
```

`npm pack --dry-run --json` 必须包含 `hindsight.schema.json`、`ssot/spec.ts`、`src/index.ts` 与 `packs/default/pack.json`，且不得包含测试、文档或 SSOT 生成器源码。

---

## 文档

- [docs/01-system-architecture.md](docs/01-system-architecture.md)：系统架构与端到端契约。
- [docs/02-judge-system.md](docs/02-judge-system.md)：直接规划、legacy 车道与提示词包。
- [docs/03-runtime-lifecycle.md](docs/03-runtime-lifecycle.md)：生命周期、原生 task 检索与队列。
- [docs/generated/](docs/generated/)：SSOT 自动生成的路由、动作、配置与不变量。
- [ADAPTER-CONTRACT.md](ADAPTER-CONTRACT.md)：所有模块必须满足的适配层边界。

---

## 开源许可

[MIT License](LICENSE) © 2026 dbydd
