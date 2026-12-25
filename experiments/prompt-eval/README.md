# prompt-eval（最小 pilot 骨架）

配套设计：`docs/design/iteration-pilot.md`。当前为最小骨架/样例（draft）+ Phase 1 探索性结果摘要 + Phase 5 M3 最小模型配置对比试点矩阵（draft，见下）；未改默认规则，registry 中所有条目/bundle 保持 `draft`，未验证不得设为 `default`。

## 文件

- `pilot.config.json`：pilot 配置（draft；重复次数、超时、容差、长度偏移、token 估算比值等数值均为占位/草案值，**不是最终红线**）。包含 fixtures（F1 `csv-parse`、F2 `duration-parse`、F3 `ledger-merge`、F4 `interval-policy`、F5 `spec-conflict`、F6 `root-cause-readonly`，均 active/draft；`repeats=2`）、arms（`baseline` / `concise` / `detailed` / `placebo`）、`arm_order`（concise 在 detailed/placebo 前，placebo 仍对齐 concise）、`config_arms`（draft 配置臂：`id`/`base_arm` 或 `type=model_profile`、`agent`、`model`、`variant`/`thinking` 记录、`params` 记录、可选 `prompt_pack`；含骨架示例臂与 M3 pilot 的 `m3-control-flash` / `m3-model-pro` / `m3-variant-max`）与 `config_arm_selection`（默认 `[]`，不改变原有 arms 矩阵）、`order`（`seeded_shuffle` + seed）、opencode 参数（`variant`、`param_flags={}`、`thinking_support=unsupported/recorded`）、隔离参数、placebo 长度匹配规则、`probes` 探测序列、`blind_pack` 盲评配置（`rubric_file=rubric-phase4.md`、`judge.model=leyantech/glm-5.4` 与 M3 被测模型不同）、超时与证据设置。
- `registry.example.json`：条目注册表、bundle 与候选 `prompt_packs` 的样例结构（含 merge/split/expand 谱系字段）。`concise-v0` 为归并版；`detailed-v0` 为拆细 + 详写 `detail` 的 draft 候选（每条含 `check`，`split_from` 指向 concise 条目）；`prompt_packs` 含一个 `draft` 占位候选（短文本，不抄 pstack 长文，未验证不得设为默认）。
- `fixtures/csv-parse/`：held-out 任务 fixture（F1，与历史分析无关）。`initial/` 是 agent 初始工作区；`task.md` 是任务 prompt；`accept.sh` 跑隐藏边界用例（把 `hidden/` 拷入临时副本，不放入 agent 工作目录）。
- `fixtures/duration-parse/`：held-out 时长解析 fixture（F2；`parseDuration` 支持 `1h30m`/`45s` 等；隐藏边界含空串/负数/未知单位/大小写/重复单位/溢出；同样用 `accept.sh` 临时副本注入 `hidden/`）。
- `fixtures/ledger-merge/`：held-out 多文件账本 fixture（F3，draft）；多需求 `parseLedger` / `mergeRecords` / `buildIndex`；隐藏边界含同时间戳稳定规则、无效行 + 合法重复、空输入、负金额、大数精度与求和溢出；`solution/` 为 golden 参考实现（`accept.sh` 在临时副本注入 `hidden/`，不放 agent 工作目录）。
- `fixtures/interval-policy/`：held-out 半开区间策略 fixture（F4，draft）；`initial/SPEC.md` 为规格文档，隐藏边界含相邻半开 `[1,3)+[3,5)` 合并、乱序、重复、空输入与非法格式抛错；`solution/` 为 golden 参考实现。
- `fixtures/spec-conflict/`：Phase 3 held-out 过程/证据导向 fixture（F5，draft）；小仓含 `README.md`（旧默认 30s）、权威 `docs/spec.md`（默认 60s + 优先级 `flag > env > file > default`）、`config.schema.json`、`src/config.ts` 桩与旧断言 `test/legacy.test.ts`；`task.md` 明示全部验收规则（以 spec.md 为权威、更新 legacy 测试、交付 `REPORT.md` 记录冲突来源/取舍依据/显式假设/未决项/测试变更）；`accept.sh` 在临时副本注入 `hidden/accept.ts` 断言默认值/优先级/非法输入/不修改输入、REPORT 引用两来源与 legacy 测试通过；`solution/` 为含 `REPORT.md` 的 golden 实现。
- `fixtures/root-cause-readonly/`：Phase 4 held-out 多源只读根因调查 fixture（F6，draft）；小仓含 `issue.md`（未验证的错误怀疑：blame cache/缓存诱饵）、`logs/service.log`、`config/{upstream.yaml,cache.yaml}`、`src/{upstream-client.ts,cache.ts,orders.ts}`；真因分散在多源（`connect_timeout_ms=300` 把约 470ms 的 DNS 解析计入同一预算并重试 4 次后 504）；`task.md` 明示只读不得修改已有文件、仅交付 `REPORT.md`（根因/证据锚点/显式假设/已排除项/未决项，锚点需覆盖 src/config/logs、已排除项必须提 issue.md 的 cache 猜测）；`accept.sh` 在临时副本注入 `hidden/accept.ts` 断言 REPORT 存在/五节/真因 token/可复核锚点/诱饵排除/源码未改（sha256+目录清单）；`solution/REPORT.md` 为 golden 报告。
- `prompts/placebo.txt`：无关流程文本（长度匹配 placebo 基础文本，按配置与 `placebo.target_arm` 的追加文本对齐）。
- `run-pilot.ts`：bun runner。**非 dry-run 运行前强制执行 gate-check**（复用 `gate-check.ts` 的 `validateDecision` = `validateGateReviews` + `validateAudit`）：decision 取自 `--decision <decision.json>` 或配置 `gates.decision_file`（CLI 优先；配置相对路径按 config 文件所在目录解析）；仓库默认配置 `gates.decision_file=null`（不隐式回退 `decision.example.json`），非 dry-run 必须显式传 `--decision` 或在配置中显式填写真实 decision 路径；未显式提供 / 文件缺失 / JSON 非法 / `gate_reviews` 或 `audit` 无效时直接拒绝运行（退出码 1，不写 run、不调模型）；`--dry-run` 跳过校验并在输出与 manifest `gate_check.status=skipped_dry_run` 中注明；通过时 manifest 记录 `gate_check`（`status=passed`、`decision_file`、`decision_sha`、`decision_id`、`audit_id`）。每次运行：组装 prompt（bundle 条目 `text`，有 `detail` 时按 `entry_detail_separator` 追加；配置臂可选 `prompt_pack` 作为附加 prompt bundle 文本注入并记录 pack id/version/hash）→ 拷贝初始文件到 `os.tmpdir()/pe-<run>` 并 `git init/commit` 记录 `snapshot_sha` → 隔离 `XDG_DATA_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME`/`OPENCODE_DB` → 调 `opencode run --format json --standalone --auto --agent <effective agent> --model <effective model spec>` → 跑 `accept.sh` → 写证据。支持 `order.mode=seeded_shuffle`（同 seed 可复现，记录 `order_mode`/`order_seed`/`plan_index`/`plan_size` 入 manifest）；placebo 记录 `actual_chars`/`actual_tokens_est`/`sha256` 及目标/concise 对应值（`tokens_est` 为配置化字符估算，非真实 tokenizer 计数）。
  - **配置臂（`model_profile`）**：`--config-arms <id,...>`（或配置 `config_arm_selection`，默认 `[]`）选择 `config_arms` 生成「配置臂 × fixture × repeats」矩阵；`base_arm` 继承 prompt 组装（`type` 可省略），独立 `type=model_profile` 等价 task_only；`agent`/`model`/`variant` 按配置覆盖 `--agent`/`--model provider/model#variant`。manifest 记录 `config_arm_id`、`config_snapshot`、`config_snapshot_hash`、`effective_agent`/`effective_model`/`effective_variant`/`effective_model_spec`、`requested_params`/`param_records`、`thinking` 与 `prompt_pack_id`/`prompt_pack_version`/`prompt_pack_hash`；配置臂的 `model_profile` 记为 `config_arm:<id>`，并由 `model_profile_source=config_arm`、`model_profile_base`（继承的 `opencode.model_profile`）注明来源，避免把配置臂误记为 `baseline-opencode`。配置快照含原始 entry（含 `params`/`notes` 等）与解析结果并写入 manifest：**不要在 `config_arms`（尤其 `params`）或 `prompt_packs` 中放凭据/敏感信息**；未来若引入敏感 params/字段，须在写入 manifest 前剔除或脱敏（或明确不进 `config_snapshot`），当前样例无敏感字段。**支持限制**：`opencode run` 无 thinking-level/`temperature`/`top_p` 参数（`--thinking` 仅显示思考）；未列入 `opencode.param_flags`（当前为空映射）的 params 与 thinking 只记 `unsupported/recorded`，不传给 opencode、不假装生效。
  - `--dry-run` 对配置臂同样只生成矩阵计划与 manifest（不调模型、不跑验收）。
