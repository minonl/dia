# 层模型与授权策略（Layer & Policy）

> **状态**：设计稿（2026-12-23，designed；待实现）。**范围**：dia 内核 / kit / persona 多层栈 / project 四层资产归属、优先级、授权（R/G/P）、验收凭据（attestation）、override lease 与 verify 维护。
> **关联**：`docs/architecture.md`（分层职责）、`docs/kit-layer.md`（kit 层）、`docs/builtin-kit-design.md`（内置能力）、`docs/guide/persona.md`、`docs/guide/kb.md`；`fed/yan-agent` `docs/compose/spec/playbook-rules-system-design.md`（规则/过程层落实，本文修订其归属与优先级）。
> **已确认决策（2026-12-23 用户）**：① `review` 门禁可声明 `waivable_by: [maintainer_lease]`；`force-push protected` 保持人类逐次确认、**不进 lease**；② 个人仓/低风险变更接受「独立 reviewer（不同模型/新 session）+ 全套测试 + 对照组」凭据满足 review 门禁（预注册策略，非临场决定）；③ **个人改造也必须验收**（`G.acceptance` 不可豁免；「直接推送」只改变合并通道，不免验收）。

## 0. 目标与非目标

**目标**
1. 把「更通用的部分高度内聚到 dia」：dia 持有机制与通用内置资产（无业务数据）；persona/kit/project 只做各层特有声明，不复制实现。
2. 用 **4 层 + persona 层内多层栈** 取代单一线性优先级：`dia < kit < persona（domain < personal）< project`（仅对可覆盖资产；门禁/红线不在此链上比大小）。
3. 把「能不能做（capability）/ 必须满足什么（gate）/ 默认怎么偏好（preference）/ 绝不做什么（redline）」拆开：按 **R/G/P** 模型计算授权；客观因素进入可读的规则输入；探测不到的事实 fail-closed。
4. 建立可验证的 **验收凭据** 与受控的 **override lease**（不是常开「独行侠模式」）：所有改动（含个人改造）必须有凭据；豁免仅限声明可豁免的 gate、短时、人类授权、审计 + 后验。
5. 定义 **verify 的维护闭环**：dia 契约/runner，kit 配方模板，project 实例与 feature map，persona 门禁策略；漂移可被检测与排期，项目→kit→dia 提升只改归属不复制实现。

**非目标**
- 不在本设计改具体业务规则（yan R 规则/机构门禁/scrumble 状态机保持各自 SSOT）。
- 不引入身份签名/硬件密钥（当前无）；不实现 GitLab 服务端 enforcement（CE 能力有限，见 §2.4）。
- 不自动合并、不自动发布、不自动回写 scrumble；不把「独行侠」做成常开开关。
- 不在本迭代做命令信息架构大改（新增命令遵循组名约束，见 §6.4；旧命令别名保留）。

## 1. 四层模型与归属

```mermaid
flowchart TD
  subgraph D["dia 内核（机制 + 通用内置资产；无业务数据）"]
    D1["resolve / policy / attest / lease / verify 引擎"]
    D2["kb / wt / wb / msg / job / audit / freeze"]
    D3["内置通用资产：playbooks · principles · evidence 契约 · verify runner/template"]
  end
  subgraph K["kit（可复用能力包；版本/lock；默认无执行权）"]
    K1["knowledge · skills · bin · commands"]
    K2["扩展：playbooks · principles · verify 模板 · models"]
  end
  subgraph P["persona 层（多层栈，一个顶层）"]
    P1["domain 共享底座：yan（乐言） / dabo（业余）"]
    P2["personal 个人覆盖（位置由本机配置；personal > domain）"]
  end
  subgraph PRJ["project 层（仅本项目；cwd 向上找 .git）"]
    PR1[".dia/project.json：知识根 · skills · verify 实例 · 硬门禁 · 局部覆盖"]
    PR2["项目事实：AGENTS.md · docs/knowledge · verify-<app>"]
  end
  EXT["外部权威：scrumble（SCR/PD mockup/changes/states.yaml/snapshot 证据派生）；只读引用"]
  D --> K --> P --> PRJ
  P -.引用.-> EXT
  PRJ -->|证据上报（人工/常规通道；不写状态）| EXT
```

### 1.1 资产归属（单一 owner；别处只引用/声明覆盖）

