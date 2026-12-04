// guide.ts —— `dia guide [<topic>] [--json]`：装完就能用的能力入口
//
// 三段式：
//   1) `dia guide`            一屏索引（场景 → 命令 → 何时用），≤60 行
//   2) `dia guide <topic>`    该主题全文（Markdown 原样，终端友好）
//   3) `dia guide --json`     机器可读：{schema, version, topics, actions}
//
// 内容源 = docs/guide/*.md，构建时生成 packages/cli/src/guide.gen.ts（`bun run guide:gen`），
// **不读运行时仓库路径**：npm 包里只有 dist/cli.js + docs/，cwd 任意都要能用。
// actions 直接复用 capabilities.ts 的同一张表（不做第二份数据）。
import { GUIDE_TOPICS } from "./guide.gen.ts";
import { ACTIONS, CAPABILITY_SCHEMA } from "./capabilities.ts";

const out = (s: string) => process.stdout.write(s + "\n");
const err = (s: string) => process.stderr.write(s + "\n");

/** guide 主题的公开视图（不外泄 body 之外的东西；body 只在单主题模式下打印）。 */
export const GUIDE_SCHEMA = 1;

export function topicSummaries() {
  return GUIDE_TOPICS.map((t) => ({
    id: t.id,
    title: t.title,
    when: t.when,
    commands: t.commands,
    docs: t.docs,
  }));
}

export function guideIndexText(): string {
  const lines: string[] = [];
  lines.push("dia guide —— 场景 → 命令 → 何时用");
  lines.push("");
  for (const t of GUIDE_TOPICS) {
    lines.push(`  ${t.title}`);
    lines.push(`    命令  ${t.commands[0]}${t.commands.length > 1 ? `（共 ${t.commands.length} 条，见 dia guide ${t.id}）` : ""}`);
    lines.push(`    何时  ${t.when}`);
    lines.push("");
  }
  // 每行一个能力（read/write/external 一眼可见）——只列 effect 非 read 的动作，避免变成第二份全表
  const writes = ACTIONS.filter((a) => a.effect !== "read").length;
  lines.push(`  另有 ${ACTIONS.length} 条能力（其中 ${writes} 条会写/起进程）：dia capabilities --json`);
  lines.push("");
  lines.push("详细： dia guide <topic>      机器可读： dia guide --json      逐字用法： dia <cmd> --help");
  return lines.join("\n");
}

function topicText(id: string): string | null {
  const t = GUIDE_TOPICS.find((x) => x.id === id);
  return t ? t.body.replace(/\n$/, "") : null;
}

export function guideJson(version: string) {
  return {
    schema: GUIDE_SCHEMA,
    capabilities_schema: CAPABILITY_SCHEMA,
    version,
    topics: topicSummaries(),
    actions: ACTIONS,
  };
}

export function guideCli(argv: string[], version: string): number {
  const asJson = argv.includes("--json");
  const topic = argv.find((a) => !a.startsWith("-"));
  if (asJson) {
    out(JSON.stringify(guideJson(version), null, 1));
    return 0;
  }
  if (!topic) {
    out(guideIndexText());
    return 0;
  }
  const text = topicText(topic);
  if (text === null) {
    err(`E_GUIDE: 未知主题 "${topic}"`);
    err(`可用主题：${GUIDE_TOPICS.map((t) => t.id).join(", ")}`);
    err("先跑 `dia guide` 看场景索引。");
    return 2;
  }
  out(text);
  return 0;
}

function humanTable(): string {
  const rows = ACTIONS.map((a) => ({ ...a }));
  const wCmd = Math.max(...rows.map((r) => r.command.length), "命令".length);
  const lines: string[] = [];
  lines.push(`${"命令".padEnd(wCmd)}  effect   何时用 / 最简用法`);
  lines.push(`${"-".repeat(wCmd)}  -------- ------------------------------------------------`);
  for (const r of rows) {
    lines.push(`${r.command.padEnd(wCmd)}  ${r.effect.padEnd(8)} ${r.when}`);
    lines.push(`${" ".repeat(wCmd)}            ${r.usage}`);
  }
  lines.push("");
  lines.push("机器可读： dia capabilities --json          主题全文： dia guide <topic>");
  return lines.join("\n");
}

export function capabilitiesJson(version: string) {
  return { schema: CAPABILITY_SCHEMA, version, actions: ACTIONS };
}

export function capabilitiesCli(argv: string[], version: string): number {
  if (argv.includes("--json")) {
    out(JSON.stringify(capabilitiesJson(version), null, 1));
    return 0;
  }
  out(humanTable());
  return 0;
}
