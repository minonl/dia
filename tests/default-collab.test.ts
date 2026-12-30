import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import * as defaultCollab from "../src/default-collab.ts";
import * as kit from "../src/kit.ts";

const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const ENV_KEYS = [
  "DIA_HOME", "DIA_ROOT", "DIA_DATA_DIR", "DIA_INSTALL_DIR", "DIA_HOME_INSTALL",
  "DIA_STATE_DIR", "DIA_KIT_LOCK_MS", "XDG_CONFIG_HOME", "DIA_COLLAB_AUTO",
] as const;
const SAVED: Record<string, string | undefined> = {};
const TEMPS: string[] = [];

beforeAll(() => {
  for (const k of ENV_KEYS) SAVED[k] = process.env[k];
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  for (const d of TEMPS) rmSync(d, { recursive: true, force: true });
});

interface Sandbox { home: string; root: string; xdg: string; auto: "1" | "0" | "default" }

function sandbox(auto: "1" | "0" | "default" = "1"): Sandbox {
  const home = mkdtempSync(join(tmpdir(), "dia-collab-home-"));
  const root = mkdtempSync(join(tmpdir(), "dia-collab-data-"));
  const xdg = mkdtempSync(join(tmpdir(), "dia-collab-xdg-"));
  TEMPS.push(home, root, xdg);
  return { home, root, xdg, auto };
}

function envFor(sb: Sandbox, extra: Record<string, string | undefined> = {}): Record<string, string> {
  const e: Record<string, string | undefined> = {
    ...process.env,
    DIA_HOME: sb.home,
    DIA_ROOT: sb.root,
    DIA_DATA_DIR: sb.root,
    XDG_CONFIG_HOME: sb.xdg,
  };
  for (const k of ["DIA_INSTALL_DIR", "DIA_HOME_INSTALL", "DIA_STATE_DIR", "DIA_KIT_LOCK_MS"]) delete e[k];
  if (sb.auto === "default") delete e.DIA_COLLAB_AUTO;
  else e.DIA_COLLAB_AUTO = sb.auto;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete e[k];
    else e[k] = v;
  }
  return e as Record<string, string>;
}

