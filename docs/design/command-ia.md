# dia 命令信息架构（IA）审查与目标方案

> **状态**：设计稿（2026-12-23，designed；先文档后改，未改命令行为）。
> **输入**：2026-12-23 命令脑图（`dia --help` + `capabilities --json` + 各组 `--help`；见 `~/.yan-agent/tasks/dia-command-map.md`）。
> **借鉴**：pstack / 个人层 `design-principles.md`（laziness-protocol、subtract-before-you-add、foundational-thinking、minimize-reader-load、boundary-discipline、type-system-discipline、prove-it-works、encode-lessons-in-structure）。
> **目标**：把 dia 的命令面收敛为「**7 大组 × `dia <noun> <verb>` 统一语法 + 单一 registry + 兼容 alias + deprecate 迁移**」；不一次推翻既有习惯。

## 0. 结论

1. **一个事实源**：新增机器可读命令 registry（`packages/cli/src/registry.ts` 或等价）——`--help` / `dia guide` / `capabilities --json` / docs 全部由它生成，**禁止三份清单各自维护**；测试断言三者一致。
2. **七组心智模型**：`setup` / `persona-kit-service` / `kb` / `wt` / `work` / `msg` / `guard-job`；顶层 `--help` 只显示 7 组 + 每组一行；细节靠 `dia guide <group>` / `dia <noun> --help` 渐进展开（对应 pstack 的 router → reference 分层）。
3. **统一语法**：canonical 一律 `dia <noun> <verb> [object] [flags]`；同一动词集（`list/show/add/remove/verify/use/update/...`）在各 noun 上语义一致；**不再新增同义顶层动词**。
4. **别名迁移**：所有旧入口保留为 alias（`alias → canonical` 表单）；分 4 阶段：建 registry（不改行为）→ 上新 canonical + 静默 alias → alias 打印 deprecate 警告 + 更新文档/脚本 → 下个 major 才移除（先 `grep` 归零 + 用户确认）。
5. **副作用可见**：registry 每条声明 `effect: read|write|external` 与 `group`；help/guide 标注；`external` 命令帮助里必须给出影响范围（与 R/G/P 授权模型的 gate/audit 衔接）。

## 1. 现状审查（问题 → 证据）

| # | 问题 | 例（2026-12-23） |
|---|---|---|
| 1 | 同域多入口 | 消息：顶层 `in/out/show/ack/reply/close` + `msg …` + `collab …` |
| 2 | 同名不同物 | `dia guard`（freeze 判定，exit 42） vs `dia wt guard`（git hook 本体）；`show` 顶层=消息 |
| 3 | 校验动词散落 | `verify`(persona/kit/service) / `check`(persona/wt/env) / `lint`(kb) / `doctor`(全局/wt/job) / `gate`(wt/team) |
| 4 | 工作管理 7 概念并存 | `wb` / `wb track` / `beat` / `task` / `graph` / `claim` / `team`，track↔task↔graph 关系不明 |
| 5 | 装配边界 | `persona`（含知识/技能/命令/数据根） vs `kit` vs `service` vs `agents`；`dia cmd` vs `dia <persona-cmd>` 的内置优先 |
| 6 | 副作用不可见 | `kb index`(写索引)、`persona add`(git+写宿主)、`wt create`(external)、`msg deliver`(起宿主进程)、`graph --serve`(起 HTTP)、`job install/uninstall`(写系统载体) |
| 7 | 三份清单不一致 | `--help`（`help.ts` 手写，87 行） vs `capabilities --json`（48 actions；`wt` 4 条、`task` 2 条、`graph` 2 条）；`guide.ts` 已复用 capabilities ACTIONS（已收口），真正双抄是 `help.ts` vs `capabilities.ts`；`guide` 仅 7 主题 |
| 8 | 通用 CLI 混入领域词 | `ingest sessions --domain dabo\|yan` 把具体 persona 名写进 dia 参数；`persona` 与 `kit` 近名字段（`knowledge`/`skills`；`kits` 仅 persona 有）语义不同 |
| 9 | 语法不统一 | `noun verb`（`persona add`）与 `verb noun`（`migrate data`、`price list`、`env bw run`）、历史顶层捷径（`in/out`、`wb`、`beat`）并存 |

