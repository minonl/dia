# agent 使用入口：`dia guide` + `dia capabilities`

> 日期 2026-12-04 ｜ 状态：实现 ｜ 触发：实测中，一个 agent 为了搞清「跨会话消息为什么全是 mailbox-only」，
> 只能 `grep dist/cli.js` 和读 `src/collab.ts` —— 装完 dia 之后，**入口不该靠读源码才能找到**。

## 1. 问题

dia 的能力有三层文档，但没有一层是「装完之后、在任意 cwd、一条命令」能拿到的：

| 已有 | 缺口 |
|---|---|
| `docs/**.md`（45+ 篇设计/说明，随 npm 包的 `files` 分发） | 要 agent 自己挑文件、自己读；无一屏索引 |
| `llms.txt`（`scripts/docs-index.mjs` 生成） | 只是**文档摘要索引**，不含「什么场景跑哪条命令」 |
| `dia --help`（单一事实源的逐字用法，682 行的 usage 块） | 是全量清单，不是选择器：40+ 条命令、没有 when/effect |
| `kits/dia-msg/SKILL.md` 等 skill | 只覆盖单个子系统，跨子系统无从下手 |

结果：agent 的默认策略退化成「读实现」，而实现随时会变、还贵。

## 2. 为什么是「入口」不是「规则」

规则（rules / AGENTS.md 正文）解决的是「必须怎么做」，代价是**永久占用上下文**且与实现漂移。
入口（index）解决的是「不知道时去哪问」，只在**真需要时**才展开。所以：

- 不写行为约束（不写「不许 push main」）——那些属于 persona 规则；
- 只写**指针**：场景 → 命令 → 何时用；
- 内容可被机器读（JSON）也可被人读（一屏表格），且与 `--help` 同源（`--help` 仍是逐字事实源）。

## 3. L1：`dia guide [topic] [--json]`

三种形态，都在任意 cwd 可用：

| 形态 | 输出 | 用途 |
|---|---|---|
| `dia guide` | 一屏索引（≤60 行）：每主题「场景 / 首条命令 / 何时用」 | 装完第一站 |
| `dia guide msg` | 该主题全文（Markdown 原样，含示例与坑） | 要照抄命令前 |
| `dia guide --json` | `{schema, version, topics[], actions[]}` | agent 规划 |

内容源是 `docs/guide/*.md`（一主题一文件），front-matter 严格三项：

```yaml
---
title: 跨会话消息（dia msg / dia in / dia out）
when: 要给另一个会话发消息、查未读、回执/关闭 thread，或排查「消息好像没送到」
commands:
  - dia in [--unread] [--json]
---
```

`actions` 字段直接复用 L2 的同一张表（下面的 capabilities），**不存在第二份数据**。

## 4. L2：`dia capabilities [--json]`

一张元数据表（`packages/cli/src/capabilities.ts`），每条：

| 字段 | 含义 |
|---|---|
| `command` | `msg send` / `persona render`（与 `dia --help` usage 块同形） |
| `usage` | 一行最简用法，够照抄 |
| `when` | 何时用它（给 agent 做选择，不是散文） |
| `effect` | `read` 只读 ｜ `write` 改本地状态 ｜ `external` 起进程/联网/改宿主 |
| `docs` | `<guide 主题>#<小节号>`（小节必须真实存在，测试校验） |
| `aliases?` | 等价入口（`in` ↔ `msg inbox` 等） |

`effect` 是给 agent 的**风险闸门**：规划时先看 effect，再决定要不要真跑。

## 5. 安装即发现：persona 渲染产物里的一段索引

`dia persona add|render` 在 opencode agent md 末尾注入固定 12 行的「dia 能力索引」
（`src/dia-index.ts`）：只有指针，没有规则。要点：

- **幂等**：已有块整块替换，正文（含 CRLF）逐字节不动；
- **进渲染契约**：`install` / `render` / `verify` 三处用同一个 `withDiaIndex()` 算期望字节，
  所以 `render --check` 不会「永远漂移」——存量安装升级 dia 后 **一次重渲染即收敛**（只多这一段）；
- **不改用户正文**：只追加，不重写 persona 自己的内容。

## 6. 防漂移

```
docs/guide/*.md ──(bun run guide:gen)──▶ packages/cli/src/guide.gen.ts ──(bun build)──▶ dist/cli.js
       │                                            │
       │                                            └── 被 packages/cli/src/guide.ts 读取（离线可用）
       └──(guide:check, 在 docs:check / CI 里)──▶ 生成物与源不一致 ⇒ 退出码 1
```

- 生成而不是运行时读文件：npm 包带 `dist/cli.js` + `docs/`，但 agent 的 cwd 不可控，
  运行时读仓库路径必然踩空；打进 bundle 才叫「装完就能用」；
- `guide:gen` 的 front-matter 解析是**严格**的（未知字段/缺字段/非法列表直接失败），
  避免「写错了被静默忽略」；
- 自检测试（`tests/guide.test.ts`）额外校验：每个 `command` 真在 `dia --help` 里出现、
  每个 `docs` 的小节号在对应主题正文里存在、顶层常用命令覆盖清单不缺项。

```mermaid
flowchart LR
  subgraph 源
    A[docs/guide/*.md<br/>front-matter: title/when/commands]
    B[capabilities.ts<br/>单表: command/usage/when/effect/docs]
    C[src/dia-index.ts<br/>固定 12 行指针块]
  end
  subgraph 生成物
    D[packages/cli/src/guide.gen.ts<br/>guide:gen 生成]
  end
  subgraph 使用方
    E[agent: dia guide / dia guide topic]
    F[agent: dia capabilities --json]
    G[人: 终端一屏索引]
    H[CI: guide:check + tests/guide.test.ts]
    I[persona 渲染产物: agent md 末尾索引块]
  end
  A -->|guide:gen| D
  D --> E
  D --> G
  B --> F
  B --> E
  B --> H
  A --> H
  C --> I
  I -->|装完就看到 dia guide| E
```

## 7. 与 `llms.txt` / `SKILL.md` 的关系

| 载体 | 面向 | 何时用 |
|---|---|---|
| `dia guide` | agent（装完后，无仓库上下文） | 不知道命令/参数的**第一站** |
| `dia capabilities --json` | agent（规划） | 要一次 dump 全部动作 + effect |
| `llms.txt` | agent（有仓库/文档上下文时） | 要读**设计与背景**，不是要跑命令 |
| `kits/*/SKILL.md` | agent（单子系统深用） | 已在做某个子系统（如 dia-msg）的细节动作 |
| `dia --help` | 人 + agent（逐字事实源） | 已知道命令名，要精确 flag |

四者不重复：guide 是**选择器**，capabilities 是**结构化清单**，llms.txt 是**文档地图**，
SKILL.md 是**子系统手册**，`--help` 是**逐字契约**。

## 8. 已知限制

- 注入目前只覆盖 opencode agent md；codex `AGENTS.md`、dsh profile 待后续（同一 `withDiaIndex()` 可复用）；
- `dia guide` 的内容是**手写文档**，不是从 `--help` 反向生成的：`--help` 求「逐字准确」，
  guide 求「场景可读」，两者互补；一致性靠 `tests/guide.test.ts` 的 command 存在性自检兜底。
