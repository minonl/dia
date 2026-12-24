# prompt-eval（最小 pilot 骨架）

配套设计：`docs/design/iteration-pilot.md`。当前仅骨架/样例，未跑正式实验、未改默认规则。

## 文件

- `pilot.config.json`：pilot 配置（draft；重复次数、超时、容差等数值均为占位/草案值，**不是最终红线**）。包含 fixtures、arms（baseline / concise / placebo）、opencode agent/model/profile、隔离参数、placebo 长度匹配规则、超时与证据设置。
- `registry.example.json`：条目注册表与 bundle 的样例结构（含 merge/split/expand 谱系字段）。
- `fixtures/csv-parse/`：held-out 任务 fixture（F1，与历史分析无关）。`initial/` 是 agent 初始工作区；`task.md` 是任务 prompt；`accept.sh` 跑隐藏边界用例（把 `hidden/` 拷入临时副本，不放入 agent 工作目录）。F2 在配置中留 placeholder。
- `prompts/placebo.txt`：无关流程文本（长度匹配 placebo 基础文本，按配置与 concise 追加文本对齐）。
- `run-pilot.ts`：bun runner。每次运行：组装 prompt → 拷贝初始文件到 `os.tmpdir()/pe-<run>` 并 `git init/commit` 记录 `snapshot_sha` → 隔离 `XDG_DATA_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME`/`OPENCODE_DB` → 调 `opencode run --format json --standalone --agent <cfg> --model <cfg>` → 跑 `accept.sh` → 写证据。
- 证据目录：`runs/<run_id>/{manifest.json,prompt.txt,output.jsonl,stderr.log,accept.log}`（`runs/` 已加入 `.gitignore`，不入库；输出/日志脱敏）。
- 模板：`manifest.example.json`（run manifest 样例）、`rubric.md`（盲评口径模板）、`decision.example.json`（决策记录样例）。

## 用法

```sh
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --dry-run
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --smoke
bun test tests/prompt-eval.test.ts
```

- `--dry-run`：不调模型、不跑验收；只验证 arm 组装、placebo 长度、fixture 隔离/snapshot 与证据落盘。
- `--smoke`：按配置的 smoke 计划（1 fixture × baseline+concise × 1 次）验证链路；只证链路通，不宣称效果。
- 失败/超时/无法判定样本保留独立证据并标状态，不重试刷分、不覆盖已有 run。
- `placebo.on_length_mismatch` 由配置决定：`fail` = 中止并写 preflight 失败 manifest；`regenerate` = 按目标长度重复/截断基础文本重生成。
- 当前为最小骨架：尚未做预注册阈值、随机/交错顺序、盲评执行等正式实验协议内容。
