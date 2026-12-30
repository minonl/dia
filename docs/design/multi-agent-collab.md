# 多 agent 协作通用化：dia 默认行为 + persona 特化（设计）

> 日期：2026-12-30 ｜ 状态：**in-progress（2026-12-30 用户已确认；Phase 0 实验完成、Phase 1 实现中）** ｜ 归属：dia core / 内置能力
> 触发：用户 2026-12-30 定调——多 agent 协作（并行切片/集成/验证）**通用化到 dia**；yan 与 dabo 只定义部分阶段的动作规范（消费方）；role-based subagent 效率低开销大，`dabo-planner` 这类注定废弃（dabo 侧等 dia + yan-agent 走通再调）；**dia 不需要 persona，默认行为就能干活，persona 只为长期记忆 + 特化改造**。
> 相关：`docs/clean-slice-kit.md`、`docs/kit-layer.md`、`docs/builtin-kit-design.md`、`docs/research/collaboration-theory.md`；yan-agent `core/knowledge/workflows/agent-team.md`；实验 `experiments/subagent-arch/RESULTS.md`。

## [D0] 结论先行（决策记录，2026-12-30 已确认）

| 编号 | 决策 | 结论 | 备注 |
|---|---|---|---|
| D1 | 协作层归属 | **dia 内置默认能力**（auto-provision，无需 persona 订阅 / 无需装 persona） | 现行 clean-slice 是 persona 订阅的 kit（`kits[]`）→ 升内置 + v0.2 |
| D2 | 分层 | **dia core = 默认行为**（协议/通用 agent/通用命令/内置知识）；**persona = 长期记忆 + 特化**（领域规则 + 阶段动作） | 旧口径「dia 是控制面不是 agent」改为「dia 不是人格，但自带默认行为」 |
| D3 | 并行写 | **允许 per-worktree 并行写**：每片独立 worktree + 分支 + 写域不相交；同一 worktree 内仍单写者 | 替换 v0.1「并行只能发生读；同一时刻只有一个写者」 |
| D4 | 集成 | 单一集成通道（lead 是唯一 lander）+ **组合树统一验收**（合并后跑门禁，不认单片自测） | 失败按片隔离/归因；冲突 fail-closed |
| D5 | 验证 | 通用只读 verifier（`dia-verifier`）为默认可选独立验收；worker 不得自签 | 证据敏感/高风险才挂；复用 yan-verifier 的契约 |
| D6 | 默认行为入口（opencode） | 受管 instructions 块 + 内置 skills + 通用 agents；**安装不自动改 `default_agent`** | 无 persona 时宿主默认 agent 即获得默认行为；详见 §2.4 |
| D7 | 冲突裁决 / 人类门槛 | 需求确认、MR 合并、发布、外发、不可逆写仍由 persona 的阶段规则与人类门禁管 | dia 默认行为不越权 |
| D8 | 角色退役 | role-based 常驻角色（planner/builder/redteam 等）废弃；通用实现一律 fresh `dia-slice-worker`，独立验收用 `dia-verifier` | yan 先行；**dabo 侧暂缓**（等 dia + yan 走通） |
| D9 | 规模边界 | 本轮设计覆盖 1→N 的协议与本地多 worktree；云/沙箱、规则新鲜度分发、merge queue 自动化留后续阶段 | 1 人 100 agent 的瓶颈见 §6 |

## [D1] 背景与问题

1. **role-team 已被验证低效**：subagent-arch 对比实验（4 任务 × 2 臂 × 3 repeats）role-team 与 clean-slice 质量都在天花板（各 12/12），
   但 clean-slice 的 fresh tokens 低 1.8–2.8×、processed 2.8–4.2×、墙钟 2.9–4.4×，role-team 还出现 2 次 35min 超时。
   → 常驻角色 prompt + 预载规则的形态应淘汰；通用实现统一 fresh worker。
2. **clean-slice v0.1 只是「半成品通用层」**：
   - 它是 kit，要 persona 在 `dia.json` 里订阅才装 → **无 persona 就没有默认行为**；
   - 协议写死「并行只能发生读；同一时刻只有一个写者」→ 无法利用多 worktree 并行写；
   - 无集成/合并后验收、无 swarm 聚合、无规则新鲜度、无 persistent 服务约定。
