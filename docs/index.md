# dia（嗲）

> 轻量 agent 框架：预设注入 + 知识索引 + 审计/止血 + 会话采集。
> 控制面是确定性 CLI，agent 面在独立 persona。

> 本页由 `scripts/docs-index.mjs` 生成（`bun run docs:gen`），**不要手改**。

### 安装

```bash
# npm（推荐）。npm 12 起默认拦截全局包的安装脚本，需显式放行一次
npm i -g @minonl/dia --allow-scripts=@minonl/dia

# bun / pnpm 全局装不会自动跑 postinstall —— 装完补一条
bun add -g @minonl/dia && dia postinstall
pnpm add -g @minonl/dia && dia postinstall

# 无论哪种方式，这一步都能让「内置能力」就位（幂等，可重复跑）
dia postinstall
dia version && dia doctor
```

- 要求 Node ≥ 24（kb/ingest 用 `node:sqlite`），或 Bun ≥ 1.2。
- 安装只写磁盘：数据根 `~/.dia` + 3 个宿主 skill 软链（`~/.config/opencode/skill/dia-msg`、`~/.agents/skills/dia-msg`、`~/.dsh/skills/dia-msg`）；**不动** `default_agent`、不启停服务。
- 用了 `--ignore-scripts` 或 npm 拦截了脚本 → 上面那条 `dia postinstall` 就是补初始化。
- `dia doctor` 退出码：`0` 全绿｜`1` 有 warn（干净机器上 persona/job 未装属正常）｜`2` 有 fail。确认内置能力就看 `bootstrap` 项。

#### 首次使用（最小可用）

```bash
dia postinstall                    # 内置能力就位（幂等；安装时放行了脚本可跳过）
dia doctor                         # 看 bootstrap 是否为 ✓（有 warn 是正常的）
dia persona add <id> --from <git URL|本地目录> --dry-run   # 先看会写哪些文件
dia persona add <id> --from <git URL|本地目录>             # persona 是外部资产，必须显式装
dia persona default <id>           # 可选：设成宿主默认 agent
```

- **persona 必须显式安装**（包里不带 persona）；内置能力不需要手动装。
- 没有 persona 时 `dia kb` 以当前目录为知识根 —— 指定 `--root DIR` 或先装 persona。



### 更新

```bash
dia update --check     # 有新版 → exit 1
dia update             # npm 安装：自动 npm i -g，并在进程内补齐内置能力
```

- 其它包管理器：`bun add -g @minonl/dia@latest` / `pnpm add -g @minonl/dia@latest`，然后 `dia postinstall`。
- `dia update` 只自动补内置 `dia-msg`；有新的内置能力时以 `dia postinstall` 收口（`dia doctor` 的 `bootstrap` 会提示）。

### 卸载

按顺序：**先让 dia 把自己的产物摘干净，再删 CLI 和数据**。

```bash
# 1) persona 与默认 agent
dia persona default --show          # 若默认 agent 是 dia 装的 persona，先复位
dia persona default --unset
dia persona list                    # 逐个移除；手改过的产物会 skip，按提示手删
dia persona remove <id>

# 2) 内置能力（删 3 个 skill 软链 + ~/.dia/kits/dia-msg）
dia collab disable

# 3) CLI 本体（用当初安装它的那个包管理器）
npm uninstall -g @minonl/dia        # bun remove -g / pnpm remove -g

# 4) 数据根（不可逆；先看一眼里面有什么）
ls ~/.dia && cp -a ~/.dia ~/dia-backup-$(date +%Y%m%d)
rm -rf ~/.dia
```

- 数据根 `~/.dia` 里有 persona、kit、消息、审计、任务与索引；**删之前先备份**。
- 宿主渲染产物（不随上一步删除）：`~/.config/opencode/agents/<id>.md`、`~/.dsh/profiles/<id>/`、persona 声明的 `~/.agents/skills/<name>`。
- 旧机器残留可一并清理：`~/.local/share/dia`（已退役的脚本安装）、`~/.local/state/dia`、`~/.cache/dia`。

### 命令

`dia --help` 是完整清单（本节由它生成）。