| 资产 | 归属层 | 说明 |
|---|---|---|
| 机制/引擎（解析、kb、wt、wb、msg、job、audit、freeze、verify runner、policy/attest/lease） | **dia** | 无业务数据；读路径由各层 manifest 传入 |
| 通用 playbooks（recovery/investigation/bug-fix/feature/refactor/code-review/eval…）、通用 principles（工程口味/设计原则）、evidence 标准、verify 结果契约与 runner | **dia 内置**（随 dia 版本走；懒复制 + 内容哈希，沿用 `builtin-kit-design.md`） | 通用但非业务；换 persona 可复用 |
| 通用工程经验/工具配方（git/node/pnpm/hooks/change-contract/process pack/verify 模板包…） | **kit** | 版本化 `kit.lock`、`provides/requires/tags`；**默认无执行权** |
| 人格/身份/边界 + 领域特化（乐言：R 规则、scenes、交付 playbooks；dabo：人设/团队/evals）；对 kit 的 `requires` | **persona:domain** | 各自 persona 仓；不复制通用经验 |
| 个人偏好/个人边界/个人 overlay（如个人 MR 偏好、个人工作习惯） | **persona:personal** | 位置由本机配置决定（不写进 persona 仓）；**personal > domain** |
| 项目知识/项目硬门禁/项目 skills/verify 实例（feature map+probe+基线）/playbook variant | **project** | 项目仓 + `.dia/project.json`；R27 项目特有 |
| 需求/PD/mockup/变更台账/状态派生 | **scrumble** | 外部权威；playbook 只读引用 + 上报证据，**不写状态** |

### 1.2 统一清单 schema（增量、schema:1 兼容）

persona / kit / project 共用同一套资产段；新字段全部**可选**，旧清单不改即兼容：

```jsonc
{
  "schema": 1, "kind": "kit|persona|project", "id": "…", "version": "…", "root": ".",
  "requires": { "dia": ">=0.10.0", "git": ">=0.2.0" },
  "provides": ["…"], "tags": ["…"],
  "knowledge": ["…"], "skills": [{ "from": "…", "name": "…", "mode": "link" }],
  "bin": ["…"], "commands": ["…"], "files": ["…"], "dirs": ["…"],
  "playbooks": ["playbooks/…"], "principles": ["principles/…"],
  "verify": { "templates": ["verify/…"] },            // kit/内置：模板
  "models": { "roles": { "feature": "…", "default": "inherit-parent" } },
  "overrides": [{ "id": "playbook:delivery-change", "reason": "…" }],
  "policy": { "rules": ["policy/…"] }
}
```

项目层清单 `**<repo>/.dia/project.json**`（新）：

```jsonc
{
  "schema": 1, "kind": "project", "id": "hummus", "root": ".",
  "knowledge": ["docs/knowledge", "docs/compose/spec"],
  "skills": [{ "from": "skills/verify-hummus", "name": "verify-hummus", "mode": "link" }],
  "verify": { "instances": [{ "id": "verify-hummus", "app": "agent-knowledge",
                              "map": "skills/verify-hummus/verify.json" }] },
  "hard_gates": ["mr-change-contract", "review-required", "pipeline-required"],
  "policy": { "rules": [".dia/policy.yaml"] },
  "overrides": []
}
```

**层发现**：dia 从 cwd 向上找 `.git` 作为 project root（与 dsh `findProjectRoot` 一致；worktree 归主仓）；无 `.dia/project.json` 则仅 project 层缺省（不报错，doctor 可提示 `project:absent`）。persona personal overlay 由本机配置绑定（不硬编码路径）；kit 由已安装 `~/.dia/kits/<id>/<ver>/` + persona `requires` 解析。

### 1.3 解析规则（按资产类型，不是一条链乱压）

| 资产类型 | 合并方式 | 冲突/优先级 |
|---|---|---|
| **知识/文档** | **并集**（全部可检索） | 不覆盖；检索排序 `project > persona:personal > persona:domain > kit > dia`；每条命中必须带 `source`（`project:hummus` / `persona:yan@0.1.0` / `kit:node@0.1.0` / `dia-builtin`）与 `path`；同 path 冲突按 scope 取高者并输出 `shadowed` |
| **playbook / principle / models 等可覆盖资产** | 默认 additive；同 id 覆盖必须 manifest 显式 `overrides:[{id, reason}]` | 优先级 `project > persona:personal > persona:domain > kit > dia-builtin`；同层同 id 冲突 = **error**（禁止宿主 last-wins）；无 override 声明按高优先级生效并告警；被覆盖项标 `shadowed`（`dia resolve` 可审计） |
| **skills / bin / verify id** | 全局唯一 ID | 同 ID 跨层须显式 `overrides`；否则 lint error；verify 实例只归 project，kit 仅模板，dia 仅 runner/契约 |
| **门禁 G / 红线 R** | **并集**（不按 scope 比大小） | 见 §2：红线不可覆盖；门禁逐项满足（各 gate 自声明豁免）；见 §2.2 |
| **状态/索引缓存** | 派生、可重建 | `~/.dia/cache` 等；删掉可重建且结果一致（测试断言） |

