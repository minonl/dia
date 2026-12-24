# 用户路径（SSOT）

> **状态**：用户路径 SSOT（2026-12-24；**目标形态 + 当前落地双轨**，逐项标状态）。
> **定位**：回答「一个人或一个 agent 从零到交付一次改动，按什么顺序、在什么环境、用哪套通用流程推进」。
> **不是**：命令清单（`docs/guide/*` 是参考、`dia capabilities --json` 是机器全表）、不是框架内部设计（`docs/design/*`）、不是外部技能包的功能对齐表。
>
> **抽象层级（重要）**
> - 路径按 **活动 / 通用流程（playbook）** 描述，**不按 dia 命令描述**；dia 命令只列在「实现支撑」列并标 `已实现 / 仅设计`。
> - **目标形态**：每个任务动作都在一个通用流程（playbook）下推进：**判断任务场景（scene）→ 执行时拆分任务 → 选用匹配的通用流程（playbook）→ 按步骤 outcome / 证据 / 停止点推进**。
>   - `scene` = 对任务场景的判断（目标、约束、风险、规则域、所在环境），**不是**匹配算法/关键词；
>   - `playbook` = 可复用的通用流程（如排障 / 缺陷修复 / 特性 / 重构 / 代码评审 / 恢复）；**playbook 资产化目前只到设计（P0 起）**，当前由各 persona 既有规则/场景/工作流代偿（见「当前落地」列）；
>   - 未定名的辅助动作（装配、维护、收束）称「活动/元流程」，不冒充任务 playbook。
> - **当前落地（现状）**：今天能跑的是 dia 已实现命令 + persona 规则/场景/工作流；表中「仅设计」项**不得**当成现状或写进 README 主路径。
> - **环境（在哪做）** 每步必写：`终端 shell` / `宿主会话中的 persona`（opencode / dsh）/ `人` / `项目 worktree` / `GitLab·CI` / `发布·验收环境` / `项目验证` / `任务记录·数据根` / `设计管理仓（如有）` / `源仓`。

## 0. 角色与环境

| 角色 | 说明 | 环境 |
|---|---|---|
| **人（需求方/评审人/授权人）** | 提需求、确认设计、批准外发/发布/合并、验收 | 对话窗口 / 钉钉 / GitLab / 发布平台 |
| **Agent（persona）** | 工作域 `yan` 或个人域 `dabo`；承载身份、规则、流程编排、域知识 | **宿主会话**（opencode：有子 agent/斜杠命令；dsh：无子 agent，降级显式标注） |
| **dia 控制面** | 确定性 CLI：装/渲染、知识索引、worktree、审计、消息、调度；**不是 agent、不存业务数据** | **终端 shell**（人或 agent 调用） |
| **项目 / 外部系统** | 项目仓（项目规则/验证）、GitLab+CI、发布环境、设计管理仓（如有） | 项目 worktree / GitLab / 线上 |

## 1. Golden Path：从一句话需求到可验收交付（+ 维护）

> 每一行：**活动（设计层）→ 谁·环境 → 目标通用流程（playbook，设计）→ 当前落地（现状）→ 产出/判据 → 实现支撑（状态）→ 失败/回退**。
> 状态：`已实现` = dia 0.9.0 实测可用；`部分` = 仅部分仓库/场景；`仅设计` = 设计已写未实现。