| 命令 | 用法 | 说明 |
|---|---|---|
| `guide` | `dia guide [<topic>] [--json]` | 装完先跑这个：场景 → 命令 → 何时用；--json 机器可读 |
| `capabilities` | `dia capabilities [--json]` | 全量能力表（command/usage/when/effect/docs），一次 dump 够规划 |
| `kb` | `dia kb index [--root DIR] [--db PATH] [--json]` |  |
| `kb` | `dia kb search <query> [--root DIR] [--db PATH] [--limit N] [--json]` |  |
| `kb` | `dia kb query <query> [--root DIR] [--db PATH] [--limit N] [--json] [--full] [--bytes] [--auto-index]` |  |
| `kb` | `dia kb review [--root DIR] [--db PATH] [--json]` |  |
| `kb` | `dia kb path <doc:...|workflow:...|skill:...|tool:...` | mode> [--root DIR] [--repo DIR] [--json] |
| `kb` | `dia kb lint [--root DIR] [--db PATH] [--stale-days N] [--json] [--strict]` |  |
| `kb` | `dia kb get <path> [--root DIR] [--section HEADING]` |  |
| `--persona` | `dia --persona ID kb <cmd>` | persona 作用域：知识根/数据根/域命令委派 |
| `ingest` | `dia ingest sessions [--source dsh|opencode|all] [--domain dabo|yan] [--since ISO] [--full] [--limit N] [--dry-run] [--out DIR] [--project ID] [--json]` |  |
| `ingest` | `dia ingest git --repo DIR [--since DATE] [--limit N] [--json]` |  |
| `audit` | `dia audit append --session S --tool T [--decision allow|deny|waive] [--params JSON] [--risk N] [--redline] [--note ...] [--json]` |  |
| `audit` | `dia audit verify --session S --calls N [--chain] [--json]` |  |
| `audit` | `dia audit score --session S [--json]` |  |
| `audit` | `dia audit tail [--n 20] [--json]` |  |
| `freeze` | `dia freeze --reason R [--auto] [--last-episode ID] [--json]` |  |
| `freeze` | `dia freeze status` |  |
| `freeze` | `dia freeze thaw --reason R --i-am-human` |  |
| `guard` | `dia guard [--once] [--json]` |  |
| `run` | `dia run --session S [--tool T] [--agent A] [--waive --risk N] [--redline] -- <cmd> [args...]` |  |
| `resume` | `dia resume --session S [--json]` |  |
| `persona` | `dia persona add <id|--from SRC> [--ref REF] [--host opencode|dsh|codex] [--home DIR] [--dry-run] [--force] [--rehome] [--json]` |  |
| `persona` | `dia persona create <id> --dir DIR [--host opencode|dsh|codex] [--no-msg] [--dry-run] [--json]` |  |
| `persona` | `dia persona render <id> [--host opencode|dsh|codex] [--home DIR] [--rehome] [--check] [--json]` |  |
| `persona` | `dia persona list|verify|remove|show <id>|use <id>[@ver]` |  |
| `persona` | `dia persona path [<id>[@<ver>]] [--json]` | 打印生效版本目录（服务/脚本取代码入口） |
| `persona` | `dia persona check <id>|update <id> [--ref REF]` |  |
| `doctor` | `dia doctor [--persona ID] [--paths] [--core] [--json]` |  |
| `deps` | `dia deps list [--json] [--file PATH]` | 派生视图：登记 + 实测 |
| `deps` | `dia deps record --id ID --kind K --version V [--resolved R] [--role required|optional] [--result pass|fail|unknown] [--evidence P]` |  |
| `cache` | `dia cache list [--root NAME] [--json]` | 缓存条目：体积/引用/是否有本地独有内容 |
| `cache` | `dia cache gc [--apply] [--force] [--referenced] [--root NAME] [--json]` | 默认 dry-run；cache 可删，要留就 backup |
| `env` | `dia env list|check [KEY…] | env [--dry-run] [--redact] <cmd…>` |  |
| `env` | `dia env bw status|unlock [--passwordfile P]|lock` |  |
| `env` | `dia env bw run --map KEY=item [--map …] [--task T] -- <cmd…>` | 只注入映射键；BW_SESSION 不进子进程 |
| `env` | `dia env bw serve [--socket PATH] [--passwordfile P]` | 常驻 broker（可启动时解锁） |
| `env` | `dia env bw get --item ITEM [--env KEY] [--task T] [--json]` |  |
| `persona` | `dia persona default <id>|--unset|--show [--host opencode]` |  |
| `kit` | `dia kit add --from SRC [--ref REF] [--dry-run] [--json]` |  |
| `kit` | `dia kit list|verify <id>|remove <id>` |  |
| `service` | `dia service add (<--from SRC> | --dir DIR) [--ref REF] [--dry-run] [--json]` |  |
| `service` | `dia service list [--json] | show <id> [--json] | verify <id|--dir DIR> [--json]` |  |
| `service` | `dia service health <id> [--from-wrapper --exit N --gen G] [--json]` | 0 ok/30 degraded/1 fail/31 判据不可用/2 用法 |
| `service` | `dia service remove <id> [--json]` |  |
| `wt` | `dia wt create|form|list|status|check|route|scope|clean|adopt|prune-merged …` |  |
| `cmd` | `dia cmd <name> [args…]` | 只查 persona 声明的命令（可绕开同名内置） |
| `<persona-cmd>` | `dia <persona-cmd> [args…]` | 一级委派（内置优先） |
| `collab` | `dia collab status|enable|disable [--persona ID]` | dia-msg 开关；enable 校正 300s 观察器定时并刷新 board，disable 一并卸载 |
| `collab` | `dia collab stats [--since 7d] [--by session|pair|class] [--json]` | 只读聚合（送达/回复/积压） |
| `collab` | `dia collab board [--cached|--refresh] [--json] | observe [--interval 300] [--json]` | 一次性 tick/看板（无常驻；定时用 dia job） |
| `whoami` | `dia whoami [--json] [--name NAME]` | 当前会话身份（session id） |
| `in` | `dia in [--unread] [--all] [--class P0,P1] [--sort priority|arrival] [--expose] [--json]` | 会话收件箱（正文内联） |
| `out` | `dia out --to <session_id> --subject S (--body B|--body-file F) [--kind K] [--touch p1,p2] [--reply-to ID]` |  |
| `ack` | `dia ack <id> | dia reply <id> --body B | dia close <id> --reason R | dia show <id>` |  |
| `msg` | `dia msg send <ses_id> --subject S (--body B|--body-file F) [--kind K] [--requires-reply] [--wake|--no-wake] | inbox | show <id> | status <id> | ack <id> | reply <id> --body B | close <id> --reason R` |  |
| `msg` | `dia msg deliver <ses_id> <id> [--transport file|tmux|acp] [--wait]` | 显式重投（默认异步；日志在 collab/deliver/） |
| `msg` | `dia msg trace <id> | stats [--since 7d] | seen <id…> | upkeep | retry | escalate --due | dsh [install|check]` |  |
| `msg` | `dia msg migrate [--dry-run|--apply]` | 旧 ~/.dia/msg 一次性导入 v2（默认只报告） |
| `msg` | `dia msg analyze-storage [--json]` | 只读体检（v1 残留/v2 现状/事件流健康度） |
| `msg` | `dia msg burn [--closed] [--dry-run|--apply]` | 正文即焚：终态消息的 body 批量清掉（日常由 upkeep 自动清；这里手动兜底，默认 dry-run） |
| `agents` | `dia agents list|register|unregister|discover` |  |
| `task` | `dia task add|list|link|plan|split|status|done [--owner S] [--depends a,b] [--touches p1,p2] [--prio P1] [--start D] [--due D] [--progress 0-100]` |  |
| `task` | `dia task split <id> --into "切片A,切片B" [--slice 切片A] [--role R] [--judge J] [--touches p] [--force]` |  |
| `wb` | `dia wb [--json] [--summary] [--now ISO] [--depth fast|full] | wb refresh | wb migrate [--dry-run] | wb gc [--apply] | wb explain <id>` |  |
| `wb` | `dia wb track open|list|show|bind|unbind|stage|next|handoff|attach|close` |  |
| `wb` | `dia wb metrics|due|brief [--json] [--track tr-x] [--since 7d]` |  |
| `beat` | `dia beat [--session S] [--track tr-x] [--note N] [--json]` | 会话心跳；--help 只打印用法、不写盘 |
| `graph` | `dia graph [--json] [--task t-...] [--tui [--watch] [--status S] [--owner S] [--width N] [--no-color]]` |  |
| `graph` | `dia graph --serve [--port N] [--no-open]` | 本机只读 web（需 packages/graph-web） |
| `graph` | `dia graph --export-html [path] [--out path] [--now ISO] [--redact] [--all] [--limit N] [--force]` |  |
| `graph` | `dia graph --next [n] [--seats N] | --explain <id> | --lint` | 只读编排建议（Kahn-v1 / seats-v1） |
| `claim` | `dia claim <path> [--reason R] [--ttl 4h] [--session S] | dia claims [--all] [--mine] [--gc [--days 7]] | dia unclaim <path|id> [--force]` |  |
| `team` | `dia team run <id> --mock | --acp|--dsh --workspace DIR` |  |
| `team` | `dia team gate|accept|reject|next` |  |
| `team` | `dia team accept <id> [--note ...] [--pr N [--repo R] [--merge]]` | --pr：先验 CI，绿才接受/合并 |
| `job` | `dia job <list|status|install|uninstall|adopt|bootstrap|registry|gc|logs|doctor|migrate>` | 调度适配器 |
| `job` | `dia job migrate --from <旧 job 根> [--to DIR] [--dry-run]` | 逐条重建到当前根，校验后清旧（处理双根） |
| `price` | `dia price list|--json` |  |
| `postinstall` | `dia postinstall [--quiet]` | 装配内置能力（npm 拦截脚本 / ignore-scripts 时的兜底；幂等） |
| `migrate` | `dia migrate data [--from DIR] [--dry-run]` | 旧数据根 → 数据根（只搬数据子目录，合并同名目录） |
| `version` | `dia version` |  |
| `update` | `dia update [--check]` | 查/装 npm 最新版 |