3. **1→N（1 人 100 agent）的参考共识**（摘要见 §7）：写并行可以成立，但必须有「独立 worktree/沙箱 + 单一集成通道 + 合并后统一验收 + 独立验证 + 判定规则可机器检查」，
   否则并行放大的是冲突与浪费（Cognition 2026：写保持单线程；Anthropic：编码并行度低、token 15×）。
4. **opencode 2.7.0 新基线**提供了两个关键原语（§5）：subagent 等非 persistent 后台工作完成再汇报；`persistent: true` 长驻服务存活；Job API 可列/可停。

## [D2] 分层与归属（目标）

```mermaid
flowchart TD
  user["用户 / 任务"] --> host["宿主（opencode / dsh）"]
  host --> dia["dia core（默认行为，无 persona 也可用）"]
  dia --> proto["协作协议 skills：clean-slice · swarm · integration"]
  dia --> agents["通用 agents：dia-slice-worker · dia-verifier"]
  dia --> cmds["通用命令：wt · claim · wb · msg · job"]
  dia --> kbi["内置知识 / instructions 受管块"]
  dia --> boot["bootstrap：随包自举（像 dia-msg）"]
  host --> pers["persona（可选）"]
  pers --> mem["长期记忆：知识 / 经验 / claims / ingest"]
  pers --> spec["特化：领域规则 + 阶段动作规范（yan S1–S10 等）"]
  pers -. 消费 .-> proto
  pers -. 消费 .-> agents
```

| 层 | 放什么 | 不放什么 |
|---|---|---|
| **dia 内置（core）** | 通用协作协议（clean-slice / swarm / integration）、通用 worker/verifier agent、通用命令（`dia wt` / `claim` / `wb` / `msg` / `job`）、内置协议知识、受管 instructions 块、bootstrap 自举 | 人格、公司领域规则、业务知识 |
| **kit**（`git`/`node`/`change-contract`/…） | 跨 persona 复用的工程经验（按需） | 同上 |
| **persona · yan**（公司共享） | 长期记忆（知识/坑/场景）、领域规则（R*）、阶段动作（S1–S10：接需求/改代码/提交/MR/合并/发布/排障/收尾/钉钉）、人类门槛 | 不再复述通用协作协议（只引用 dia） |
| **persona · personal** | 个人信息层 overlay（优先级高于 yan 领域规则） | — |
| **persona · dabo** | 个人大一统（记忆 + 特化一体，纯个人无需分享/分层）；本轮**暂缓调整** | — |

**边界示例**：

- 「默认切小片派 fresh worker / 写域互斥 / 总-分校验 / brief 四件套 / 并行 worktree / 合并后验收」→ **dia**；
- 「什么算高风险要挂独立 verifier / MR 要 h5-bot review 还是 owner 自合 / 发布按钮人工点 / 外发先确认」→ **persona 阶段规则**；
- 「这个仓 e2e 怎么跑 / 接口契约门禁」→ **项目仓 AGENTS/docs 或 persona 知识**（brief 里给路径）。

## [D3] 流程

### 3.1 默认行为（无 persona 也可用）

```mermaid
flowchart TD
  A["任务到达（宿主默认 agent）"] --> B{"命中三例外？E1 只读 / E2 单文件微改 / E3 无子会话或用户要 solo"}
  B -- 是 --> S["solo:<命中例外>（显式）"]
  B -- 否 --> C["lead：切小片 + brief 四件套（目标/源文件路径/验收判据/写域）"]
  C --> D["spawn fresh dia-slice-worker（可并行，按 D3.2 条件）"]
  D --> E["worker 自测：同步或非 persistent 后台（2.7 默认会等完成才汇报）"]
  E --> F["lead 总-分校验：读 diff + 自己复跑判据 + 列未覆盖/风险 → 三态"]
  F --> G{"切片独立可并行写？"}
  G -- 否 --> H["单 worktree 串行写"]
  G -- 是 --> I["每片独立 worktree + 分支 + 写域 claim"]
  I --> J["lead 集成：合入集成分支 + 组合树统一验收"]
  H --> J
  J --> K["可选：dia-verifier 独立复跑（证据敏感/高风险）"]
  K --> L["persona 阶段动作接续（MR/合并/发布/收尾）"]
```

