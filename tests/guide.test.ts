import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { GUIDE_TOPICS } from "../packages/cli/src/guide.gen.ts";
import { ACTIONS, COVERED_TOP_LEVEL, CAPABILITY_SCHEMA } from "../packages/cli/src/capabilities.ts";

// `dia guide` / `dia capabilities` —— 入口的两级形态 + 防漂移 + 自检。
// 原则：这些测试都跑**真实 CLI**（spawn bun packages/cli/src/index.ts），不 mock，
// 因为「装完能不能自己查」本身就是端到端性质。

const ROOT = join(import.meta.dir, "..");
const CLI = join(ROOT, "packages", "cli", "src", "index.ts");
const run = (args: string[]) => spawnSync("bun", [CLI, ...args], { encoding: "utf8", cwd: ROOT, timeout: 60_000 });

const EFFECTS = new Set(["read", "write", "external"]);

/** 命令存在性判定：一级 + **二级子命令**都要在同一行用法里出现。
 *  - 占位符（`<x>` / `|` / `[…]`）不参与判定（它们不是命令名）；
 *  - 只认「`dia <top>` 打头的用法行」，且要求剩余 token 都在**同一行**（避免跨行拼凑出假阳性）。
 *  返回缺失的 token 列表；空数组 = 存在。 */
function missingTokens(help: string, command: string): string[] {
  const [top, ...rest] = command.trim().split(/\s+/);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const want = rest.filter((t) => !/[<>|[\]]/.test(t) && !t.startsWith("<"));
  const lines = help.split("\n").filter((l) => new RegExp(`(^|\\s)dia ${esc(top)}(\\s|$)`).test(l));
  if (!lines.length) return [top];
  if (!want.length) return [];
  const ok = lines.some((l) => want.every((t) => new RegExp(`(^|[\\s|<\\[])${esc(t)}($|[\\s|>\\]])`).test(l)));
  return ok ? [] : want;
}

