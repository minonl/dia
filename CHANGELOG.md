# Changelog

本项目未发布版本之间的变更按时间倒序记录（发布历史见 `git log --oneline --grep 'chore(release)'`）。

## Unreleased

### fix(doctor): :bug: 新增 collab.api_first_attempt 检查（opencode-api 首投健康度）

- 数据源 `collab/log/deliver-YYYYMMDD.jsonl`（按 UTC 日命名）的 `attempt===1` 行；**告警看最近 24h**，近 7d 作背景。
  硬错误 `E_API_SPAWN` 出现 ≥1 次即 warn（不被成功率稀释）；软失败（`E_API_BUSY`/`E_API_OFF`/`E_NO_CHANNEL` 不计）
  可控样本 n≥5 且 ok 率 <80% → warn；样本不足/0 样本 → ok 但 detail 写明。
  `DIA_API_FIRST_ATTEMPT_MIN` 可调样本下限。`dia-msg` 未启用跳过；`--core` 自动排除 `collab*`。
- 背景：12-28~31 dws-hub 服务 PATH 缺 opencode → 每条 `dia msg send` attempt-1 全 `E_API_SPAWN`，而
  `msg-upkeep` job verdict 仍 `ok`、`dia doctor` 看不到。测试 `tests/doctor-api-first-attempt.test.ts`。
- CHANGELOG 顺手归位：把此前堆在 Unreleased 的 0.11.2 / 0.11.3 条目切到各自版本段。

## 0.11.3 — 2026-12-31

### fix(msg): 无 session 登记的 ses_* 会话也能被投递/重投（修 dws-hub 订阅会话 75 条通知 0 送达）

- `apiEligible`：没有会话登记记录（host 未知）的 `ses_*` 不再直接判 `E_NO_CHANNEL` → 先按 id 试
  opencode-api（真实存在性由 200/404 裁决）；host 已登记且非 opencode（claude 等）照旧不可用。
- `retryDue` 扫描范围 = 登记会话 ∪ 所有 `ses_*` 收件箱（旧逻辑只遍历 listSessions() ⇒ 无登记会话的消息
  永远轮不到重试；`ses_da21…`「汉卿 开通设计 review」75 条订阅消息 0 送达、54 条被孤儿循环判 escalated）。
- 孤儿 escalated 分支收窄为「仅 API 通道不可用（off 等）时」的兜底；auto 模式下不存在的会话由
  API 404 → attempts 耗尽 → `exhaustMessage`（exhausted_at + 回执）明确收敛。
- 测试：msg-api / msg-burn / msg-queue-unfreeze 断言更新 + 新增「无记录 ses_* 走 opencode-api」用例。

## 0.11.2 — 2026-12-31

### fix(msg): opencode 二进制解析 + inbox PATCH 原地 promote + 准点 promote（dws-hub 通知不再 5–10 分钟才被处理）

- `deliverViaApi` / `promoteInboxViaApi` 解析 `opencode` 不再依赖调用方 PATH：按 PATH → 常见安装位置
  （`~/.opencode/bin`、`~/.yan-agent/bin`）兜底、优先真二进制（跳过凭据包装器软链）。
  修 dws-hub launchd 服务极简 PATH 下 `dia msg send` attempt=1 必 `E_API_SPAWN`（2026-12-28 起全部）→
  只能等 5 分钟一次的 `msg-upkeep` 重试。
- promote 改走 opencode 2.7 inbox API：`PATCH /api/session/:sid/inbox/:inboxID {"delivery":"steer"}`（原话
  「Steering wakes session execution」）原地唤醒已入队那条（`message_id` 即 inbox item id），不再另发
  第二条 prompt steer —— 修「queue 副本 + steer 副本都会物化」的重复投递；PATCH 失败回退 prompt-steer。
- notify 的 promote 窗口默认 300s → 60s；入队成功即起 detached `dia msg promote-soon <id>` 准点唤醒
  （不再等 `msg-upkeep` 300s 节拍，实测 dws-hub 通知创建→会话可见 median 8.8min / p90 10.8min）。
  `DIA_MSG_PROMOTE_AFTER_MS` 仍可覆盖；`--no-wake` 不参与。
- 测试：`tests/msg-promote-inbox.test.ts`（PATCH 行/无第二条 prompt/message_id 保持/已消费不动）；
  更新 msg-queue-unfreeze 既有断言到新契约；guide/msg + msg --help 同步（默认 60s + 原地 steer）。

## 0.10.0 — 2026-12-29

### feat(kit): clean-slice kit（通用切片委托 + 默认团队协议）

- 新增内置 kit `kits/clean-slice@0.1.0`：最小 `dia-slice-worker` subagent agent（无 persona 规则）+
  `clean-slice` 协议 skill（三例外默认委托 / brief 四件套 / 总-分校验 / solo 显式 / 宿主降级）+ 知识页；
  persona 订阅 `clean-slice@>=0.1.0` 即可共享；worker 渲染到 `~/.config/opencode/agents/dia-slice-worker.md`，
  skill 软链到 opencode / agents / dsh skill 目录
- kit 升级修复：产物当前内容匹配同 kit 任一版本 `kit.lock` 记录 → 视为 dia 托管（升级/回滚/同版本刷新
  自动备份后覆盖，避免 `files` 目标升级 `E_CONFLICT`）；用户手改（哈希不匹配）仍拒绝、`--force` 可覆盖；
  `kit remove` 同路径按所有版本 lock 汇总判定，升级后不再误报 `skipped`
- 文档：`docs/clean-slice-kit.md` + `docs/kit-layer.md` 进度 + `docs/kit-install.md` 升级/手改口径；
  新增 `tests/clean-slice-kit.test.ts`（升级/dry-run/回滚/同版本刷新/手改/跨 kit 冲突/remove）

### feat(wt): route 组织仓输出改为 h5-bot review（禁止 owner 自合）

- 组织/团队仓（verdict=mr）输出改为 MR + h5-bot review：`reviewer=h5-bot` / `@h5-bot review` → lgtm →
  作者整行 `@h5-bot mergeme`；h5-bot 未覆盖或不可用 → 人工 LGTM + `@bot mergeme`；**禁止 owner 自合**（2026-12-28）；
  个人仓 owner 自合与退出码 0/1/2 保持不变
- 信息不足（unknown）分支同步提示新通道；修复该分支 unquoted heredoc 中 `` `direct` `` 被 shell 执行
  （stderr 噪音 + 文本缺字），回归断言覆盖字面 `direct` 与 stderr 无噪音
- 同步 usage / tab 帮助 / `docs/guide/wt.md`（重新生成 `guide.gen.ts`）/ `docs/worktree.md` /
  `kits/git/knowledge/worktree-forms.md`；`route.test.sh` 新增 h5-bot / 禁止自合 / 反引号回归断言

## 0.9.2 — 2026-12-28

### fix(wt): 私有词表按「基线树是否已存在」分级（既有标识仅告警，新引入仍阻断）

- 背景：私有词表（#261）原为公开仓防复发而设，命中即阻断、任何文件类型不豁免；但守卫经
  `dia wt adopt` 全局装到所有仓，词表也是用户级全局 —— 内部仓里满地都是的内部标识（仓库名/域名）
  一旦出现在被修改的行里就硬拦（编辑既有行也算新增行；词表因此被反复删词：2026-12-10 就删过 3 个
  false-positive token），用户只能 `DIA_SENSITIVE_FILE=/dev/null` 拆掉整层防护
