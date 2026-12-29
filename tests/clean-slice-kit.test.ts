import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as kit from "../src/kit.ts";

const KIT_DIR = join(import.meta.dir, "..", "kits", "clean-slice");
const SAVED: Record<string, string | undefined> = {};
const KEYS = ["DIA_HOME", "DIA_ROOT", "DIA_DATA_DIR", "DIA_INSTALL_DIR"];
let home = "";

beforeAll(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  home = mkdtempSync(join(tmpdir(), "dia-clean-slice-home-"));
  process.env.DIA_HOME = home;
  process.env.DIA_ROOT = mkdtempSync(join(tmpdir(), "dia-clean-slice-data-"));
  delete process.env.DIA_DATA_DIR;
  delete process.env.DIA_INSTALL_DIR;
});

afterAll(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
});

describe("clean-slice kit", () => {
  test("清单 / worker / skill 基本约束", () => {
    const m = JSON.parse(readFileSync(join(KIT_DIR, "dia.json"), "utf8"));
    expect(m.kind).toBe("kit");
    expect(m.id).toBe("clean-slice");
    expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(m.tags).toContain("clean-slice");
    expect(m.files).toContainEqual(expect.objectContaining({
      from: "agents/dia-slice-worker.md",
      to: "~/.config/opencode/agents/dia-slice-worker.md",
    }));

    const worker = readFileSync(join(KIT_DIR, "agents", "dia-slice-worker.md"), "utf8");
    expect(worker.startsWith("---\n")).toBe(true);
    expect(worker).toMatch(/\nmode: subagent\n/);
    expect(worker).toContain("不要 spawn 其他 agent");
    // 最小 prompt：不带 persona 规则/领域知识
    expect(Buffer.byteLength(worker, "utf8")).toBeLessThan(1200);

    const skill = readFileSync(join(KIT_DIR, "skills", "clean-slice", "SKILL.md"), "utf8");
    for (const needle of ["dia-slice-worker", "brief 四件套", "solo:", "总-分校验", "无法判定", "写域"]) {
      expect(skill).toContain(needle);
    }
  });

  test("安装：渲染 worker agent md + 宿主 skill 软链，verify 通过", () => {
    const r = kit.install(KIT_DIR);
    expect(r.id).toBe("clean-slice");
    expect(r.changed).toBe(true);

    const workerPath = join(home, ".config/opencode/agents/dia-slice-worker.md");
    expect(existsSync(workerPath)).toBe(true);
    expect(readFileSync(workerPath, "utf8")).toContain("mode: subagent");

    for (const dest of ["~/.config/opencode/skill/clean-slice", "~/.agents/skills/clean-slice", "~/.dsh/skills/clean-slice"]) {
      const p = join(home, dest.slice(2));
      expect(lstatSync(p).isSymbolicLink()).toBe(true);
      expect(existsSync(join(p, "SKILL.md"))).toBe(true);
    }

    expect(kit.verify("clean-slice").ok).toBe(true);
    // 知识页进入 kb 聚合检索的 kit 列表（tags 可见）
    expect(kit.installed().find((k) => k.id === "clean-slice")?.tags).toContain("clean-slice");
  });

  test("kit 升级：旧版渲染过的 file 归自家托管，可备份后覆盖；同版本手改仍冲突", () => {
    const mk = (version: string, content: string) => {
      const dir = mkdtempSync(join(tmpdir(), "dia-up-kit-"));
      mkdirSync(join(dir, "agents"), { recursive: true });
      writeFileSync(join(dir, "agents", "w.md"), content);
      writeFileSync(join(dir, "dia.json"), JSON.stringify({
        schema: 1, kind: "kit", id: "up-k", version,
        files: [{ from: "agents/w.md", to: "~/.config/opencode/agents/up-w.md" }],
      }));
      return dir;
    };
    const dest = join(home, ".config/opencode/agents/up-w.md");

    kit.install(mk("0.1.0", "v1\n"));
    expect(readFileSync(dest, "utf8")).toBe("v1\n");

    // 版本 bump 后内容变化：无需 --force，自动备份旧文件再覆盖
    const r2 = kit.install(mk("0.2.0", "v2\n"));
    expect(r2.changed).toBe(true);
    expect(readFileSync(dest, "utf8")).toBe("v2\n");
    const backups = readdirSync(join(process.env.DIA_ROOT!, "backups"), { recursive: true }).map(String);
    expect(backups.some((p) => p.endsWith("up-w.md"))).toBe(true);
    expect(kit.verify("up-k").ok).toBe(true);

    // 同版本重装不把用户手改当托管：仍拒绝覆盖
    writeFileSync(dest, "hand-edited\n");
    expect(() => kit.install(mk("0.2.0", "v2\n"))).toThrow(/E_CONFLICT/);
  });
});
