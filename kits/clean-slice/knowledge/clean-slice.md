---
title: clean-slice 协作协议（v0.2：切片委托 + 跨 worktree 并行写 + 集成验收 + 独立验收）
tags: [clean-slice, subagent, delegation, team, worker, swarm, integration, verifier]
---

# clean-slice：切片协作协议（kit v0.2）

> 操作入口是 skills `clean-slice` / `swarm` / `integration` 与通用 agents `dia-slice-worker` / `dia-verifier`；
> 本页记录口径、依据与边界。

## 结论（bundle 级，非机制级）

在一组真实历史代码任务对比中（4 个任务 × 2 套构象 × 3 repeats，单一模型、质量天花板）：

- **质量**：clean-slice 12/12 通过隐藏验收；role-team 同样 12/12（其中 2 次触到 35min 超时上限）。
  质量天花板使本次对比**无法区分质量上限**。
- **成本/耗时**：clean-slice 相对 role-team 的中位数：fresh tokens 1.8–2.8× 更低，processed 2.8–4.2× 更低，
  wall 2.9–4.4× 更短，tool calls 2.1–2.3× 更少。
- **solo 参考臂**：8 次中 7/8 通过（1 次漏项）；成本最低但稳定性略差。
- **局限**：单模型、单一项目类型、n 很小、质量天花板；未做 2×2 消融或多模型复验。因此结论只支持
  「作为通用默认」的工程选择，不宣称机制级因果。

## 协议要点

- **默认委托**：除纯只读 / 单文件微小改动 / 宿主无 subagent 或用户明确 solo 三例外，先切小片，每片 fresh worker。
- **solo 显式**：最终回复写 `solo:<命中例外>`。
- **fresh worker**：opencode 按名 `dia-slice-worker`（本 kit 安装到 `~/.config/opencode/agents/`）；
  每片新上下文，不预载 persona 规则/知识；只在 brief 指定的 worktree / 写域内工作，commit 只在 brief 要求时做。
- **brief 四件套**：目标 / 源文件路径（只给路径，不转述）/ 验收判据（可执行）/ 写域。
- **总-分校验**：worker 报成功 ≠ 收口；lead 必须读改动 + 自己复跑判据 + 列未覆盖/风险，验不了标「无法判定」。
- **最多两轮**；不递归 spawn。

### 跨 worktree 并行写（v0.2）

- **同一 worktree 内单写者；跨 worktree 并行写允许**：每片独立 worktree + 独立分支（同一 base commit）+
  写域**文件级不相交**。
- 共享文件（barrel/index、`package.json`、lockfile、`tsconfig*.json`、公共配置）归 lead 或串行尾片；
  两片要改同一共享文件 → 串行。
- 合并后统一验收（组合树）；本地并发上限按机器资源（重活 e2e/build 不并发）。
- **`swarm` skill**：Frame（done predicate + 返回物 + shape：`partition` / `race` / `mixed` 及选型）→
  Fan out（一条消息 spawn 全部 N 个 worker、独立 worktree/输出、verifier 只拿精确 SHA + 方法）→
  Aggregate（缺 SHA/方法的结果丢弃重派一次，仍缺记 gap；gap ≠ pass；每片必须有结果）→
  Report（单份汇总表 + issue + gap）。
- **`integration` skill**：lead 是唯一 lander；集成分支/worktree；固定顺序 `merge`/`cherry-pick`；
  组合树统一验收一次（affected lint / test / build / e2e）；冲突 **fail-closed**；
  失败按片隔离归因（逐个剔除 / bisect）→ 返工对应片 ≤2 轮；收尾 `dia wt clean` + 停 persistent 伺服。

### 独立验收（`dia-verifier`）

- 通用只读验收员（`mode: subagent`，edit deny；装入 `~/.config/opencode/agents/dia-verifier.md`）：
  亲自复跑判据、不读实现者结论转述、临时脚本只写 `/tmp`，输出三态 JSON
  `{"conclusion":"通过|不通过|无法判定","evidence":[...],"uncovered":[...]}`。
- **证据敏感 / 高风险时由 lead 挂起**，在合并树 / code-ready SHA 独立复跑；不预载 persona 规则，只给精确 SHA + 方法。
- **worker 不得自签**；verifier 是可选加强，不替代 lead 的总-分校验。

### opencode 2.7 persistent 约定

- **判据命令**（测试/构建/typecheck）用同步或非 persistent 后台：子会话会等非 persistent 后台完成才汇报。
- **验收伺服**（dev/preview/mock/storybook，之后还有人用）才用 `persistent: true`：brief 指定端口，
  worker 回报 `{url, port, pid, 停法}`；lead 验收后收尾停。
- Job API：`GET /api/experimental/job?sessionID=…&descendants=true` 列活跃 job，
  `POST /api/experimental/job/{id}/cancel` 取消；lead 收尾核查残留。

## 归属边界

| 层 | 放什么 |
|---|---|
| **dia clean-slice kit**（本包） | 通用协议 skills（clean-slice / swarm / integration）+ 最小 worker agent + 通用只读 verifier agent + 本页 |
| **persona** | 订阅本 kit；主 prompt 写默认委托硬规则；保留特化阶段动作与领域规则/知识，引用通用 verifier 或在需要时自行特化 |

约束：kit 不带 persona 人设、领域规则或业务知识；worker/verifier 定义保持通用（无规则摘要）。