### 3.2 多 worktree 并行写 + 合并后统一验收

```mermaid
sequenceDiagram
  participant L as lead（协调者/唯一 lander）
  participant W1 as dia-slice-worker #1
  participant W2 as dia-slice-worker #2
  participant I as 集成 worktree / 分支
  participant V as dia-verifier（只读）

  L->>L: 切片（写域文件级不相交）+ 端口表 + 各自 worktree 创建（同一 base commit）
  L->>W1: brief（worktree 路径 / 写域 / 判据 / 约定路径 / 技能名）
  L->>W2: brief（同上；共享文件不写入）
  par 并行写（每 worktree 内单写者）
    W1->>W1: 改 + 自测（同步/非 persistent）
    W2->>W2: 改 + 自测
  end
  W1-->>L: 固定四项回报
  W2-->>L: 固定四项回报
  L->>L: 逐片总-分校验（读 diff + 自己复跑判据）
  L->>I: 合入（merge/cherry-pick，固定顺序；冲突 fail-closed）
  L->>I: 组合树统一验收（affected lint/test/build/e2e）
  alt 组合树失败
    L->>L: 按片隔离/归因（bisect/逐个剔除）→ 返工该片（≤2 轮）
  else 通过
    L->>V: 证据敏感/高风险才挂：只读复跑判据 → 三态
    V-->>L: 通过 / 不通过 / 无法判定（附命令+输出）
    L->>L: 清理各片 worktree（dia wt clean）+ 停 persistent 服务
  end
```

### 3.3 并行写的前置条件与写域规则

| 条件 | 规则 |
|---|---|
| 写域 | **文件级不相交**（同文件/同目录不要分给两片）；`dia claim` 声明 |
| 共享文件 | barrel/index、`package.json`、lockfile、`tsconfig*.json`、公共配置 → **lead 所有或串行尾片**；两片都要改同一共享文件 → 串行 |
| worktree | 每片独立 worktree + **独立分支**（git 同分支不能两处 checkout），从同一 base commit 起；`dia wt create <repo> <feature>-sN` |
| 判据 | 每片 acceptance 可执行；worker 自测；**最终判据以合并树为准** |
| 验证资源 | 本地并发的上限按机器（M1 16GiB：大仓会话 ≤2；重活 e2e/build 不并发） |
| 合并 | lead 单一集成通道；顺序固定；语义冲突靠组合树门禁暴露；归因后返工对应片 |
| 清理 | 每片 `dia wt clean`（R25）；对外只集成分支一条 MR |

### 3.4 验证与 persistent 服务（opencode 2.7）

- **判据命令不要 persistent**：测试/构建/typecheck 用同步或非 persistent 后台 → 2.7 起子会话会等后台工作完成才汇报（防「没跑完就报成功」）。
- **验收伺服用 persistent**：dev/preview/mock/storybook 等「之后还有人用」的进程，`persistent: true`（返回立即、忽略 timeout、子会话汇报后仍存活）；
  brief 由 lead 分配端口（按片索引），worker 回报 `{url, port, pid, 停法}`；lead 验收后收尾停掉。
- **Job API**（experimental，Code Mode `fetch("opencode:///api/…")`，受 `opencode_api` 权限）：
  `GET /api/experimental/job?sessionID=…&descendants=true` 列活跃后台 job（含 `persistent: true` 标记）；
  `POST /api/experimental/job/{id}/cancel` 取消。lead 收尾核查 + 清理。
- **compaction**：checkpoint 保留 `<subagents>` 与 `<background-work>`；但**账本仍以 `dia wb track` / `dia msg` 为准**。

## [D4] 边界情况