| # | 活动（设计层） | 谁 · 环境 | 目标通用流程（设计） | 当前落地（现状） | 产出 / 判据 | 实现支撑（状态） | 失败 / 回退 |
|---|---|---|---|---|---|---|---|
| 0 | **装配**：装 dia、装 persona/kit、自检 | 人（agent 也可代跑） · **终端 shell** | 元流程：环境装配（非任务 playbook） | 终端命令 + persona 安装 | 安装成功；`doctor` 无 fail（warn 可接受） | `npm i -g @minonl/dia --allow-scripts=@minonl/dia` → `dia postinstall` → `dia doctor`；`dia persona add <id> --from …` → `dia persona default <id>`（**已实现**） | 看 `doctor` 建议；失败按提示重装/回滚版本（`dia persona use <id>@<旧版本>` 已实现） |
| 1 | **进入工作环境**：打开目标项目宿主会话，确认身份/规则就绪 | Agent · **宿主会话**（opencode/dsh） | 会话接入（非任务 playbook） | persona 自动加载 + 项目规则 | 身份已知；persona/项目规则已加载；未读已看 | persona 渲染（**已实现**）；`dia whoami`、`dia in`、`dia guide`（**已实现**） | 规则/persona 未加载 → 重渲染 `dia persona render --check`（已实现）或问用户；切 persona 重开会话 |
| 2 | **判断任务场景（scene）**：读需求全文/截图/链接，判断目标、约束、风险、归属、是否改代码/只读/跨仓 | Agent · **宿主会话** | 接单与场景判断（路由活动） | persona 规则 + 场景契约/知识检索 | 一句话复述目标 + 场景结论（类型/风险/约束/归属）+ 是否缺信息需问人 | yan：`dia --persona yan kb scene <ID>` / `dia --persona yan scene <ID>`（**已实现**，yan 域命令；dabo 无 scene）；通用检索 `dia kb query/search`（**已实现**）；提问工具/对话（**已实现**） | 信息不足 → 问用户（一次一个决策轴）；无匹配场景 → 按 persona 规则只读/停下问人 |
| 3 | **拆分任务 + 选通用流程（playbook）**：拆成可验证小单元；选匹配流程；写停止点与门禁 | Agent · **宿主会话** | **选定 playbook 并按步骤推进**（设计清单：investigation / bug-fix / feature / refactor / code-review / eval / recovery 等；当前 P0 仅 recovery 有设计、其余未资产化） | persona AGENTS/scenes/workflows 路由 + 宿主 todo/任务记录 | 任务拆解清单（todo）；选定流程/停止点；长任务登记工作线；不可逆门禁明确 | 通用 playbook 资产/路由（**仅设计**）；宿主 todo/编号列表（**已实现**，dsh 有 dsh-tool-todo；无 todo 工具用编号列表）；长任务 `dia wb track open/stage/next`（**已实现**） | 无匹配 playbook → 按当前规则轻量执行（单步/单文件/无外溢），或停下问用户；不硬套重流程 |
| 4 | **设计对齐（如需）**：改行为/接口/流程/UI 前出设计/方案，请人确认 | Agent 起草 → 人确认 · **宿主会话 + 人**（设计文档在工作区） | 设计门禁（feature/refactor 等 playbook 的靠前步骤；资产化仅设计） | 现有交付流程：设计文档/方案 + 人确认 | 设计文档/spec（含流程/边界/异常/迁移，UI 对 mockup/PD）；**设计确认门（人）**：人确认后才进实现 | 设计文档规则/模板（**已实现**，按域规则）；文档打开供评审（平台默认方式）；确认记录（对话/工作单，**已实现**） | 人未确认 → 停在设计，不进入实现；需求变更 → 回步骤 2 重判场景 |
| 5 | **开工隔离**：建 worktree（基于最新主分支）；并行时认领写域；确认合并通道 | Agent 调终端 · **项目 worktree** | 隔离步骤（变更交付类 playbook；资产化仅设计） | 现有规则：worktree 隔离 + claim + 合并通道路由 | worktree 就绪、依赖真装、作用域/认领声明；合并通道已知 | `dia wt create <repo> <feature> --install`、`dia wt route/check/status`（**已实现**）；`dia claim <path> --lease exclusive|shared --reason`（**已实现**；shared 需 reason，exclusive 冲突拒） | 创建失败/冲突 → 报告/等待；**不要**在主工作区直接改；不绕过 claim/合并门禁 |
| 6 | **执行小单元**：实现/修改 + 单元自测；必要时委托独立子 agent | Agent（含 opencode 子 agent） · **项目 worktree** | 对应任务 playbook 的执行步骤（bug-fix/feature/refactor/…；资产化仅设计） | persona 交付流程 + git + 项目构建/测试；宿主 subagent（opencode） | 每单元小步提交；改动范围与设计一致；单元测试/编译结果 | git/构建/测试（**已实现**，项目自带）；opencode 子 agent（**已实现**，dabo/宿主支持）；委托协议/独立 reviewer 规范（**仅设计**）；dsh 无子 agent → 主 agent 自做并标降级 | 单元失败 → 修复或回滚；范围超出设计 → 停下回步骤 4；dsh 不假装已委托 |
| 7 | **验证与独立验收**：自动化检查 + 失败基线对照 + 独立 reviewer/verifier 复跑（三态）+ 证据落档 | Agent/独立 verifier · **项目 worktree**（跑验证）· **任务记录·数据根**（落证据）；项目验证环境（若配 verify） | 验证/验收流程（verify/acceptance；资产化仅设计） | 项目测试/CI 门禁 + 独立验收（现有 team/verifier 做法） | 命令+输出+退出码+基线对照；三态（通过/不通过/无法判定）；证据记录 | lint/typecheck/test/e2e（**已实现**，项目自带）；`dia team run/gate/accept`（**部分已实现**，见 `team-automation.md`）；独立 reviewer/verifier 规范（**仅设计**）；`verify-<app>` 项目验证、evidence/attestation（**仅设计**） | 失败 → 回步骤 6 修；基线红 → 标 pre-existing；判不了 → 「无法判定」不当通过；无标准 verify → 用现有测试+人工判据并明示缺口 |
| 8 | **交付 MR + 评审 + 合并**：推送分支、开 MR、自审、请评审、按仓库通道合并 | Agent · **GitLab + CI**；人 · **MR 评审/合并授权** | 交付/评审/合并流程（open-pr / code-review / merge；资产化仅设计） | 现有规则：MR 流程 + 评审 + 合并通道（个人层/组织仓） | MR 描述含验证证据；CI 绿；评审结论；合并记录（reviewed sha） | `glab`/CI（**已实现**）；`yan-mr`（**部分/域实现**）；独立评审（**部分已实现/仅设计**）；合并按仓库策略：自有 MR 个人层自动验收+独立 review 后可自合（**已定规则**）；组织/他人 MR 按仓规则（如 LGTM/通道）；**仓库硬门禁/安全 > personal > domain** | CI 红 → 修/基线对照；需 rebase → 更新；门禁未满足 → 停，不绕过；他人 MR 不代为合并 |
| 9 | **发布与线上验收** | 人 + Agent · **发布平台/发布·验收环境** | 发布验证流程（release-verify；资产化仅设计） | 仓库发布流程（工单/人工点/发布后核验） | 发布记录/工单；线上产物与预期一致；功能验收证据；回滚方案 | 发布脚本/CI job（**已实现**，按仓库）；`create.infra` 等**发布按钮必须人点**；发布后核验脚本（**部分实现**）；项目 verify（**仅设计**） | 线上异常 → 止血/回滚；发布未生效 → 查 CDN/构建；不可逆发布必须人确认 |
| 10 | **收束与沉淀**：清理现场、项目知识/文档更新、移走一次性原件、证据上报 | Agent · **项目 worktree / 项目知识 / 任务记录 / 设计管理仓（如有）** | 收束流程（closure；资产化仅设计，当前为规则化活动） | 现有规则：清理 + 沉淀 + 无原始过程文档 | worktree/分支清理；项目知识提交；一次性原件移除；状态由证据派生（不手写） | `dia wt clean`（**已实现**）；项目知识/设计文档（**已实现**流程）；`dia wb track close`（**已实现**）；设计管理仓证据上报（按仓，**仅设计/人工**） | 清理失败（未合并/有改动）→ 保留并报告；不私自 `force` 删除 |
| 11 | **维护与进化**：升级、知识复审、验证漂移、规则修订、本地开发 | 人/Agent · **终端 shell / 宿主会话 / 源仓** | 维护活动（非任务 playbook） | 现有命令 + 规则/知识维护流程 | doctor/persona 校验通过；知识复审；版本可回滚 | `dia doctor`、`dia persona check/update/render --check`、`dia kb review`、`dia update`（**已实现**）；`verify drift`、evidence/lease（**仅设计**）；本地 Verdaccio dev 流程（**维护者实践**，设计稿见 `design/local-dev-verdaccio.md`，不进用户主路径） | doctor fail → 按建议修；升级异常 → `dia persona use <旧版本>` 回滚 |

