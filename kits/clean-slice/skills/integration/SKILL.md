---
name: integration
description: 多 worktree 合并后统一验收协议——lead 唯一 lander，集成分支/worktree 固定顺序合入，组合树统一验收一次，冲突 fail-closed，失败按片隔离归因后返工。
---

# integration —— 集成与合并后统一验收协议

> 配合 `clean-slice` 与 `swarm`。前提：各片已在独立 worktree / 分支完成并通过总-分校验，
> **lead 是唯一 lander**（worker 不得自行合入）。

## 1. 单一集成通道

- **lead 是唯一 lander**：创建集成分支 / worktree（从同一 base commit 起，如 `dia wt create <repo> <feature>-int`）。
- 按**固定顺序**合入各片：`merge` 或 `cherry-pick`（一次选一种；记录顺序与各片 SHA），顺序按依赖 / 冲突风险预先排定。
- 冲突（文本或语义）→ **fail-closed**：不猜着合、不把冲突丢给 worker 猜；lead 决定重排 / 串行 / 重切（返工 ≤2 轮）。

## 2. 组合树统一验收（不认单片自测）

- 合完后在**组合树**上**统一验收一次**：affected lint / test / build / e2e（按仓门禁命令；完整记录命令与退出码）。
- 单片自测绿不算数；**最终判据以合并树为准**。
- 任一关键门禁无法执行或证据不足 → 标「无法判定」，不得写成通过。

## 3. 失败按片隔离归因

- 组合树失败 → 按片隔离归因：逐个剔除 / `git bisect` 定位引入片；**不做「猜着合」**。
- 对引入片返工（≤2 轮）；仍失败 → 收缩切片 / 拆分重切 / 退回 lead 决策。
- 返工后重新合入并重跑组合树验收。

## 4. 独立复跑（可选）

- 证据敏感 / 高风险时挂只读 `dia-verifier`，在**合并树 / code-ready SHA** 独立复跑判据（只给精确 SHA + 方法），
  输出三态 JSON；worker 不得自签。

## 5. 收尾

- 清理各片 worktree（`dia wt clean`）+ 停掉 persistent 验收伺服：
  `GET /api/experimental/job?sessionID=…&descendants=true` 核对残留，`POST /api/experimental/job/{id}/cancel` 取消。
- 对外只留集成分支一条（MR / 合并 / 发布按 persona 阶段规则与人类门禁执行）。
- 回报：合并顺序、组合树命令与结果、返工记录、gap 清单、清理结果。