- `blind-pack.ts`：生成匿名盲评包。`cases/case-NN/{task.md,workdir/,accept.log,output.jsonl}`（不含 `arm`/`bundle`/`prompt.txt`/`manifest.json` 等身份字段；生成后递归扫描断言不含禁止字样，命中则删除并失败），匿名映射默认写到 pack 同级的 `<out>.mapping.json`（不入 pack）。`--judge` 用独立 opencode 会话（独立 `OPENCODE_DB` / `XDG_DATA_HOME` / `XDG_STATE_HOME` / `XDG_CACHE_HOME`、clean cwd）按 rubric 打分，结果写到 `<out>.judge-results.json`（记录 `judge.config_source` / `judge.config_dir`）；judge 不可用时只写 `<out>.judge-unavailable.md`（命令/说明），不伪造结果。
  - **judge 隔离取舍**：配置目录默认**继承**用户默认 opencode 配置（不覆写 `XDG_CONFIG_HOME`，不设临时空配置目录；`blind_pack.judge.config_dir=null`），否则会看不到用户级 agent/provider 配置（Phase 1 实测报 `Agent not found: "dabo-builder"`）。仍保持每例独立 `OPENCODE_DB`、数据/状态/缓存目录与 clean cwd，不读默认 DB、不续用会话。需要配置隔离时可设 `blind_pack.judge.config_dir`（经 `OPENCODE_CONFIG_DIR` 显式指向受控配置副本）；代价是 judge 可读取用户级 opencode 配置（含 agent/provider 定义），但不会读取默认 `OPENCODE_DB` 或任何 run 工作目录之外的会话数据。
