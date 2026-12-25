# 迭代交付与方法论经验：配置化试点设计（designed）

> **状态**：设计稿（2026-12-24，designed；未跑实验、未改默认规则）。
> **范围**：持续迭代/交付/学习的循环、可配置的规则/提示词注册表、模型与提示词配置评估、最小 pilot 实验协议、决策与证据留存。
> **不做**：不写死阈值/魔法数字；不把未验证的条目设为默认；不把整篇外部理论文本搬入仓库；不新增常驻仪式或工具锁定。

## 1. 原则

- **持续迭代、持续交付、持续学习**：默认按「需求/验收切片 → 先失败判据（红→绿→重构）→ 自动检查+证据 → 增量交付 → 复盘回写」循环；实时与事后（复盘）都可回写。
- **当前最小全覆盖**：除明确不可机测的硬边界外，所有交付都要有可执行判据/可复现验收；不可机判项显式列「无法判定/人工判」。
- **后续增量拆分**：按模块/领域拆包，避免单体膨胀；必要时用 monorepo + 受影响范围增量验证（如 `nx affected`），不在最小版提前复杂化。
- **配置即数据**：规则/提示词/阈值/模型参数放版本化 registry/config，不 hard-code；默认值有记录、可见、可切换、可回退。
- **决策与证据保留**：任何默认变更/淘汰/回退都留决策记录与原始证据（含失败候选）。

## 2. 条目注册表（registry）

每条经验/规则是数据记录，至少包含：

| 字段 | 说明 |
|---|---|
| `id` | 稳定 ASCII key（可检索、可引用） |
| `text` | 简短中文说明（高信息密度；不堆专名） |
| `check` | 可执行判据或反例（命令/期望退出码/失败样例） |
| `applies_when` | 适用阶段/场景/交付物类型 |
| `detail` | 可选详写（expand） |
| `variant_of` / `merged_from` / `split_from` | 版本谱系：支持归并、拆细、增肥 |
| `status` | `draft` / `candidate` / `default` / `retired` |
| `version` / `tokens_est` | 版本与体量估计 |
| `evidence_refs` | 实验 ID、日志、指标、CI |
| `origin_note` | 可选来源脚注（非必读、不主导） |

- 默认集是一个**版本化 bundle**；可切换/回退，候选与失败版本保留。
- 没有 `check` 的条目不进默认集；阈值/预算从基线分布与实验产生，记录来源，不拍脑袋。
- 操作约定：多条可归并（merge）成一条；太抽象无法应用可拆细（split）；信息不足可详写（expand）；每次变更都走实验/决策记录。

## 3. 模型与提示词配置评估

- **评估维度**：`how`（执行/步骤）、`why`（诊断/根因/取舍）、`who`（角色/审查/委派/写域）、`when`（触发/优先级/排期），可扩展 `what/where`。
- **配置对象**：provider/model、thinking level/variant、其他模型参数、agent/persona/profile、prompt bundle 版本。
- **评估矩阵**：每个「维度 × 配置」记录自动验收与盲评结果、tokens/耗时、样本/CI、失败案例；用于按任务/阶段/角色分配默认配置。
- pstack 等外部「魔法提示词/skill」作为候选 prompt bundle 与 baseline 对照评估，不先验假定有效。
- 无证据不设默认；默认配置表可见、可切换、可回退。

### 3.1 P0-2 配置矩阵与配置臂（最小骨架，draft）

