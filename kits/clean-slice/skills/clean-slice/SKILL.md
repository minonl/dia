---
name: clean-slice
description: clean-slice 默认委托协议——非只读/非微小改动默认切小片、每片派 fresh dia-slice-worker；跨 worktree 并行写须写域不相交；lead 必须总-分校验后才推进/收口；solo 必须显式标例外。Use when 任何实现/修改/排查任务要开工、拆子任务、派 subagent，或想「自己顺手做完」时。
---

# clean-slice —— 默认切片委托协议

> 这是 dia 的通用团队基座：只放协议与最小 worker/verifier 定义，**不带 persona 人设、领域规则或知识**。
> 并行 fan-out 用 `swarm`，合并后统一验收用 `integration`，独立验收用通用 `dia-verifier`。

## 1. 默认委托（硬规则）

**除下面三种例外，lead 不得亲自完成主体实现**：必须先切小片，每片 spawn 一个 fresh worker
（opencode 用 `subagent` 工具指定 `dia-slice-worker`；没有按名 subagent 的宿主按 §6 降级）。

| 例外 | 判定 | solo 标记示例 |
|---|---|---|
| E1 纯只读查询/回答 | 不改文件、不跑会改状态的命令 | `solo:E1 只读查询` |
| E2 单文件微小改动 | 一步完成、无逻辑分支、无可执行验收需求 | `solo:E2 单文件小改` |
| E3 无 subagent 能力 / 用户明确要求 solo | 宿主没有可用子会话，或用户说「你自己做」 | `solo:E3 宿主无 subagent` / `solo:E3 用户要求` |

- **solo 必须显式**：最终回复必须写出 `solo:<命中例外>`；没有标记 = 绕过默认流程（可审计）。
- 不得把多文件改动拆成多个「单文件小改」蒙混成 E2。
- 例外判断有疑问时按默认走（切小片派 worker），不要默认 solo。

## 2. clean-slice 协议

1. **切小片**：把任务拆成尽量小、能单独说清「做完是什么样」的切片；
   按改动边界切，不按角色切（不预载 planner / builder / verifier 角色 prompt）。
2. **fresh worker**：每片新 spawn（不复用旧会话上下文）。opencode 用 `subagent` 工具指定
   agent `dia-slice-worker`，带上简短 description 与 brief 作为 prompt。
3. **brief 四件套**（自包含，跨 agent 唯一上下文）：
   - **目标**：本次切片要达成什么；
   - **源文件路径**：只给路径/位置，**不要转述文件内容或贴长段规则**；必须遵守的约定给路径让它自己读；
   - **验收判据**：能执行的命令，或明确可检查的结果；
   - **写域**：允许改的文件/目录；越界不做。
4. **不预载规则/角色**：不要给 worker 灌全局规则、人设或大段知识；只给 brief 和它指向的文件。
5. **写域与并行**：**同一 worktree 内单写者；跨 worktree 并行写允许**（每片独立 worktree + 独立分支 +
   写域文件级不相交；共享文件 barrel/index、`package.json`、lockfile、`tsconfig*.json`、公共配置
   归 lead 或串行尾片；合并后统一验收；细则见 `swarm` 与 `integration` skill）。越界发现交回 lead。
6. **最多两轮**：未通过按判据返工或收缩；不无限重试，不自行扩大范围。
7. worker 返回固定四项：改了什么 / 验证（命令 + 结果/退出码）/ 旁支或阻塞 / 未完成项。

## 3. 总-分校验（正向 ≠ 收口）

worker 报成功、说「测试通过」或结果看似正向时，**lead 必须自己核对之后才能继续下一步或宣布完成**：

1. **读改动**：看 diff / 源文件，确认在写域内、符合目标；
2. **自己复跑**：亲自跑验收判据（至少关键命令），记录命令、输出与退出码——不接受「worker 说通过」；
3. **列未覆盖/风险**：写清未验到的部分、旁支/阻塞与剩余风险；
4. **判三态**：通过 / 不通过 / **无法判定**。任一关键项无法核对 → 标「无法判定」，不得乐观持续推进；
5. 只有整体验收通过后才进入下一步或宣布完成。

**防止「结果正向就继续推」**：worker 的汇报是线索，不是验收结论；不读 diff、不复跑判据就继续，
视为绕过总-分校验。

## 4. 独立验收（通用 dia-verifier）

- **通用 `dia-verifier`**：只读独立验收员（`mode: subagent`，edit deny），证据敏感 / 高风险时由 lead 挂起，
  在合并树 / code-ready SHA 独立复跑判据；输出三态 JSON（`通过|不通过|无法判定` + evidence + uncovered）。
- verifier 不预载 persona 规则，只拿精确 SHA + 验收方法；不接受实现者结论转述。
- **worker 不得自签**；verifier 是可选加强，不替代 lead 的总-分校验。
- persona 若另有规划 / 对抗 / 领域特化角色（若存在）可自行选用；通用实现切片默认 `dia-slice-worker`，
  不要把带 persona 规则摘要的角色当通用 worker（会退回 role-team 成本）。

## 5. opencode 2.7：判据与 persistent 伺服

- **判据命令用同步或非 persistent 后台**：子会话会等非 persistent 后台工作完成才汇报（防「没跑完就报成功」）。
- **只有「之后还要用」的验收伺服才 `persistent: true`**（dev / preview / mock / storybook 等）：
  brief 由 lead 指定端口；worker 回报 `{url, port, pid, 停法}`；lead 验收后收尾停掉。
- **Job API**（experimental）：`GET /api/experimental/job?sessionID=…&descendants=true` 列活跃 job
  （含 `persistent` 标记）；`POST /api/experimental/job/{id}/cancel` 取消。lead 收尾核查 + 清理。

## 6. 宿主差异

- **opencode**：kit 把 `dia-slice-worker` 与 `dia-verifier` 装到 `~/.config/opencode/agents/`
  （均 `mode: subagent`），可直接按名 spawn。
- **无按名 subagent 的宿主**（如 dsh 没有对应模板 / 无子会话能力）：仍按本协议执行——
  有子会话工具就把 worker 约束原样放进 prompt；没有则 `solo:E3 <原因>`，并照 §3 自检自证。
- kit 只提供通用协议；项目/领域规则以 persona 知识为准（brief 里给路径，worker 自读）。

## 7. 反模式（禁止）

- 结果正向就继续推进 / 不核对就转述 worker 结论；
- 给 worker 预载一堆角色规则、全局规则或大段知识（成本 2–4× 而质量无增益）；
- 让实现者自己给自己签验收；
- 滥用 E1/E2 例外把多文件任务当成 solo；
- 递归 spawn（worker 再派 worker）。
- 把写域相交或共享文件当并行写；用 persistent 跑判据命令；忽略 persistent 伺服收尾。
