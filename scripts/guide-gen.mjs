#!/usr/bin/env node
// guide-gen.mjs —— 把 docs/guide/*.md 生成成可离线分发的 TS 模块
//
// 为什么生成而不是运行时读文件：npm 包只带 dist/cli.js + docs/，agent 可能在任意 cwd 跑 `dia guide`，
// 运行时不猜仓库路径、不依赖文件系统布局 —— 内容必须打进 bundle（dist/cli.js）。
//
// 源格式（docs/guide/<topic>.md，front-matter 严格校验，缺字段/未知字段直接失败）：
//
//   ---
//   title: 一行的主题名
//   when: 何时该看这个主题（一句话）
//   commands:
//     - dia msg send <ses_id> --subject S --body B
//   ---
//   # 正文（Markdown 原样，`dia guide <topic>` 打印它）
//
// 用法：
//   node scripts/guide-gen.mjs          # 生成 packages/cli/src/guide.gen.ts
//   node scripts/guide-gen.mjs --check  # 只校验生成物是否最新（CI 用，exit 1 = 需要重新生成）
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "docs", "guide");
const OUT = join(ROOT, "packages", "cli", "src", "guide.gen.ts");
const FIELDS = new Set(["title", "when", "commands"]);

/** 极简 front-matter 解析（只支持本文件的三个字段；其余一律报错，避免悄悄忽略写法错误）。 */
function parseFrontMatter(text, file) {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") throw new Error(`E_GUIDE: ${file}: 缺 front-matter（首行必须是 ---）`);
  const end = lines.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l));
  if (end < 0) throw new Error(`E_GUIDE: ${file}: front-matter 没有收尾的 ---`);
  const meta = { commands: [] };
  let listKey = null;
  for (const raw of lines.slice(1, end)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const item = /^\s+-\s+(.*)$/.exec(raw);
    if (item) {
      if (listKey !== "commands") throw new Error(`E_GUIDE: ${file}: 列表项只允许出现在 commands 下（${raw}）`);
      meta.commands.push(item[1].trim());
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(raw);
    if (!kv) throw new Error(`E_GUIDE: ${file}: 无法解析的 front-matter 行：${raw}`);
    const [, key, value] = kv;
    if (!FIELDS.has(key)) throw new Error(`E_GUIDE: ${file}: 未知字段 ${key}（只允许 ${[...FIELDS].join("/")}）`);
    if (key === "commands") {
      listKey = "commands";
      if (value.trim()) throw new Error(`E_GUIDE: ${file}: commands 必须是列表（- 开头的行）`);
      continue;
    }
    listKey = null;
    if (!value.trim()) throw new Error(`E_GUIDE: ${file}: ${key} 不能为空`);
    meta[key] = value.trim();
  }
  for (const k of ["title", "when"]) {
    if (!meta[k]) throw new Error(`E_GUIDE: ${file}: 缺 front-matter 字段 ${k}`);
  }
  if (!meta.commands.length) throw new Error(`E_GUIDE: ${file}: 缺 commands（至少一条）`);
  const body = lines.slice(end + 1).join("\n").replace(/^\n+/, "").replace(/\s+$/, "") + "\n";
  if (!body.startsWith("# ")) throw new Error(`E_GUIDE: ${file}: 正文必须以一级标题（# …）开头`);
  return { meta, body };
}

function topics() {
  const files = readdirSync(SRC).filter((f) => f.endsWith(".md")).sort();
  if (!files.length) throw new Error(`E_GUIDE: ${SRC} 下没有 .md`);
  const out = files.map((f) => {
    const rel = `docs/guide/${f}`;
    const { meta, body } = parseFrontMatter(readFileSync(join(SRC, f), "utf8"), rel);
    return { id: f.replace(/\.md$/, ""), ...meta, docs: rel, body };
  });
  // index 永远排第一（入口），其余按 id 字典序（生成物稳定，避免 diff 噪声）
  return out.sort((a, b) => (a.id === "index" ? -1 : b.id === "index" ? 1 : a.id.localeCompare(b.id)));
}

/** TS 模板字面量转义（正文里会出现反引号与 ${）。 */
const lit = (s) => "`" + s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${") + "`";

function render(rows) {
  const items = rows.map((t) => [
    "  {",
    `    id: ${JSON.stringify(t.id)},`,
    `    title: ${JSON.stringify(t.title)},`,
    `    when: ${JSON.stringify(t.when)},`,
    `    commands: [${t.commands.map((c) => JSON.stringify(c)).join(", ")}],`,
    `    docs: ${JSON.stringify(t.docs)},`,
    `    body: ${lit(t.body)},`,
    "  },",
  ].join("\n"));
  return `// 生成物 —— 不要手改。
// 源：docs/guide/*.md（front-matter: title / when / commands）
// 生成：bun run guide:gen  ｜  校验：bun run guide:check（CI 与测试用它防漂移）
// 为什么生成：\`dia guide\` 必须离线可用（内容随 dist/cli.js 分发），运行时不去读仓库路径。
export interface GuideTopic {
  id: string;
  title: string;
  when: string;
  commands: string[];
  /** 源文件（随 npm 包分发的 docs/ 内相对路径） */
  docs: string;
  /** 正文 Markdown（front-matter 之后的部分），\`dia guide <topic>\` 原样打印 */
  body: string;
}

export const GUIDE_TOPICS: GuideTopic[] = [
${items.join("\n")}
];
`;
}

const content = render(topics());
const check = process.argv.includes("--check");
const old = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
if (check) {
  if (old !== content) {
    console.error("out of date: packages/cli/src/guide.gen.ts（跑 `bun run guide:gen`）");
    process.exit(1);
  }
  console.log("guide up to date");
} else if (old === content) {
  console.log("guide unchanged");
} else {
  writeFileSync(OUT, content);
  console.log(`wrote packages/cli/src/guide.gen.ts (${content.length} bytes)`);
}