describe("dia guide（L1）", () => {
  test("无参数：一屏索引 ≤60 行，列出全部主题 + 两个出口", () => {
    const r = run(["guide"]);
    expect(r.status).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines.length).toBeLessThanOrEqual(60);
    for (const t of GUIDE_TOPICS) expect(r.stdout).toContain(t.title);
    expect(r.stdout).toContain("dia guide <topic>");
    expect(r.stdout).toContain("dia guide --json");
    expect(r.stdout).toContain("dia capabilities --json");
  });

  test("dia guide <topic>：打印该主题全文（Markdown 原样，不是摘要）", () => {
    for (const t of GUIDE_TOPICS) {
      const r = run(["guide", t.id]);
      expect(r.status).toBe(0);
      expect(r.stdout.startsWith("# ")).toBe(true);
      // 正文与生成物一致（去掉结尾换行后逐字节比对）
      expect(r.stdout.trimEnd()).toBe(t.body.trimEnd());
      expect(r.stderr).toBe("");
    }
  });

  test("dia guide <未知主题>：E_GUIDE + 退出码 2 + 列出可用主题", () => {
    const r = run(["guide", "no-such-topic"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("E_GUIDE");
    expect(r.stderr).toContain("可用主题");
    expect(r.stdout).toBe("");
    for (const t of GUIDE_TOPICS) expect(r.stderr).toContain(t.id);
  });

  test("dia guide --json：schema/version/topics/actions 齐全，且 actions 与 capabilities 同表", () => {
    const r = run(["guide", "--json"]);
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.schema).toBe(1);
    expect(typeof j.version).toBe("string");
    expect(j.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(j.topics.length).toBe(GUIDE_TOPICS.length);
    for (const t of j.topics) {
      expect(typeof t.id).toBe("string");
      expect(typeof t.title).toBe("string");
      expect(typeof t.when).toBe("string");
      expect(Array.isArray(t.commands)).toBe(true);
      expect(t.commands.length).toBeGreaterThan(0);
      expect(t.docs).toBe(`docs/guide/${t.id}.md`);
      expect(t.body).toBeUndefined(); // 摘要视图不外泄正文：按需 dia guide <topic>
    }
    // 单一数据源：不是「内容相同」，是**同一个数组内容**
    expect(j.actions.length).toBe(ACTIONS.length);
    expect(j.actions.map((a: any) => a.command)).toEqual(ACTIONS.map((a) => a.command));
  });
});

describe("dia capabilities（L2）", () => {
  test("--json：schema + 每条字段合法、effect 枚举、无重复 command", () => {
    const r = run(["capabilities", "--json"]);
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.schema).toBe(CAPABILITY_SCHEMA);
    expect(j.actions.length).toBeGreaterThan(20);
    const seen = new Set<string>();
    for (const a of j.actions) {
      expect(typeof a.command).toBe("string");
      expect(a.command.length).toBeGreaterThan(0);
      expect(seen.has(a.command)).toBe(false);
      seen.add(a.command);
      expect(typeof a.usage).toBe("string");
      expect(a.usage.length).toBeGreaterThan(0);
      expect(typeof a.when).toBe("string");
      expect(a.when.length).toBeGreaterThan(0);
      expect(EFFECTS.has(a.effect)).toBe(true);
      expect(a.docs).toMatch(/^[a-z]+\#[0-9]+$/);
      if (a.aliases) for (const x of a.aliases) expect(typeof x).toBe("string");
    }
  });

  test("人类可读表格：每条 command 都出现，且标注 effect", () => {
    const r = run(["capabilities"]);
    expect(r.status).toBe(0);
    for (const a of ACTIONS) expect(r.stdout).toContain(a.command);
    expect(r.stdout).toContain("read");
    expect(r.stdout).toContain("write");
    expect(r.stdout).toContain("external");
  });
});

describe("入口链最后一站：dia <cmd> --help 必须与无参帮助同源", () => {
  test("dia msg --help == dia msg（且都含 msg status / --wake / opencode-api）", () => {
    const viaGate = run(["msg", "--help"]);
    const viaCli = run(["msg"]);
    expect(viaGate.status).toBe(0);
    expect(viaCli.status).toBe(0);
    expect(viaGate.stdout).toBe(viaCli.stdout);
    for (const needle of ["msg status", "--wake", "opencode-api", "dia guide msg"]) {
      expect(viaGate.stdout).toContain(needle);
    }
  });
});

describe("自检：表与真实分派一致（防「写了个不存在的命令」）", () => {
  const help = (() => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    return r.stdout;
  })();

  test("每个 action 的**一级 + 二级命令**都出现在 dia --help 的用法块里", () => {
    for (const a of ACTIONS) {
      const missing = missingTokens(help, a.command);
      if (missing.length) throw new Error(`dia --help 的用法块里找不到 \`dia ${a.command}\` 的 ${missing.join("/")}`);
      expect(missingTokens(help, a.command)).toEqual([]);
      for (const alias of a.aliases ?? []) {
        expect(missingTokens(help, alias)).toEqual([]);
      }
    }
  });

  test("反向：塞一条不存在的二级命令必须被判失败（防「只查一级」蒙混）", () => {
    expect(missingTokens(help, "msg bogus-sub")).toEqual(["bogus-sub"]);
    expect(missingTokens(help, "persona bogus-sub")).toEqual(["bogus-sub"]);
    expect(missingTokens(help, "no-such-cmd")).toEqual(["no-such-cmd"]);
    // 真实二级命令仍然通过（不是把判定写成恒真）
    expect(missingTokens(help, "msg send")).toEqual([]);
    expect(missingTokens(help, "wb track open")).toEqual([]);
  });

  test("顶层常用命令覆盖清单不缺项（反向：别只覆盖好写的）", () => {
    const covered = new Set<string>();
    for (const a of ACTIONS) {
      covered.add(a.command.split(" ")[0]);
      for (const alias of a.aliases ?? []) covered.add(alias.split(" ")[0]);
    }
    const missing = COVERED_TOP_LEVEL.filter((c) => !covered.has(c));
    expect(missing).toEqual([]);
  });

  test("每个 docs 指向的主题与小节号真实存在", () => {
    for (const a of ACTIONS) {
      const [topicId, section] = a.docs.split("#");
      const topic = GUIDE_TOPICS.find((t) => t.id === topicId);
      if (!topic) throw new Error(`action ${a.command}: docs 主题 ${topicId} 不存在`);
      const heading = new RegExp(`(^|\\n)## ${section}\\. `);
      if (!heading.test(topic.body)) {
        throw new Error(`action ${a.command}: ${topicId} 里没有 "## ${section}. " 小节（docs=${a.docs}）`);
      }
    }
  });
});

describe("防漂移：guide.gen.ts 与 docs/guide/*.md 一致", () => {
  test("guide-gen.mjs --check 通过（CI 的 guide:check 同一条）", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "guide-gen.mjs"), "--check"], { encoding: "utf8" });
    if (r.status !== 0) console.error(r.stderr || r.stdout);
    expect(r.status).toBe(0);
  });

  test("每个主题的源文件都在，且 body 不以 front-matter 残留开头", () => {
    for (const t of GUIDE_TOPICS) {
      expect(t.body.startsWith("# ")).toBe(true);
      expect(t.body).not.toContain("\n---\ntitle:");
    }
  });
});