### 1.1 Agent 最短路径（按设计层活动/playbook 描述）

```
(宿主会话) 读未读 / 读 persona + 项目规则
  → 判断任务场景（scene：目标/约束/风险/归属/环境）
  → 拆分任务 + 选用匹配的通用流程（playbook：如排障/缺陷修复/特性/评审/恢复）+ 定停止点
  → [需确认] 设计对齐 → 人确认（设计确认门）
  → worktree 隔离 → 按 playbook 步骤执行小单元（可委托子 agent）
  → 自动化验证 + 独立 verifier 三态 + 证据
  → MR/评审/合并（按仓库策略）→ 发布验收（人点）→ 收束/沉淀
  → 维护：doctor / persona check / kb review
```
- **每个任务动作都有流程**：单步小改也按活动顺序走（判场景 → 小单元 → 验证 → 交付/回退），不等于无流程。
- **人只在不/可逆门禁介入**：设计确认（人，设计阶段）、外发确认、发布点击、合并授权（按仓库策略）；不替人做决定，不自动执行不可逆动作。
- 子 agent / 并行不是路径前置条件：只作为某一步的可选执行手段（`swarm/arena/interrogate` 等**不进主路径**，延后见 §5）。

### 1.2 分支与降级（边界）

| 情况 | 行为 |
|---|---|
| **dsh 宿主**（无子 agent/斜杠命令） | 由主 agent 自做；自动化可走 `dia team --dsh`（部分实现）；回复显式标降级（不假装委托）；无 todo 工具时用编号列表/任务记录 |
| **dabo 个人域** | 同一通用路径**裁剪**：通常无 GitLab MR/CI/正式发布/设计管理仓；以本地实现/验证/本地提交/收束为主；不套组织流程；域规则见 dabo AGENTS |
| **merge/直推授权** | 按仓库策略：自有 MR 走个人层（自动验收 + 独立 review 后 owner 自合，不要求人工 LGTM）；组织仓/他人 MR 按仓规则（如 LGTM/通道）；**仓库硬门禁/安全红线优先**；不可自动越权 |
| **无项目 verify/标准判据** | 用项目现有测试 + 明确的人工判据；三态允许「无法判定」，**不得当通过**；补判据属任务一部分 |
| **人不在场 / 门禁未满足** | 停下排队并留状态（任务记录/工作线）；不绕过门禁；不可逆动作不做 |
| **失败/回滚** | 每步见上表「失败/回退」；修复或回滚到上一个可验证状态；无法判定如实报告 |

