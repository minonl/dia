# dia msg 语义 v2（设计草案 · 2026-12-04）

> 触发：2026-12-04 用户报「回执照像草稿 / 对方要等我再发一句话才处理」。
> 五轮对抗评审（R1 状态机 / R2 投递唤醒 / R3 实现存储 / R4 测试验收 / R5 交互无人值守）
> + 两轮专项（R6 exposed 采集 / R7 ack 语义变更）结论见 §9。
> 本文件是**设计单一事实源**；实现与测试按 §7/§8 落地，行为变更按 §6 发布。

## 0. 一句话

现在 `state` 一个字段背了三种事实（没送到 / 送了没人跑 / 没人处理），
`ack` 会焚正文且不冻结升级，`escalated` 从默认列表消失，
`exposed`（模型是否看见）生产里从未被写过。
v2 把「事实」与「状态」拆开，并把「焚正文」收敛成**只有 close 一个入口**。

## 1. 决策记录

| 编号 | 决策 | 结论 | 依据 |
|---|---|---|---|
| D1 | `ack` 语义 | **ack = 认领**：不焚正文、冻结升级时钟；**只有 close 焚正文** | 用户 2026-12-04 拍板 A |
| D2 | `exposed` 采集 | **dia 侧扫描宿主会话存储**（方案 B）；否决「插件调 `dia msg seen`」（方案 A） | R6：daemon 共享、context hook 每 step 执行、`dia msg seen` 60ms~3s 阻塞会拖死所有会话；且插件在 CI 无法 import，零测试 |
| D4 | `reply` 是否焚原消息 | **不焚**（回复即处理证据）；正文只由 `close` / 显式 `burn` / 过期回收处理 | 用户 2026-12-07 拍板 |
| D3 | 口径 | 只保留**一套**终态/口径实现（`src/msg-semantics.ts`），工具层全部引用 | R7：现有 5 处口径各自为政 |

## 2. 状态与事实模型

`state` 只表达**流程位置**；「到哪一步了」由时间戳表达。

| 字段 | 写入者 | 含义 |
|---|---|---|
| `created_at` | send | 创建 |
| `queued_at`（新） | 投递层（opencode-api 入队成功） | 宿主收进了 inbox —— **≠ 已送达** |
| `injected_at` | 投递层（兼容保留，等价 queued_at） | 历史字段，迁移后与 queued_at 同义 |
| `delivered_at` | `dia in` 打印 | 收件人 CLI 输出过 |
| `exposed_at` | **exposed 扫描器**（新，见 §4） | 指针进入过模型请求 |
| `acked_at` | `dia ack` | 认领（承诺处理，正文保留） |
| `replied_at` | `dia reply` | 已回复 |
| `closed_at` | `dia close` | 完结 → **唯一自动焚正文的时点** |

`state` 取值：`pending`｜`delivered`｜`acked`｜`replied`｜`closed`｜`escalated`｜`expired`（正文已回收、未完结；`needs_info` 是保留位、当前无写入者）。

## 3. 不变量（实现与测试都以此为准）

1. **只有 `closed` ⇒ 正文可焚**；`acked / replied / escalated / pending` 一律可带正文。
2. `acked` **冻结升级时钟**：`base = max(created_at, acked_at)`，`base + DIA_MSG_ACK_HOLD_MS`（默认 4h）内不升级、不重投、不焚。
3. 冻结到期 → `escalated`，**保留正文**，事件带 `escalated_from=acked`；发送方收到一条回执。
4. `escalated` **必须可见**：`dia in` 默认列出（打 `[escalated]` 标记），且**允许 ack**（认领）——ack 成功后保留 `escalated_at`，事件带 `claimed_after_escalation`。
5. `exposed_at` **只由扫描器写**，`dia msg seen` 保留为人工校正入口（同一写入口，幂等）。
6. 焚正文入口收敛为：`close`、`dia msg burn <id>`（新增单条止血）、`DIA_MSG_BODY_RETENTION_MS` 过期回收（见 §5）。
7. `markExposed` 必须**副作用幂等**：已有 `exposed_at` 不重写文件、不重复落事件；且**不得顺带写 `delivered_at`**（R6 实测现在会）。

## 4. exposed 采集（方案 B）