## 2. 授权与优先级：R / G / P

### 2.1 三个概念分开：Capability ≠ Gate ≠ Authorization

- **Capability（能不能做）**：客观权限事实（GitLab 角色/保护分支设置/本机文件权限）——**不是授权**。例：hummus `main` push=[40] merge=[30] allow_force_push=true，用户组角色 50 → 技术上能 push/force-push/merge，但**不代表**规则允许绕开 review。
- **Gate（必须满足什么）**：G 门禁并集，逐项满足；每项独立声明 `waivable_by` / `evidence_required`。
- **Authorization（谁可以豁免/批准）**：仅规则声明的 `waivable_by` 主体 + 条件 + 证据 + 审计留痕；**红线永不豁免**。
- **Preference/Permit（默认偏好）**：P 仅在 R/G 不违背时生效（自合、squash、个人仓直推等）。

### 2.2 规则三类（R/G/P）与合成算法

| 类 | 语义 | 冲突处理 | 例子 |
|---|---|---|---|
| **R 红线** | 绝不/永不可豁免的禁止或安全底线；`non_waivable` | 任一适用 → 拒绝（最终）；不能被 lease/override/高优先级层放宽 | 不做凭据外泄（R37）、不伪造证据/审计、不删他人数据、不改 audit/freeze/policy、create.infra 人工发布按钮、共享主干 force-push |
| **G 门禁** | 必须满足的义务；可按 scope 声明，多 scope 同时适用时逐项满足取最严 | 每个 gate 单独判「满足（证据）→ 豁免（waivable_by）→ 拒绝」；`non_waivable` 只能满足 | project `review-required`；pipeline/discussions；`G.acceptance`（**个人改造也强制验收，不可豁免；push 与 merge 双入口校验**）；change-contract |
| **P 偏好/许可** | 默认行为/通道许可；可在 R/G 满足后生效 | 无 gate 约束时按 `project > personal > domain > kit > dia` 做隐式顺序；`applies_to` 精确限定 scope | 「自有 MR 验收+独立 review 后自合」；「个人仓允许直接推送」；squash；通知风格 |

**合成算法（确定性；可单测）**：

```text
resolve(ctx, rules):
  applicable = [r for r in rules if r.applies_to matches ctx]
  # 1) capability & redlines (union of all scopes)
  if any(r.kind == R and applicable and r.effect == forbid): return DENY(R)
  # 2) gates (union; each gate must be satisfied or validly waived)
  for gate in union(g for r in applicable if r.kind == G):
      if satisfied_by_evidence(gate, ctx.evidence): continue
      if gate.non_waivable: return DENY(gate)
      if valid_waiver(gate, ctx): continue   # waivable_by actor + scope + TTL + reason + evidence_hash + audit
      return NEED(gate)
  # 3) preferences (only after R/G)
  return EFFECTIVE_PREFERENCE(resolve_by_specificity(applicable))
```

`ctx`（客观因素）至少包含：`actor{uid, role, is_author}`、`repo{id, namespace, ownership, protected_branches, force_push_allowed, pipeline_required, discussions_required}`、`change{class, risk, paths}`、`evidence{level, credential_id}`、`env{prod|test}`、`mode{normal|lease:<id>}`、`instruction{user_explicit}`。**探测不到的字段标 `undetermined` 并按最保守分支处理（fail-closed）**。

### 2.3 规则声明（frontmatter / yaml；各层同名文件）

```yaml
id: review-required                       # 稳定 ID
version: 1
layer: dia|kit|persona|personal|project
applies_to: { repo: "fed/**", branch: "main", action: merge, env: any, change_class: [code, docs] }
kind: G | R | P
effect: require | forbid | permit | prefer
gate: review                              # G 用
non_waivable: false        # true = 只可满足，不可豁免
waivable_by: [maintainer_lease, human_explicit]
evidence_required: [acceptance_credential, control_group]   # 可用等价证据
evidence_ttl: 24h          # 凭据有效期（与 lease TTL 独立）
```

- 跨层覆盖：`overrides: [{id, reason}]`；`shadowed` 由 `dia resolve --why` 输出；
- **applies_to 必须精确**（如个人仓 `repo: "min.zhao/**"`），避免越界；selector 语法固定为 glob（repo/branch/path）与枚举（action/change_class/env），不允许任意表达式；
- 同语义规则只在 owner 层写一次，其他层引用（R27）。

### 2.4 客观因素：GitLab CE 实测可读性与边界