- 现按 token 判定：**默认分支（mainline）merge-base 基线树已存在该 token → 仅告警（不阻断）**；
  **基线树不存在 → 阻断**（本次新引入的 token，公开仓防复发主路径不变）
- 判定基线用默认分支的 merge-base，不用推送 range 基线（后者可能是 feature 分支已推送的旧提交，
  #282 增量推送场景下会把分支自有 token 误当既有标识）
- 基线不可解析（浅克隆/无默认分支/空树兜底）→ 按「不存在」处理（fail-closed）
- 红队加固：token trim 改 POSIX `[[:blank:]]`（BSD sed 的 `[ \t]` 会剥掉字面 `t` → 子串误匹配降级）；
  同行多 token 任一为「新 token」即阻断（不被排在前面的既有 token 掩蔽）；临时词表文件 `umask 077` + EXIT trap 清理；
  基线存在性检查加 `-I`（不匹配二进制，与 diff 扫描口径对齐）
- 钩子模板变更 → `guard-version: 5`（升级后 `dia wt adopt <repo> --apply` 刷新钩子副本）
- 回归：`adopt.test.sh` 新增「基线已存在 token → 仅告警不阻断」「同行既有+新 token 仍阻断」「token 首尾含 t 不被 BSD sed 截断」；#282 反例改用新 token 仍阻断

## 0.9.1 — 2026-12-24

### fix(msg): opencode 空闲会话不收 notify / reply 的唤醒修复

- **reply 改为唤醒**：`dia msg reply` 答的是对方的问题，等答复的一方可能已空闲；`kind=reply` 按 kind 规则 `resume:true`
  （`--no-wake` 可显式压制）。修复「worker 发 question → coordinator reply → worker 永远收不到」的断链
- **notify 传 `delivery=queue`**：opencode prompt 的 `delivery` 默认 `steer`（中途插话）；只入队必须显式传 `queue`，
  否则目标忙会被中途塞入、目标闲的 pending steer 又无法再 steer（只能人工 queue→steer 触发 wake）
- **队列解冻修复**：入队未消费的 notify 在 promote 窗口内不再重发 `resume:false`（旧逻辑每 5min 重投、20min 刷爆
  attempts，永远到不了 30min promote 窗口）；默认 promote 窗口 30min→5min（唤醒类仍保留 10min 宽限等
  exposed 扫描，避免重复投）；promote 后落 `promoted_at`、`wake_by=promote`，后续重投沿用 wake；
  显式 `--no-wake` 不参与自动 promote；已入队 notify 不再被 attempts=3 提前判死
- **msg-upkeep 定时任务修复**：`resolveOnPath("opencode")` 优先非软链真二进制并兜底 `~/.opencode/bin`，
  把 apiBin 目录前置进 job PATH，登记 cmd 与当前口径不一致会重装（原任务 PATH 缺 `~/.opencode/bin` →
  自 12-04 起每次重投都 E_API_SPAWN）；`api_delivery` / 投递日志记录 `delivery` 便于排查
- 回归：`msg-api-auto-wake`（reply 唤醒 / delivery 断言）、`msg-queue-unfreeze`（窗口内不重复投 / 超窗 promote /
  重投沿用 promote / --no-wake 不 promote）、`msg-wake-gate`（reply 走 tmux）、`collab-observer-job`
  （resolveOnPath 真二进制优先 / 旧 DIA_MSG_API_BIN 触发重装）；`scripts/msg-e2e.mjs` 改按 `delivery=queue`
  断言并在空闲边界物化；guide/SKILL/help 口径同步

## 0.9.0 — 2026-12-15

### fix(job): `job adopt` 支持登记任意 systemd unit（#273）

- 旧实现把参数当 name 拼 `local.dia-job-<name>.service`，探测不到真 unit；传 `x.service` 时还会把
  `.service` 当后缀剥掉、注册出名为 `service` 的脏键（`list` 显示 absent/not-running，误导）
- 现在接受完整 unit 名（`dws-hub.service` / `dws-hub.timer`）或 `--unit <unit>` / `--label <label>`：
  登记键 = unit 去后缀，`label` 不带后缀（`list`/`status`/`selfcheck` 按真 unit 探测）；
  非法名字 fail-fast（不再写脏键）
- 红队加固（两轮）：`.socket/.path/.mount/…` 等后缀同样按完整 unit 处理；选项缺值 fail-fast（原 `shift 2`
  缺值会死循环）；`--unit/--label` 可单独使用；`--label` 在 systemd 下明确报错（不再静默吞）；
  `.timer` 与 `--type` 冲突报错、`type` 按后缀回填；`status`/`doctor` 改用 registry label 探测真 unit；
  `uninstall` 对 adopted 条目只删登记（不再可能删掉对方 unit）；adopt 覆盖非 adopted 条目需 `--takeover`
- 回归：`packages/job/tests/linux.test.sh` 新增 adopt 组（完整 unit / socket / timer / `--unit` 单独用 /
  缺值不死循环 / status / doctor / takeover / uninstall adopted），Linux 上 84 条全绿；
  macOS 上 `com.x.y`、含空格、`@`、非 ASCII 的 label 行为与旧版一致（无回归）
### feat(wt): `prune-merged --remote` —— 给「远端分支清理」一个正规出口（#316）

- `dia wt prune-merged --remote [--apply] [--no-fetch]`：删「已并入 `origin/<default>`」的**远端**分支
- 走 GitLab API（`glab api -X DELETE projects/…/repository/branches/…`），**不经过 push** →
  不受主 checkout 的 push 闸影响；缺 `glab` 时明确报错，不静默跳过
- dry-run 默认，逐条给最后合并提交（可恢复依据）；保护默认分支与 `--protect` 名单
- 兼容 bash 3.2（不用关联数组），macOS 自带 bash 可直接跑
- 红队加固（两轮）：候选改用 `for-each-ref refs/remotes/<remote>/`（`origin/HEAD` 不再变成假候选 `origin`）；
  删除前逐条核对远端真实 SHA（陈旧跟踪引用 / `--no-fetch` / single-branch 时不删，防丢新提交）；
  远端模式只接受**远端跟踪基线**（`--base main` 自动转 `origin/main`，避免「本地已合并」误删）；
  默认保护名单不可被 `--protect ''` 清空；仍被 worktree 占用的分支也保护；只扫 base 所属 remote（多 remote 不串味）；
  `glab` 调用前 `cd` 到目标仓（host 由 cwd 决定，`--all` 不会打到别家 host）；`--quiet` 在 `--all` 下带仓库前缀；
  本地模式去关联数组（bash 3.2 可用）
- CI：新增「跑 `packages/wt/tests/*.test.sh`」步骤（此前这些回归**没有任何 CI 覆盖**）
- 回归：`prune-merged.test.sh` 45 条（含 origin/HEAD 假候选、陈旧 ref 不删、worktree 保护、多 remote、
  `--protect ''`、真删后 bare 校验）；bash 3.2 下同样全绿

### feat(wt): 主 checkout 的 push 按目标 ref 判定（#316）