function withEnv<T>(sb: Sandbox, fn: () => T, extra: Record<string, string | undefined> = {}): T {
  const e = envFor(sb, extra);
  const keys = new Set<string>([...ENV_KEYS, ...Object.keys(extra)]);
  const prev = new Map<string, string | undefined>();
  for (const k of keys) prev.set(k, process.env[k]);
  for (const k of keys) {
    const v = e[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const k of keys) {
      const v = prev.get(k);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const instructionsOf = (sb: Sandbox) => join(sb.xdg, "opencode", "AGENTS.md");

function backupsOf(sb: Sandbox): { name: string; text: string }[] {
  const dir = join(sb.root, "backups");
  if (!existsSync(dir)) return [];
  const out: { name: string; text: string }[] = [];
  for (const rel of readdirSync(dir, { recursive: true }).map(String)) {
    const p = join(dir, rel);
    try {
      if (statSync(p).isFile()) out.push({ name: rel, text: readFileSync(p, "utf8") });
    } catch { /* dir */ }
  }
  return out;
}

const countOf = (text: string, needle: string) => text.split(needle).length - 1;

describe("dia 默认协作行为自举（default-collab）", () => {
  test("受管块正文精炼且覆盖硬规则", () => {
    expect(Buffer.byteLength(defaultCollab.DEFAULT_BEHAVIOR, "utf8")).toBeLessThanOrEqual(1800);
    for (const needle of [
      "dia-slice-worker", "三例外", "solo:", "brief 四件套", "clean-slice",
      "总-分校验", "无法判定", "写域", "dia-verifier", "persistent", "不越权",
    ]) {
      expect(defaultCollab.DEFAULT_BEHAVIOR).toContain(needle);
    }
  });

  test("ensure 装配内置 clean-slice kit 并写入 instructions 受管块", () => {
    const sb = sandbox("1");
    const r = withEnv(sb, () => defaultCollab.ensure());
    expect(r.ok).toBe(true);
    expect(r.kit).toBe("clean-slice@0.2.0");
    expect(r.instructions).toBe("written");

    const file = instructionsOf(sb);
    expect(existsSync(file)).toBe(true);
    const text = readFileSync(file, "utf8");
    expect(text).toContain(defaultCollab.MANAGED_BEGIN);
    expect(text).toContain(defaultCollab.MANAGED_END);
    expect(text).toContain("dia-slice-worker");
    expect(countOf(text, defaultCollab.MANAGED_BEGIN)).toBe(1);
    expect(countOf(text, defaultCollab.MANAGED_END)).toBe(1);

    expect(existsSync(join(sb.root, "kits", "clean-slice"))).toBe(true);
    const inst = withEnv(sb, () => kit.installed().find((k) => k.id === "clean-slice"));
    expect(inst?.version).toBe("0.2.0");
    expect(inst?.dir).toBe(join(sb.root, "kits", "clean-slice", "0.2.0"));
    expect(existsSync(join(sb.home, ".config", "opencode", "agents", "dia-slice-worker.md"))).toBe(true);
    expect(existsSync(join(sb.home, ".config", "opencode", "agents", "dia-verifier.md"))).toBe(true);
    expect(existsSync(join(sb.home, ".config", "opencode", "skill", "clean-slice", "SKILL.md"))).toBe(true);

    const st = withEnv(sb, () => defaultCollab.status());
    expect(st.kit_installed).toBe("0.2.0");
    expect(st.instructions_installed).toBe(true);
    expect(st.instructions_path).toBe(file);
    expect(st.kit_dir).toContain(join("kits", "clean-slice"));
    expect(st.auto).toBe(true);
  });

  test("幂等：再次 ensure 返回 unchanged，块只出现一次且不产生备份", () => {
    const sb = sandbox("1");
    const r1 = withEnv(sb, () => defaultCollab.ensure());
    expect(r1.instructions).toBe("written");
    const first = readFileSync(instructionsOf(sb), "utf8");
    const backupsBefore = backupsOf(sb).length;
    const r2 = withEnv(sb, () => defaultCollab.ensure());
    expect(r2.ok).toBe(true);
    expect(r2.instructions).toBe("unchanged");
    expect(readFileSync(instructionsOf(sb), "utf8")).toBe(first);
    expect(countOf(first, defaultCollab.MANAGED_BEGIN)).toBe(1);
    expect(backupsOf(sb).length).toBe(backupsBefore);
  });

  test("保留已有用户内容并先备份原文件", () => {
    const sb = sandbox("1");
    const file = instructionsOf(sb);
    mkdirSync(join(file, ".."), { recursive: true });
    const original = "# 用户约定\n\n- keep me\n";
    writeFileSync(file, original);
    const r = withEnv(sb, () => defaultCollab.ensure());
    expect(r.ok).toBe(true);
    expect(r.instructions).toBe("written");
    const text = readFileSync(file, "utf8");
    expect(text.startsWith("# 用户约定\n\n- keep me")).toBe(true);
    expect(text).toContain(defaultCollab.DEFAULT_BEHAVIOR.split("\n")[0]);
    const baks = backupsOf(sb).filter((b) => b.name.includes("collab"));
    expect(baks.length).toBe(1);
    expect(baks[0].text).toBe(original);
    expect(baks[0].name).toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  test("已有旧受管块被原地替换，前后用户内容保留", () => {
    const sb = sandbox("1");
    const file = instructionsOf(sb);
    mkdirSync(join(file, ".."), { recursive: true });
    const old = `# 旧用户内容\n\n${defaultCollab.MANAGED_BEGIN}\n旧版块正文\n${defaultCollab.MANAGED_END}\n\n尾部用户内容\n`;
    writeFileSync(file, old);
    const r = withEnv(sb, () => defaultCollab.ensure());
    expect(r.ok).toBe(true);
    expect(r.instructions).toBe("written");
    const text = readFileSync(file, "utf8");
    expect(text).toContain("# 旧用户内容");
    expect(text).toContain("尾部用户内容");
    expect(text).not.toContain("旧版块正文");
    expect(text).toContain("总-分校验");
    expect(countOf(text, defaultCollab.MANAGED_BEGIN)).toBe(1);
    expect(countOf(text, defaultCollab.MANAGED_END)).toBe(1);
    const baks = backupsOf(sb).filter((b) => b.name.includes("collab"));
    expect(baks.length).toBe(1);
    expect(baks[0].text).toBe(old);
  });

  test("status 反映缺失/已装", () => {
    const sb = sandbox("1");
    const file = instructionsOf(sb);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "# 只有用户内容\n");
    const before = withEnv(sb, () => defaultCollab.status());
    expect(before.kit_installed).toBeNull();
    expect(before.instructions_installed).toBe(false);
    expect(before.instructions_path).toBe(file);
    expect(before.auto).toBe(true);
    withEnv(sb, () => defaultCollab.ensure());
    const after = withEnv(sb, () => defaultCollab.status());
    expect(after.kit_installed).toBe("0.2.0");
    expect(after.instructions_installed).toBe(true);
  });

  test("auto gate：非 ~/.dia 数据根默认跳过且不写盘；force 可覆盖", () => {
    const sb = sandbox("default");
    const r = withEnv(sb, () => defaultCollab.ensure());
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/^auto-install-skipped/);
    expect(existsSync(instructionsOf(sb))).toBe(false);
    const st = withEnv(sb, () => defaultCollab.status());
    expect(st.auto).toBe(false);
    expect(st.kit_installed).toBeNull();
    expect(st.instructions_installed).toBe(false);

    const forced = withEnv(sb, () => defaultCollab.ensure({ force: true }));
    expect(forced.ok).toBe(true);
    expect(forced.instructions).toBe("written");
    expect(existsSync(instructionsOf(sb))).toBe(true);
  });

  test("DIA_COLLAB_AUTO=0 强制关闭；=1 在非默认根也允许", () => {
    const sb0 = sandbox("0");
    const r0 = withEnv(sb0, () => defaultCollab.ensure());
    expect(r0.ok).toBe(false);
    expect(r0.reason).toMatch(/^auto-install-skipped/);
    expect(existsSync(instructionsOf(sb0))).toBe(false);

    const sb1 = sandbox("1");
    const r1 = withEnv(sb1, () => defaultCollab.ensure());
    expect(r1.ok).toBe(true);
    expect(existsSync(instructionsOf(sb1))).toBe(true);
  });

  test("CLI postinstall 装配并打印 collab 行；--quiet 零 stdout", () => {
    const sb = sandbox("1");
    const r = spawnSync("bun", [cli, "postinstall"], { encoding: "utf8", env: envFor(sb) });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("collab");
    expect(r.stdout).toContain("clean-slice@0.2.0");
    expect(r.stdout).toContain("instructions=written");
    expect(existsSync(instructionsOf(sb))).toBe(true);
    const inst = withEnv(sb, () => kit.installed().find((k) => k.id === "clean-slice"));
    expect(inst?.version).toBe("0.2.0");

    const quiet = sandbox("1");
    const rq = spawnSync("bun", [cli, "postinstall", "--quiet"], { encoding: "utf8", env: envFor(quiet) });
    expect(rq.status).toBe(0);
    expect(rq.stdout.trim()).toBe("");
    expect(existsSync(instructionsOf(quiet))).toBe(true);
  });

  test("doctor default-behavior：缺失 warn；装好 ok；非默认根跳过 ok", () => {
    const sb = sandbox("1");
    const before = spawnSync("bun", [cli, "doctor", "--json"], { encoding: "utf8", env: envFor(sb) });
    const dj = JSON.parse(before.stdout);
    const b1 = dj.checks.find((c: any) => c.name === "default-behavior");
    expect(b1).toBeTruthy();
    expect(b1.status).toBe("warn");
    expect(b1.detail).toContain("dia postinstall");

    withEnv(sb, () => defaultCollab.ensure());
    const after = spawnSync("bun", [cli, "doctor", "--json"], { encoding: "utf8", env: envFor(sb) });
    const da = JSON.parse(after.stdout);
    const b2 = da.checks.find((c: any) => c.name === "default-behavior");
    expect(b2.status).toBe("ok");
    expect(b2.detail).toContain("clean-slice@0.2.0");
    expect(b2.detail).toContain(instructionsOf(sb));

    const skip = sandbox("default");
    const skipRun = spawnSync("bun", [cli, "doctor", "--json"], { encoding: "utf8", env: envFor(skip) });
    const ds = JSON.parse(skipRun.stdout);
    const b3 = ds.checks.find((c: any) => c.name === "default-behavior");
    expect(b3.status).toBe("ok");
    expect(b3.detail).toBe("非默认数据根（跳过）");
  });
});