| 事实 | 可否只读获得 | 命令/来源（实测 2026-12-23） | 备注 |
|---|---|---|---|
| 当前用户 / 角色 | ✅ | `glab api user`；`projects/<enc>/members/all/<uid>`（`access_level` 50/40/30） | 需每仓实时读，**不能信任本地 git 身份**；探测失败 fail-closed |
| 保护分支 / push-merge 角色 / allow_force_push | ✅ | `glab api projects/<enc>/protected_branches` | 例：`fed/lyzr/hummus` @main push=[40] merge=[30] allow_force_push=true；`infrastructure/dockerfiles-v2` @master 有保护（push/merge=[40]，allow_force_push=false）；**不同仓不同，必须逐仓实时读，不缓存假设** |
| pipeline / discussions 强制 | ✅ | `only_allow_merge_if_pipeline_succeeds`、`only_allow_merge_if_all_discussions_are_resolved` | 服务端会拦 |
| **required approvals / reviewer 规则** | ❌ **CE 404** | `approval_rules` / `approvals` 返回 404 | 标 `undetermined`；按规则/个人层声明或 fail-closed（不假绿） |
| 服务端实际拦截 | 部分 | 分支保护 push/merge 角色、pipeline、discussions、`merge --sha`（head 校验） | **不强制 LGTM/reviewer**（纯政策）→ 必须由 policy + 合并 wrapper 执行 |
| 用户显式授权 | 本机（**现状弱点**） | 现有 `--i-am-human` 只是 flag 存在性检查（`freeze thaw` 用 `has(args,"--i-am-human")`），无交互/来源校验，agent 可传 | 设计 P1 要求：**交互 TTY 确认（非 TTY 拒绝）+ 明确确认词 + 审计 tty/uid/ts**；仍非密码学身份，残余风险写入审计；不构成长期授权 |

### 2.5 场景示例

| 场景 | 规则合成 | 结果 |
|---|---|---|
| **maintainer 单独合项目仓（要求 review）** | `G.review` 生效；`P.self_merge` 需 R/G 先过 | ① 补独立 review 凭据（若 project 声明 evidence_equivalent：**不同模型 + session_id≠author**）→ 通过；② 或 `G.review` 若声明 `waivable_by:[maintainer_lease]` → `dia lease` + 交互 TTY 人类确认（非仅 flag）+ 证据凭据 + 审计 + 24h 后验；③ `non_waivable` 则必须 review |
| **个人仓允许直接推送** | personal 层 `P.permit`（`applies_to.repo: "min.zhao/**", action: push`）；`G.acceptance` 仍必满足 | 通道许可≠免验收：**仍必须产出验收凭据**（个人改造强制验收）；**执行入口：pre-push 守卫（`dia wt guard pre-push`/`dia push`）对 head 校验凭据，无凭据拒绝推送**，并非只有 MR/merge wrapper 校验；只允许省掉人工 review 流程/走直推通道，不省 checks/独立 review 若 gate 要求；不跨 scope 继承、不碰组织红线 |
| **force-push protected 分支** | 默认 `G.forbid`（即使 `allow_force_push=true` capability 允许） | 必须 owner/maintainer + **人类逐次确认**（`--i-am-human` 也**不进 lease**）+ 记录 `old_sha`/备份 + 审计；共享主干 / non_waivable 一律拒绝 |
| **个人仓低风险 MR（验收+独立 review）** | `G.acceptance` + `G.review`；project/personal 预注册「证据等价」→ 独立 reviewer（不同模型/新 session，session_id ≠ author）+ 全套 checks + 对照组 → 凭据满足 | 通过并允许 owner 自合（`P`）；凭据绑定 head_sha/diff_hash，head 变即失效；自动写入审计；失败/缺对照 → 拒绝 |

### 2.6 已拍板规则（2026-12-23）

1. `G.review`：允许规则声明 `waivable_by: [maintainer_lease]`（仍需 human 授权 + TTL + 证据 + 审计 + 后验）；若声明 `non_waivable: true` 则不可豁免。
2. `force-push protected`：**人类逐次确认**（不是 lease 可覆盖项）。
3. **个人仓 / 低风险证据等价**：允许预注册「独立 reviewer（不同模型/新 session）+ 全套测试 + 对照组凭据」满足 review gate；属策略声明，非临场豁免；高风险/发布不在等价范围。
4. **个人改造强制验收**：`G.acceptance` 对所有改动（含个人仓/个人改造/文档）生效且 `non_waivable: true`；「允许直接推送」只是通道许可 P，不免验收。最低凭据等级按 change_class 预注册（docs 也要 lint/links 证据；code 至少自动检查+独立 review；发布/高风险另加人工 gate）。**双入口执行**：push（pre-push 守卫/`dia push`）与 merge（`yan-mr`/合并 wrapper）都必须校验 head 的有效凭据；个人仓直推无凭据 → 拒绝。