| # | 情况 | 行为 / 默认值 |
|---|---|---|
| E1 | 纯只读查询/回答 | solo，`solo:E1` |
| E2 | 单文件微小改动 | solo，`solo:E2`（不得把多文件拆成多个 E2 蒙混） |
| E3 | 宿主无 subagent / 用户明确要求 solo | `solo:E3 <原因>`；无子会话仍按总-分校验自证 |
| B1 | 两片写域相交（同文件） | 不允许并行 → 串行或合并成一片 |
| B2 | 两片都要改共享文件 | 共享文件留给 lead/串行尾片；或整片串行 |
| B3 | 某片 worker 没有产出 / 越界 | lead 收片：返工 ≤2 轮；仍不行 → 收缩切片或回退问用户 |
| B4 | 集成时冲突 / 组合树失败 | fail-closed：按片隔离归因（bisect / 逐片剔除）；返工对应片；不做「猜着合」 |
| B5 | 某片自测绿、合并后红 | 以合并树判据为准；归因到引入片；修后再验收 |
| B6 | worker 取消/中断 | 它拥有的 persistent shell 随 subagent 一起停（Job API 可核对）；其 worktree 保留供 lead 检查 |
| B7 | 端口冲突 | 端口由 lead 在 brief 指定（按片索引），worker 不得自行换端口不报告 |
| B8 | 规则/约定过期 | 审查前检查 worktree 的规则文档是否落后 main（后续阶段；本轮先按 brief 路径为准） |
| B9 | 长会话 compaction | 2.7 checkpoint 保留活跃 subagent/job；账本仍走 `dia wb track` |
| B10 | 无 persona（纯 dia） | 默认行为可用（内置协议 + skills + agents）；没有记忆/领域规则，靠 brief 项目路径与常识 |
| B11 | 自定义 agent deny 了 shell/edit | 2.7 起需显式考虑 `opencode_api`（Code Mode fetch 可绕过 shell 限制）；适配层加 deny 指引 |
| B12 | 大仓库/资源紧张 | 本地并行 worktree 数受磁盘/内存限制（参考 pstack：本地约 10 上限；本机 M1 ≤2 重会话）；超限排队串行 |

## [D5] 异常处理

| 异常 | 判定 | 处置 |
|---|---|---|
| 切片越界写 | diff 超出 brief 写域 | lead 回滚越界改动 / 记旁支；重写 brief 返工（≤2 轮） |
| 假成功（worker 说通过但判据未跑完） | 2.7 已默认等非 persistent 后台；仍可能伪造 | lead 自己复跑判据；验不了 → 三态标「无法判定」 |
| 集成失败（语义冲突） | 单测组合树红 | 隔离：逐片剔除/bisect 定位；对冲突片返工；确属不可调和 → 拆分重切 |
| 冲突（文本） | git merge/cherry-pick 冲突 | fail-closed：不把冲突丢给 worker 猜；lead 决定重排/串行/重切 |
| verifier 无法判定 | 缺环境/样本/证据 | 记录缺什么；不得写成通过；进入下一轮或上报 |
| persistent 进程残留 | Job API 仍 running / 端口占用 | cancel/kill；写进收尾自查 |
| compaction 后语境丢失 | checkpoint 有但细节丢 | 依 `dia wb track` + `dia msg` 账本恢复；不得凭记忆推进 |
| worker 误改既有测试/配置刷绿 | diff 命中 | 视为违规：回滚 + 重派；纳入验收判据（R78/门禁旁路审计） |

## [D6] 1→N（1 人 100 agent）的缺口与本轮边界

- 本轮做：本地多 worktree 并行写 + 集成/合并后验收 + 独立 verifier + persistent 服务 + 默认行为内置。
- 后续阶段（不在本轮实现）：
  1. **云/沙箱 worker**（本地 worktree 上限约 10；100 agent 靠独立机器/沙箱）；
  2. **merge queue / merge train 自动化**（批量 + 组合树门禁 + 失败隔离；可脚本化 `integrate`）；
  3. **规则新鲜度分发**（main 的规则/脚本单向传到各 worktree，review 前检查陈旧）；
  4. **调度/看板 UX**（任务队列、并发预算、人工注意力上限）；
  5. **角色模型映射**（role→model@effort）与预算。