- **评估矩阵**：按 `how`（执行/步骤）、`why`（诊断/根因/取舍）、`who`（角色/审查/委派/写域）、`when`（触发/优先级/排期）记录「维度 × 配置臂」的自动验收与盲评结果、tokens/耗时、样本/CI、失败案例；配置臂 = 模型/agent/variant/参数/prompt_pack 的一组显式配置，每条结果均落 manifest 与 decision，未验证不设默认。
- **配置化位置**：`experiments/prompt-eval/pilot.config.json` 新增 `config_arms`（至少 `id`、`base_arm` 或 `type`、`agent`、`model`、`variant`/`thinking` 记录、`params` 记录、可选 `prompt_pack`，默认全部 `draft`）与 `config_arm_selection`（默认空，不改变原有 arms 矩阵）；候选 `prompt_packs` 放 `registry.example.json`（示例仅占位短文本，不抄 pstack 长文）。可通过 `--config-arms <id,...>` 或配置 `config_arm_selection` 显式选择配置臂，按「配置臂 × fixture × repeats」生成配置矩阵；`--dry-run` 只生成矩阵计划与 manifest（不调模型、不跑验收）。
- **single-factor 原则**：每个配置臂相对其 `base_arm` 只改变**一个**因子（agent / model / variant / prompt_pack / 单个参数）以便归因；若同时改变多个因子，必须在 `notes` 标明为组合臂，只能报组合效果、不得归因到单一因子。
- **模型/参数支持限制**：`opencode run` 仅支持 `-m provider/model#variant`、`--agent`、`--auto`/`--standalone`/`--format json`、`-s`/`-w` 等；**没有** thinking-level / `temperature` / `top_p` 参数（`--thinking` 仅控制显示思考，不是 thinking level）。因此：`variant` 按 `provider/model#variant` 拼接并实际传入；`thinking` 与其他 `params` 仅当列入 `opencode.param_flags` 时才转成 CLI 参数，当前 `param_flags={}` 为空映射，未列入的 params 与 thinking 一律记为 `unsupported/recorded`（只记录、不传参、不假装生效），不得宣称 thinking-level 可用。
- **配置快照与配置表/decision**：每条配置臂 manifest 记录 `config_arm_id`、`config_snapshot` 与 `config_snapshot_hash`、`effective_agent`/`effective_model`/`effective_variant`/`effective_model_spec`、`requested_params`/`param_records`、`thinking`、`prompt_pack_id`/`prompt_pack_version`/`prompt_pack_hash`（draft 注入时记录）；配置臂 `model_profile` 记为 `config_arm:<id>` 并以 `model_profile_source`/`model_profile_base` 注明继承来源，不误写成 `baseline-opencode`。`config_snapshot` 含原始 entry 与解析结果并随 manifest 落盘，禁止在其中放凭据/敏感信息；未来若含敏感 params 须在写 manifest 前剔除或脱敏。当前配置表所有臂/pack 均为 `draft`，不设 `default`；未来任何默认配置变更须按 §5 提交决策记录 + `audit` 审计（含证据 hash、回退触发与独立复核情况），并按 §4 决策规则先预注册再验证。
- **M3 最小模型配置对比试点（Phase 5，draft）**：在 held-out `root-cause-readonly`（F6）上以固定 agent `dabo-builder` 做单因素配置矩阵：`m3-control-flash`（control，`leyantech/deepseek-v4.1-flash`，无 variant/params/pack）、`m3-model-pro`（仅 model 改 `leyantech/deepseek-v4-pro`）、`m3-variant-max`（仅 variant 改真实变体 `max`，模型仍为 flash）。模型/变体先在本机核验（`opencode models --verbose` 不可用，改用 `opencode models` + `opencode api model.list` 确认两模型 active/enabled/tools 且 variants=`none/low/high/max`，`opencode run --help` 支持 `-m provider/model#variant`），未输出 key/env；`thinking` 仍只记 `unsupported/recorded`、params 只记录不假装生效，不宣称 thinking-level 可用。矩阵规模 `3 臂 × 1 fixture × repeats=2 = 6` 次真实运行（预算可控，可临时 `--repeats 3` 不改默认）；盲评沿用 `rubric-phase4.md`，judge 模型设为与被测 deepseek 臂不同的 `leyantech/glm-5.4`（保留本机核验但尚未实跑，不可用只写 `judge-unavailable` 不伪造）；`prompt_packs` 不纳入本轮（第二批）；`config_arm_selection=[]` 与默认规则/registry 不变。流程：dry-run 矩阵 → `gate-check --decision decision.phase5.json` → 真实 runs → 盲评（或记录不可用）→ 探索性报告。停止判据：dry-run/gate-check 失败即停；>1/3 error/timeout 或 judge 不可用只记录缺口；全臂自动验收 pass 且盲评无区分度 → 标 ceiling/回归 fixture 不改默认；护栏明显劣化则暂停/按回退触发处理。单任务小样本只报探索性，不宣称效果，独立 verifier 复核待 PR 前进行。

## 4. 最小 pilot 实验协议

