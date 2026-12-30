---
name: swarm
description: 多 worktree 并行 fan-out 协议——Frame 定死完成判据与返回物（partition/race/mixed），Fan out 一次 spawn 全部 worker（独立 worktree/输出），Aggregate 丢弃缺 SHA/方法的结果并记 gap，Report 单份汇总表。
---

# swarm —— 并行 fan-out 协议

> 配合 `clean-slice`（切片 / 写域 / brief 四件套）与 `integration`（合并后统一验收）使用。
> 前提：各片可独立写，写域**文件级不相交**；共享文件留给 lead 或串行尾片。

## 1. Frame（先定死，再 fan out）

- **done predicate**：每片的完成判据（可执行命令或明确检查项）；最终判据以组合树为准。
- **返回物**：每片固定返回格式（固定四项 + 必要信息：提交 SHA、命令与退出码、未完成项）。
- **shape**：
  - `partition`：把独立子问题拆成互斥分片（默认；每片写域文件级不相交）。
  - `race`：同一问题多个候选并行比较，取最快满足判据者（只读或独立 worktree，最后只 land 一个）。
  - `mixed`：探索用 `race`（只读），实现用 `partition`（独立 worktree）。
- **选型规则**：分片边界清晰且可独立验收 → `partition`；需比较方案 / 竞速 / 探索不确定 → `race`；
  既有探索又有实现 → `mixed`。写域相交或分不清 → 退回串行 clean-slice，不强行 fan out。

## 2. Fan out（一条消息 spawn 全部）

- **一条消息 spawn 全部 N 个 worker**：每个 fresh `dia-slice-worker`（不递归），brief 四件套自包含。
- 每个 worker **独立可写输出 / 独立 worktree + 独立分支**（从同一 base commit 起）；端口按片索引由 lead 在 brief 指定。
- 只读 verifier（`dia-verifier`）**只拿精确 SHA + 验收方法**；不读实现者结论转述，不灌 persona 规则或整段对话。

## 3. Aggregate（证据不全不算数）

- 收齐每个分片的结果；**缺 SHA 或缺验证方法 / 命令结果的结果 → 丢弃并重派该片一次**。
- 重派仍缺 → 记 **gap**；**gap ≠ pass**（缺口不得写成通过）。
- **每个分片必须有结果**（成功 / 失败 / gap 三态之一）；不得默默丢片。

## 4. Report（单份汇总）

- 输出**单份汇总表**（分片 / 状态 / SHA / 判据命令 + 退出码 / 未完成项）+ issue 清单 + gap 清单。
- 通过后交 `integration`：lead 单一集成通道合入，在组合树上统一验收；失败按片隔离归因、返工对应片（≤2 轮）。
