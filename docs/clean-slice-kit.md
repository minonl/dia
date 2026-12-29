# clean-slice kit：通用切片委托（worker + 默认团队协议）

> 日期：2026-12-29 ｜ 状态：实现（kit `clean-slice@0.1.0`） ｜ 归属：dia 内置 kit（`kits/clean-slice/`）

## 是什么

把「默认派子 agent 干活」的通用基座固定在 dia 层，persona 不再各自维护一套 role-team prompt：

- **worker agent**：`dia-slice-worker`（`mode: subagent`，最小 prompt，无 persona 规则）→ 渲染到
  `~/.config/opencode/agents/dia-slice-worker.md`。
- **协议 skill**：`clean-slice` → 软链到 `~/.config/opencode/skill`、`~/.agents/skills`、`~/.dsh/skills`。
- **知识页**：`kits/clean-slice/knowledge/clean-slice.md`（口径/证据/边界），进 `dia kb`。

persona 只在 `dia.json` 的 `kits` 订阅 `clean-slice@>=0.1.0`，并在主 prompt 引用本协议、
保留自己的领域特化角色；kit 里不放人格、领域规则或业务知识。

## 默认委托硬规则（skill 正文）

1. 除三例外——纯只读查询 / 单文件微小改动 / 宿主无 subagent 或用户明确要求 solo——
   **必须先切小片、每片 spawn fresh `dia-slice-worker`**，lead 不亲自完成主体实现。
2. 选择 solo 时最终回复必须写 `solo:<命中例外>`。
3. **worker 报成功 ≠ 收口**：lead 必须总-分校验（读 diff/源文件 + 自己复跑判据 + 列未覆盖/风险）；
   验不了标「无法判定」，不得乐观推进。
4. brief 四件套：目标 / 源文件路径（不转述）/ 验收判据（可执行）/ 写域；不预载规则；
   写域互斥；最多两轮；不递归 spawn。

## 依据与局限

来自一组真实历史代码任务对比（4 任务 × 2 构象 × 3 repeats，单一模型）：

- 质量：clean-slice 12/12 通过隐藏验收；role-team 也 12/12（其中 2 次超时），处于质量天花板；
- 成本：clean-slice 中位 fresh 1.8–2.8× 更低、processed 2.8–4.2× 更低、wall 2.9–4.4× 更短；
- solo 参考臂 7/8（有漏项）。

局限：单模型、单一项目类型、n 小、无消融；结论是 bundle 级工程选择，不是机制级因果。

## 安装 / 订阅

```bash
# persona 订阅（在 persona 的 dia.json 里加一行即可，persona add/update 时自动分发）
# "kits": ["git@>=0.1.0", "node@>=0.1.0", "change-contract@>=0.1.0", "clean-slice@>=0.1.0"]

# 单独装/验/卸载
dia kit add --from <dia 安装目录>/kits/clean-slice
dia kit verify clean-slice
```

## 升级与冲突

kit `files` 落到宿主目录（如 `~/.config/opencode/agents/dia-slice-worker.md`）。升级 / 回滚 / 同版本刷新时，
若当前内容匹配本 kit 任一版本 `kit.lock` 的记录 → 视为 dia 托管，自动备份后覆盖（无需 `--force`）；
用户手改过的内容（哈希不匹配任何记录）仍 `E_CONFLICT`，`--force` 可覆盖并备份。实现见 `src/kit.ts` 的 `ownedManagedPaths`。

## 宿主差异

- opencode：按名 spawn `dia-slice-worker`。
- dsh 等无按名 subagent 模板的宿主：协议 skill 仍可用；有子会话工具时把 worker 约束放进 prompt，
  没有子会话能力则 `solo:E3 <原因>` 并在最终报告标注（仍按总分校验自检）。
