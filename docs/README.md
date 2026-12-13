# Hindsight-OMP 技术设计文档

本文档集阐述 `omp-hindsight` 插件在 SPEC_VERSION 3.0.0 下的系统架构、直接路由、原生 task 检索、运行时生命周期与工程约束。

---

## 文档结构

```
docs/
├── README.md                      # 本文档：导航与阅读指南
├── 01-system-architecture.md      # 系统架构、端到端交互与核心决策
├── 02-judge-system.md             # 直接规划、legacy judge 车道与提示词包
├── 03-runtime-lifecycle.md        # 生命周期、原生 task 检索、队列与降级
└── generated/                     # SSOT 自动派生参考（勿手改）
    ├── operations.md              # 26 个可执行动作、槽位与返回路由
    ├── config.md                  # 全部配置键、默认值、取值域与迁移元数据
    ├── paths.md                   # hindsight:// 路由、别名、查询拼写与可见性
    ├── invariants.md              # 20 条系统不变量
    └── runtime.md                 # 工具参数、召回分层、回执、提示、队列与模块
```

`generated/` 由 `bun run ssot:gen` 从 `ssot/spec.ts` 派生；`bun run ssot:verify` 做字节级校验。手改生成文件会在门禁中失败。

---

## 核心文档导读

1. **[01-system-architecture.md](01-system-architecture.md)（系统架构与端到端契约）**
   - 单工具、只读 `hindsight://` 资源树与原生 task 检索链路的三角结构；
   - 显式召回、压缩前分叉、`agent://` 双向纠偏与原生结果交付；
   - 为什么默认路径不需要插件 judge、解构器或后台“记忆助手”；
   - 会话历史归 omp `history://`，提炼后的知识归 Hindsight 的正交分工；
   - 直接动作、legacy 兼容、写入隔离与离线重试的边界。

2. **[02-judge-system.md](02-judge-system.md)（直接规划与 legacy 车道）**
   - `routingMode` 三态与显式动作的优先级；
   - 确定性自然语言解析：规范命令、完整门牌读取、普通沉淀、类型化提示；
   - legacy judge 只在被显式选择时装载，其题目、状态投影与提示词资源包；
   - 为什么默认路由零 judge、零解构、零后台模型调用。

3. **[03-runtime-lifecycle.md](03-runtime-lifecycle.md)（运行时生命周期与高可靠队列）**
   - 默认仅 `post-compaction` 被动检索，在 `session_before_compact` 分叉；`context`/`turn-end` 是显式 opt-in；
   - owner/generation 门禁、`SessionManager.forkFrom` 会话继承、原生 task 派发；
   - 工具对等、caller-scoped 库可见性与单一防递归约束；
   - `programmatic` / `judge` 内联引擎、`custom` 归因投递与失败诊断；
   - Hindsight 原生异步写入与本地离线重试队列。

4. **[generated/](generated/)（SSOT 自动派生参考）**
   - 与代码 100% 同步的动作、路由、配置、不变量与运行时表格。

---

## 阅读顺序建议

- 想了解“为什么这样设计”：先读 `01`，再读 `02` 的最后一节与 `03` 的失败模式。
- 要改代码：先读 `ADAPTER-CONTRACT.md`，再对照 `generated/` 的具体条目。
- 要调优或迁移旧配置：直接读 `02` 的模式矩阵与 `generated/config.md` 的迁移列。