## 2. 设计原则（pstack 映射）

| pstack 原则（个人层已采纳） | 落实为命令 IA 的规则 |
|---|---|
| `foundational-thinking`（先定核心结构） | 先建 **command registry 数据模型**（id/group/noun/verb/effect/aliases/since/deprecated/summary/when/docs），再生成全部入口；不先改字符串 |
| `laziness-protocol` / `subtract-before-you-add` | 先删/并同义入口（顶层 `in/out/ack/reply/close/show`、`beat/claim(s)/task/graph/team` 的历史顶层），不为分组再套一层前缀；七组是 help/guide 目录，不强制 `dia <group> <noun> <verb>` 三层 |
| `minimize-reader-load` | 顶层 `--help` 只给 7 组 + 1 行；细节 `dia guide <group>` / `dia <noun> --help`；`guide` 覆盖所有组不遗漏 |
| `boundary-discipline` / `type-system-discipline` | registry 字段强校验（group/noun/verb/effect 枚举；alias 必须指向已注册 canonical；同 alias 不得双指）；校验放 CLI 边界，命令实现不各写 help |
| `prove-it-works` | 一致性测试：每个已注册命令在 `--help`/`guide`/`capabilities` 可见且 usage 一致；alias 等价测试（stdout/exit 同 canonical，stderr 仅 warn）；docs 引用检查 |
| `encode-lessons-in-structure` | 新增命令的 PR checklist/lint：必须登记 registry + group + effect + docs；否则测试红；`dia doctor` 可选检查 deprecated 用法（本地配置/脚本） |
| `guard-the-context-window` | 帮助分级：router（7 组）→ group digest → noun help → full `capabilities --json`；不让模型默认读全量 help |
| `make-operations-idempotent` | alias 解析幂等/纯函数；deprecate 警告每进程每 alias 一次；不改变 stdout JSON 形状（warning 走 stderr） |

## 3. 目标七组与 canonical 命令

```mermaid
mindmap
  root((dia · 7 组 IA))
    setup
      guide [<topic>]
      capabilities [--json]
      doctor [--persona]
      whoami
      version
      update [--check]
      postinstall
      price list
      deps list / record
      cache list / gc
      migrate data
    persona-kit-service
      persona add/create/render/list/show/path/verify/use/update/check/remove/gc/default
      kit add/list/show/verify/remove/gc
      service add/list/show/verify/health/remove
      agent list/register/unregister/discover
      cmd <name> / dia <persona-cmd>
    kb
      kb index/search/query/review/path/lint/get
      ingest sessions / ingest git
      dia --persona ID kb ...
    wt
      wt create/form/list/status/check/route/scope/clean/prune-merged/adopt/doctor/gate
      wt hook <pre-commit|pre-push|post-checkout>
    work
      work overview/refresh/migrate/gc/explain
      work track open/list/show/bind/unbind/stage/next/handoff/attach/close
      work metrics/due/brief
      work beat
      work task add/list/link/plan/split/status/done
      work graph [--tui|--serve|--export-html|--next|--explain|--lint]
      work claim / claims / unclaim
      work team run/gate/accept/reject/next
    msg
      msg send/inbox/show/status/ack/reply/close
      msg deliver/trace/stats/seen/upkeep/retry/retry-soon/escalate/dsh
      msg migrate/analyze-storage/burn
      msg collab status/enable/disable/stats/board/observe
    guard-job
      guard [--once] / guard status
      audit append/verify/score/tail
      freeze [--reason|--auto] / freeze status / freeze thaw
      run --session -- <cmd>
      resume --session
      env list/check/run / env bw status/unlock/lock/run/serve/get
      job list/status/logs/doctor/install/uninstall/adopt/bootstrap/registry/gc/migrate
```

**语法与分组约定**
- 7 组是 help/guide 的第一层目录；**canonical 顶名词**保留既有的 `persona` / `kit` / `service` / `kb` / `wt` / `work` / `msg`；`guard-job` 组内 canonical 为 `guard` / `audit` / `freeze` / `run` / `resume` / `env` / `job`；**`setup` 组保留现有短入口作为 canonical**（`guide`/`capabilities`/`doctor`/`whoami`/`version`/`update`/`postinstall`/`price list`/`deps`/`cache`/`migrate data`；不新增 `dia setup` 前缀——不为分组套一层）。
  - 不把 `persona` 改成 `dia persona-kit-service persona ...`（三层前缀违背 laziness/minimize-reader-load）；`persona-kit-service` 仅作为 help 组名。