## [D7] 参考与依据（摘要）

- **pstack（poteto）**：`/swarm` 四阶段（Frame → Fan out → Aggregate → Report）；每 writer 独立 worktree；isolation「separate before serializing shared state」；autopilot-full：one owner per PR、parallel off trunk never stacked、code-ready 上独立 swarm 验证、owner 只合已验证者；本地 worktree ~10 上限 → 云 agent。`poteto.fyi` / `cursor/plugins/pstack`。
- **Cognition（2025 → 2026）**：parallel writers 碎片化 implicit decisions；2026「What's Actually Working」：writes stay single-threaded，额外 agent 贡献智力（reviewer / manager）；unstructured swarm 不看好。
- **Anthropic multi-agent research**：orchestrator-worker、并行适合广度探索；编码并行度低；token 15×。
- **mergetrain / agent-collab / gate**：单一集成队列；**组合树门禁**；失败隔离/bisect/语义冲突；scope claim + revert-guard；串行 land。
- **x100 / control-room / Kurokawa 44h/day / Superset / 101 PRs in 22 days**：1 人 N agent 的组织形态（owner → coordinator → workers；coordinator 唯一写账本/唯一 lander；machine-checkable stop conditions；规则新鲜度分发；spec/brief 生产力是瓶颈）。
- **本仓实验**：`experiments/subagent-arch/RESULTS.md`（role-team vs clean-slice，见 [D1]）。

## [D8] 关键设计点（实现前需拍板/对比）

| # | 问题 | 推荐 | 备选 | 状态 |
|---|---|---|---|---|
| Q1 | 无 persona 时默认行为怎么进宿主 | **受管 instructions 块**（`~/.config/opencode/AGENTS.md` 加 marker 块，dia 自举写入/刷新）+ 全局 skills + 通用 agents；**不改 `default_agent`** | 单独 `dia` 通用 agent 文件 + 用户显式设默认 | **已确认（按推荐）**（2026-12-30） |
| Q2 | clean-slice 升内置的形态 | 保留 kit id `clean-slice` **v0.2.0**（加 swarm/integration 技能 + verifier agent）→ 由 bootstrap **默认自动装配**（无需 persona 订阅） | 新建内置 `collab` kit，旧 kit 迁移 | **已确认（按推荐）**（2026-12-30） |
| Q3 | `dia-verifier` | 先做通用只读 verifier agent（复用 yan-verifier 契约）；yan 的 `yan-verifier` 保留为 persona 阶段规则引用，Phase 2 迁到通用 | 直接复用 worker 的只读模式 | **已确认（按推荐）**（2026-12-30） |
| Q4 | 默认行为的指令强度 | 只写「通用协作硬规则」（默认切小片/三例外/brief 四件套/并行写条件/总-分校验/persistent 约定）；不写领域流程 | 写得更全但容易被当 persona | **已确认（按推荐）**（2026-12-30） |

## [D9] 迁移 / 发布顺序

```mermaid
flowchart LR
  P0["Phase 0 设计确认（本文）+ 实验 E1"] --> P1["Phase 1 dia：clean-slice v0.2（内置+自举）/ verifier / instructions 块 / docs"]
  P1 --> P2["Phase 2 yan-agent：AGENTS & agent-team 瘦身→引用 dia；阶段动作保留；personal 层不回归"]
  P2 --> P3["Phase 3（暂缓）dabo：role agents 退役 / 统一消费 dia"]
```

1. **Phase 0（先做）**：用户确认本文 + 跑 **实验 E1**（见 §10）；必要时调整协议。
2. **Phase 1（dia）**：clean-slice kit v0.2.0；内置自举（`default-msg` 模式扩成 builtin kits 注册表）；`dia-verifier`；受管 instructions 块；
   doctor 增 `collab`/bootstrap 检查；docs（`clean-slice-kit.md`、`kit-layer.md`、`overview.md`、`entrypoints.md` 旧口径）；发 dia 新版本。