- **目的**：观察性历史分析只用于提出假设；效果由受控对照验证。
- **臂**：baseline；`concise`（归并版条目）；`detailed`（拆细/详写版）；**长度匹配 placebo**（同长度无关文本）；后续再加迭代协议/组合臂。
- **控制**：同任务 prompt、同模型/agent/profile/参数/工具权限/初始 commit 快照；独立会话、独立工作目录、独立 DB；重复运行；随机/交错顺序；盲评（隐藏臂标签、独立评审、预注册 rubric）；自动判据优先；held-out 任务不参与条目设计。
- **后续 prompt 探测**：首交后执行固定序列：①「评价一下本次」②「还有什么遗留项吗？」③定向纠偏④无关新任务；测首交前自检命中、纠偏后修正质量、跨会话/跨任务迁移、衰减、过度自检/额外轮次。
- **指标**：主指标=首交验收通过率（冻结 rubric/自动断言）+ 探测下纠偏/返工信号；护栏=tokens/轮次/tool calls/耗时/额外阻断/误报/过度自检；不以自报/更会列遗留当质量提升。
- **决策规则（先预注册再跑）**：先测 baseline 分布 → 预注册容许劣化界 → 主指标提升且护栏无回归才提升默认；否则迭代/淘汰/回退。小样本只报探索性，不宣称显著。
- **分阶段**：先 smoke（1 任务 × 2 臂 × 1 次，验证链路）→ 最小对照（2–3 个 held-out 任务 × 4 臂 × 3 重复）；再扩分层任务与统计。
- **限制**：单 harness/单模型结论需标注；LLM 非确定性、长度混杂、历史任务无仓库快照；dsh 仅方向性复现，不与 opencode 池化。

## 5. 决策与证据留存

- 决策记录字段：`id/date/context/options/choice/evidence(实验ID、原始日志、指标、CI)/dissent/rollback_trigger/status/owner`。
- 证据产物：预注册文件、run manifest、脱敏会话导出、盲评 rubric/结果、汇总表、commit sha；失败/淘汰/回退记录保留。
- 样例 registry 与目录约定见 `experiments/prompt-eval/`。

### 审计与记录要求（audit，最小可验证）

规则/门禁强制等**体制性过程**（改规则/bundle、执行门禁、通过/拒绝、豁免/override）必须在 decision 中留下 `audit` 记录；`gate-check.ts` 将 `decision.audit` 与三道门一并校验，缺失/字段不全即退出 1（`run-pilot.ts` 非 dry-run 前置门禁复用同一校验）。最小字段：

| 字段 | 说明 |
|---|---|
| `audit_id` | 审计记录稳定标识（非空） |
| `recorded_at` | 记录时间（可解析 ISO 时间字符串） |
| `recorded_by` | `{actor, session_id}` 或非空字符串；**用角色/会话标识，不写个人敏感信息** |
| `action` | `rule_change` / `enforce` / `pass` / `reject` / `waive` / `override` 之一 |
| `target` | `{kind: rule\|gate\|bundle, id, version, hash}`；`hash` 为 sha256（64 位十六进制） |
| `decision_id` | 必填，且与 `decision.id` 一致 |
| `result` | `pass` / `fail` / `reject` / `waived` 之一 |
| `reason` | 门禁/决策/豁免理由（非空） |
| `evidence_hashes` | 非空 sha256 数组（对仓库内相关证据文件计算，禁止空占位） |
| `independent_reviewer` | 含 `role` 或 `session_id`/`model`、`independent` 布尔值与 `independence_note`；**如实记录实际复核情况，不得虚构独立复核** |
| `waivers` | 数组（可空）；每项必须有 `approver`/`reason`/`expiry`/`compensating_control`/`post_review`，字段不全即拒绝 |
| `non_waivable_redlines` | 非空字符串数组：明确**红线不可豁免**（安全/权限/凭据泄露、伪造/删除/覆盖失败证据、跳过门禁/缺失审计/样例绕过、未验证默认等） |
| `rollback_trigger` | 回退触发条件（非空；与 decision 回退规则一致） |