- 钩子改为**先读 stdin 再看目标 ref**：`pre-push` 原来在 `is_main` 时无条件 `exit 1`，
  连"删远端已合并分支"都拦（实测 14 天 251 次真实 push 里，主 checkout 仅 13 次：11 次 `--delete` + 2 次 release 分支）
- 新默认 `guard.mainCheckoutPush=refs`：只拦 protected 分支（含自定义 `defaultBranch`）与 **tag 推送**；
  `--delete`（含删 tag）与 feature/release 分支放行；`block-all` = 主检出只读（**含 `--delete`**），
  `off` 只关推送闸（protected 与敏感扫描仍生效）
- 红队加固（两轮对抗 review）：
  - 读不出/值非法 → **fail-closed 到 `block-all`**，且告警只在「pre-push + 主 checkout」真正生效的场景打
  - `adopt --apply` / `doctor --fix` 改为**读-合并-写** config（保留 `guard.*` 与未知键；顶层非 dict 先归零）
  - 修 bash 3.2 空 stdin（`Everything up-to-date`）的 `unbound variable` 硬失败
  - 修 **`$var` 后紧跟全角括号**（`（`/`）`）在 bash 3.2 + UTF-8 下被吞进变量名的 pre-existing 崩溃 ——
    stock macOS 上 `dialect adopt --apply` / `doctor` 原本 rc=1，直接破坏「升级后刷新钩子」这条路径
  - `config.defaultBranch` 缺失时按 git 事实兜底（`origin/HEAD` → 本地 `main`/`master`），仍解析不出则告警
- 钩子体 → `guard-version: 4`（升级后 `dia wt adopt <repo> --apply` 刷新）
- 回归：`adopt.test.sh` 覆盖 feature 放行 / `--delete` 放行 / tag 拦 / protected 拦 / `block-all` / `off`

### fix(wt): pre-push 敏感扫描按「更近基线」取范围（#282）

- **rebase 后 force-push 不再把 main 已有历史当新增扫**：原实现以 remote sha 为基线（`$wt_rs..$wt_ls`），
  rebase 后该基线退化为「远端旧提交」，range 变成整条分支 → 命中 main 上既有的词表 token（本仓常见），
  推送被误阻断，用户被迫 `DIA_SENSITIVE_FILE=/dev/null` 降级（误报反而拆了这层防护）。
- 现取两个候选基线的**更近者**：① `merge-base(HEAD, 默认分支)`（修 rebase/force-push 误报）；
  ② `merge-base(HEAD, 被推送远端 ref)`（增量 fast-forward、推到 release/共享分支时不重扫已发布历史）。
- **基线不可解析不再静默降级**：浅克隆 / 无默认分支 / 悬空 `origin/HEAD` 时先退回远端 ref、再退回整条分支
  （空树 diff）+ stderr 提示 —— 宁可多扫不漏扫（红队 P0：原写法会只扫 tip 而漏掉历史里的 token）。
- 默认分支解析改用 `adopt` 写入的 `config.defaultBranch` 优先（不受 `fetch --prune` 影响），其次 `origin/HEAD`、
  远端/本地 `main`·`master`。
- 钩子体变更 → `guard-version: 3`；**且改成只升不降**：旧版 dia 跑 `adopt --apply` / `doctor --fix` 时，
  现存钩子版本更高会告警并保留原钩子（红队 P2：否则会把修复静默改回旧行为）。
- 回归（`packages/wt/tests/adopt.test.sh`）：rebase 后 force-push 不误报；无 `origin/HEAD` + 非 `main` 默认分支
  + 非 tip 提交的 token 仍被扫到；增量 ff 推送不重扫已推送历史；D21 用例不再写死版本号 / 不再空值假绿。

### fix(persona): 只读模式不再打印「access: 追加 N 条」（#294）

- `persona render --check` / `persona update --dry-run` / `persona add --dry-run` 输出改为
  `access: 将追加 N 条（跳过 M）→ <root>（dry-run，未写盘）`，避免「只读模式却在陈述写动作」的误导

## 0.8.0 — 2026-12-14

### feat(msg): 投递实况探针 + 真 server 零模型 e2e + 收工闸门接线

- **`dia msg probe [<id>|--session] [--json]`**：只读探针，一次查宿主 `session_inbox` 与 `session_message`，
  输出 `consumed / inbox_resident / exposed / absent` 四态 + 证据 + 下一步；DB 缺失/查询失败显式 `skipped`。
- **`dia msg status`** 增加「投递实况」行（不再把「入队」读成「送达」）。
- **`doctor` 新增 `collab.queued_unconsumed`**：仍在宿主收件箱、从未物化的消息聚合。
- **`scripts/msg-e2e.mjs`**：真 `opencode serve` + 零模型端到端（send → inbox 1 行 → 触发落地 → 历史 1 条 → expose 标记），
  三态退出码 10 环境不可用 / 11 契约漂移 / 12 dia 坏了；`.github/workflows/msg-e2e.yml` nightly + 手动。
- **SKILL 收工清单**加 `dia msg stale --check`；`notified=... (queued)` 后追加「未唤醒/未消费」提示。

## 0.7.0 — 2026-12-08

### feat(msg): 升级内部摘要（不外发）+ exposed 终态回填

- `escalateDue` 升级时写 `escalation.notice` 事件（记录该催收件人/发送方，**不外发**）。
- `upkeep` 生成 `state/escalation-digest.json`；新增 `dia msg digest [--json]` 查看「谁该被催」。
- exposed 扫描不再跳过终态消息（closed/replied 也回填），统计口径统一；归档消息仍跳过。

## 0.6.0 — 2026-12-07

### feat(msg): 升级只催「需要动作」的消息；默认收件箱过滤 FYI 噪音

- `escalateDue` 跳过 `notify`（除非 `requires_reply`）：升级 = 催办，FYI 不该进催办列表
  （2026-12-07 实测：896 条 escalated 里 886 条是 notify，把真待办淹没了）。
- `dia in` / `dia msg inbox` 默认不列「已升级的 notify」；`--include-fyi` 才看。
- 存量清理建议：`close --reason no-follow-on` 收掉历史噪音（正文会焚，可先备份）。

## 0.5.1 — 2026-12-07

### fix(msg): exposed 扫描的 id 正则漏了连字符

消息 id 实际是 `m-mx8ocwxe-6f1417`（含连字符），正则只吃到 `m-mx8ocwxe`，与收件箱文件名对不上 ⇒
`exposed` 恒为 0（0.5.0 实测真库 29 条 pointer、标记 0）。改为 `/id=(m-[a-z0-9-]+)/g`。

## 0.5.0 — 2026-12-07

### feat(msg): exposed 扫描 + 老化回收/归档（语义 v2 迭代 2/3）

- `exposed` 自动采集（方案 B）：读 opencode 的 `session_message`（只取 `seq > 最后一次 compaction` 的
  `type='user'` 消息），命中指针 id 才写 `exposed_at`；`markExposedOnly` 幂等且不再污染 `delivered_at`。
  触发：`dia msg upkeep` 与 `dia in`；失败一律降级 `skipped`（`dia doctor` 的 `collab.expose_scan` 可见）。
