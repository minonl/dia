---
title: clean-slice 切片委托协议（通用团队默认）
tags: [clean-slice, subagent, delegation, team, worker]
---

# clean-slice：切片委托协议（kit）

> 操作入口是 skill `clean-slice`；本页记录口径、来源与边界。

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
  每片新上下文，不预载 persona 规则/知识。
- **brief 四件套**：目标 / 源文件路径（只给路径，不转述）/ 验收判据（可执行）/ 写域。
- **总-分校验**：worker 报成功 ≠ 收口；lead 必须读改动 + 自己复跑判据 + 列未覆盖/风险，验不了标「无法判定」。
- **最多两轮**；写域互斥；不递归 spawn。

## 归属边界

| 层 | 放什么 |
|---|---|
| **dia clean-slice kit**（本包） | 通用协议 skill + 最小 worker agent 定义 + 本页 |
| **persona** | 订阅本 kit；主 prompt 写默认委托硬规则；保留自己特化角色（只读验收员/规划/对抗/工具链角色）与领域规则/知识 |

约束：kit 不带 persona 人设、领域规则或业务知识；worker 定义保持极简（无规则摘要）。
