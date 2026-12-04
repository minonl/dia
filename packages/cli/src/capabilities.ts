// capabilities.ts —— dia 的**单一能力元数据表**
//
// 一份表同时喂三处，禁止第二份平行数据：
//   1) `dia capabilities [--json]`（agent 一次 dump 就能规划）
//   2) `dia guide --json` 的 actions 字段
//   3) 自检测试（tests/guide.test.ts）：command 必须真的存在于 `dia --help` 的用法块里
//
// 字段口径：
//   command  一级/二级命令（与 `dia --help` 用法块里出现的形式一致）
//   usage    一行最简用法（够照抄，不追求穷举 flag；细节进 `dia guide <topic>`）
//   when     何时用它（一句话，给 agent 做选择用，不是给人读的散文）
//   effect   read=只读 ｜ write=改本地状态（inbox/看板/文件）｜ external=会起进程 / 联网 / 改宿主
//   docs     "<guide 主题>#<指南小节号>"（小节号必须在该主题正文里存在，测试会校验）
//   aliases  等价入口（同义命令），冒烟覆盖用
//
// 新增命令时：先写 `dia guide` 对应主题的小节，再加这里一行 —— 顺序反了会写不出可核对的 docs。

export const CAPABILITY_SCHEMA = 1;

export type Effect = "read" | "write" | "external";

export interface Action {
  command: string;
  usage: string;
  when: string;
  effect: Effect;
  docs: string;
  aliases?: string[];
}