- 数据源：`DIA_EXPOSE_DB || ~/.local/share/opencode/opencode.db`（只读）+ dsh 的 `session.v4.jsonl.zstd`（复用 `src/ingest.ts` 的 `parseDsh`）。
- 判据：某会话**当前历史**里的 `type='user'` 文本含 `\bid=(m-[a-z0-9-]+)`；「当前历史」= `seq > (select max(seq) ... where type='compaction')`（**compaction 之前的指针不算**）。
- 触发：`dia msg upkeep`（300s，既有 job）与 `dia in` 开头各跑一次。
- 实现要点：指针在 DB 里是 JSON 转义文本（换行是字面 `\n`），`\b`/lookbehind 会被那个 `n` 挡住，
  直接匹配 `id=m-…` 再用「该 id 是否属于本会话收件箱」过滤；沙盒（temp 数据根且未显式给 `DIA_EXPOSE_DB`）跳过。
- 失败降级：DB 缺失 / schema 不符 / 解压失败 → 记 `context.exposed_skipped`，返回 0，**不抛、不改状态**。
- 口径声明：`exposed` = 「进入模型请求」，**不等于模型读过**；`dia msg stats` 需要显示这句注脚。
- 开关：`DIA_EXPOSE_SCAN=0` 一票关闭；doctor 加 `collab.expose_scan` 探针（读取失败判黄）。

## 5. 焚正文与清理

| 入口 | v2 行为 |
|---|---|
| `dia ack` | **不焚**（D1） |
| `dia close` | 焚（唯一自动入口） |
| `dia reply` | **不焚**（D4）；原消息置 `replied`，正文保留 |
| `escalateDue` | 不焚（现状已由 #296 守卫；v2 并入统一规则） |
| `burnTerminal` | want 集合改为 `{closed}`（+ 可选 `--include-acked`） |
| `dia msg burn <id>`（新） | 单条手动下架（敏感正文止血），`--reason` 必填 |
| `DIA_MSG_BODY_RETENTION_MS`（新） | 超过 N 天（默认 90d）且已终态：焚正文、保留元数据与 `body_sha256`，事件 `burned reason=expired` |

### 5.1 长期不 close 怎么办（老化阶梯）

**立场：不自动 close。** close = 「这件事做完了」的人为判定，自动 close 会把「烂尾」洗成「完成」，
而烂尾恰恰是团队最需要看见的。用**老化阶梯**让它可见、可控、可回收，而不是替人做决定。

| 阶段 | 触发 | 动作 | 是否焚正文 |
|---|---|---|---|
| claim | `dia ack` | 冻结升级（`base=max(created,acked)`） | 否 |
| 逾期提醒 | `base + DIA_MSG_ACK_HOLD_MS`（默认 4h） | `escalated`，**同时通知认领人（收件方）与发送方**——先催认领的人，再催发起的人 | 否 |
| 周提醒 | escalated 每 7 天 | 汇总一条（不逐条打扰）：`N 条已升级未完结` | 否 |
| 烂尾可见 | 30 天 | 进周报 + `claimed_but_not_closed` 指标 + `dia msg stale --older-than-days 30` | 否 |
| 内容回收 | 90 天（`DIA_MSG_BODY_RETENTION_MS`） | 焚正文，保留元数据 + `body_sha256`，状态置 **`expired`**（新终态：不进 backlog、可 `show` 审计） | 是 |
| 归档 | 365 天 | 打 `archived_at`，默认列表/统计不再计入（`--include-archived` 可查） | 已回收 |

要点：
- **`expired` 不是 close**：它只表示「正文已回收、事情仍未完结」，故不进 backlog（避免永久积压），但审计可查。
- 认领即承诺：逾期先提醒**认领人**（他按了 ack），再提醒发送方；只催发送方等于把责任推回发起人。
- 所有阈值可配（`DIA_MSG_ACK_HOLD_MS` / `DIA_MSG_BODY_RETENTION_MS` / `DIA_MSG_ARCHIVE_MS`），默认值见上。

## 6. 兼容、迁移与发布

