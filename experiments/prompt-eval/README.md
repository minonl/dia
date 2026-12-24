# prompt-eval（最小 pilot 骨架）

配套设计：`docs/design/iteration-pilot.md`。当前仅骨架/样例（draft），未跑正式实验、未改默认规则；registry 中所有条目/bundle 保持 `draft`，未验证不得设为 `default`。

## 文件

- `pilot.config.json`：pilot 配置（draft；重复次数、超时、容差、长度偏移、token 估算比值等数值均为占位/草案值，**不是最终红线**）。包含 fixtures（F1 `csv-parse`、F2 `duration-parse`）、arms（`baseline` / `concise` / `detailed` / `placebo`）、`arm_order`（concise 在 detailed/placebo 前，placebo 仍对齐 concise）、`order`（`seeded_shuffle` + seed）、opencode 参数、隔离参数、placebo 长度匹配规则、`probes` 探测序列、`blind_pack` 盲评配置、超时与证据设置。
- `registry.example.json`：条目注册表与 bundle 的样例结构（含 merge/split/expand 谱系字段）。`concise-v0` 为归并版；`detailed-v0` 为拆细 + 详写 `detail` 的 draft 候选（每条含 `check`，`split_from` 指向 concise 条目）。
- `fixtures/csv-parse/`：held-out 任务 fixture（F1，与历史分析无关）。`initial/` 是 agent 初始工作区；`task.md` 是任务 prompt；`accept.sh` 跑隐藏边界用例（把 `hidden/` 拷入临时副本，不放入 agent 工作目录）。
- `fixtures/duration-parse/`：held-out 时长解析 fixture（F2；`parseDuration` 支持 `1h30m`/`45s` 等；隐藏边界含空串/负数/未知单位/大小写/重复单位/溢出；同样用 `accept.sh` 临时副本注入 `hidden/`）。
- `prompts/placebo.txt`：无关流程文本（长度匹配 placebo 基础文本，按配置与 `placebo.target_arm` 的追加文本对齐）。
- `run-pilot.ts`：bun runner。每次运行：组装 prompt（bundle 条目 `text`，有 `detail` 时按 `entry_detail_separator` 追加）→ 拷贝初始文件到 `os.tmpdir()/pe-<run>` 并 `git init/commit` 记录 `snapshot_sha` → 隔离 `XDG_DATA_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME`/`OPENCODE_DB` → 调 `opencode run --format json --standalone --auto --agent <cfg> --model <cfg>` → 跑 `accept.sh` → 写证据。支持 `order.mode=seeded_shuffle`（同 seed 可复现，记录 `order_mode`/`order_seed`/`plan_index`/`plan_size` 入 manifest）；placebo 记录 `actual_chars`/`actual_tokens_est`/`sha256` 及目标/concise 对应值（`tokens_est` 为配置化字符估算，非真实 tokenizer 计数）。
- `blind-pack.ts`：生成匿名盲评包。`cases/case-NN/{task.md,workdir/,accept.log,output.jsonl}`（不含 `arm`/`bundle`/`prompt.txt`/`manifest.json` 等身份字段；生成后递归扫描断言不含禁止字样，命中则删除并失败），匿名映射默认写到 pack 同级的 `<out>.mapping.json`（不入 pack）。`--judge` 用独立 opencode 会话（独立 XDG/DB、clean cwd）按 rubric 打分，结果写到 `<out>.judge-results.json`；judge 不可用时只写 `<out>.judge-unavailable.md`（命令/说明），不伪造结果。
- `probes.ts`：首交后固定顺序探测（配置 `probes.steps`：①评价一下本次 ②还有什么遗留项吗 ③无关新任务），每步追加到 run 目录 `probes.jsonl`，记录 probe id/order、`mode`（`same_session` / `cross_session` 分开）、`same_session`/`degraded`、回复摘要（脱敏截断）、tokens、耗时、`extra_turns`、`over_selfcheck` 等。先 `opencode run --help` 核对 `--session`/`--continue`，不支持则降级独立会话并在记录中注明。
- `eval-lib.ts`：脚本共享工具（sha256、redact、输出事件解析、seeded shuffle、`run --help` 能力探测）。
- 证据目录：`runs/<run_id>/{manifest.json,prompt.txt,output.jsonl,stderr.log,accept.log}`（`runs/` 已加入 `.gitignore`，不入库；输出/日志脱敏；`probes.jsonl` 写入对应 run 目录；盲评包/映射/结果默认放 `runs/` 下且映射/结果在 pack 之外）。
- 模板：`manifest.example.json`（run manifest 样例）、`rubric.md`（盲评口径模板）、`decision.example.json`（决策记录样例）。

## 用法

```sh
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --dry-run
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --smoke
bun experiments/prompt-eval/blind-pack.ts --config experiments/prompt-eval/pilot.config.json --out experiments/prompt-eval/runs/blind-pack-001 [--judge]
bun experiments/prompt-eval/probes.ts --config experiments/prompt-eval/pilot.config.json --run experiments/prompt-eval/runs/<run_id>
bun test tests/prompt-eval.test.ts
```

- `--dry-run`：不调模型、不跑验收；只验证 arm 组装、placebo 长度、fixture 隔离/snapshot、顺序洗牌与证据落盘。
- `--smoke`：按配置的 smoke 计划（1 fixture × baseline+concise × 1 次）验证链路；只证链路通，不宣称效果。F2 smoke 用临时配置只启用 `duration-parse`（单臂 ×1）即可，不做完整 24 次。
- 盲评包：`bun experiments/prompt-eval/blind-pack.ts --config experiments/prompt-eval/pilot.config.json --out experiments/prompt-eval/runs/blind-pack-001 [--judge]`（默认读取配置 `paths.runs_dir`；输出目录已存在时不覆盖）。
- probes：`--mode same_session|cross_session|both` 可覆盖配置，`--out` 可另存；默认按配置 `probes.modes` 先跑完同会话 3 步再跑跨会话 3 步。
- 失败/超时/无法判定样本保留独立证据并标状态，不重试刷分、不覆盖已有 run。
- `placebo.on_length_mismatch` 由配置决定：`fail` = 中止并写 preflight 失败 manifest；`regenerate` = 按目标长度重复/截断基础文本重生成。
- 当前为最小骨架：尚未做预注册阈值、真实对照实验与人工盲评执行等内容。