export const ACTIONS: Action[] = [
  // ── 入口 ──────────────────────────────────────────────────────────────
  {
    command: "guide",
    usage: "dia guide [<topic>] [--json]",
    when: "不确定该用哪条命令、想先看场景索引时（第一站）",
    effect: "read",
    docs: "index#2",
  },
  {
    command: "guide <topic>",
    usage: "dia guide msg|wt|wb|kb|persona|job",
    when: "知道大致主题，需要完整写法/示例/坑",
    effect: "read",
    docs: "index#4",
  },
  {
    command: "capabilities",
    usage: "dia capabilities [--json]",
    when: "要一次性拿到全部命令的 usage/when/effect 做规划（机器读）",
    effect: "read",
    docs: "index#4",
  },
  {
    command: "whoami",
    usage: "dia whoami [--json]",
    when: "确认自己是谁（消息/audit/claim 都用 session id）",
    effect: "read",
    docs: "msg#1",
  },
  {
    command: "doctor",
    usage: "dia doctor [--persona ID] [--json]",
    when: "体检：数据根/内置 kit/job/collab 是否就位",
    effect: "read",
    docs: "index#2",
  },

  // ── 跨会话消息 ────────────────────────────────────────────────────────
  {
    command: "msg send",
    usage: "dia msg send <ses_id> --subject S (--body B|--body-file F)",
    when: "给另一个会话发消息/交接（会话 id 不是 agent 名）",
    effect: "write",
    docs: "msg#2",
    aliases: ["out"],
  },
  {
    command: "in",
    usage: "dia in [--unread] [--all] [--class P0,P1] [--json]",
    when: "开工先看未读；正文内联，读后不自动 ack",
    effect: "read",
    docs: "msg#2",
    aliases: ["msg inbox"],
  },
  {
    command: "show",
    usage: "dia show <id> [--json]",
    when: "看单条消息全文（refs / 正文 / 处理建议）",
    effect: "read",
    docs: "msg#2",
    aliases: ["msg show"],
  },
  {
    command: "ack",
    usage: "dia ack <id>",
    when: "确认收到（不承诺处理）",
    effect: "write",
    docs: "msg#2",
    aliases: ["msg ack"],
  },
  {
    command: "reply",
    usage: "dia reply <id> --body B",
    when: "回复并关闭原消息（同一 thread）",
    effect: "write",
    docs: "msg#2",
    aliases: ["msg reply"],
  },
  {
    command: "close",
    usage: "dia close <id> --reason done|dropped|duplicate|escalated|no-follow-on",
    when: "终结一条消息（终态，之后不可 ack/reply）",
    effect: "write",
    docs: "msg#2",
    aliases: ["msg close"],
  },
  {
    command: "msg deliver",
    usage: "dia msg deliver <ses_id> <id> [--transport file|tmux|acp] [--wait]",
    when: "消息看起来没送到时显式重投（会起宿主进程）",
    effect: "external",
    docs: "msg#8",
  },
  {
    command: "msg status",
    usage: "dia msg status <id> [--json]",
    when: "确认某条消息是否送达/唤醒/排队（含 attempts/next_retry_at/wake_by 时间线）",
    effect: "read",
    docs: "msg#6",
  },
  {
    command: "msg trace",
    usage: "dia msg trace <id> [--json]",
    when: "排查一条消息为什么是 mailbox-only / 没被唤醒",
    effect: "read",
    docs: "msg#6",
  },
  {
    command: "msg analyze-storage",
    usage: "dia msg analyze-storage [--json]",
    when: "只读体检：v1 残留 / v2 现状 / 事件流健康度",
    effect: "read",
    docs: "msg#6",
  },
  {
    command: "msg migrate",
    usage: "dia msg migrate [--dry-run|--apply]",
    when: "把旧 ~/.dia/msg 一次性导入 v2（默认只报告）",
    effect: "write",
    docs: "msg#8",
  },

  // ── worktree ─────────────────────────────────────────────────────────
  {
    command: "wt create",
    usage: "dia wt create <repo-path> <feature> [--base REF] [--install]",
    when: "任何要改 git 仓库的活儿（主 checkout 不许提交）",
    effect: "external",
    docs: "wt#2",
  },
  {
    command: "wt status",
    usage: "dia wt status [repo-path]",
    when: "清理前必查：唯一工作副本 + 改动重叠",
    effect: "read",
    docs: "wt#2",
    aliases: ["wt list", "wt check", "wt route", "wt form"],
  },
  {
    command: "wt clean",
    usage: "dia wt clean <repo-path> <feature>",
    when: "收尾：删已合并 worktree（未合并会非 0 退出，不谎报）",
    effect: "write",
    docs: "wt#2",
    aliases: ["wt prune-merged"],
  },
  {
    command: "wt adopt",
    usage: "dia wt adopt <repo>|--all [--apply]",
    when: "给仓装守卫钩子（默认 dry-run，--apply 才写）",
    effect: "write",
    docs: "wt#3",
  },

  // ── 看板 / 心跳 / 认领 ────────────────────────────────────────────────
  {
    command: "wb",
    usage: "dia wb [--summary] [--json]",
    when: "一屏看全局：活跃工作线 / 座位 / 阻塞",
    effect: "read",
    docs: "wb#2",
  },
  {
    command: "wb track open",
    usage: "dia wb track open \"<title>\" --repo R [--next N]",
    when: "认领一条工作线（自动绑当前会话为 lead）",
    effect: "write",
    docs: "wb#2",
  },
  {
    command: "wb track next",
    usage: "dia wb track next <tr-id> --set \"下一步\" [--waiting-on human:x]",
    when: "推进指针 / 交接 / 收线（next、stage、handoff、close 都在这条线上）",
    effect: "write",
    docs: "wb#2",
    aliases: ["wb track stage", "wb track handoff", "wb track close", "wb track bind"],
  },
  {
    command: "beat",
    usage: "dia beat [--track tr-x] [--note N] [--json]",
    when: "汇报一条进度事实（ephemeral，不写计划）",
    effect: "write",
    docs: "wb#3",
  },
  {
    command: "claim",
    usage: "dia claim <path> [--reason R] [--ttl 4h]",
    when: "改共享文件前声明「谁在改、为什么」（只告警不阻断）",
    effect: "write",
    docs: "wb#4",
    aliases: ["unclaim"],
  },
  {
    command: "claims",
    usage: "dia claims [--all] [--mine] [--gc]",
    when: "看谁正在改哪些文件，避免并发互踩",
    effect: "read",
    docs: "wb#4",
  },

  // ── 知识索引 ─────────────────────────────────────────────────────────
  {
    command: "kb search",
    usage: "dia kb search <query> [--limit N] [--json]",
    when: "在 persona 自带知识 / 已装 kit 里检索",
    effect: "read",
    docs: "kb#1",
    aliases: ["kb query"],
  },
  {
    command: "kb get",
    usage: "dia kb get <path> [--section H]",
    when: "取文档全文或某一节（比整段粘贴省 token）",
    effect: "read",
    docs: "kb#2",
    aliases: ["kb path"],
  },
  {
    command: "kb index",
    usage: "dia kb index [--root DIR] [--db PATH]",
    when: "索引缺失/过期（search 也会自动重建，仅在显式 --root 时需手跑）",
    effect: "write",
    docs: "kb#1",
  },
  {
    command: "kb lint",
    usage: "dia kb lint [--stale-days N] [--strict] [--json]",
    when: "检查知识结构/陈旧条目；--strict 有问题即非 0",
    effect: "read",
    docs: "kb#3",
  },

  // ── persona / kit ────────────────────────────────────────────────────
  {
    command: "persona add",
    usage: "dia persona add <id|--from SRC> [--ref REF] [--host H] [--dry-run]",
    when: "从 git 装 persona（会起 git、写宿主产物）",
    effect: "external",
    docs: "persona#1",
    aliases: ["persona update"],
  },
  {
    command: "persona render",
    usage: "dia persona render <id> [--check] [--host H]",
    when: "把已装版本重渲染到宿主；--check 只报漂移不写",
    effect: "write",
    docs: "persona#2",
  },
  {
    command: "persona verify",
    usage: "dia persona verify <id> [--json]",
    when: "校验清单哈希 + 产物字节 + 授权合成是否一致",
    effect: "read",
    docs: "persona#2",
  },
  {
    command: "persona list",
    usage: "dia persona list | show <id> | path <id>",
    when: "看装了哪些版本、生效目录在哪（脚本取代码入口）",
    effect: "read",
    docs: "persona#2",
    aliases: ["persona show", "persona path"],
  },
  {
    command: "persona use",
    usage: "dia persona use <id>[@ver]",
    when: "切换当前生效版本（并重渲染宿主产物）",
    effect: "write",
    docs: "persona#1",
  },
  {
    command: "kit add",
    usage: "dia kit add --from SRC [--ref REF] [--dry-run]",
    when: "装内容包（知识/skills 参与 kb 检索与宿主 skills）",
    effect: "external",
    docs: "persona#4",
  },

  // ── 定时任务 ─────────────────────────────────────────────────────────
  {
    command: "job install",
    usage: "dia job install <name> --cmd '<shell>' (--interval 300 | --calendar HH:MM)",
    when: "装周期任务（会写 launchd/systemd/cron 载体）",
    effect: "external",
    docs: "job#1",
  },
  {
    command: "job list",
    usage: "dia job list | status | logs <name> | doctor",
    when: "看任务调度态/上次运行/日志/体检",
    effect: "read",
    docs: "job#2",
    aliases: ["job status", "job logs", "job doctor"],
  },
  {
    command: "job uninstall",
    usage: "dia job uninstall <name>",
    when: "下线任务（真删载体与登记，不可撤销）",
    effect: "external",
    docs: "job#3",
  },

  // ── 留痕 / 编排 / 其他 ────────────────────────────────────────────────
  {
    command: "audit append",
    usage: "dia audit append --session S --tool T [--decision allow|deny|waive]",
    when: "给会话写一条审计调用（通常由 dia run 自动写）",
    effect: "write",
    docs: "index#1",
  },
  {
    command: "audit tail",
    usage: "dia audit tail [--n 20] [--json]",
    when: "看最近审计调用、核对缺口",
    effect: "read",
    docs: "index#1",
    aliases: ["audit verify", "audit score"],
  },
  {
    command: "freeze",
    usage: "dia freeze --reason R | status | thaw --reason R --i-am-human",
    when: "事故止损：冻结后 dia run/guard 拒绝执行",
    effect: "write",
    docs: "index#1",
  },
  {
    command: "guard",
    usage: "dia guard [--once] [--json]",
    when: "只读判定当前是否被冻结（frozen 时退出码 42）",
    effect: "read",
    docs: "index#1",
  },
  {
    command: "graph",
    usage: "dia graph [--next [n]] [--explain <id>] [--lint] [--json]",
    when: "任务图的只读编排建议（下一步做什么/为什么）",
    effect: "read",
    docs: "wb#5",
  },
  {
    command: "graph --serve",
    usage: "dia graph --serve [--port N] [--no-open]",
    when: "本机只读 web 看板（会起 HTTP 服务）",
    effect: "external",
    docs: "wb#5",
  },
  {
    command: "task add",
    usage: "dia task add \"<title>\" [--owner S] [--depends a,b] [--prio P1]",
    when: "登记任务节点（供 graph 编排）",
    effect: "write",
    docs: "wb#5",
  },
  {
    command: "task list",
    usage: "dia task list [--json]",
    when: "看任务清单/状态/依赖",
    effect: "read",
    docs: "wb#5",
  },
  {
    command: "service health",
    usage: "dia service health <id> [--json]",
    when: "看托管执行体的健康判据结果",
    effect: "read",
    docs: "index#1",
    aliases: ["service list", "service verify"],
  },
];

/** 顶层常用命令覆盖清单（自检：这些**必须**在表里出现，不追求枚举一切）。 */
export const COVERED_TOP_LEVEL: readonly string[] = [
  "guide",
  "capabilities",
  "whoami",
  "doctor",
  "msg",
  "in",
  "out",
  "show",
  "ack",
  "reply",
  "close",
  "wt",
  "wb",
  "beat",
  "claim",
  "claims",
  "kb",
  "persona",
  "kit",
  "job",
  "audit",
  "freeze",
  "guard",
  "graph",
  "task",
  "service",
];