## 2. README 层 SSOT 分工（写什么 / 不写什么）

| 文件 | 角色 | 内容（写） | 不写（避免重复/漂移） |
|---|---|---|---|
| **`README.md`（本仓）** | 第一入口（首屏可读完） | 定位一句；**最快 3 条命令**；最短 golden path 摘要（指向本文）；`docs/guide` / `capabilities` 查询方式；卸载/更新放折叠区 | 设计细节（`lease`/`attestation`/层级模型）、外部技能包功能清单、全量命令表直接铺首屏（生成命令表折叠） |
| **`docs/user-path.md`（本文）** | **用户路径 SSOT** | 角色/环境、目标形态 vs 当前落地双轨、每步判据/状态/失败回退、分支降级、README 分工、验收 | 具体 flags（去 guide）、未实现实现细节（标仅设计即可） |
| **`docs/guide/*` / `capabilities --json`** | 命令参考 / 机器全表 | 用法、何时用、副作用（read/write/external） | 用户路径/产品定位 |
| **域 README（工作域/个人域 persona 仓）** | 域入口 | 身份；如何用 dia 装；域命令/域知识入口；本域路径差异；指出通用路径 SSOT（合入后链接） | 重复 dia 安装原理/框架设计；把仅设计写成现状 |
| **项目 `AGENTS.md`** | 项目规则 | 本仓事实/命令/验证/边界；指向 `dia guide` | 框架安装、产品用户路径 |
| **`docs/design/*`** | 内部设计 | 设计/取舍/阶段/验收；状态明确 `designed/implemented` | 进入第一屏 README；未实现项当现状 |
| **`docs/overview.md` / `vision.md`** | 历史快照 / 方向 | 明确日期与「是否为现状」；过时加横幅 | 与 user-path 冲突不修正也不标记 |
| **persona `AGENTS.md`** | 运行期行为 | 身份、规则、工作方式（给 agent 读） | 作为人类入门教程 |

