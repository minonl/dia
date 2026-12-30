# RESULTS — 多 agent 协作通用化实验（E1 / E3）

> 日期：2026-12-30 ｜ 环境：macOS M1 16GiB、opencode 2.7.0、model `leyantech/deepseek-v4.1-flash`、dia 0.10.1
> 运行时数据：`~/.yan-agent/tasks/multi-agent-collab/` ｜ 设计：`docs/design/multi-agent-collab.md` §10

## 0. 结论先行

- **E1 协议机制：通过**。两臂都完成「3 切片 + 共享入口（lead 所有）+ 组合树验收 + 独立 verifier」；
  Arm B 走完整「3 独立 worktree/分支并行写 → 各自 commit → lead 逐片总-分校验 → 合并（0 冲突）→ lead 更新共享 `src/index.js` → 组合树 9/9 → verifier 通过 → worktree 清理」。
- **E1 性能：无法判定**（n=1 合成小任务、墙钟含跨轮通知等待）。Arm A 69s vs Arm B 76s，不构成并行收益证据。
- **E3 persistent 伺服：通过**（lead 侧时间线实证：子会话 idle 后服务仍 200 存活 → Job API 可见 `persistent:true` → cancel 204 → 端口释放）。
- 局限：合成任务零依赖（未测真实仓库 worktree 依赖安装成本）；未注入冲突/失败场景（归因/隔离路径未演练）；E2（无 persona 默认行为）待 Phase 1 实现后验证。

## 1. E1：Arm A（单 worktree 串行）vs Arm B（多 worktree 并行写）

任务：`task/`（base commit `a0fc5e0`，3 个独立 slice：`src/stats.js`(avg/median)、`src/text.js`(slugify)、`src/csv.js`(parseCsv)；共享入口 `src/index.js` 基座为空，lead 合并后更新导出；visible tests 9 个）。

| 项 | Arm A 串行 | Arm B 并行 worktree |
|---|---|---|
| 调度 | 3 个 fresh `dia-slice-worker` **逐个**派发（同一目录） | 3 个 fresh `dia-slice-worker` **同时**派发（各在自己的 worktree：`b-wt-{stats,text,csv}` + 分支 `slice/*`） |
| worker 写域/提交 | 只改各自 `src/<slice>.js`（未 commit） | 只改各自 `src/<slice>.js`；各自 `git commit`（`32c4857` / `26999f1` / `430826f`），只含 1 文件 |
| lead 总-分校验 | 每片后读 diff + 复跑切片测试（4/2/2 pass） | 同左（4/2/2 pass）+ 检查 commit 只含写域文件 |
| 集成 | 无需（同 worktree 顺序写） | 3 次 `git merge --no-ff slice/*` 进 `main`：**0 冲突**；lead 更新共享 `src/index.js` 并 commit |
| 组合树验收 | `node --test tests/` → 9/9 pass · exit 0 | 同左 → 9/9 pass · exit 0（验收文件已改名 `*.check.mjs` 避免被仓级 `bun test` 发现） |
| 独立 verifier（`yan-verifier`） | 通过（只读复跑 9/9） | 通过（只读复跑 9/9，确认工作区未动） |
| 清理 | — | `git worktree remove` ×3；分支保留证据；worktree list 仅剩 `arm-b` |
| 墙钟（含跨轮等待） | **69s** | **76s** |
| 子会话 fresh tokens（in+out+reasoning） | 31,521（workers 8,014 + verifier 23,507） | 12,047（workers 8,741 + verifier 3,306） |
| cache_read / processed | 352,000 / 383,521 | 447,744 / 459,791 |
| 违规（改测试/配置/越界） | 0 | 0 |

说明：

- 墙钟计法：从 arm 开始到 verifier 结束（含 lead 的轮次往返等待；并行臂的子会话通知等待在本会话是串行到来的）。**不能**据此说并行没收益——切片越大、通知等待越相对小，并行收益越明显；本轮只验证机制。
- token 来自 `opencode.db` 的 `session_v2`（按子会话 id 查询，fresh=input+output+reasoning）；verifier 在 Arm A 的 input 异常高（22.8k vs 2.7k），n=1 噪声，不作结论。
- 共享文件规则被演练：`src/index.js` 不在任何 worker 写域，仅 lead 在合并后更新（避免并行写同一共享文件）。

## 2. E3：persistent 验收伺服（opencode 2.7）

- 第 1 次（38124）：
  1. worker（fresh `dia-slice-worker`）用 shell `persistent: true` 起 `python3 -m http.server 38124 ...`（shell ID `sh_2c5050ac5001goLGSm1RIWPfIy`），worker 回合内 curl 200；
  2. **worker go idle 之后**，lead curl `http://127.0.0.1:38124/` → `HTTP/1.0 200 OK`（服务仍存活）；
  3. lead 查 Job API：`status:"running", persistent:true`；
  4. lead `POST /api/experimental/job/{id}/cancel` → 204；
  5. 1s 后 curl → connection refused (exit 7)；端口无 LISTEN → 已停。
- 第 2 次（38123）复核同一结论（lead 在 worker idle 后 curl 200 后再 cancel）。
- 附带发现：cancel 会给该子会话投递一条取消通知（worker 可能把它误读成「子会话结束就取消」）；**判定以 lead 侧时间线为准**（idle → 仍 200 → cancel 后才死）。
- 清理：实验用 38123/38124 均已停止、端口 free。

## 3. E2：无 persona 默认行为（dia 0.11.0，隔离环境）

隔离环境（`mktemp` 临时目录；`DIA_HOME`/`DIA_ROOT`/`XDG_CONFIG_HOME` 全部指向 temp；`DIA_COLLAB_AUTO=1`）：

1. `dia postinstall` → 输出 `postinstall: collab kit=clean-slice@0.2.0 instructions=written`（同时装 dia-msg）；
2. 文件落盘：`<temp>/.config/opencode/agents/dia-slice-worker.md` + `dia-verifier.md`；skills 软链（clean-slice/swarm/integration）；`<temp>/.config/opencode/AGENTS.md` 含 `dia-managed:default-behavior` 块（begin/end 两 marker）；
3. `HOME=<temp> XDG_CONFIG_HOME=<temp>/.config opencode --standalone debug agents` → agents 含 `dia-slice-worker`、`dia-verifier`（无 persona）。

结论：**通过**（无 persona 仅装 dia，默认行为在宿主可见可加载；不改 `default_agent`）。真实机（dia 0.11.0 + yan persona 0.1.0+g6b41199）复核：`dia doctor` 的 `default-behavior` ✓（clean-slice@0.2.0 · AGENTS.md）、`kit:clean-slice@0.2.0` ✓、`persona.render` 无 drift。

## 4. 待办 / 下一步

- E1 未覆盖：真实仓库（hummus）依赖安装到多 worktree 的成本、失败注入（冲突/语义冲突归因）、并发上限。
- 建议：在真实 hummus 小任务上跑一次 Arm B 可选复验（记录 worktree install 成本）；dabo 侧按其节奏另行调整（本轮暂缓）。
