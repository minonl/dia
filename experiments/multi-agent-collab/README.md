# experiments/multi-agent-collab — 多 worktree 并行写 + 集成验收（E1/E3）

> 设计：`docs/design/multi-agent-collab.md` §10。结果：[RESULTS.md](RESULTS.md)。

## 目录

- `task/`：E1 合成任务（零依赖 ESM 库；3 个独立模块切片 + 共享入口 `src/index.js` 归 lead；Node 内置 `node --test`）。
  - `SPEC.md`（契约）、`src/*.js`（base 为 stub）、`tests/*.check.mjs`（可见验收，base 红）。
    - 命名 `*.check.mjs` 而非 `*.test.mjs`：避免被 dia 仓 `bun test` 自动发现（否则 CI 会把 base stub 的失败测试当仓库测试）。运行用显式路径：`node --test tests/stats.check.mjs tests/text.check.mjs tests/csv.check.mjs tests/index.check.mjs`。
- `RESULTS.md`：E1（Arm A 串行 vs Arm B 并行 worktree）与 E3（persistent 验收伺服）结果。

## 复跑要点

- 两臂使用真实 `dia-slice-worker` / `yan-verifier` 子会话（fresh）；Arm B 每片 `git worktree add <feature>-sN -b slice/<name>` + 独立 commit + lead 合并（`--no-ff`）+ 组合树 `node --test tests/`。
- 运行数据（不写进仓）：`~/.yan-agent/tasks/multi-agent-collab/`（arm-a / arm-b / b-wt-* / results/*.start|end / 日志）。
- 本实验是**协议机制验证**（n=1 合成任务），不是性能对照实验；性能项仅记录、不作结论。