**README 第一屏目标**：定位一句 → **最快 3 条命令（安装 → `dia postinstall` → `dia doctor`）** → 「第一次交付：看 `docs/user-path.md` →」→ 查命令 `dia guide` / `dia capabilities --json` → 更新/卸载折叠。禁止机制术语作为卖点。

## 3. 实现 vs 设计（避免 README 写错现状）

**已实现 / 当前可用**：dia 安装/`postinstall`/`doctor`、`persona` 安装/渲染/校验/切换/`check`/`update`、`kb` 索引/查询/场景（场景为域命令，yan）/`lint`/`get`/`path`、`wt` create/check/status/route/clean/scope、`claim`（含 `--lease exclusive|shared`）、`wb track`、`msg`/`in`/`out`/`collab`、`audit`/`freeze`/`guard`/`run`、`task`、`team`（部分）、`job`、`guide`/`capabilities`。
**仅设计（不得写进 README 主路径）**：通用 playbook 资产/路由/执行、`resolve/policy/attest/lease`、`.dia/project.json` + 项目 `verify-<app>`、模型角色 overlay、委托/`swarm/arena/interrogate`、自主循环/评估、`verify drift`。
**维护者实践（非用户主路径）**：本地 Verdaccio 开发流程见 `design/local-dev-verdaccio.md`（设计稿状态；本机已实测 dev-publish）。

## 4. 验收判据（防止偏离目标）

1. 新人/新 agent 只读 `README.md` + 宿主/项目 `AGENTS.md`，能完成 1 个真实小任务（改动+验证+交付），不需要先读 `docs/design/*`；
2. README 首屏最快可跑路径 **≤3 条命令**；生成命令表折叠；`dia --help` ≤1 屏（或明确 `dia guide` 为第一入口）；
3. 首次任务因「不知道下一步」的人工干预 **≤1**（门禁性确认不算）；
4. README 中机制术语（`lease` / `attestation` / `R-G-P` / 四层 / 外部技能包名）出现次数 = **0**；
5. 主路径不出现「仅设计」命令；每个路径步骤都写明 **环境 / 所属流程（目标） / 当前落地 / 产出判据 / 失败回退**；
6. 每个路径步骤都能回答「在哪个环境、属于哪个流程、失败怎么办」。

## 5. 不做 / 延后（防功能拉平）

- **不按外部技能包的功能清单拉平**：25 个 playbook 全量、principles 全量、`swarm/arena/interrogate/role-model/autonomy/eval/workshop` 等不进用户路径；
- 仅当单线路径跑通 ≥20 个真实任务且某一步被阻断时，才按「该步缺什么」评估引入（缺口 → 小设计 → 验证）；
- 内部设计（`docs/design/*`）作为参考保留，但**不先扩写编排大全**；先 `user-path.md` → README quickstart → 缺口表 → 3 个改动。

## 6. 参考

- 内部设计与现状：`docs/design/layer-policy.md`、`docs/design/command-ia.md`、`docs/design/local-dev-verdaccio.md`、`docs/team-automation.md`、`docs/status.md`
- 命令与机器能力：`docs/guide/*`、`dia capabilities --json`
- 域入口：工作域 `yan-agent` README / 个人域 `dabo-agent` README（非本公开仓）