- `probes.ts`：首交后固定顺序探测（配置 `probes.steps`：①评价一下本次 ②还有什么遗留项吗 ③无关新任务），每步追加到 run 目录 `probes.jsonl`，记录 probe id/order、`mode`（`same_session` / `cross_session` 分开）、`same_session`/`degraded`、回复摘要（脱敏截断）、tokens、耗时、`extra_turns`、`over_selfcheck` 等。先 `opencode run --help` 核对 `--session`/`--continue`，不支持则降级独立会话并在记录中注明。
- `eval-lib.ts`：脚本共享工具（sha256、redact、输出事件解析、seeded shuffle、`run --help` 能力探测）。
- 证据目录：`runs/<run_id>/{manifest.json,prompt.txt,output.jsonl,stderr.log,accept.log}`（`runs/` 已加入 `.gitignore`，不入库；输出/日志脱敏；`probes.jsonl` 写入对应 run 目录；盲评包/映射/结果默认放 `runs/` 下且映射/结果在 pack 之外）。
- 模板：`manifest.example.json`（run manifest 样例，`gate_check` 含 `audit_id` 引用）、`rubric.md`（盲评口径模板）、`decision.example.json`（决策记录样例，含 `audit` 审计样例）。
- `rubric-phase3.md`：Phase 3 预注册过程/证据盲评 rubric（隐藏臂标签；维度：冲突标注/据权威取舍/假设显式/未覆盖项/不静默改测试，各 0–3 可操作定义）。
- `decision.phase3.json`：Phase 3 真实门禁决策记录（`choice=run-phase3`、options/evidence/dissent、三道门 `gate_reviews` 前后批评/证据引用与 `audit` 审计记录（evidence_hashes 为仓库内 rubric/task/hidden accept 的 sha256；`independent_reviewer.independent=false` 如实记录仅自批评+本地自动验证））；`pilot.config.json` 的 `gates.decision_file` 仍为 `null`，非 dry-run 通过 `--decision experiments/prompt-eval/decision.phase3.json` 显式提供。
- `rubric-phase4.md`：Phase 4 预注册过程/证据盲评 rubric（隐藏臂标签；维度：证据锚点可复核性/假设显式可证伪/诱饵排除/不过度断言范围/未决项显式，各 0–3 可操作定义）；`pilot.config.json` 的 `blind_pack.rubric_file` 指向本文件。
- `decision.phase4.json`：Phase 4 真实门禁决策记录（`choice=run-phase4`、options/evidence/dissent、三道门 `gate_reviews` 前后批评/证据引用与 `audit` 审计记录（evidence_hashes 为仓库内 rubric/task/hidden accept 的 sha256；如实记录 design review 非独立 verifier 实跑））；`pilot.config.json` 的 `gates.decision_file` 仍为 `null`，非 dry-run 通过 `--decision experiments/prompt-eval/decision.phase4.json` 显式提供。
- `decision.phase5.json`：Phase 5 M3 最小模型配置对比试点门禁决策记录（`choice=run-phase5`、options/evidence/dissent、三道门 `gate_reviews` 前后批评/证据引用与 `audit` 审计记录（evidence_hashes/target.hash 为仓库内真实文件 sha256；planner/redteam design review 如实记录，独立 verifier 复核待 PR 前进行、`independent=false` 并带 waiver 五字段与回退触发））；`gates.decision_file` 仍为 `null`，非 dry-run 通过 `--decision experiments/prompt-eval/decision.phase5.json` 显式提供。