- **canonical 变化点**（其余保持原名）：
  1) `setup` 组不新增统一前缀：`guide/capabilities/doctor/whoami/version/update/postinstall/price list/deps/cache/migrate data` 保持现有短入口 canonical；
  2) `dia work ...` 吸收 `wb`（含 `wb track/metrics/due/brief`）、`beat`、`task`、`graph`、`claim/claims/unclaim`、`team`；
  3) 顶层 `in/out/show/ack/reply/close` → `dia msg inbox/send/show/ack/reply/close`；`collab` → `dia msg collab ...`；
  4) `dia wt guard` → `dia wt hook`（消除与顶层 `guard` 同名）；
  5) `agents` → `agent`（复数去 s；alias `agents`）；
  6) `ingest sessions` 去掉 `--domain dabo|yan`（改为 `--persona <id>` 或 profile 配置；具体值归 persona/调用方）；归 `kb` 组（采集喂知识）；
  7) `migrate data` 保留现名（归 setup 组；不改成三层）。
- 动词统一：`list/show/add/remove/update/verify/run/status/...`；同义动语不再造（如 `check` 仅保留为复合语义 `doctor/verify` 的别名，不在新命令用）。

## 4. 单一 registry 与生成/校验

**registry 条目（示意）**

```ts
type CommandEntry = {
  id: string;                 // canonical id: "work.track.next"
  group: Group;               // setup|persona-kit-service|kb|wt|work|msg|guard-job
  noun: string;               // work | msg | persona | guard …
  verb: string;               // open/show/verify …
  usage: string;              // "dia work track next <tr-id> --set \"…\""
  summary: string;            // 一行
  when: string;               // 何时用（沿用 capabilities 的 when）
  effect: "read" | "write" | "external";
  since?: string; deprecated?: { since: string; removeIn?: string; use: string };
  aliases?: string[];         // 旧入口/别名（如 "wb track next"）
  docs?: string;              // guide 锚点
};
```

- **派生面**：`dia --help`（7 组摘要）· `dia guide` / `dia guide <group>` · `dia capabilities --json`（完整 registry；含 aliases/deprecated/effect/group）· 用户文档/手册（可选生成）· shell completion（后续）。
- **校验（单测）**：
  a) registry 中每个 id 唯一，alias 唯一且指向存在 canonical；每个 group 无空组；
  b) `--help`/`guide`/`capabilities` 覆盖 registry 100%，usage 同源；
  c) `docs/guide/*.md` 中出现的 `dia <cmd>` 均能在 registry 找到（或显式 allowlist 历史命令）；
  d) alias 执行等价：`alias` 与 canonical 输出/退出码一致（stderr 可多一行 deprecate 警告）。

## 5. alias / deprecate 迁移方案

| 阶段 | 行为 | 判据/回退 |
|---|---|---|
| **P0 设计+registry 骨架** | 只落本文件 + registry 数据结构/校验测试（可先与现有 handler 表对接，不改命令输出） | 一致性测试通过；`capabilities` 输出新增 `group/aliases/deprecated` 字段（向后兼容，旧字段保留）；回退=revert |
| **P1 canonical + 静默 alias** | 新增 `work`/`msg`/`wt hook`/`agent` 等 canonical（`setup` 组保持原短入口）；旧入口全部经 alias 表解析→同一 handler；**不打印警告**（shadow 期 ≥1 个 release） | 每个 alias 等价测试；文档/guide 改指 canonical；CI 全绿；旧脚本仍工作 |
| **P2 deprecate 警告 + 清引用** | alias 命中时 stderr 打印一次 `dia: "in" is deprecated; use "dia msg inbox" (removal in 1.0)`；`DIA_NO_DEPRECATION=1` 可抑制；扫描 yan-agent/dia/kits/文档引用 → 改 canonical（grep 清单/脚本） | 引用 grep 归零（已知仓库/文档）+ 用户确认；`--json` stdout 不变；回退=关警告开关 |
| **P3 移除（下一个 major，≥1.0）** | 删除 alias（或保留仅文档说明）；CHANGELOG 写 breaking | 仅在 grep 归零 + 用户确认后；不急 |