更多文档见 [`docs/`](https://github.com/minonl/dia/blob/main/docs)

## 文档菜单

Agent 入口：[`llms.txt`](https://github.com/minonl/dia/blob/main/llms.txt)（全量 `llms-full.txt` 本地生成，**不入库**：`bun run docs:gen`）

命令入口：装完跑 `dia guide`（场景 → 命令 → 何时用）/ `dia capabilities --json`（全量能力表）；
主题源在 [`docs/guide/`](https://github.com/minonl/dia/blob/main/docs/guide/index.md)，设计说明见 [agent 使用入口](https://github.com/minonl/dia/blob/main/docs/agent-guidance.md)。

## 现状

| 文档 | 一句话 |
|---|---|
| [ACP 集成与降级设计（2026-10）](acp-integration.md) | 问题：通过 ACP 是否更好？fallback 怎么做？配置失败如何降级、体验如何？ |
| [agent 使用入口：`dia guide` + `dia capabilities`](agent-guidance.md) | 日期 2026-12-04 ｜ 状态：实现 ｜ 触发：实测中，一个 agent 为了搞清「跨会话消息为什么全是 mailbox-only」， |
| [架构：框架 / 场景入口 / kit](architecture.md) | 本文回答一个问题：什么该留在 dabo-agent，什么该抽到独立框架。 |
| [内置能力的分层：dia-msg 不该让用户「装」](builtin-kit-design.md) | 日期：2026-11-09 ｜ 状态：实现中（P0 已合，P1 本文档） ｜ 触发：用户质疑「dia 是命令入口，为什么内置的还要单独装？dia-msg 都算内置」 |
| [缓存治理（`~/.dia/cache`）](cache.md) | 2026-11-18 定口径。回答三件事：cache 里是什么、什么时候可以删、什么不能靠 cache 留。 |
| [clean-slice kit：通用切片委托（worker + 默认团队协议）](clean-slice-kit.md) | 日期：2026-12-29（v0.2.0 / dia 默认自举更新 2026-12-30） ｜ 状态：实现（kit clean-slice@0.2.0；dia 默认自举 2026-12-30） ｜ 归属：dia 内置 kit（kits/clean-slice/） |
| [dia CLI 词表（动作规范）](cli.md) | 原则：动作成对、名词分层、不混轴。 |
| [外部依赖索引与原始记录维护（2026-10）](dependency-registry.md) | 回答两件事：依赖怎么登记/验证/淘汰，原始记录怎么保留/重建/删除。 |
| [生态与组合：可复用性调研（2026-10）](ecosystem-integration.md) | 问题：dia 的包和集成面应该长什么样，才能同时服务 opencode / dsh（未来 OpenClaw/Hermes/Pi）？ |
| [生态定位：我们落在哪，接谁、不接谁](ecosystem-positioning.md) | 一句话：dia 不做通道、不做运行时、不做记忆产品；dia 做"进化的控制面"——观测、审计、基准、门禁。 |
| [用户入口：人在哪进，agent 叫什么](entrypoints.md) | 一句话：入口仍是 opencode/dsh（和 yan 一样）；dia 是控制面命令，不是人格；persona agent 名是 dabo / yan（可选）——2026-12-30 起 dia 自带默认协作行为，不装 persona 也能干活。 |
| [进化：dia 的第一性定位](evolution-process.md) | 本文不是功能清单，是过程定义。 |
| [宿主控制面：黑盒边界与内部 seam（2026-10）](host-control-surface.md) | 问题：把 opencode（含 v2）与 dsh 当"黑盒宿主"时，我们能在哪些边界上控制它们？ |
| [安装防呆：脚本安装不许抢走 npm 全局安装](install-guard-design.md) | 日期：2026-11-06 ｜ 状态：已退役（2026-11-09：install.sh 删除，安装只走 npm） ｜ 触发：同一台 Linux 机器 3 次出现 ~/.local/bin/dia 被指回脚本安装 |
| [Kit：内容包安装（persona 的第二个半边）](kit-install.md) | 前置：docs/persona-install.md（persona = 人格，kit = 内容）。 |
| [Kit 层：把「经验」从 persona 里抽出来（设计 v0.1）](kit-layer.md) | 2026-11-06 用户定调：dws-hub 作为 channel 层重构，同时把 git / node 这类通用工程经验抽成 kit 层， |
| [模型基准与 Sidecar 监控（A+B 一起）](model-baseline-sidecar.md) | A：首次使用先跑基准，用数据决定配置。 |
| [模型行为调控（客户端侧）](model-behavior.md) | 边界（用户定）：只使用各平台提供的通用模型；不做本地构建/微调；不依赖多数模型不支持的推理与输入输出控制参数； |
| [dia monorepo：框架模块的归属](monorepo.md) | 结论：dia-job 回 dia monorepo，作为 packages/job；kb 作为 packages/kb。 |
| [dia msg M0：送达与可读（设计 v0.1）](msg-collab-m0-design.md) | 一句话：任意两个活会话互发消息，收件方无需用户手敲命令即可读到；正文持久、有 ack/reply/close。 |
| [dia msg M0 使用说明（送达与可读）](msg-collab-m0.md) | 一句话：任意两个活着的 dia 会话可以互发消息；收件方开工就能看到未读，正文不依赖临时文件。 |
| [dia msg M1：共享热点 claim + 任务依赖 + graph JSON（设计 v0.1）](msg-collab-m1-design.md) | 日期：2026-11-05 ｜ 状态：设计（待实现） ｜ 上游：docs/research/msg-collaboration-grill.md（C1–C3 / D1） |
| [dia claim：共享热点文件声明（M1a）](msg-collab-m1.md) | 一句话：在改共享文件前先 dia claim，让其它会话看见“谁在改、为什么、什么时候过期”；只告警，不阻断。 |
| [msg 存储统一 + 分级日志留痕（2026-11-18）](msg-storage-unify.md) | 状态：实现完成，未 push / 未 merge。分支 feat/msg-storage-unify-r3（worktree .worktrees/msg-storage-unify-r3）。 |
| [msg 子系统改造：ACP 通道 + 存储统一 + 分级日志](msg-subsystem-2026-11.md) | 2026-11-18。PR #226。 |
| [dia / yan / dabo 现状总览](overview.md) | ⚠️ 历史快照（2026-11-27，dia 0.1.8）——已过时，不代表当前现状；当前用户路径见 user-path.md，最新状态以 docs/status.md 与代码为准。 |
| [Patch：对已安装 persona / kit 的本地补丁](patching.md) | 参考 npm/patch-package，但只作用于本地安装副本，不改上游。 |
| [Persona / Kit 安装：用 dia 从 git 地址装](persona-install.md) | 命名已定：persona = 可被选中的 agent 定义，kit = 知识/技能/工具内容，profile = 宿主运行环境（dsh）。 |
| [价目表（tokens → 金额）](pricing.md) | 原则：没有价格就不编造；unpriced 明确记录，预算按 tokens 兜底。 |
| [目标提案（team next）](proposals.md) | 定位：团队可以提候选，不能定目标。 |
| [Sandbox 细化设计（dia）](security-sandbox.md) | 依据：dsh 本机源码实测、Hermes/Pi 取证、[/tmp/dia-sbx 实验]。 |
| [服务（service）：可托管的执行体](service-noun.md) | 状态：已实现（v0.0.10，脚本型 + agent 型）。脚本型走 entry.cmd，agent 型走 entry.agent + healthcheck.kind="acp"； |
| [dia 状态页（单一事实源）](status.md) | 本页 §1–§4 仍是 2026-11-03 快照，未逐行重写；「现在做到哪了」优先看 overview.md §3。 |
| [全自动团队：人只在验收介入](team-automation.md) | 目标：计划→实现→验证→对抗→修复全自动循环；人只在验收阶段拍板。 |
| [团队章程：谁来做 dia（开发团队）](team.md) | 2026-10-28 升级：开发团队执行模式改为全自动循环（计划→实现→验证→对抗→修复），人只在验收阶段介入； |
| [用户路径（SSOT）](user-path.md) | 状态：用户路径 SSOT v2（2026-12-24）。主文环境无关（阶段 / 任务契约 / 证据 / 授权）；具体工具与域流程只在附录 A（环境实例）与附录 B（裁剪矩阵）出现。 |
| [版本与多会话（persona / kit）](versioning.md) | 问题：dia 要支持升级/本地迭代期间不同会话用不同版本 persona；kit 是否也要会话级版本？ |
| [dia 长期定位：从"安装器"到 superagent / agent-team 工厂](vision.md) | 2026-11-03，方向性文档。它不是现状——现状看 overview.md 与 status.md； |
| [worktree 纪律（`dia wt`）](worktree.md) | 目标：把「任何 git 改动走 worktree」从靠人记变成脚本可断言。 |

## 平台与宿主

| 文档 | 一句话 |
|---|---|
| [AI 工具平台经验库（规则与用法）](platforms/index.md) | 单一事实源 = registry.json：平台支持范围、实测版本、已知坑全部只在 JSON 里。 |

## 安全与审计

| 文档 | 一句话 |
|---|---|
| [凭据管理（现状 + 调研待办）](security/credentials.md) | 2026-11-03。待调研，不是方案定稿。触发：bw CLI 已用于入库，但"按账号分组"决定放行粒度， |
| [dia Public Release Gate](security/public-release.md) | 状态：已公开（2026-11-05）；2026-11-27 复核：当前树已脱敏，历史仍 blocked（见 §5/§6）。 |
| [团队快照隔离评估（2026-11-05）](security/snapshot-isolation.md) | 现状：verifier / redteam 跑在系统临时目录的副本里；runs/<id> 0700；gates 现场重跑判据。 |

## 迁移

| 文档 | 一句话 |
|---|---|
| [数据根迁移：~/.local/share/dia → ~/.dia（2026-11-05）](migrations/data-root-2026-11.md) | 背景：PR #11 把数据根统一为 ~/.dia（DIAROOT 可覆盖，DIADATADIR 兼容一个版本）。 |
| [K0：kb 查询 golden（20 条）](migrations/kb-golden.md) | 2026-10-30。原始 query 只落在 yan 数据根，不提交到 dia 仓。 |
| [配置迁移：用 LLM 任务，不写 migration 代码](migrations/llm-migration.md) | 2026-11-04。适用：dia / persona / kit 的声明式格式升级（dia.json、lock、registry.json、deps.jsonl 等）。 |
| [Python 清理：Node/Bun 项目不收 Python](migrations/no-python.md) | 目标：dia 仓库不把 Python 作为运行时/工具链依赖。 |
| [yan-agent 切到 dia：本机现状与剩余迁移](migrations/yan-agent-current.md) | 2026-11-02 初版，2026-11-03 复核。yan-agent 远端 main 已合入 yan-agent@next（dia persona 形态）。 |
| [yan-agent@next：迁移到 dia 框架](migrations/yan-agent-next.md) | 目标：yan-agent 的“通用能力”沉到 dia，“工作域内容”留在 yan-agent； |
| [yan-kb 兼容设计 v2（grill 后）](migrations/yan-kb-parity.md) | 2026-10-30。触发：9 条 query golden 上，旧实现规则召回 10/12、top1 5/9； |
| [yan-kb → dia kb：能力矩阵与迁移计划](migrations/yan-kb.md) | v2 修订（2026-10-30）：兼容边界、质量门禁、单引擎架构见 yan-kb-parity.md。 |

## 留痕

| 文档 | 一句话 |
|---|---|
| [开源评测与基准：可用清单（2026-10）](research/benchmarks-survey.md) | 回答：哪些开源项目的真实任务能直接用；哪些只能做首次 baseline（已污染）；私有 canary 怎么建。 |
| [人机协作与评估：理论依据（2026-10）](research/collaboration-theory.md) | 目的：给 dia 的 (T, D, O) 模型与指标找可引用的理论出处，并明确哪些是"有依据"、哪些是"我们拍的"。 |
| [dsh-superagent-prototype 评审](research/dsh-superagent.md) | 2026-11-02。仓库：<https://github.com/deepseek-ai/dsh-superagent-prototype> |
| [主流 Agent 框架设计对照（2026-10）](research/frameworks-survey-2.md) | 对象 13 个：LangGraph、CrewAI、AutoGen/AG2、OpenAI Agents SDK、Google ADK、AWS Strands、Semantic Kernel/MAF、LlamaIndex、Mastra、PydanticAI、smolagents、Claude Agent SDK、Codex SDK。 |
| [H0 报告：三层架构覆盖分类实验](research/h0/report.md) | 判据来自 dabo-agent/docs/hypotheses.md H0： |
| [模型边界控制与调优：模式与修正（2026-10）](research/model-boundary-patterns.md) | 范围：客户端侧（适配/中间件/路由/护栏/评测/监控），不做训练与 provider 私有参数。 |
| [dia msg 2.0：多会话协作的需求 grill](research/msg-collaboration-grill.md) | 一句话：把会话变成一等协作对象——可寻址、可投递、有义务、有依赖、可观测；v1 只做 M0 送达与可读。 |
| [opencode v2 会话分区调查（Project / Location / Workspace）](research/opencode-session-scoping.md) | 问题：opencode ./ 只看到当前目录的会话，是否是专门设计？和 workspace 有什么关系？ |
| [复用评审（REUSE REVIEW）— 2026-10-28](review/reuse-review.md) | 触发：用户指出"思考过程有很多拿来主义，没有验证就决定复用"。 |
| [设计评审 — service 名词与 healthcheck 契约（2026-11-05）](review/service-noun-review-2026-11-05.md) | 评审对象：docs/service-noun.md（提案，commit 3942536）。 |
| [独立验证报告 — 2026-10-28（pilot）](review/verification-2026-10-28.md) | 验证者：独立子 agent（只读仓库，不共享实现者上下文）。 |

## 归档

| 文档 | 一句话 |
|---|---|
| [框架启动方案（bootstrap）](history/framework-bootstrap.md) | 已归档（2026-11-03）：本文的启动/分发方案（release tarball + agentctl + framework.lock）未采用； |

## 其他

| 文档 | 一句话 |
|---|---|
| [变更契约：persona 数据根授权合成（`access`）](change-contracts/persona-access.md) | 变更：dia.json 新增 access: {read, write, env}，persona add/render/use 在 opencode agent |
| [跨会话通信：语义、排序与指标（M1）](design/comm-semantics.md) | 状态：M1 已实现（2026-11-06 ~ 11-09）｜代码：src/collab.ts、src/msg-priority.ts、dia collab stats |
| [dia 命令信息架构（IA）审查与目标方案](design/command-ia.md) | 状态：设计稿（2026-12-23，designed；先文档后改，未改命令行为）。 |
| [优先级 × 依赖：任务编排语义（M1）](design/graph-prio-dag.md) | 状态：已实现（2026-11-06）｜代码：src/plan.ts（派生纯函数）、src/task.ts（split）、src/graph.ts（契约） |
| [关系图界面：派生量上屏（M1 UI）](design/graph-ui-m1.md) | 状态：已实现（2026-11-09）｜实现：src/graph-html/{render,template}｜上游：graph-prio-dag.md |
| [dia graph Web（M1）设计：真实数据 → 单文件静态导出](design/graph-web-m1.md) | 状态：M1 设计（2026-11-06）｜前置：graph-web.md（视觉稿 v0.3）、graph-web-mockup.html（交互原型） |
| [graph live 服务（M2 设计，可选包）](design/graph-web-m2.md) | 状态：M2a 已实现（2026-11-09）：packages/graph-web + dia graph --serve |
| [dia graph Web 视觉设计稿（v0.3）](design/graph-web.md) | 落地状态（2026-11-06）：M1 已实现 dia graph --export-html（真实账本 → 单文件静态 HTML，无网络）； |
| [迭代交付与方法论经验：配置化试点设计（designed）](design/iteration-pilot.md) | 状态：设计稿（2026-12-24，designed；未跑实验、未改默认规则）。 |
| [层模型与授权策略（Layer & Policy）](design/layer-policy.md) | 状态：设计稿（2026-12-23，designed；待实现）。范围：dia 内核 / kit / persona 多层栈 / project 四层资产归属、优先级、授权（R/G/P）、验收凭据（attestation）、override lease 与 verify 维护。 |
| [本地开发与 Verdaccio：免发布验证 dia 包](design/local-dev-verdaccio.md) | 状态：设计稿（2026-12-23，designed；未改动本机全局配置）。目标：改 dia 代码时不用等 npm 发布/GitHub PR 才能验证个人 @minonl/dia 包， |
| [dia msg 重新设计：从「能发」到「可证送达、可复盘」](design/msg-reliability-redesign.md) | 日期：2026-11-10 ｜ 状态：P0–P3 已实现（dsh 插件：包 + 安装器 + dump-config 校验；真机 dsh 启动未实跑） ｜ 触发：用户实测「对方在处理完等我回复时，完全没收到我们消息的迹象」；团队三角色复核（现状口径 / 传输层 / 指标与测试） |
| [dia msg 语义 v2（设计草案 · 2026-12-04）](design/msg-semantics-v2.md) | 触发：2026-12-04 用户报「回执照像草稿 / 对方要等我再发一句话才处理」。 |
| [多 agent 协作通用化：dia 默认行为 + persona 特化（设计）](design/multi-agent-collab.md) | 日期：2026-12-30 ｜ 状态：in-progress（2026-12-30 用户已确认；Phase 0 实验完成、Phase 1 实现中） ｜ 归属：dia core / 内置能力 |
| [固定席位 + 上下文亲和（M2 设计）](design/seat-scheduling-m2.md) | 状态：M2a 已实现（2026-11-09）：dia graph --next --seats N｜src/seats.ts |
| [任务工作台（workbench）：长任务跨会话管理](design/workbench.md) | 状态：设计 v2 已评审 · M0–M4 已实现并完成本机验收（待 MR；github.com 恢复后推送）｜2026-11-18 |