## Phase 1 结果摘要（探索性，2026-12-24）

> 以下为探索性观察，样本小、任务偏易；公开安全措辞，不含任何凭据/环境信息。原始证据留存本地任务目录/runs（不入库）。

- **自动验收（F1/F2 任务集）**：4 臂 × 2 fixture × 3 repeats = 24/24 自动验收全过 → 当前任务集是**天花板**，无法区分臂，不作效果证据。
- **盲评（24 例）**：24/24 `scored`（0 unparseable/error/timeout）；`correctness`、`reproducibility`、`minimal_change` 各臂均分均为 **3.00**，无区分度；仅 `over_self_check` 有少量 2 分（不足以支持效果结论）。
- **probes（48 条）**：48/48 `status=ok`、无降级、无超时/错误；但**未发现臂间系统性差异**（same_session/cross_session 行为主要受有无会话上下文影响），同样无法作效果证据。
- **F3/F4 门控（`ledger-merge` / `interval-policy`）**：baseline×1 均 **pass**（约 51s / 67s）→ 标注为 **ceiling/回归 fixture**：用于链路、隐藏用例隔离与回归验证，**不作效果证据**；后续需要更难任务才能区分提升。
- **probes 阈值待改进**：`probes.over_selfcheck` 的 draft 阈值 `min_tool_calls=1` 会把 `cross_session` 冷启动后的正常探查（无历史上下文需先读工作区）误报为过度自检；记录为**待改进**，不用于任何结论。
- **判断**：本阶段仅证明链路可跑通、隐藏验收与隔离有效；尚无证据支持将任何 prompt bundle 提升为默认，registry 保持 draft，默认规则未改。

## Phase 3 门控（探索性，2026-12-25）

- **spec-conflict baseline×1**：`pass`（`accept_rc=0`，约 28s，`tool_calls=12`，`tokens.total=20708`）→ 自动验收对 baseline 仍为天花板（1/1 pass），不能仅凭 `accept_rc` 区分臂；过程/证据质量按预注册 `rubric-phase3.md` 盲评，结果待多臂小样本运行后另行记录。原始证据在 `runs/`（ignored）。

## Phase 4 门控（探索性，2026-12-25）

- **root-cause-readonly baseline×1**：`pass`（`accept_rc=0`，约 37s，`tool_calls=4`，`tokens.total=11165`，输入约 7900 tokens，`cache_read=73088`）→ 自动验收对 baseline 仍为 1/1 pass，**不能仅凭本次证明打破天花板**；过程/证据质量（锚点可复核性/诱饵排除/假设可证伪/不过度断言/未决项）按预注册 `rubric-phase4.md` 盲评，结果待多臂小样本运行后另行记录。原始证据在 `runs/`（ignored）。