**错误/边界**：alias 指向已废弃 canonical → registry 校验 fail；alias 冲突 → fail；同一 canonical 多组 → 以 registry 声明为准；`--persona ID` 等全局 flag 保留；旧 `dia <persona-cmd>` 内置优先规则保留，`dia cmd <name>` 逃生口保留。
**副作用标注**：`effect` 出现在所有 help/guide；`external`（`persona add`/`kit add`/`wt create`? 实际 wt create 改本地文件但外部副作用按现 capabilities 标 external；`msg deliver`、`graph --serve`、`job install/uninstall`）在 help 末尾统一提示；与 R/G/P 授权模型（`config`/`policy`）衔接，不在本文件改授权行为。

## 6. 目标 help 分层（用户视角）

```
$ dia --help
dia <group> <noun> <verb> …

  setup                 安装/体检/升级/身份/依赖缓存
  persona-kit-service   装配：persona / kit / service / agent
  kb                    知识索引/检索/校验
  wt                    worktree 生命周期与守卫
  work                  工作线/任务/看板/协作小队
  msg                   跨会话消息/收件箱/通道
  guard-job             审计/冻结/运行守卫/环境/调度任务

  dia guide <group>     查看该组完整命令与示例
  dia capabilities --json   全量机器可读 registry
```

`dia guide <group>` 显示该组所有 noun/verb、aliases、常见坑；`dia <noun> --help` 只列该 noun；完整 flags 通过 `dia <noun> <verb> --help`。

## 7. 迁移任务与验收（实现阶段）

- T1 registry 模型 + 接入既有 handler 表（不改输出）+ 一致性/alias 测试 + `capabilities` 兼容扩展。
- T2 新增 canonical：`work` 全族、`msg` 吸收顶层快捷与 `collab`、`wt hook`、`agent`；旧入口 alias 解析（`setup` 组保持原短入口）。
- T3 guide/docs 生成与更新（`docs/guide/*`、`llms.txt`、`README` 指针）；`dia guide` 覆盖 7 组。
- T4 deprecate 警告 + 引用清理脚本/grep；`DIA_NO_DEPRECATION=1`。
- T5（≥1.0）移除 alias（待用户确认）。
- 验收：§4 校验全过；旧入口冒烟（`in/out/wb track/beat/task/graph/team/claim/wt guard/agents/collab` 等 alias 等价）；`docs` 链接/index 检查通过；无行为回归（`bun test tests` + smoke/e2e）。

## 8. 风险与 kill criteria

| 风险 | 缓解 |
|---|---|
| 改 canonical 破坏 AGENTS.md/persona 指令与既有脚本 | alias 全保留 + P1 静默 shadow + grep 清理 + P2 才警告；`--json`/退出码不变 |
| registry 与 handler 漂移 | 一致性测试 + CI 必须跑；缺项 linter/测试失败 |
| 分组为改而改（过度工程） | 七组仅 help/guide 目录；不套三层前缀；先做 P0 骨架评估 ROI；若 alias 测试/迁移成本高于收益，停在 P0/P1（不推 P2） |
| 命令行为变化导致自动化误判 | alias 等价测试用快照（stdout/exit）；警告只走 stderr |
| 文档多处引用 | `docs-guide` 生成 + 引用检查；只改 canonical 文档 |

## 9. 参考

- 命令脑图：`~/.yan-agent/tasks/dia-command-map.md`（2026-12-23，基于 dia 0.9.0 `--help`+`capabilities --json`+组 help）
- 设计原则（pstack 采纳）：个人层 `rules/design-principles.md`
- 相关设计：`docs/design/layer-policy.md`（R/G/P 授权/凭据/verify）、`docs/architecture.md`、`docs/kit-layer.md`
- 现有实现：`packages/cli/src/index.ts`、`src/`、`packages/wt/bin/dia-wt`、`packages/kb`、`scripts/docs-index.mjs`、`scripts/guide-gen.mjs`