- **waiver 规则**：仅用于非红线风险的显式豁免/延期处置，必须写清审批角色、理由、到期时间/条件、补偿控制与事后复核（post_review）；到期或触发条件未复核须回退或升级新决策。红线一律不可豁免（validator 拒绝 `redline: true` 的 waiver；样例/模板不得作为绕过门禁依据）。
- **私有存储 / 公开仓边界**：公开仓只保留脱敏的决策/审计元数据（角色标识、session 标识、文件 sha256、仓库相对路径）；真实运行日志、盲评结果、会话导出等放 `experiments/prompt-eval/runs/`（`.gitignore` 忽略，不入库）或私有存储；不得写入个人绝对路径、凭据或未脱敏个人信息。
- **当前限制**：审计字段只做结构与一致性机检（存在性/格式/decision_id/红线声明），**不验证独立性身份真实性**，也不能替代人工复核；独立复核未发生时须在 `independent_reviewer` 如实标 `independent=false` 并在 `independence_note` 说明（如 Phase 3/4 的自批评情况）。`--tier light|full` 分层（轻量任务 vs full）暂未实现，当前所有 decision 按 full 校验；后续可在 CLI 增加 tier（light 只校验轻量自检 + audit 基本信息）并保持默认 full，见 `experiments/prompt-eval/README.md`。

## 6. 三道门与「批评与自我批评」闭环

每个门都要有**前批评**与**后批评**：前=设计/计划自批 + 子 agent 批评（找反例、缺证据、最可能失败点）；后=结果自评 + 子 agent 独立复核/打分。批评与评分必须落证据（写 manifest/decision 或任务记录），不是口头仪式；P0/P1 必修，P2 必须处置（修 / 显式豁免+风险记录）；小任务可轻量填写，但不能跳过记录。

### 门 A：设计阶段自验证（实现前）
- **前批评**：自问「最可能被反驳点？缺哪个反例/证据？如果失败最可能为什么？」并请子 agent（红队/verifier）批评；检查假设、判据、失败回退、环境/成本。
- **后批评**：实现前由独立复核确认设计可测、P2 有处置；未验证数字不得当红线；真实路径 e2e 可行性先跑 1 次再规模化。

### 门 B：开发后测试覆盖复查（合并/实验前）
- **前批评**：先批评测试计划：覆盖哪些路径（含真实端到端、失败/超时/降级）、负向与区分度测试（防 ceiling/假绿）、全量测试命令；子 agent 指出盲区。
- **后批评**：worktree 内跑全量测试（或 CI 预跑）+ 覆盖率报告/关键路径证据 + 独立复核；未覆盖项显式列出；测试不足不得进入实验/合并。

### 门 C：设计-实现 review 与打分自评（合并前/后）
- **前批评**：预注册评分 rubric（设计：清晰度/风险/可测性；实现：正确性/覆盖/范围/证据；文档：决策与证据完整度）；自评 + 子 agent 独立评分（盲评/红队），不达标回修。
- **后批评**：对照设计做偏差检查 + 5 行复盘（偏差/根因/可复用规则/下一 backlog/回退触发）；把结论回写规则/文档，失败/豁免保留。

**记录字段**（建议加入 manifest/decision）：`gate_a/b/c: {before_critique, after_critique, reviewer, score, p0_p1_fixed, p2_disposition, evidence_refs, decision}`；decision 另须包含 §5 的 `audit` 审计记录。

**自动检查**：`bun experiments/prompt-eval/gate-check.ts --decision <decision.json>` 校验 `gate_reviews` 三道门是否包含前后批评、reviewer、P0/P1 修复列表、P2 处置与证据引用，并校验 `decision.audit`（缺 audit / 缺 evidence_hashes / 缺独立 reviewer / waiver 字段不全等均失败）；退出码 0 才可进入下一阶段/合并。`run-pilot.ts` 已在**非 dry-run 实验前强制接入**同一校验（复用导出的 `validateDecision`，其组合 `validateGateReviews` + `validateAudit`）：decision 由 `--decision <decision.json>` 或配置 `gates.decision_file` 提供（相对路径按 config 所在目录解析，CLI 优先）；配置默认 `gates.decision_file=null`（不隐式回退 `decision.example.json`），非 dry-run 必须显式 `--decision` 或在配置中显式配置真实 decision 文件；未显式提供/文件不可读/JSON 非法/`gate_reviews` 或 `audit` 无效时拒绝运行（不写 run、不调模型）；`--dry-run` 允许跳过并在输出与 `manifest.gate_check.status=skipped_dry_run` 中注明；通过时记录 `gate_check`（`status=passed`、`decision_file`/`decision_sha`/`decision_id`/`audit_id`）入 manifest。