## 3. 验收凭据（attestation）

### 3.1 Schema（JSON；内容寻址 + 哈希链）

```jsonc
{
  "v": 1, "id": "ev-<content-hash>",
  "repo": "fed/lyzr/hummus", "base_sha": "…", "head_sha": "…", "diff_hash": "…",
  "change_class": "code", "risk": "low|med|high",
  "checks": [{ "name": "lint", "cmd": "…", "exit": 0, "log_sha256": "…", "ran_at": "…" }],
  "control_group": { "base_sha": "…", "result": "pre-existing|introduced|flaky", "detail": "…" },
  "review": { "kind": "independent-subagent|human", "reviewer": "…", "session_id": "…(≠author)", "model": "…", "author_model": "…(=model? ✗)", "verdict": "pass|fail", "p0": 0, "p1": 0, "diff_hash": "…" },
  "policy_eval": { "rules_digest": "…", "verdict": "pass|waived", "waiver_id": "…" },
  "issued_by": { "actor": "…", "role": "…" }, "issued_at": "…", "expires_at": "…", "one_time": true,
  "prev_hash": "…", "hash": "…"
}
```

- 存储：`~/.dia/evidence/<id>.json`（本地权威）；可选项目副本 `.dia/evidence/<head_sha>.json`（仅当项目规范要求；不含敏感输出）；MR 描述/评论只放凭据哈希；凭据链由 **`dia attest verify`** 校验（新命令；`dia audit verify --chain` 只校验 `audit.jsonl` 链，不覆盖 `~/.dia/evidence`）；两链以凭据/waiver id 相互引用，并设 `DIA_AUDIT_CHECKPOINT` 锚定。
- **防自证/防伪造**：review 必须独立 reviewer：**`session_id != author` 且 `model != author_model`**（模型无法识别/不可判定 → fail-closed，转人工 review）且 bind `diff_hash`；凭据中记录 `review.model/author_model`，`dia attest verify` 复核该约束；checks 必须真实执行、记录 `cmd + exit + log_sha256 + ran_at`（R39/R54）；失败用例必须做基线对照（R67）；数字类断言对齐真实不变量与对照组（R42）；`head_sha/diff_hash` 任一变化 → 凭据失效；一次性消费（merge 前实时校验并标记 used）；禁止把绝对位置或可重放 nonce 写进凭据（用内容哈希 + HEAD 绑定）。
- **与现有 dia 能力差距（实测）**：`dia audit append/verify --chain` 已可作 append-only 审计（seq/prev_hash/hash）；`dia freeze` 有；`dia team gate` 已有 judge 产物（command/exit/ms/ts/judge.log，mock 拒）但**无 sha/输出哈希**；`dia claims` 的 exclusive lease 冲突会抛 `E_CLAIM_LEASE`（与 `dia lease` 是不同机制，不复用）；证据目前自由文本。→ 需新建：凭据 schema、sha/输出哈希、head 绑定、一次性消费、策略评估；`dia wt gate` **已实现**（`packages/wt/bin/dia-wt` `cmd_gate`：check+doctor+干净+ahead），无需补实现。
- **scrumble 边界**：scrumble DoD 无 override 通道且状态由证据派生；**不接受未校验/自签凭据**；`dia` 校验后的凭据可作 `definition_of_done.evidence` 的输入，但状态派生仍只在 scrumble 侧、不写 `data/**`/snapshot。

### 3.2 凭据等级（按 change_class 预注册；个人也强制）

| 等级 | 内容 | 适用（默认最低） |
|---|---|---|
| L0 | 校验命令 + 退出码（如 docs: lint/links/check） | docs-only（最低） |
| L1 | L0 + 输出哈希 + 基线/对照组 + head/diff 绑定 | config / low-risk 小改 |
| L2 | L1 + **独立 reviewer**（session_id ≠ author **且 model ≠ author**；不可判定则 fail-closed）+ 失败对照测试 | code / 个人仓常规改动；个人仓允许用 L2 满足 review gate |
| L3 | L2 + 项目 verify/drift 或人工 reviewer | UI/业务代码/接口契约；高风险 |
| L4 | 人工 review + 发布人工点击（create.infra 等） | 发布/高危/不可逆 |

> **强制**：L0 也是凭据（不存在「无验收」的个人改造）；无凭据或 head 不符 → 合并/推送 wrapper 拒绝。

## 4. override lease（替代常开「独行侠模式」）

**不做常开 mode/flag**；仅做按 gate 签发的短时豁免租约：

```bash
dia lease grant --repo <R> --gate review --actions merge \
  --ttl 60m --reason "…" --evidence ev-… --i-am-human
dia lease status | revoke | review
```