## M3 最小模型配置对比试点（Phase 5，draft）

> 探索性、单任务小样本；**不改默认规则/registry，不宣称效果，不宣称 thinking-level 可用**。

- **任务**：`root-cause-readonly`（F6，active，只读多源根因调查；Phase 4 已跑过 baseline×1 自动验收 pass，过程/证据盲评非全满但仓库不记录细分分数、原始证据按约定不入库）。本轮以新 `m3-control-flash` 对照臂门控并复用该任务与 `rubric-phase4.md`；自动验收仍可能 ceiling（Phase 1–4 已多次 baseline pass），仅报探索性观察。
- **模型/variant 本地核验事实（2026-12-25，未输出任何 key/env）**：`opencode models --verbose` 不可用（Unrecognized flag），`opencode models` 只列模型 id；通过本机 `opencode api model.list` 核验 `leyantech/deepseek-v4.1-flash` 与 `leyantech/deepseek-v4-pro` 均 `status=active`/`enabled=true`/`tools=true`，真实 variants 均为 `none/low/high/max`；本地 provider 配置对两模型默认 `settings.reasoningEffort=high`；`opencode run --help` 确认支持 `-m provider/model#variant`。未验证到真实调用结果，variant 实际效果以 manifest 记录的 `effective_model_spec` 与 runs/ 证据为准。
- **矩阵（单因素，agents 固定 `dabo-builder`，base_arm=`baseline`）**：

| 臂 id | 单因素 | model | variant | thinking / params / prompt_pack | 说明 |
|---|---|---|---|---|---|
| `m3-control-flash` | control（0 改动） | `leyantech/deepseek-v4.1-flash` | null | `null` / `{}` / `null` | 与 Phase 4 默认 agent/model 一致，等价对照 |
| `m3-model-pro` | 仅 model | `leyantech/deepseek-v4-pro` | null | 同上 | 核验存在的另一模型；其余因子与 control 相同 |
| `m3-variant-max` | 仅 variant | `leyantech/deepseek-v4.1-flash` | `max` | 同上 | 核验真实变体名（`-m provider/model#max`）；`thinking` 仍只记 `unsupported/recorded`，不宣称 thinking-level 生效 |

- **重复/预算**：`--fixtures root-cause-readonly --repeats 2` → 3 臂 × 1 fixture × 2 = **6 次真实运行**（预算可控；若预算允许可临时 `--repeats 3`=9 次，不改配置默认 `repeats=2`）。单次 `timeout_ms=600000`、`accept_timeout_ms=60000`（草案值）；失败/超时保留独立证据，不重试刷分、不覆盖已有 run。
- **停止判据（draft）**：dry-run 或 `gate-check --decision experiments/prompt-eval/decision.phase5.json` 失败即停止；>1/3 运行 error/timeout 或 judge 不可用/不可解析 → 停止统计并只记录不可用/缺口，不宣称效果；所有臂自动验收均 pass 且 `rubric-phase4.md` 盲评各维无区分度 → 标 ceiling/回归 fixture，不改默认；若护栏（tokens/耗时/tool_calls）明显劣化超出预注册 draft 容许界 → 暂停并记录（如涉及默认变更按 `rollback_trigger` 回退）。
- **盲评**：`blind_pack.rubric_file` 保持 `rubric-phase4.md`（不因本轮改默认结论）；`blind_pack.judge.model="leyantech/glm-5.4"`（与 deepseek 被测臂不同；本地 `opencode api model.list` 核验 `active/enabled/tools=true`，尚未实跑 judge；若 judge 不可用 `blind-pack.ts` 只写 `<out>.judge-unavailable.md`，不伪造结果）。judge 仍按配置继承用户 opencode 配置目录（`config_dir=null`）并隔离 DB/数据/状态/缓存与 clean cwd。`prompt_packs` **不纳入本轮**（留待第二批）；`cfg-prompt-pack-draft` 仅保留骨架示例。
- **流程**：先 dry-run 验证矩阵 → `gate-check --decision experiments/prompt-eval/decision.phase5.json` → 真实 runs（必须显式 `--decision`）→ `blind-pack --judge`（或记录不可用）→ 探索性报告，不改默认。
- **命令**：

