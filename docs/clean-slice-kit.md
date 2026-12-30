# clean-slice kit：通用切片委托（worker + 默认团队协议）

> 日期：2026-12-29（v0.2.0 / dia 默认自举更新 2026-12-30） ｜ 状态：实现（kit `clean-slice@0.2.0`；dia 默认自举 2026-12-30） ｜ 归属：dia 内置 kit（`kits/clean-slice/`）

## 是什么

把「默认派子 agent 干活」的通用基座固定在 dia 层，persona 不再各自维护一套 role-team prompt：

- **agents**（`kits/clean-slice/agents/` → 渲染到 `~/.config/opencode/agents/`，均 `mode: subagent`）：
  - `dia-slice-worker`：最小 prompt 切片执行 worker（无 persona 规则）；
  - `dia-verifier`：通用只读独立验收员（edit deny，输出三态 JSON）。
- **协议 skills**（软链到 `~/.config/opencode/skill`、`~/.agents/skills`、`~/.dsh/skills`）：
  - `clean-slice`：默认切片委托协议 + 跨 worktree 并行写条款（写域文件级不相交 / 共享文件归 lead / 合并后统一验收）；
  - `swarm`：并行 fan-out 协议（Frame → Fan out → Aggregate → Report；`partition` / `race` / `mixed`）；
  - `integration`：集成与合并后统一验收协议（lead 唯一 lander / 组合树统一验收 / 冲突 fail-closed / 按片隔离归因）。
- **知识页**：`kits/clean-slice/knowledge/clean-slice.md`（v0.2 口径 / 证据 / 边界），进 `dia kb`。
- **persistent 约定**（opencode 2.7）：判据命令用同步或非 persistent 后台（子会话会等完成才汇报）；只有「之后还要用」的验收伺服才 `persistent: true`（brief 指定端口；worker 回报 `{url, port, pid, 停法}`；lead 验收后收尾停掉；Job API 核对/取消残留）。

## dia 内置默认自举（无 persona 也可用）

2026-12-30 起 clean-slice 升为 **dia 默认能力**（设计见 [design/multi-agent-collab.md](design/multi-agent-collab.md) D1/D6/D8 Q1）：

- `dia postinstall` 自动装配内置 clean-slice kit（含 agents/skills/knowledge），并把「dia 默认协作行为」受管块写入
  `~/.config/opencode/AGENTS.md`（marker：`<!-- >>> dia-managed:default-behavior ... -->` / `<!-- <<< dia-managed:default-behavior -->`）；
- `dia persona add/render` 也会顺带自举（失败不阻断 persona 安装/渲染）；**无 persona 时宿主默认 agent 即可按默认行为干活**；
  不自动改 `default_agent`；
- 受管块只写通用协作硬规则（默认切小片 / 三例外 / brief 四件套 / 总-分校验 / 并行写条件 / 独立验收 / persistent / 不越权），
  不写领域流程；重复自举幂等，写前备份到数据根 `backups/`；
- `DIA_COLLAB_AUTO=1` / `=0` 可强制开 / 关自动装配（默认仅在默认数据根 `~/.dia` 上自动执行，避免测试/CI 的临时数据根污染真实 HOME）；
- persona 订阅（`dia.json` 的 `kits` 写 `clean-slice@>=0.1.0`）**仅兼容保留**：旧订阅仍解析到 0.2.0，不再需要通过订阅获得该能力。
  persona 只在主 prompt 引用本协议、保留自己的领域特化；kit 里不放人格、领域规则或业务知识。

## 默认委托硬规则（skill 正文）

1. 除三例外——纯只读查询（`solo:E1`）/ 单文件微小改动（`solo:E2`）/ 宿主无 subagent 或用户明确要求 solo（`solo:E3`）——
   **必须先切小片、每片 spawn fresh `dia-slice-worker`**，lead 不亲自完成主体实现。
2. 选择 solo 时最终回复必须写 `solo:<命中例外>`；不得把多文件改动拆成多个 E2 蒙混。
3. **worker 报成功 ≠ 收口**：lead 必须总-分校验（读 diff/源文件 + 自己复跑判据 + 列未覆盖/风险）；
   验不了标「无法判定」，不得乐观推进。
4. brief 四件套：目标 / 源文件路径（不转述）/ 验收判据（可执行）/ 写域；不预载规则；写域互斥；最多两轮；不递归 spawn。
5. **并行写**：同一 worktree 内单写者；跨 worktree 并行写允许（每片独立 worktree + 独立分支 + 写域文件级不相交；
   共享文件 barrel/index、`package.json`、lockfile、`tsconfig*.json`、公共配置归 lead 或串行尾片；lead 是唯一 lander，
   合并后统一验收）。细则在 `swarm` / `integration` skill。
6. **独立验收**：证据敏感 / 高风险时挂只读 `dia-verifier`；worker 不得自签；verifier 不替代 lead 的总-分校验。

## 依据与局限

来自一组真实历史代码任务对比（4 任务 × 2 构象 × 3 repeats，单一模型）：

- 质量：clean-slice 12/12 通过隐藏验收；role-team 也 12/12（其中 2 次超时），处于质量天花板；
- 成本：clean-slice 中位 fresh 1.8–2.8× 更低、processed 2.8–4.2× 更低、wall 2.9–4.4× 更短；
- solo 参考臂 7/8（有漏项）。

局限：单模型、单一项目类型、n 小、无消融；结论是 bundle 级工程选择，不是机制级因果。

## 安装 / 自举 / 订阅

```bash
# 默认自举（无 persona 也可用；安装时放行了 postinstall 可跳过）
dia postinstall
dia doctor          # 看 default-behavior 项（clean-slice@0.2.0 · ~/.config/opencode/AGENTS.md）

# persona 订阅：仅兼容保留（旧 dia.json 的 kits[] 仍可用，解析到 0.2.0）
# "kits": ["git@>=0.1.0", "node@>=0.1.0", "change-contract@>=0.1.0", "clean-slice@>=0.1.0"]

# 单独装/验/卸载
dia kit add --from <dia 安装目录>/kits/clean-slice
dia kit verify clean-slice
```

## 升级与冲突

kit `files` 落到宿主目录（如 `~/.config/opencode/agents/dia-slice-worker.md`、`dia-verifier.md`）与 skills 软链。升级 / 回滚 / 同版本刷新时，
若当前内容匹配本 kit 任一版本 `kit.lock` 的记录 → 视为 dia 托管，自动备份后覆盖（无需 `--force`）；
用户手改过的内容（哈希不匹配任何记录）仍 `E_CONFLICT`，`--force` 可覆盖并备份。实现见 `src/kit.ts` 的 `ownedManagedPaths`。

## 宿主差异

- opencode：按名 spawn `dia-slice-worker` / `dia-verifier`。
- dsh 等无按名 subagent 模板的宿主：协议 skill 仍可用；有子会话工具时把 worker 约束放进 prompt，
  没有子会话能力则 `solo:E3 <原因>` 并在最终报告标注（仍按总分校验自检）。