- **谁可授**：仓库 owner/maintainer（只读探测，失败 fail-closed）+ **本机人类确认**：`--i-am-human` 必须由**交互 TTY 二次确认（非 TTY 拒绝 + 明确确认词）**取得（现有 `--i-am-human` 仅 flag 检查，设计 P1 补强）；agent 不可自授/自动续期需重新人类确认。
- **范围**：仅声明了 `waivable_by` 的 gate；repo + action 精确匹配；TTL ≤ 60m（上限 2h，超时须重授权）；不跨仓库、不批量。
- **绝不进 lease**：R 红线全部；`G.acceptance`（个人改造强制验收）；`force-push protected`（须人类逐次确认）；外发消息/@人；`/data` 删除移动；create.infra 发布点击；凭据操作；共享主干改历史。
- **留痕**：`dia audit append --decision waive --risk N --note override:<lease-id>`；MR 固定「Override 留痕块」（原因 / 证据哈希 / 审计行 / 后验期限）；waiver 率进 `dia audit score`/指标；24h 内必须 `dia lease review` 后验，逾期拒绝续租；
- **崩溃/过期**：TTL 到期自动失效；进程崩溃不续租；新会话看到 active lease 只读展示（`dia resolve --why`）。

## 5. verify 与知识维护

**职责分配（单一 owner，不复制实现）**

| 层 | verify 资产 | 内容 |
|---|---|---|
| **dia** | 契约 + runner + 审计 | 结果 schema（三态 pass/fail/unknown + 命令/输出哈希/日期/commit/对照组/证据路径）、`dia verify run/list/drift`、`dia doctor` 漂移/过期检查、与 `audit` 哈希链衔接 |
| **kit** | 可复用配方模板 | 如 `verify-frontend`：feature map 结构、probe 示例、对照组断言模式；版本化、无执行权 |
| **project** | **唯一 verify 实例** | `skills/verify-<app>/SKILL.md` + `verify.json`（feature map：feature → probe → assert → baseline → owner/review_by）+ fixtures；项目仓 SSOT（R27） |
| **persona** | 门禁策略 | 何时强制 verify（合并前/发布后验收…），引用 R39/R42/R54/R67；不写具体项目 probe |
| **personal** | 个人偏好 | 仅个人工作习惯；不覆盖硬门禁 |

**维护闭环**：
1. 代码改动触达路由/特性 → **同 MR 更新 feature map 与设计文档**（R35/R27）；
2. `dia verify drift`：feature map 的路径/路由/选择器与仓库对比、`last_verified_sha` 落后、`review_by` 过期 → 输出差异并给修复命令；`dia doctor` 纳入队列（不静默腐烂）；
3. `dia verify run <app> [--feature]` 执行 probe → 产出三态 evidence（写本地/任务记录）；playbook `verify` 步骤调用；失败由独立 verifier 复跑（R67 基线对照）；
4. 提升路径：项目配方被 ≥2 项目复用 → 抽 kit（模板/脚本，版本化）；通用且无业务数据 → dia 内置；**只改归属不复制实现**；
5. scrumble：`definition_of_done.evidence` 可读校验后的凭据；发布/验收状态仍由其证据派生（不自动写）。

## 6. dia 落实：命令面、数据与测试

### 6.1 新增/扩展命令（收敛到既有 noun 组；不新造同义顶层）

| 命令 | 作用 |
|---|---|
| `dia resolve [--json] [--why <kind:id>]` | 四层资产 eff 表（来源/版本/优先级/状态 effective·shadowed·overridden/哈希） + 冲突/未解析 |
| `dia policy check` / `dia policy explain <ctx>` | 纯计算 R/G/P 判定（输入 ctx：repo/role/change_class/action/env/evidence）；输出 verdict/所需 gate/可豁免项/缺失证据；fixtures 驱动 |
| `dia attest create|verify|show|list` | 凭据签发（校验 checks 真跑、独立 reviewer、绑定 head_sha/diff_hash）→ 内容寻址 JSON；验证（hash 链、过期/一次性、head 匹配） |
| `dia lease grant|status|revoke|review` | 受控豁免租约（§4）；写 `audit --decision waive` |
| `dia verify list|run|drift` | 读 project/kit 的 verify 定义 → 跑 probe/对照 → 三态 evidence；漂移检查 + 队列 |
| `dia push` | 经 pre-push 守卫校验有效凭据/策略后才执行 git push（个人仓直推同入口；与 `dia wt guard pre-push` hook 等价保护） |
| `dia doctor` / `dia lint` 扩展 | 优先级/覆盖冲突、重复 ID、悬空 override、未验收/过期凭据、verify 漂移/过期、kit lock、角色探测失败、Approval undetermined 提示；exit 语义沿用 |
| `dia kb` | 命中带 `source`/`priority`/`shadowed`；`kb get/path` 走层解析（`playbook:`/`verify:` 地址）；`--scope` 过滤 |
| `dia kit` 扩展 | `kit validate` 支持新资产段；project `requires` pin kit；kit 模板不进执行 |
| `dia persona` 扩展 | `dia.json` 可选 `playbooks/principles/verify/models/overrides/policy`；personal overlay 由本地配置绑定（不写死路径） |

