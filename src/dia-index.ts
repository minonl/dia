// dia-index.ts —— 注入到 agent md 的「dia 能力索引」（安装即发现）
//
// 为什么要它：装完 dia 后，agent 想知道「跨会话消息怎么用 / worktree 纪律在哪」时，
// 现状是去 grep dist/cli.js 或读 src/*.ts —— 入口不该靠读源码才能找到。
// 所以在**渲染产物**里放一段固定的指针（不是规则、不是行为约束）：
//   - 只写「要做什么 → 跑哪条命令」，细节全在 `dia guide <topic>`；
//   - 12 行封顶，避免吃掉 agent 的上下文预算；
//   - 幂等：重复渲染只替换本块，用户/persona 正文逐字节不动（含 CRLF：跟随正文换行符）。
//
// 与 persona 的关系：注入发生在**渲染时**（install / render / verify 的期望字节同一套函数），
// 因此 `render --check` 与本文件保持一致：产物缺块 = 漂移，重渲染一次即收敛。

export const DIA_INDEX_BEGIN = "<!-- dia:capabilities:begin（dia 自动维护，手改会被 render 覆盖） -->";
export const DIA_INDEX_END = "<!-- dia:capabilities:end -->";

const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

/** 固定 12 行：入口指针，不含规则正文。 */
export function diaIndexBlock(eol = "\n"): string {
  return [
    DIA_INDEX_BEGIN,
    "## dia 能力索引（先用入口，不要猜）",
    "",
    "- 跨会话消息 → `dia guide msg`（未读：`dia in --unread`）",
    "- worktree 纪律 → `dia guide wt`",
    "- 工作线 / 心跳 / 认领 → `dia guide wb`",
    "- 知识检索 → `dia guide kb`",
    "- persona / kit → `dia guide persona`",
    "- 定时任务 → `dia guide job`",
    "- 全量能力（机器读）→ `dia capabilities --json`",
    "",
    "不确定参数：`dia guide` → `dia guide <topic>` → `dia <cmd> --help`；不要读源码猜。",
    DIA_INDEX_END,
  ].join(eol);
}

/** 去掉已有的注入块（含两侧空行收敛），用于幂等替换。 */
export function stripDiaIndex(text: string): string {
  const b = text.indexOf(DIA_INDEX_BEGIN);
  if (b < 0) return text;
  const e = text.indexOf(DIA_INDEX_END, b);
  if (e < 0) return text;
  const eol = eolOf(text);
  const before = text.slice(0, b).replace(/\s+$/, "");
  const after = text.slice(e + DIA_INDEX_END.length).replace(/^\s+/, "");
  return [before, after].filter(Boolean).join(eol + eol);
}

/** 正文 + 能力索引块（幂等；正文末空白归一，块前恰好一个空行）。 */
export function withDiaIndex(text: string): string {
  const eol = eolOf(text);
  const base = stripDiaIndex(text).replace(/\s+$/, "");
  return base ? `${base}${eol}${eol}${diaIndexBlock(eol)}${eol}` : `${diaIndexBlock(eol)}${eol}`;
}

/** 判断渲染产物是否已带当前版本的索引块（诊断/测试用）。 */
export function hasDiaIndex(text: string): boolean {
  return text.includes(DIA_INDEX_BEGIN) && text.includes(DIA_INDEX_END);
}
