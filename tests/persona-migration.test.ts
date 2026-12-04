import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { stripDiaIndex, withDiaIndex } from "../src/dia-index.ts";

// 升级迁移：dia 升级改了「期望字节」（如 agent md 末尾的能力索引块）时，
// 存量安装重新渲染一次就要收敛 —— 否则用户装完第一次 `render --check` / `verify` 就是红的。
//
// 关键场景（本文件）：**旧产物（无索引块）** → `dia postinstall` → `render --check` exit 0、`verify` ok。
// 反向：迁移不能靠「放宽 check」实现 —— 所以先断言「旧产物下 check 是红的」，再断言迁移后变绿。

const ROOT = join(import.meta.dir, "..");
const CLI = join(ROOT, "packages", "cli", "src", "index.ts");

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "dia-migrate-"));
  const home = join(dir, "home");
  const data = join(dir, "data");
  const agents = join(data, "agents-out");
  for (const d of [home, data, agents]) mkdirSync(d, { recursive: true });
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HOME: home,
    DIA_HOME: home,
    DIA_ROOT: data,
    DIA_DATA_DIR: data,
    DIA_CACHE_DIR: join(data, "cache"),
    DIA_OPENCODE_AGENTS_DIR: agents,
    DIA_DSH_PROFILES_DIR: join(data, "dsh-profiles"),
    DIA_NO_POSTINSTALL: "",
  };
  const run = (args: string[]) => spawnSync("bun", [CLI, ...args], { encoding: "utf8", env, timeout: 120_000 });
  return { dir, home, data, agents, run, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } } };
}

/** 造一个最小 opencode persona 源目录（与 persona 测试同构） */
function makePersona(id: string) {
  const src = mkdtempSync(join(tmpdir(), `dia-mig-src-${id}-`));
  mkdirSync(join(src, "agents"), { recursive: true });
  writeFileSync(join(src, "dia.json"), JSON.stringify({
    schema: 1, kind: "persona", id, version: "0.1.0",
    hosts: ["opencode"], entry: { opencode: `agents/${id}.md` },
  }));
  const body = `---\ndescription: ${id}\nmode: primary\n---\nYou are ${id}.\n`;
  writeFileSync(join(src, "agents", `${id}.md`), body);
  return { src, body };
}

describe("升级迁移：旧产物（无索引块）→ postinstall → 收敛", () => {
  test("check 先红（证明严格性没放水）→ 迁移 → check 绿 + verify ok + 二次渲染字节稳定", () => {
    const sb = sandbox();
    try {
      const { src, body } = makePersona("mig");
      const dest = join(sb.agents, "mig.md");
      expect(sb.run(["persona", "add", "mig", "--from", src]).status).toBe(0);
      expect(existsSync(dest)).toBe(true);

      // 模拟「上一版 dia 写的产物」：源字节原样，没有能力索引块
      writeFileSync(dest, body);

      // 旧产物下 --check 必须是红的（否则说明它是靠放水绿的）
      const red = sb.run(["persona", "render", "mig", "--check"]);
      expect(red.status).toBe(1);
      expect(red.stdout).toContain("drift 1");
      expect(sb.run(["persona", "verify", "mig"]).status).toBe(1);

      // 迁移（npm 全局安装后 postinstall 自动跑同一段逻辑）
      const mig = sb.run(["postinstall", "--quiet"]);
      expect(mig.status).toBe(0);
      expect(mig.stdout.trim()).toBe("");

      expect(readFileSync(dest, "utf8")).toBe(withDiaIndex(body));
      expect(sb.run(["persona", "render", "mig", "--check"]).status).toBe(0);
      const ok = sb.run(["persona", "verify", "mig"]);
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain("ok ");

      // 幂等 + 字节稳定：再迁移一次不写盘、两次渲染同一字节
      const again = sb.run(["postinstall"]);
      expect(again.status).toBe(0);
      expect(again.stdout).not.toContain("已重渲染");
      const once = readFileSync(dest, "utf8");
      expect(sb.run(["persona", "render", "mig"]).status).toBe(0);
      expect(readFileSync(dest, "utf8")).toBe(once);
      expect(sb.run(["persona", "render", "mig"]).status).toBe(0);
      expect(readFileSync(dest, "utf8")).toBe(once);
      // 正文没被动过
      expect(stripDiaIndex(once).trimEnd()).toBe(body.trimEnd());
    } finally { sb.cleanup(); }
  });

  test("postinstall 在有漂移时打印迁移摘要，无漂移时闭嘴", () => {
    const sb = sandbox();
    try {
      const { src, body } = makePersona("mig2");
      const dest = join(sb.agents, "mig2.md");
      expect(sb.run(["persona", "add", "mig2", "--from", src]).status).toBe(0);
      writeFileSync(dest, body);

      const first = sb.run(["postinstall"]);
      expect(first.status).toBe(0);
      expect(first.stdout).toContain("已重渲染 1 个 persona");
      expect(first.stdout).toContain("mig2");
      // 摘要必须带备份目录：自动重渲染覆盖了宿主产物，这是唯一能回滚的线索
      expect(first.stdout).toContain("覆盖前备份 →");
      expect(first.stdout).toContain(join("backups", "render-"));

      const second = sb.run(["postinstall"]);
      expect(second.status).toBe(0);
      expect(second.stdout).not.toContain("已重渲染");
    } finally { sb.cleanup(); }
  });

  test("迁移失败只告警：损坏的 lock / 不可渲染时不阻断 postinstall（仍退出 0）", () => {
    const sb = sandbox();
    try {
      const { src } = makePersona("brk");
      expect(sb.run(["persona", "add", "brk", "--from", src]).status).toBe(0);
      // 把 lock 写坏：render 会抛错 → 迁移必须吞掉并只告警
      const idDir = join(sb.data, "personas", "brk");
      const slot = join(idDir, "versions");
      const { readdirSync } = require("node:fs") as typeof import("node:fs");
      const dirs = existsSync(slot) ? readdirSync(slot) : readdirSync(idDir);
      const lockPath = join(existsSync(slot) ? slot : idDir, dirs[0], "dia.lock");
      writeFileSync(lockPath, "{not json");

      const r = sb.run(["postinstall"]);
      expect(r.status).toBe(0);
      expect(r.stderr).toContain("重渲染跳过");
    } finally { sb.cleanup(); }
  });
});
