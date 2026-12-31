// msg-help.ts —— `dia msg` 的**唯一**帮助正文
//
// 为什么要单独一个文件：`dia msg --help` 走 helpGate（packages/cli/src/help.ts 的静态表），
// `dia msg`（无参）走 msgCli 里的内联文案。两处各写一份必然漂移（实测：`msg status` /
// `--wake` / `opencode-api` 都只在其中一侧，而 `dia guide` 的能力索引把 `<cmd> --help` 指为「逐字用法」）。
// 所以文案放在这里：msgCli 与 HELP_TEXTS["msg"] 都引用同一个常量，测试直接比对两侧输出。

export const MSG_HELP = `dia msg —— 跨会话消息（单一存储：~/.dia/collab/，收件人一律是会话 id）

  dia msg send <ses_id> --subject S (--body B|--body-file F) [--kind K] [--requires-reply] [--to ses_id] [--wake|--no-wake]
  dia msg inbox [--unread] [--all] [--expose] [--json]
  dia msg show <id> [--json]
  dia msg status <id> [--json]          # 单条状态 + 时间线（只读）
  dia msg ack <id> | dia msg reply <id> --body B [--new-thread] [--wake|--no-wake] | dia msg close <id> --reason R
  dia msg deliver <ses_id> <id> [--transport file|tmux|acp|opencode-api] [--wait] [--wake|--no-wake]   # 显式重投（默认异步）
  dia msg trace <id> [--json] | dia msg stats [--since 7d] | dia msg seen <id…>
  dia msg migrate [--dry-run|--apply]   # 旧 ~/.dia/msg → ~/.dia/collab/inbox（默认只报告）
  dia msg analyze-storage [--json]      # 只读体检：v1 残留 / v2 现状 / 事件流健康度
  dia msg burn [--closed] [--dry-run|--apply]   # 正文即焚：终态消息的 body 批量清掉（日常由 upkeep 自动清；这里手动兜底，默认 dry-run）
  dia msg upkeep | dia msg retry | dia msg retry-soon <id> | dia msg escalate --due | dia msg dsh [install|check]

  --wake / --no-wake：**一般不需要**。唤醒策略默认按 kind 自动：
      question/handoff/reply → 立即唤醒（resume:true）；notify → 只入队（resume:false + delivery:queue，不花 token）。
      notify 入队超过 promote 窗口（默认 60s）仍未消费 → 自动强制唤醒一次（wake_by=promote；opencode 2.7 原地 PATCH inbox delivery=steer，不重复投）。
      只有想临时改这一条的行为时才显式覆盖（随消息持久化，重投沿用；--no-wake 也不参与自动 promote）。
      唤醒闸门在**选通道之前**生效：不需要唤醒的消息会跳过 tmux/ACP（它们只能靠提交送达），
      只走 opencode-api(resume:false,delivery:queue) 或 mailbox；跳过会记 inject.skipped(skip_reason=kind)。
  thread 满 3 次往返后 reply 会被拒绝（exit 2 + 指引）：新开线程或加 --new-thread 自动续
      （新 subject 前缀「续 <原 thread id>」，refs.continued_from 指回原 thread）。

  通道顺序 tmux → ACP → webhook → opencode-api → mailbox-only；降级 mailbox-only 不丢消息（还在 inbox）。
  排查：dia msg status <id> / dia msg trace <id>（notified=(woken|queued)）；主题全文：dia guide msg

  （v1 的 <agent> 名投递已下线：needs-info / stuck / thread / agents / delivered 见 --help 里的替代命令）`;