- 老化阶梯：超 `DIA_MSG_BODY_RETENTION_MS`（90d）焚正文并置 `expired`；
  超 `DIA_MSG_ARCHIVE_MS`（365d）打 `archived_at`，默认列表/统计不计入（`--include-archived` 可查）。
- 语义见 `docs/design/msg-semantics-v2.md`。

## 0.4.0 — 2026-12-07

## 0.4.0 — 2026-12-07

### feat(msg)!: 语义 v2 —— ack 认领、只有 close 焚、escalated 可见可认领

⚠️ **行为变化（breaking）**：

- `dia ack` 不再焚正文：ack = **认领**，正文保留；升级时钟从认领时刻重新计
  （`DIA_MSG_ACK_HOLD_MS`，默认 4h）。**只有 `dia close` 才焚正文**。
- `dia reply` 不再焚原消息正文（回复即处理证据）。
- 超时升级（`escalated`）不再焚正文；`escalated` 重新出现在默认收件箱，并允许 `dia ack` 认领。
- 批量 `dia msg burn` 只收 `closed`；新增 `dia msg burn <id>` 单条止血。
- `dia in` 默认不列已认领（`acked`）的消息，需要 `--include-acked`。
- 新增指标 `claimedNotClosed`（认领未完结）→ `dia msg stale` 与 `doctor collab.claimed`。
- 口径单一化：`src/msg-semantics.ts` 统一 OPEN/FINAL/BURNABLE、消费判定与升级基准。

**迁移**：存量 acked 数据无需回填（`state=acked` 现为 0）。老脚本依赖「ack 即焚」时设
`DIA_MSG_ACK_BURN=1` 恢复旧行为（默认关闭）。设计见 `docs/design/msg-semantics-v2.md`（含长期不 close 的老化阶梯）。

## 0.3.6 — 2026-12-04

## 0.3.6 — 2026-12-04

### feat(msg): 卡住的待办可观测