### 6.2 数据模型/缓存/兼容

- 层注册表由 manifest 实时解析（persona/kit 已装版本 + project 向上查找 + dia 内置 registry）；结果确定性排序；缓存只是派生（删掉重建结果一致，测试断言）。
- `schema: 1` 全部新增字段可选；旧 persona/kit/project 缺失时按默认 scope 生效；无 `.dia/project.json` 不报错。
- 所有层解析输出可用于机器读（`--json`），人读 digest 给 `dia resolve`；`--why` 解释来源链（含被 shadowed 项与被哪层覆盖）。

### 6.3 验收判据（实现时）

- resolver 矩阵 fixtures：4 层 × 知识/playbook/skill/verify/models 冲突/shadow/override 各至少 1 例；同层同 id 冲突必须 exit 非 0；
- policy fixtures：红线条目（不可豁免）、G 集合（多 scope 取并集）、P 生效条件、缺证据/角色探测失败 fail-closed、Approval undetermined 分支；
- attest：篡改 checks/log_hash/head_sha/diff_hash 或过期/二次消费必须校验失败；独立 reviewer `session_id == author` **或 `model == author_model`** 必须拒绝；
- lease：TTL 过期自动失效；非 owner/maintainer/无 `--i-am-human` 必须拒绝；**非 TTY 或拒绝确认必须拒绝**；红线 gate 无法写入 lease；
- push/merge 双入口：个人仓直推无有效凭据被 pre-push 守卫/`dia push` 拒绝；有 L2 凭据（不同模型 + session≠author）可推；merge wrapper 同样校验；
- verify drift：改 feature map 中路径/路由后必须报差异；修好后通过；
- 回归：现有 `kb`/`persona`/`kit` CLI 行为不变（旧命令与 JSON schema 兼容）。

### 6.4 命令面约束（来自 2026-12-23 命令脑图复盘）

现状顶层 ~40+ 动词、存在同域多入口（`msg` vs `in/out` vs `collab`）、同名不同物（`dia guard` vs `wt guard`）、校验动词散落（verify/check/lint/doctor/gate）、三份清单（`--help`/`capabilities`/`guide`）覆盖不一致。**新增能力一律按既有 noun 组落位（`policy`/`attest`/`lease`/`verify`/`resolve` 或挂在 `dia doctor` 下），不再新增同义顶层**；旧入口保留兼容 alias，统一 IA 另立设计（不在本文件范围）。

## 7. 迁移 / 发布顺序 / 回滚

| 阶段 | 内容 | 判据 | 回退 |
|---|---|---|---|
| **P0（过渡）** | 本设计文档 + `tests/policy/scenarios.json`（含 maintainer/个人仓直推+强制验收/force-push/证据等价 4 场景）+ `scripts/policy-check.mjs` 纯计算裁定；MR 模板加固定 Override 留痕块；临时绕过用 `dia audit append --decision waive --risk N --note override:<id>` + 24h 后验（人工） | fixtures 输出符合预期；样例 MR 有审计行；零行为改动 | 纯文档/脚本 revert |
| **P1（凭据+lease 最小）** | `dia policy check/explain`（只读评估）、`dia attest create/verify`（含凭据链）、`dia lease grant/status/revoke/review`（交互 TTY 确认 + TTL）、`dia resolve` 初版、**push+merge 双入口 wrapper**：pre-push 守卫/`dia push`（个人仓直推也校验凭据）+ `yan-mr`/合并脚本校验有效凭据/合法 waiver；`DIA_AUDIT_CHECKPOINT` 启用；角色探测 fail-closed；`approval_rules` 不可读 → undetermined 规则 | `policy-check` + attest 篡改/自证/过期/一次性用例全过；head 变 → 拒绝；无凭据 → 拒绝（含直推）；独立 reviewer 必须不同模型且 session≠author；lease 红线/越权/无 TTY 被拒；旧 CLI 回归全绿 | 关新命令（默认不启用校验开关）/回滚 MR；旧流程保留 |
| **P2（project + verify）** | `.dia/project.json` + `dia verify list/run/drift` + hummus `verify-hummus` 试点（feature map+probe+基线）；`dia doctor/lint` 漂移/过期/冲突检查；scrumble 只读凭据衔接（校验后证据） | hummus 一个 app 的 feature map+probe 跑绿；drift 检测可行；doctor 队列可见；scrumble 状态不被 dia 写 | 删除 project manifest/关闭 verify 命令；项目无侵入回退 |
| **P3（通用资产上收/kit 化）** | 通用 playbooks/principles/evidence 契约/verify 模板从 yan-agent/personal 迁入 dia 内置或 kit（如 `kit/process-eng`、`verify-frontend` 模板）；yan 只留乐言特化；personal 只留个人偏好 overlay（design-principles 指针化）；dabo 通过 kit 复用 | 同一资产只有一份 owner（grep 无副本）；旧路径 stubs 指针；R27/单源检查过；dabo 能取通用 playbook 不复制 | 保留旧路径指针，按 MR revert |