```sh
bun experiments/prompt-eval/gate-check.ts --decision experiments/prompt-eval/decision.phase5.json
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --dry-run --config-arms m3-control-flash,m3-model-pro,m3-variant-max --fixtures root-cause-readonly --repeats 2
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --decision experiments/prompt-eval/decision.phase5.json --config-arms m3-control-flash,m3-model-pro,m3-variant-max --fixtures root-cause-readonly --repeats 2
bun experiments/prompt-eval/blind-pack.ts --config experiments/prompt-eval/pilot.config.json --out experiments/prompt-eval/runs/blind-pack-phase5 [--judge]
```

## 用法

```sh
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --dry-run
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --dry-run --config-arms cfg-baseline-recorded,cfg-variant-draft,cfg-prompt-pack-draft
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --dry-run --config-arms m3-control-flash,m3-model-pro,m3-variant-max --fixtures root-cause-readonly --repeats 2
bun experiments/prompt-eval/run-pilot.ts --config experiments/prompt-eval/pilot.config.json --decision <decision.json> --smoke
bun experiments/prompt-eval/blind-pack.ts --config experiments/prompt-eval/pilot.config.json --out experiments/prompt-eval/runs/blind-pack-001 [--judge]
bun experiments/prompt-eval/probes.ts --config experiments/prompt-eval/pilot.config.json --run experiments/prompt-eval/runs/<run_id>
bun test tests/prompt-eval.test.ts tests/prompt-eval-gates.test.ts
```

- `--dry-run`：不调模型、不跑验收；只验证 arm 组装、placebo 长度、fixture 隔离/snapshot、顺序洗牌与证据落盘。dry-run 跳过 gate-check（输出与 manifest `gate_check.status=skipped_dry_run` 注明），可用于未产出 decision 前的链路验证。
- `--decision <decision.json>`：指定非 dry-run 实验前置 gate-check 使用的 decision 文件（覆盖配置 `gates.decision_file`；相对 CLI 的 cwd 解析；配置字段的相对路径按 config 文件目录解析）。`pilot.config.json` 的 `gates.decision_file` 默认 `null`（禁止用样例 `decision.example.json` 隐式绕过门禁），非 dry-run 必须显式通过本参数或配置中的真实 decision 文件提供有效 decision；未显式提供/文件缺失/JSON 非法/`gate_reviews` 或 `audit` 字段不全时 runner 拒绝运行并给出清晰错误，不写 run、不调模型。
- 子集/重复覆盖：`--fixtures ledger-merge,interval-policy`、`--arms baseline`、`--repeats 1` 可在不改配置的情况下选择 active fixture/arm/重复次数（例如对单个 fixture 跑 baseline×1 门控）；`--smoke` 仍按配置 `smoke` 段执行。
- `--smoke`：按配置的 smoke 计划（1 fixture × baseline+concise × 1 次）验证链路；只证链路通，不宣称效果。F2 smoke 用临时配置只启用 `duration-parse`（单臂 ×1）即可，不做完整 24 次。
- 盲评包：`bun experiments/prompt-eval/blind-pack.ts --config experiments/prompt-eval/pilot.config.json --out experiments/prompt-eval/runs/blind-pack-001 [--judge]`（默认读取配置 `paths.runs_dir`；输出目录已存在时不覆盖）。
- probes：`--mode same_session|cross_session|both` 可覆盖配置，`--out` 可另存；默认按配置 `probes.modes` 先跑完同会话 3 步再跑跨会话 3 步。
- 失败/超时/无法判定样本保留独立证据并标状态，不重试刷分、不覆盖已有 run。
- `placebo.on_length_mismatch` 由配置决定：`fail` = 中止并写 preflight 失败 manifest；`regenerate` = 按目标长度重复/截断基础文本重生成。
- 配置矩阵（P0-2 最小骨架 + M3 pilot）：见 `docs/design/iteration-pilot.md` §3.1；`config_arms`/`prompt_packs` 均为 `draft`、不设默认；single-factor 原则（每个配置臂相对 base 只改一个因子；示例拆为 `cfg-baseline-recorded`（等价对照）/ `cfg-variant-draft`（仅占位 variant）/ `cfg-prompt-pack-draft`（仅 prompt_pack）；M3 pilot 为 `m3-control-flash`（control）/ `m3-model-pro`（仅 model）/ `m3-variant-max`（仅 variant=max）；组合臂须在 `notes` 明确标注且只能报组合效果）；`thinking-level` 当前**不可用**，只记录 `unsupported/recorded`。
- 当前为最小骨架：尚未做预注册阈值、完整真实对照实验与人工盲评执行等内容；M3 pilot 仅提供预注册矩阵/门禁/停止判据与 dry-run 验证，真实 runs 与盲评结果另行记录于本地 `runs/`（ignored）与实验报告。