3. **Phase 2（yan-agent + personal）**：`core/AGENTS.md` / `agent-team.md` 去掉通用协议复述，改为引用 dia 默认行为；
   保留阶段动作 + 领域规则 + 知识；`yan-verifier` 引用改到通用 verifier；验证 yan persona 渲染与既有流程不回归。
4. **Phase 3（dabo，暂缓）**：等 dia + yan 走通后再退役 `dabo-planner/builder/redteam/verifier`；其 opencode 2.7 `opencode_api` deny 洞记为已知暂缓项。
5. **兼容 / 回滚**：kit 0.1.0 保留可 pin；受管 instructions 块可一键移除（marker 删除 + 重新 bootstrap）；`default_agent` 从不由 dia 自动改；
   旧 persona 订阅 `clean-slice@>=0.1.0` 仍可解析到 0.2.0。

## [D10] 实验方案（先验证再全面实现）

> **执行状态（2026-12-30）**：E1 协议机制通过、性能无法判定（n=1 合成任务，墙钟含跨轮等待）；E3 persistent 伺服全链路通过；**E2 无 persona 默认行为通过**（dia 0.11.0 隔离环境冒烟）。结果与数据：`experiments/multi-agent-collab/RESULTS.md`（任务 `experiments/multi-agent-collab/task/`）。

### E1：多 worktree 并行写 + 合并后验收（主实验，需要）

- **目的**：验证 D3/D4 协议可行、集成门禁能抓到跨片问题、并行带来的成本/时间收益与冲突代价。
- **任务**：hummus 1–2 个真实小需求（切成 2–3 个可独立验收的切片；写域文件级不相交）。
- **臂**：`A` 现行单 worktree 串行 clean-slice；`B` 多 worktree 并行写 + 集成合并 + 组合树验收。
- **指标**：判据通过率（隐藏/合并树验收）、墙钟、fresh tokens、冲突数/返工次数、清理是否干净。
- **通过线（预注册）**：B 合并树验收 ≥ A；无越界写/测试篡改；B 总墙钟更低；失败场景能定位到片。
- **产物**：`experiments/multi-agent-collab/RESULTS.md` + spec 记录（含 brief 全文与命令）。

### E2：无 persona 默认行为冒烟（轻量，必做）

- 隔离 HOME / 无 persona：只装 dia（bootstrap）→ 宿主默认 agent 收到 instructions 块 + 能 `spawn dia-slice-worker`；
  一个小任务能按默认协议完成（含总-分校验）；`opencode debug agents` 有 worker/verifier；不改 `default_agent`。
- 判据：脚本化 + 一条真实小任务记录。

### E3：persistent 验收伺服（轻量 smoke）

- 子会话起 `persistent: true` 的本地服务 → 子会话结束后仍 alive → 父会话访问成功 → Job API 列出 → cancel 清理（本机已手工验证过 2.7 行为，实验补一条全链路脚本）。

## [D11] 任务清单（待确认后按序）

- [ ] T1: 设计文档评审 + 用户确认（本文）— acceptance: 决策 D1–D9 / Q1–Q4 拍板
- [ ] T2: 实验 E1（多 worktree 并行写 vs 串行）— acceptance: 通过线满足；报告入库
- [ ] T3: dia clean-slice v0.2（协议并行写/集成/verifier/persistent 约定）— acceptance: 单测 + 冒烟
- [ ] T4: dia 内置自举 + 受管 instructions 块（无 persona 默认行为）— acceptance: E2 通过
- [ ] T5: yan-agent 瘦身（阶段动作保留；通用协议改引用）— acceptance: render/doctor + 回归
- [ ] T6: personal/dabo 后续（暂缓，另开）

## [D12] 观测与验证入口

- `dia doctor --persona yan` / `dia persona render --check`
- `opencode debug agents`（dia-slice-worker / dia-verifier 可见、权限正确）
- `opencode debug config`（default_agent 不被自动改）
- Job API：`GET /api/experimental/job?sessionID=…&descendants=true`
- `bun test tests`（dia）
- 实验产物：`experiments/multi-agent-collab/results` + `RESULTS.md`