- \`collab.stalePending()\` + \`dia msg stale [--older-than-min N] [--json] [--check]\`：非终态、从未消费
  （无 \`delivered_at/exposed_at/acked_at\`）且创建超阈值（默认 30 分钟，\`DIA_MSG_STALE_MS\` 可调）；\`--check\` 有卡住即 exit 2。
- \`dia doctor\` 新增 \`collab.stale\`：有卡住即 \`warn\`，带条数与最老时长。

## 0.3.5 — 2026-12-04

### fix(msg): 调度、状态与数据保护（#295 / #296 / 队列冻结）

- **#295 `msg-upkeep` 定时不可靠**：`ensureTask` 生成 cmd 时钉 `PATH` 与 `DIA_MSG_API_BIN`（绝对路径），
  launchd/cron 下不再因为找不到 `opencode` 而 100% `E_API_SPAWN`；老注册缺钉会被判定需重装。
  新增 `observer.jobState()`（登记 ≠ 载体在位），`dia collab status` 如实输出 `msg-upkeep` 状态，
  `dia doctor` 增加 `collab.upkeep` 检查。
- **#296 未送达的消息被焚正文**：`burnTerminal` 跳过 `state=escalated && !injected_at`，并记 `kept_undelivered`。
- **队列解冻**：`retryDue` 不再把 `injected_at` 当终态 —— 入队后超过 `DIA_MSG_QUEUE_GRACE_MS`（默认 10 分钟）
  仍无 `delivered_at/exposed_at/acked_at` 视为「未被消费」并重投；非唤醒类消息入队超过
  `DIA_MSG_PROMOTE_AFTER_MS`（默认 30 分钟）仍未消费则本次强制 `wake=true`。
  已消费的消息永不重投。
- **孤儿收件箱**（收件会话无记录）：不再「焚正文 + state 仍 pending」，改为收敛为 `escalated` 并保留正文。

## 0.3.4 — 2026-12-04

### feat(msg): 唤醒闸门 —— 「是否唤醒」在选通道之前算一次（tmux/ACP 不再无条件唤醒）

⚠️ **行为变化**：以前只有 `opencode-api` 通道按 kind 决定 `resume`，`tmux` / `ACP` 两条通道**无条件唤醒**
（tmux 注入末尾 `send-keys Enter` 会提交、ACP 会跑完整一轮）——本机 0 pane / 0 acp_cmd 掩盖了这个语义分裂，
换台机器就是「`notify` 也烧 token」。现在：

- `notify()` 在**选通道之前**算一次 `decideWake`（显式覆盖 > `--requires-reply` > kind），把 `wake` 传给所有通道；
- `wake === false`（notify / reply）：**跳过 tmux 与 ACP**，继续走 `webhook → opencode-api(resume:false) → mailbox`；
- `wake === true`（question / handoff / `--requires-reply` / `--wake`）：优先级照旧 `tmux → ACP → webhook → opencode-api → mailbox`；
- 跳过必须可解释：新增事件 `inject.skipped`（`transport=tmux|acp`、`skip_reason=kind`、`wake_by=…`），
  `dia msg status` 的时间线里也能看到 —— **有 pane 却没走 tmux 不等于通道坏了**；
- 测试：`tests/msg-wake-gate.test.ts` 五个用例（pane/notify 不注入、pane/question 注入、acp/notify 不 spawn、
  acp/handoff 仍 spawn、`--wake` 覆盖 notify 放行 tmux）。原有 tmux/ACP 用例改为显式 `--kind question|handoff`（意图未变）。

### feat(msg): `E_API_BUSY` 后的短重试 `dia msg retry-soon <id>`（question/handoff 不再等数分钟）

- 只对**需要唤醒**的消息生效：`opencode-api` 返回 `E_API_BUSY` 且 `decideWake===true` 时，起一个 detached 短重试；
- 节奏：15s → 30s → 60s（各自 ±20% jitter），最多 3 轮、总 TTL 120s；成功即写 `inject.verified` + `injected_at` 并退出；
- 单条消息一把锁 `collab/deliver/retry-<id>.lock`（O_EXCL + pid 存活判定），防 `dia job` 与 `send` 同时拉起两份；
  进程形态照抄 `startAcpNotify`（detached + 日志 `collab/deliver/api-retry-<id>.log`，逐轮一行）；
- **不与 `dia job` 双打**：真正投递走 `collab/deliver/deliver-<id>.lock` 的 delivery claim（`retryDue` 与 `retrySoon` 共用），
  拿不到就跳过；`retrySoon` 每轮 sleep 后重读 `injected_at`，已送达即退出。**刻意不用** `retry-<id>.lock` 让 job 跳过 ——
  那会让 job 被「正在 sleeping 的短重试」饿死 120s；失败消息交回常规重试链路；`notify`/`reply` 忙时**不拉任何进程**（保持安静）；
- 事件：`inject.retry_soon`（调度一行 + 每轮一行，失败带 `error_code`）；
- 可调：`DIA_MSG_RETRY_SOON_SCHEDULE`（逗号分隔 ms，测试用）/ `DIA_MSG_RETRY_SOON_TTL_MS` / `DIA_MSG_RETRY_MAX_ATTEMPTS`；
- 测试：`tests/msg-retry-soon.test.ts`（先 409 后 ok 的成功路径 + 事件顺序、用尽 3 轮上限不越界、notify 忙 0 次 spawn）。

### fix(msg): #290 —— thread 满 3 次往返时 `reply` 明确拒绝（exit 2 + 指引），新增 `--new-thread`

- 以前满 3 次往返的 thread 上 `dia msg reply` 被拒，但退出码混在 22 里、stdout 没有明确指引，发送方会以为「已经回复了」；
- 现在：**exit 2** + stdout 中文指引「该 thread 已满 3 次往返，请新开线程或转人工（可加 `--new-thread` 自动续）」，
  不打印任何形似成功的摘要，不产生 `replied` 事件、不落新消息（拒绝发生在写之前）；
- 新增 `--new-thread`：满时自动新开线程（subject 前缀 `续 <原 thread id>`，`hops` 归零，
  `refs.continued_from=<原 thread>` / `refs.continued_from_msg=<原消息>`），原消息仍标 `replied`；
- `dia msg status` 增加 `thread`(id#seq) / `refs` / `续接自=<原 thread>`，续接关系可直接读出；
- 测试：`tests/msg-reply-thread-full.test.ts`（满 thread 直接 reply → exit 2 + 无 replied 事件；`--new-thread` → 新 thread + refs 指回）。

### chore: 上轮 P3 两条

- `dia postinstall` 的升级迁移摘要现在也**打印备份目录**（`<data>/backups/render-<ts>/`）——
  自动重渲染会覆盖宿主产物，备份目录是唯一能回滚的东西；
- `docs/guide/msg.md` §2 的等价命令列补上 `dia msg status`，并同步唤醒闸门 / 短重试 / `--new-thread` 的说明（`bun run guide:gen`）。

### fix(msg): P1/P2 —— 急消息不再因 attempts 上限躺死；job 与短重试不再双投

验证位对 #291 的复核结论（两条都是真问题）：

**P1（急消息永久躺死 + 正文被焚）**

- `retryDue()`：**需要唤醒**的消息（question/handoff/`--requires-reply`/`--wake`）改为**按时间 TTL 重投**
  （默认 4h，`DIA_MSG_TTL_MS` 可调），不再受 `attempts>=3` 约束；退避封顶仍是 600s。
  `notify`/`reply` 保持 `attempts<3` 的预算口径。修复前：接收方忙 3 轮（约 1.75 分钟）后 `dia msg retry`
  输出 `(nothing to retry)`，即使对方已空闲也永远不再投。
- **放弃可见**：任一比例用尽（次数 / TTL）→ 事件 `inject.exhausted`（`attempts`/`last_error`/`exhaust_reason`/`ttl_ms`）
  + 消息字段 `exhausted_at`/`exhausted_reason`，`dia msg status` 显示 `exhausted=1(ttl|attempts)` 并给出抢救命令
  + 给**发送方**发一条 `kind=notify` 的「[未送达] …」回执（`refs.exhausted_notice` 防套娃）。
- **未送达不焚正文**：`escalateDue()` 焚正文前判断 `injected_at` —— 从未送达的消息只标 `escalated`、正文保留；
  已送达过的仍按原逻辑焚（`burn_reason=timeout`），避免「没送到 + 30 分钟后正文没了」无法抢救。
  另外：未送达但已 `escalated` 的唤醒类消息仍继续重投到 TTL（升级只是催人，不等于送达）。

**P2（job 与短重试双投）**

- 新增**投递互斥** `collab/deliver/deliver-<id>.lock`（`withDeliveryClaim`，O_EXCL + pid 存活判定）：
  `retryDue()` 与 `retrySoon()` 在**真正投递**这一步共用它，拿不到就跳过 → 同一条消息只会产生 1 次
  `inject.verified`（反证：临时关掉 claim 时用例立刻变成 2 次）。
- `retrySoon()` 每轮 sleep 之后**再读一次** `injected_at`（已送达就退出），不再只看入口那一瞬。
- 没有用 `retry-<id>.lock` 去「跳过 job」：那会让 job 被一个正在 sleep 的 short-retry 饿死（最长 120s），
  又回到 P1 的「急消息等死」；真正需要互斥的是投递动作本身，不是排队状态。

测试：`tests/msg-retry-drain.test.ts`（question 连续 409 ≥3 次后 `dia msg retry` 仍能投递成功；
一直 409 到 TTL → `inject.exhausted` + `status exhausted` + 发送方回执 + 正文仍在；
已送达升级仍焚正文；`dia msg retry` 与 `retry-soon` 并发 → 恰好 1 次 `inject.verified`；
两个 `retry-soon` 并发 → 第二个 `E_LOCKED`）。`tests/msg-burn.test.ts` 的升级用例补充「未送达不焚」守卫断言。

### fix(guide): 升级迁移（`postinstall`/`update` 重渲染）+ msg 唤醒说明 + `--help` 同源 + 二级命令自检

验证位对 PR #289 的阻塞项修复（agent md 注入索引块后，存量安装一升级 `--check`/`verify` 就红）：

- **升级迁移（选了 A：保持 `--check` 严格）**：`src/persona.ts` 新增 `migrateRendered()`
  —— 对 `active.effective(id)` 能解析的 persona 先 `render --check`，有漂移才真渲染（写前照例备份），
  `ok` 时不写盘，单条失败只记 error 不抛出。
  - `dia postinstall` 末尾执行（npm 全局装完自动跑；失败只告警、退出码恒 0）；
  - `dia update` 在 npm 安装成功后**显式调用新装 CLI 的 `postinstall`**
    （当前进程还是旧代码，用旧代码重渲染等于没迁移；npm 12 默认拦安装脚本，这里补跑）。
  - 本机实测：`dia persona render dabo --check` 迁移前 `drift 1 changed` exit=1 → 迁移后 `ok（无 drift）` exit=0；
    `dia persona verify dabo` `MISMATCH` → `ok`；连跑两次渲染 sha256 不变（幂等）。yan / dia-evoler 同样收敛。
  - 测试：`tests/persona-migration.test.ts`（旧产物→先断言 check 红→postinstall→check 绿 + verify ok +
    字节稳定 + 无漂移时不打印 + lock 损坏只告警仍退出 0）。
- **guide msg 补「什么时候会唤醒对方」**：kind→唤醒策略（question/handoff 立即唤醒、notify/reply 只入队、
  `--requires-reply` 隐含唤醒但不改 kind、`--wake/--no-wake` 显式覆盖）、忙时排队与 `E_API_BUSY` 退避、
  `dia msg status`/`trace` 与 `notified=(woken|queued)` 读法、通道顺序与 mailbox-only 的结论（急事用 question/handoff）。
- **`dia msg --help` 与 `dia msg` 同源**：新增 `packages/cli/src/msg-help.ts`（`MSG_HELP` 单一定义），
  `msgCli` 与 `HELP_TEXTS["msg"]` 都引用它 —— 修掉 `--help` 比无参输出少 `msg status`/`--wake`/`opencode-api` 的陈旧；
  测试直接比对两侧输出逐字节相同。同时把 `dia --help` 里 `msg`/`wt`/`job` 的用法行补全（status/wake/adopt/logs）。
- **命令自检下沉到二级子命令**：`tests/guide.test.ts` 现在要求「一级+二级 token 出现在同一行用法」，
  并补反向用例（`msg bogus-sub` / `persona bogus-sub` 必须失败）—— 该检查当场抓出 `msg status`、
  `wt adopt`、`job list/logs` 三处 `dia --help` 陈旧行并已修。

### feat(guide): agent 使用入口 —— `dia guide` + `dia capabilities`（装完就能自己查）


问题：装完 dia 后，agent 想知道「跨会话消息 / worktree 纪律怎么用」时，只能 grep `dist/cli.js`
或读 `src/*.ts`（实测发生过）。dia 有 45+ 篇 docs，但没有「任意 cwd、一条命令、一屏」的选择器。

- **L1 `dia guide [<topic>] [--json]`**：内容源 `docs/guide/*.md`（index/msg/wt/wb/kb/persona/job，
  front-matter `title`/`when`/`commands`）。`dia guide` 打印 ≤60 行场景索引；`dia guide msg` 打印主题全文；
  `dia guide --json` 给 `{schema, version, topics, actions}`。内容**打进 bundle**（`packages/cli/src/guide.gen.ts`），
  离线可用、不读运行时仓库路径。
- **L2 `dia capabilities [--json]`**：单一元数据表 `packages/cli/src/capabilities.ts`（47 条），字段
  `command/usage/when/effect(read|write|external)/docs/aliases`；`dia guide` 的 `actions` 复用同一张表（不做第二份数据）。
- **安装即发现**：`dia persona add|render` 在 opencode agent md 末尾注入固定 12 行「dia 能力索引」
  （`src/dia-index.ts`：场景 → `dia guide <topic>`、`dia capabilities --json`）。注入是渲染契约的一部分
  （install/render/verify 同一 `withDiaIndex()`），幂等、CRLF 跟随、正文逐字节不动；存量安装升级后一次
  `dia persona render <id>` 即收敛。
- **防漂移**：`bun run guide:gen` 生成、`bun run guide:check` 校验（已并入 `docs:check`）。
  `tests/guide.test.ts` 额外自检：每个 command 真在 `dia --help` 里出现、每个 `docs` 小节号真实存在、
  顶层常用命令覆盖清单不缺项。
- docs：`docs/agent-guidance.md`（问题 → 为什么是入口不是规则 → L1/L2 结构 → 防漂移 → 与 llms.txt/SKILL.md 的关系，含 Mermaid）；
  `docs/guide/` 不进人读文档菜单（入口由 CLI 提供），`llms.txt`/`docs/index.md` 加了指针。
- 兼容性说明：agent md 产物因此多一段固定块；`tests/persona*` 里「产物字节 == 源字节」的断言改为
  「去掉索引块后逐字节相等」（正文不变这一契约仍被钉住）。

## 0.3.3 — 2026-12-04

### feat(msg): 唤醒按 kind 自动 —— 发送方不再需要知道 `--wake` / 通道

- `opencode-api` 通道的 `resume` 由「显式覆盖 > kind 规则」决定（`msg-api.ts: wakeForKind/resolveWake`）：
  `question`/`handoff` → `resume:true`（立即唤醒）；`notify`/`reply` → `resume:false`（只入队，不烧 token）。
- 接收方忙（409 / `time.busy`）一律排队：记 `E_API_BUSY` + `next_retry_at`，`attempts<3` 指数退避；
  重投沿用**原消息 kind**，不会因重试把 `question` 降级成排队（反之亦然）。
- `--wake` / `--no-wake` 降级为显式覆盖（随消息持久化为 `wake:true|false`），help 标注「一般不需要」；
  send 输出区分 `notified=opencode-api(woken)` 与 `(queued)`。
- 投递日志：`collab/deliver/api-<msgid>.log`（逐次，与 acp-auto 同构）+ `collab/log/deliver-YYYYMMDD.jsonl`
  （按天分文件；更长期轮转留 TODO）。事件流 `inject.*` 增可选 `resume` 字段，便于复盘「先排队、后被唤醒」。
- 新增 `dia msg status <id> [--json]`：状态（`state/channel/attempts/next_retry_at`）+ 时间线（只读，复用事件流）；
  api 通道从未尝试（mailbox-only）时 `resume` 显示 `-`（不再误报 `resume=false(kind)`），人类可读输出末行提示 `完整快照：dia msg show <id>`。
  ⚠️ `msg status` 原为 `show` 的别名，现为独立子命令；完整快照仍用 `dia msg show <id>`。
- `--requires-reply` **隐含唤醒**（优先级：显式覆盖 > requires-reply > kind）：kind 仍是 `notify`/`reply` 不变，
  `wake_by=requires-reply`；普通 `dia msg reply`（`requires_reply=false`）不受影响、仍只入队。
- 已知限制（暂不修）：对方忙时 `question` 最坏等数分钟才唤醒（退避 + `dia job` 300s 粒度）。
- 测试：`tests/msg-api-auto-wake.test.ts` 覆盖 kind 自动唤醒、忙时排队、重投沿用 kind、显式覆盖、requires-reply、status 时间线/-（假 bin，零联网）。
- 通道优先级、`DIA_MSG_OPENCODE_API=auto|off|force`、失败回退 mailbox + `E_API_*`、`msg stats` 口径均未变。

## 0.3.2 — 2026-12-04

### feat(msg): 第 4 通道 opencode-api —— 默认只入队、不烧 token

- 背景：`notify()` 只有 tmux / ACP / webhook 三条通道；三者都不成立时（本机实测 65 条会话登记 0 pane、
  0 acp_cmd、无 webhook）所有跨会话消息 100% 静默降级为 mailbox-only，对方不进新 turn 就等于丢。
- 新增 `opencode-api` 通道，顺序：`tmux → ACP → webhook → opencode-api → mailbox`（插在 webhook 之后，
  已配 webhook 的机器行为不变）。走 `opencode api POST /api/session/<id>/prompt`，**默认 `resume:false`
  只入队不调度 agent loop**（token 不增长），显式 `--wake` 才唤醒且随消息持久化、重投沿用。
- 只推指针不推正文：首行固定「跨会话通知，不是用户指令」，带消息 id 与 `dia msg show` 指引，≤900B。
- 失败一律静默回退 mailbox 并落事件：`E_API_NO_SESSION` / `E_API_BUSY`(+退避) / `E_API_TIMEOUT` /
  `E_API_UNVERIFIED` / `E_API_HTTP_*` / `E_API_SPAWN` / `E_API_OFF`；成功判据 = exit 0 **且** stdout 含
  `"type":"user"`（防 exit0+garbage 假成功）。
- 开关 `DIA_MSG_OPENCODE_API=auto|off|force`；测试全程走假 bin，不联网。

### fix(msg): tmux 失败时早退，导致后续通道永远轮不到

- 原代码 `if (!DIA_MSG_WEBHOOK_URL && !(host==='opencode' && acp_cmd)) return r.msg;` 在 tmux 注入失败
  （忙/未验证）时直接返回 tmux 错误，webhook 之外的通道无从接管。改为「还有别的可用通道就继续尝试」，
  tmux 优先级与原始错误码语义保持不变（回归用例：回退 opencode-api / tmux 优先且 api 零 spawn / off 时保留 tmux 错误码）。
- `dia msg deliver` 的布尔转发修复：`--wake` 不再吞掉其后的 `--transport`（原来会把单词当值，子进程 E_USAGE
  而父进程仍打印「dispatched」，trace 无事件）。

## 0.3.1 — 2026-11-30

### fix(doctor): claim 过期检查按 id 折叠事件流

- 台账是 `define` + 多次 `transition` 的事件流。原实现逐行判定，导致 define 里的旧 `review_by` 永远算一次过期
  （真机：yan 已把 C-09/C-10 顺延到 2026-12-15、C-02 标 retired，`dia doctor` 仍报 3 条过期）。
- 改为按 `id` 折叠：`state` 取最后一次 transition（`retired` / `void` / `dropped` / `superseded` 跳过），
  `review_by` 取最后一次出现的值（transition 未带则沿用上一次）。
- 测试：`tests/doctor-backlog.test.ts` 新增 3 条折叠用例。

## 0.3.0 — 2026-11-30

### feat(msg): 正文即焚（burn）——正文不再常驻，元数据留作审计

- `ack` 成功后清空正文（`burn_reason=acked`）；`reply` 成功清原文（`replied`）；`close` 成功清原文（`closed`）；
  超时升级清空（`timeout`）；不可投递清空（`undeliverable`）。
- `upkeep`（每 300s 例行）开头与结尾各自动清扫一次终态正文（幂等）：重启后第一轮就把遗留的 606 条历史 escalated 清掉，
  不再依赖手动 `--apply`；`dia collab enable` 也会顺手清一次。
- 不可投递只在「完全没有会话记录 + 超过 10min 宽限期」时成立；有会话记录（哪怕进程没起）一律不焚，交给 TTL 升级兜底。
- 焚后消息保留 `burned_at` / `burn_reason` / `body_sha256`（焚前哈希）/ `body_bytes`（原长度），其余字段原样。
- 清扫留痕：一次清扫一条 `burn.sweep` 事件（`note="scanned=N burned=M"`，事件流 `MsgEvent` 新增可选 `note`），无事可做不落事件。
- `dia msg burn [--closed] [--dry-run|--apply]` 保留为手动兜底（默认 dry-run）。
- 不加密、不加依赖、不改 schema 版本；老消息（无新字段）读写不受影响。

### fix(wt): worktree 归属守卫（2026-11-30 误删事故）

- `dia wt scope` 写入 `session`（默认取 `OPENCODE_SESSION_ID` / `DIA_SESSION`）
- `dia wt list` / `status` 显示归属会话（前 8 位；非当前会话标 ⚠️）
- `dia wt clean` 对「属于其它会话」默认拒绝，需显式 `--force-other`
- `scope.writable` 不再包含 `…-worktree--*` 通配（只声明主 checkout + 当前 worktree）；
  `siblingWorktreeGlob` 仅保留为信息字段
- 测试：scope 20 / clean 26（新增归属拒绝、--force-other、同会话放行、writable 不含通配）


### feat(doctor): 升级自检（钩子模板 / persona access / --core）

- `dia doctor` 新增 `wt.hook`：已 adopt 仓的钩子副本与当前 `dia-wt` 模板版本不一致时 warn（修复：`dia wt adopt . --apply`）。
- `dia wt doctor` 新增 D21：本地钩子缺版本标记/版本过期时 warn；`--fix` 会重写钩子。
- `dia doctor` 新增 `persona.access`：源声明 `access` 但当前安装版本/lock 没合成时 warn（`dia persona update <id>`）；lock 有记录但源已移除时提示重渲染。
- `dia doctor --core`：排除 `job.*` / `collab.*`，只判升级/配置核心面（persona / kit / kb / deps / platform / wt）。

### fix(cli): persona add/render/update 的 --help 补 --rehome

- 跨 HOME 迁移实际支持 `--rehome`，但 help 没列，升级后不可发现。

## 0.2.0 — 2026-11-27

### fix(persona): access 评审第六轮（备份位置 / 产物归属 / 失败可恢复）

- **坏 lock 备份移出 persona 目录**：改到 `<data>/backups/persona-locks/<id>/dia.lock.bak-<slot>-<ts>`，
  不再被当成一个已安装版本（`persona list` 假版本、`active` 指到 `backups`、`gc --keep` 删备份）。
  历史遗留的 `<idDir>/backups/` 由 `versionDirs`/`installedVersions`/`gc`/`remove` 显式排除，`remove` 删槽位时一并清掉。
- **坏 lock 只复制不移动**：备份放在所有前置校验之后、写盘之前；安装失败时原 lock 仍在原位
  （槽位被替换成无 lock 的目录时也会写回），`remove`/重装都保留了依据。
- **`--rehome` 清理旧产物先备份再删**：删除前写到 `<data>/backups/rehome-<id>-<ts>/`；
  内容哈希与 lock 记录不一致（用户手改）时**保留不删**并告警，`renderedRetired` 记为 `{ path, kept: "user-edited" }`。
- **codex `AGENTS.md` 归属校验**：只有「当前字节 == 本 persona 旧 lock 记录的哈希」才删；
  别的 persona 写入的同名文件保留并告警「疑似非本 persona 产物，已保留」。
- **共享产物不被误删**：删除前扫描其它已安装 persona 槽位的 `dia.lock`，该路径仍被别的 persona 引用时
  （同一 codex home + 字节相同的 `AGENTS.md`）保留不删，`renderedRetired` 记 `{ path, kept: "kept-shared", by }`，
  告警「该产物被其它 persona（<id>）引用，已保留」；只对「哈希一致且无人引用」的产物备份后删除。
- **dsh profile 归属检查前移到任何写盘之前**：避免先写 agent md 再失败留下「半安装」。
- **嵌套 `versions/<v>` 下的 `scope.current`** 改用与 `dirOf`/`versionDirs` 同一解析器（嵌套优先），
  `dir`/`kits` 与 `dia persona path` 一致。

### fix(persona): access 评审第四/五轮（恢复路径与边缘场景）

- **`--force` 能从坏 lock 恢复**：`add/update --force` 遇到 `dia.lock` 不可解析时，先把坏文件
  **复制**备份到 `<data>/backups/persona-locks/<id>/dia.lock.bak-<slot>-<ts>` 再继续重装；不加 `--force` 仍退出 32 且字节不变。
  `update --force` 的安装来源由旁路记录 `<data>/state/persona-sources.json` 兜回（lock 才是权威）。
- **`--rehome` 只与 opencode 合成同一次生效**：`render/add --host dsh|codex --rehome` 直接报 `E_USAGE`，
  不再让 lock 出现 `homedir=B / root=A`；非 opencode 渲染沿用 lock 里记录的 `access.homedir`。
- **rehome 清理旧 HOME 残留**：旧 agent md / codex `AGENTS.md` 记入 `lock.renderedRetired` 并从
  `rendered`/`renderedHashes` 移除、文件删除（CLI 打印路径）；`verify` 不再报 missing，`remove` 不再退出 30。
- **`remove` 遇坏 lock 不再半卸载**：删除前先严格解析所有槽位 lock，任一坏 lock 直接 32，一个文件都不动。
- **`add --rehome` 隐含覆盖**已有同 id 产物（无需再叠加 `--force`），`--dry-run --json` 始终输出 JSON
  （含将要清理的旧产物列表）。
- **嵌套 `versions/<v>` 布局**：`install` 的 prevLock 与 `slotDir/dirOf` 同源，存在 `versions/` 时新槽位也写进去，
  `update --rehome` 行为确定（同槽位幂等）。
- **`[` 是字面量**：opencode 只把 `*` / `?` 当通配，`[-]` 不再被当字符类（`<root>/.rc[-]agent/**` 不覆盖 `.rc-agent`）。
- `render --host dsh|codex` 的汇总行显示 lock 里保留的 `added/skipped`（不再打印「追加 0 条」）。

### feat(persona): 数据根授权合成（`access`）

- `dia.json` 新增 `access: {read, write, env}`（布尔，缺省 false）与既有的 `data_root` 配对；
  `dia persona add / render` 把它**合成**为 opencode agent frontmatter 的 `permissions` 规则
  （`external_directory` / `read` / `edit` / `.env` 的 ask 兜底），顺序固定、追加在序列尾部。
- **合成层改用 `yaml`（`yaml@^2.9.1`，ISC）Document round-trip**（`src/persona-access.ts`），
  dia 因此新增第一个运行时依赖。修掉手写行级解析的 3 个 high + 多个中低危缺陷：
  - **high**：更宽 deny 写成 `/**`、`/*`、`**/*`、`?`（opencode 只把 `*` / `?` 当通配，花括号是字面量）时漏检 → 合成的 allow 被静默覆盖；
    现按前缀/glob 语义（`*` 匹配 `/`、`?` 单字符）判定「覆盖 root」并拒绝。
  - **high**：收尾 `---` 对块标量不可靠 → 规则可能插进 description 块（非法 YAML，宿主静默丢弃整个 agent）；
    现只认**列 0** 的 `---`，且整段 `parseDocument` 有 `errors` 直接拒绝。
  - **high**：带引号的 `"permissions":` 被当成没有该键 → 重复映射键（宿主丢弃 agent）；现由解析器归一。
  - 中低危：permissions 块内列 0 注释导致截断、缩进注释被误判非列表项、行尾注释造成假冲突/去重失效、
    flow 单行项与带注释的键行被误拒 —— 全部由 yaml round-trip 解决（注释/块标量/CRLF 原样保留）。
  - `dia persona use` 不再把 `E_MANIFEST` 降级成 warn（exit 32，且切指针前就失败）；
    `verify` 遇 access 错误退出 32（不再 exit 1），并用 lock 记录的 `homedir` 重算（换 HOME 重跑不误报）；
    `persona update` 非 JSON 分支打印 access 告警。
- **计数口径统一**：`added` = 本次合成新增条数、`skipped` = 源里已有等价规则条数、
  `missing` = dest 相对期望还缺几条（只有 `render`/`--check` 报）；lock、`--json`、CLI 文案同一口径。
- **`env:true` 的后果写清**：数据根内任意深度 `*.env` / `*.env.*` 读取免确认（含 `romm.env` 这类 token 文件）；
  `env` 缺省/false 时两条 ask **只挂在 `action=read`** 上，`grep`/`shell` 不受该规则约束。
- **跨 HOME 一律拒绝**：`render`/`verify`/`update`/`add`（含 `--force`、复用槽位）遇到 lock 记录的
  `access.homedir` 与当前 HOME 不一致都退出 32，必须 `--rehome` 才迁移路径（不再「只 warn」）。
- **坏 lock 统一 32**：`verify`/`render`/`use`/`check`/`update`/`add` 的 lock 解析全走 `readLockStrict()`，
  坏 JSON 与顶层 `null` 都报 `E_LOCKED` 退出 32，不再冒 `TypeError` 或降级。
- `render --host dsh|codex` 不改写 lock 的 `access.added/skipped/root`（保留上次 opencode 合成的值），
  只打印「access 对 host=X 本期不生效」；否则跑一次 dsh 渲染会把计数永久归零。
- **花括号不是 glob**：`{ } [ ] ( ) |` 在 opencode 里按字面量转义，只有 `*` / `?` 通配；
  `coversRoot`/`subtreeCovers` 不再做 brace 展开，`{root,/tmp}/**` 视为字面路径（不覆盖 root）。
- 纯函数实现 `src/persona-access.ts`（`composeAgentText`），渲染幂等、按
  `(action, 归一化 resource, effect)` 去重；重装/重渲染按**合成期望**比对，不再误报 `E_CONFLICT`。
  无规则可追加时**原样返回输入**（字节零变化）。
- fail closed：畸形 `data_root`（相对路径 / `~user` / 非直挂 / `..` / glob / symlink 逃逸）、
  非布尔 `access` 值、非法 YAML、V1 map 形式、以及会被覆盖的更宽 `deny` 一律 `E_MANIFEST`（退出 32）。
- `dia.lock` 增 `access: {declared, added, skipped, root, homedir}`；`verify` 校验合成结果与 lock 一致，
  并检测 `data_root` 首装后变成 symlink 的情况。
- 告警：host 为 `dsh`/`codex` 时 `access` 本期不生效、`write=true` 但 `read!=true`、`data_root` 尚不存在。
- 文档：[`docs/persona-install.md` §5.5](docs/persona-install.md)、`docs/cli.md`；测试：`tests/persona-access-compose.test.ts`。

### fix(persona): access 合成第二轮对抗评审修复

- **high** `persona use` 预检与切指针改用同一版本口径（`active.installedVersions` 的 semver+安装时间），
  不再用 `persona.list()` 的字符串排序（`0.9.0` vs `0.10.0` 会分叉）；access 校验失败一律在
  `active.use()` 之前退出 32，`active.json` 不动。
- **high** `pnpm-lock.yaml` 补上 `yaml@2.9.1`；删掉误引入的 `bun.lock` 与 bun 自动加的 `workspaces` 字段
  （仓库以 pnpm 为唯一包管理器，CI 用 `--frozen-lockfile`）。
- **high** `permissions` 项字段校验：必须是 map、`action/resource/effect` 三键齐备且为非空字符串、
  `effect ∈ {allow,deny,ask}`，否则 `E_MANIFEST`（32 + 行号），不再让 opencode 静默丢弃整份 agent。
- **medium** 等价规则已存在但被后续规则覆盖（`*: ask` 排在 allow 之后、`.env ask` 排在 read allow 之前）→
  `E_MANIFEST` 提示作者调顺序，不再 `added=0` 静默失效。
- **medium** `render`/`verify`/`update`/`add` 统一以 lock 记录的 `homedir` 为准；当前 HOME 不一致直接拒绝（32），
  新增 `--rehome` 才改写路径并更新 lock（不再「只 warn」）。
- **medium** 计数口径统一：`added` = 本次合成新增条数、`skipped` = 源里已有条数、
  `missing` = dest 相对期望缺口（只用于展示）；`--check` 与真渲染同口径。
- **medium** 更宽 deny 的 glob 覆盖用例改用 `*` / `?`（花括号在 opencode 是字面量，不展开）；
  补 `coversRoot`/`singleCovers` 对照单测（brace 必须判 false）。
- **low** 只替换 frontmatter 文本块，body 逐字节保留（混合换行不再被统一改写）；frontmatter eol 按块自身探测。
- **low** `persona check` 不再把 `E_MANIFEST` 吞成 `MISMATCH/exit 2`，原样冒泡 32。