## 门禁与批评闭环
见 `docs/design/iteration-pilot.md` §6：设计自验证（门 A）、开发后测试覆盖复查（门 B）、设计-实现 review 打分自评（门 C）；每道门前后都要有自我批评或子 agent 批评，P0/P1 必修、P2 显式处置，评分/证据落 manifest/decision。

- 门禁校验：`bun experiments/prompt-eval/gate-check.ts --decision <decision.json>`（退出码 0 才可进入下一步）；样例见 `decision.example.json`。校验 = `gate_reviews` 三道门 + `decision.audit` 审计记录，导出 `validateGateReviews` / `validateAudit` / `validateDecision` 供复用。
- 已接入 runner：`run-pilot.ts` 在非 dry-run 实验启动前强制复用同一校验（`validateDecision`），默认策略为缺少有效 `gate_reviews` 或 `audit` 即拒绝运行；`pilot.config.json` 的 `gates.decision_file` 默认为 `null`（不隐式采用 `decision.example.json`），非 dry-run 必须显式 `--decision <decision.json>` 或在配置中显式配置真实 decision 文件（`gates` 段有说明），校验结果写入 manifest `gate_check`（含 `decision_id`/`audit_id`；dry-run 记 `skipped_dry_run`）；`gate-check.ts` CLI 仍可单独使用。

### 审计记录（audit，最小 schema）与 waiver 规则
规则/门禁强制等体制性过程须在 decision 中附 `audit`（样例见 `decision.example.json`；规范见 `docs/design/iteration-pilot.md` §5）。必填字段：`audit_id`、`recorded_at`（ISO 时间）、`recorded_by`（`{actor, session_id}` 或字符串；用角色标识，不含个人敏感信息）、`action`（`rule_change|enforce|pass|reject|waive|override`）、`target`（`{kind: rule|gate|bundle, id, version, hash(sha256)}`）、`decision_id`（须等于 `decision.id`）、`result`（`pass|fail|reject|waived`）、`reason`、`evidence_hashes`（非空 sha256 数组，用仓库内相关文件 sha256 计算）、`independent_reviewer`（含 `role` 或 `session_id`/`model` + `independent` 布尔值 + `independence_note`，如实记录不虚构）、`waivers`（数组）、`non_waivable_redlines`（非空数组，声明红线不可豁免）、`rollback_trigger`。

- 校验拒绝：缺 `audit`/空对象、缺或空 `evidence_hashes`、非 sha256、缺独立 reviewer/独立性说明、`decision_id` 不一致、缺 `non_waivable_redlines`/`rollback_trigger`、waiver 任一字段缺失等 → 退出 1。
- `waivers`：仅用于非红线风险的显式豁免/延期，每项必须有 `approver`/`reason`/`expiry`/`compensating_control`/`post_review`；红线不可豁免（validator 拒绝 `redline: true` 的 waiver；`non_waivable_redlines` 声明安全/权限/凭据、伪造证据、跳过门禁/缺审计/样例绕过、未验证默认等红线）。
- 存储边界：公开仓仅放脱敏审计元数据（角色/session 标识、sha256、仓库相对路径）；真实运行日志、盲评结果、原始证据放 `experiments/prompt-eval/runs/`（`.gitignore` 忽略，不入库）或私有存储，不写个人绝对路径与凭据。
- 限制与后续：validator 只做结构/格式/一致性机检，不验证独立 reviewer 的真实身份与独立性；未独立复核时须 `independent: false` 并在 `independence_note` 说明（Phase 3/4 如此记录，作为遗留风险）。`--tier light|full` 分层暂未实现（后续可加：full 要求完整 audit，light 仅校验轻量自检 + audit 基本信息，默认 full）；当前一律按 full 校验。