- **存量**：309 条有 `acked_at`，`state=acked` 现为 0，100% 已焚 ⇒ **无需回填**；新增 `ack_kind: "claim"|"done"` 只为向前可判（旧数据缺该字段 = 历史语义，只读）。
- **`burn_reason=acked` 保留**在 `BURN_REASONS` 里（历史 JSON 仍需可解释）。
- **`dia in`**：识领（acked）默认**不列出**，`--include-acked` 才显示（避免每次开会话重读全部已认领正文）。
- **指标**：新增 `claimed_but_not_closed`（acked 且无 closed/replied），接进 `dia doctor` 与 `dia msg stale`——这是 ack=认领之后最需要盯的集合。
- **发布**：**0.4.0**（minor + CHANGELOG「⚠️ 行为变化/迁移」段），逃生开关 `DIA_MSG_ACK_BURN=1` 恢复旧行为（默认新语义）。
- **kit**：`dia-msg` kit 同步升版本，`SKILL.md:25` 改为「暂时不能处理：`dia ack`（认领，正文保留）」，并在 `dia collab enable` 时提示重装（本机是软链到 `~/.dia/kits/dia-msg/<ver>`，改仓库不自动生效）。
- **文档**：`docs/msg-collab-m0.md`（ack 即焚）、`docs/design/msg-reliability-redesign.md:107`（ack TTL 契约）同步改。

## 7. 实现顺序（3 轮迭代）

**迭代 1 · 语义与口径（本次）**
1. 抽 `src/msg-semantics.ts`：终态集合、是否可焚、升级基准、`consumed()` 判定，一处定义。
2. ack 改为认领（不焚）+ 冻结升级（`base=max(created,acked)`，`DIA_MSG_ACK_HOLD_MS`）。
3. `burnTerminal` want 收敛为 `closed`；新增 `dia msg burn <id>`。
4. `dia in` 默认隐藏 acked（`--include-acked`）。
5. 指标：`claimed_but_not_closed` 进 doctor/stale。

**迭代 2 · exposed 与可观测**
6. `markExposedOnly()`（幂等、不写 delivered）。
7. `src/expose-scan.ts` + 触发点 + 降级 + `DIA_EXPOSE_SCAN` 开关 + doctor 探针。
8. `dia msg stats` 补 exposed 口径注脚。

**迭代 3 · 兼容、文档与发布**
9. `ack_kind`、旧数据只读、`DIA_MSG_ACK_BURN` 逃生开关。
10. SKILL / 两份设计文档同步；kit 升版本。
11. 0.4.0 发布 + 迁移说明。

## 8. 测试矩阵（必须）

| 用例 | 断言 |
|---|---|
| ack 后正文仍在 | `body` 未清空、`burned_at` 为空 |
| close 焚 | `body=""`、`burn_reason=closed`、`body_sha256` 正确 |
| acked 冻结升级 | 冻结期内 `escalateDue` 不选它；到期后 escalated 且**正文仍在** |
| escalated 可 ack | ack 成功、`escalated_at` 保留、事件 `claimed_after_escalation` |
| `dia in` 默认不列 acked | 无 `--include-acked` 时不计入 |
| `dia msg burn <id>` | 单条焚、其它不动 |
| exposed 扫描 | 造临时 sqlite：pointer 在当前历史 → 写 `exposed_at`；compaction 前 / 仅在 session_inbox / 会话不存在 → 不写 |
| markExposed 幂等 | 连调 3 次：文件 mtime 只变 1 次、事件只 1 条、`delivered_at` 不被写 |
| 旧数据兼容 | 无 `ack_kind` 的 acked 只读、可 show/close |
| 口径单一 | 任意状态在 TERMINAL/burn/stats/board 四处判定一致（表驱动） |

## 9. 评审来源（可追溯）

- R1 状态机 / R2 投递唤醒 / R3 实现存储 / R4 测试验收 / R5 交互与无人值守：2026-12-04 五轮 redteam，结论已并入本文 §2–§5。
- R6 exposed：否决方案 A；证据 `kits/dia-msg/opencode/dia-inbox/server.ts`（每 step 执行）、`src/collab.ts:220-227`（3s 锁）、`markExposed` 非幂等 + 污染 delivered。
- R7 ack：4 个焚正文入口、5 套终态口径、309 条存量无需迁移、`dia in` 重复吐正文、缺单条 burn、发布走 0.4.0。

## 10. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 扫描器误判（compaction 未处理）→ exposed 高估 | `seq > last compaction` 判据 + `exposed_rate > deliver_rate` 时告警 |
| DB 改名 → 静默 0 | doctor `collab.expose_scan` 探针 |
| 正文长期保留 → 磁盘增长 | `DIA_MSG_BODY_RETENTION_MS`（90d）+ `analyze-storage` 输出可回收费 |
| 语义变更破坏旧脚本 | `DIA_MSG_ACK_BURN=1` 恢复旧行为 + 0.4.0 CHANGELOG 明确迁移段 |
| 回滚 | 各迭代独立 commit；回滚后已写 `exposed_at` 不清除，统计按 `--since` 窗口隔离 |