**兼容性**：现有 `dia.json`（schema 1）无需修改即可继续用；新字段 opt-in；`dia kb`/`persona`/`kit` 旧输出字段保持；默认行为不变直到 P1 开关启用（先 dry-run/只读 `policy check`/`resolve`）。
**过渡期临时绕过（留档）**：`MR 模板固定块`：`override: <gate> | reason: … | evidence: ev-… | audit: <line/seq> | post_review_due: …`；同步 `dia audit append --decision waive --risk N --note override:<id>`；24h 内必须有后验记录，逾期列入待办。**禁止**用改 policy/audit/freeze 文件或绕过 wrapper 的方式「临时」。

## 8. 度量、风险与 kill criteria

**度量**：waiver 率（按 repo/gate/actor）、凭据覆盖率（有凭据的合并/总合并）、独立 reviewer 占比、head 变更导致凭据失效次数、verify drift 队列长度/年龄、`doctor` 冲突数、个人改造无凭据拦截次数、MR 周期（按 change_class 分层观察，不以牺牲红线换速度）。
**风险与缓解**

| 风险 | 缓解/探测 |
|---|---|
| 规则散落四处漂移（AGENTS/L2/GitLab/evidence） | 单一 `policy` 源 + 机器计算 + fixtures；改规则带回归；`dia policy explain` 可复算 |
| 同模型自评/自签凭据 | `session_id != author` **且 `model != author_model`** 硬校验；独立 reviewer；diff_hash + head 绑定；禁止自签证据 |
| lease 变成常规快捷通道 | TTL≤60m（上限 2h）；仅声明可豁免 gate；人类交互 TTY 确认（非仅 flag）；waiver 率指标；逾期拒续租；红线不进 lease |
| `--i-am-human` 自报（agent 可传） | 现状弱点：P1 改为交互 TTY 二次确认（非 TTY 拒）+ 确认词 + 审计；残余风险记录；非密码学身份 |
| 角色探测失败/本地身份漂移 | 只信实时只读 API；失败 fail-closed；`undetermined` 不假绿 |
| Approval 规则不可读（CE 404） | 标 `undetermined`；由项目/个人 policy 声明或人工确认；不默认放行 |
| force-push / 数据丢失 | 默认 G.forbid；人类逐次确认；old_sha/备份；共享主干 non_waivable |
| scrumble 状态污染 | DoD 无 override 通道；只接受校验后凭据；不写 data/snapshot |
| 证据过期/rebase 夹带 | 绑定 head_sha+diff_hash+测试命令/日志哈希；head 变化失效；一次性消费；`dia attest verify` 校验凭据链（audit 链只管 audit.jsonl） |
| 复杂度过高 | P0 只做最小：policy-check fixtures + 审计留痕；按阶段验收不达标即停；不做完整引擎前先涨 ROI |

**Kill criteria**：任何红线可被 lease/override 绕过 → 整体停；`session_id == author` 或 `model == author_model` 的凭据被接受 → 停；个人改造无凭据被放行 → 停；waiver 无审计/无后验自动续租 → 停；策略规则变更无回归测试 → 停。

## 9. 参考

- `docs/architecture.md`、`docs/kit-layer.md`、`docs/builtin-kit-design.md`、`docs/guide/persona.md`、`docs/guide/kb.md`
- `fed/yan-agent` `docs/compose/spec/playbook-rules-system-design.md`（规则/过程层）、`docs/compose/spec/pstack-comparison.md`
- 规则来源：yan R39/R42/R54/R67（运行时证据/真实不变量/基线对照）、R35/R27（设计文档/SSOT）、个人层 MR 合并策略（自有 MR：自动化验收 + 子 agent review → owner 自合）
- 实测：`glab api` 只读探测（角色/保护分支/pipeline/discussions/approval_rules 404）；`dia audit append/verify --chain`、`dia freeze`、`dia team gate` 现状（2026-12-23）
