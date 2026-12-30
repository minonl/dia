import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as kit from "../src/kit.ts";

const KIT_DIR = join(import.meta.dir, "..", "kits", "clean-slice");
const SAVED: Record<string, string | undefined> = {};
const KEYS = ["DIA_HOME", "DIA_ROOT", "DIA_DATA_DIR", "DIA_INSTALL_DIR"];
let home = "";
let dataRoot = "";

beforeAll(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  home = mkdtempSync(join(tmpdir(), "dia-clean-slice-home-"));
  dataRoot = mkdtempSync(join(tmpdir(), "dia-clean-slice-data-"));
  process.env.DIA_HOME = home;
  process.env.DIA_ROOT = dataRoot;
  delete process.env.DIA_DATA_DIR;
  delete process.env.DIA_INSTALL_DIR;
});

afterAll(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  rmSync(home, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
});

function makeFilePathKit(id: string, version: string, content: string, to = "~/.config/opencode/agents/up-w.md"): string {
  const dir = mkdtempSync(join(tmpdir(), "dia-up-kit-"));
  mkdirSync(join(dir, "agents"), { recursive: true });
  writeFileSync(join(dir, "agents", "w.md"), content);
  writeFileSync(join(dir, "dia.json"), JSON.stringify({
    schema: 1, kind: "kit", id, version,
    files: [{ from: "agents/w.md", to }],
  }));
  return dir;
}

function backupContents(): { path: string; text: string }[] {
  const root = join(dataRoot, "backups");
  if (!existsSync(root)) return [];
  const out: { path: string; text: string }[] = [];
  for (const rel of readdirSync(root, { recursive: true }).map(String)) {
    const p = join(root, rel);
    try { if (lstatSync(p).isFile()) out.push({ path: p, text: readFileSync(p, "utf8") }); } catch { /* dir */ }
  }
  return out;
}

describe("clean-slice kit", () => {
  test("清单 / worker / skill 基本约束", () => {
    const m = JSON.parse(readFileSync(join(KIT_DIR, "dia.json"), "utf8"));
    expect(m.kind).toBe("kit");
    expect(m.id).toBe("clean-slice");
    expect(m.version).toBe("0.2.0");
    expect(m.tags).toContain("clean-slice");
    expect(m.files).toContainEqual(expect.objectContaining({
      from: "agents/dia-slice-worker.md",
      to: "~/.config/opencode/agents/dia-slice-worker.md",
    }));
    expect(m.files).toContainEqual(expect.objectContaining({
      from: "agents/dia-verifier.md",
      to: "~/.config/opencode/agents/dia-verifier.md",
    }));
    for (const name of ["swarm", "integration"]) {
      for (const dest of [
        `~/.config/opencode/skill/${name}`,
        `~/.agents/skills/${name}`,
        `~/.dsh/skills/${name}`,
      ]) {
        expect(m.skills).toContainEqual(expect.objectContaining({
          from: `skills/${name}`,
          mode: "link",
          to: dest,
        }));
      }
    }

    const worker = readFileSync(join(KIT_DIR, "agents", "dia-slice-worker.md"), "utf8");
    expect(worker.startsWith("---\n")).toBe(true);
    expect(worker).toMatch(/\nmode: subagent\n/);
    expect(worker).toContain("不要 spawn 其他 agent");
    expect(worker).toContain("commit 只在 brief 明确要求时做");
    // 最小 prompt：不带 persona 规则/领域知识
    expect(Buffer.byteLength(worker, "utf8")).toBeLessThan(1200);

    const verifier = readFileSync(join(KIT_DIR, "agents", "dia-verifier.md"), "utf8");
    expect(verifier.startsWith("---\n")).toBe(true);
    expect(verifier).toMatch(/\nmode: subagent\n/);
    expect(verifier).toMatch(/action: edit\s+resource: "\*"\s+effect: deny/);
    for (const needle of ["只读", "不读", "结论转述", "/tmp", "通过", "不通过", "无法判定", "evidence", "uncovered"]) {
      expect(verifier).toContain(needle);
    }

    const skill = readFileSync(join(KIT_DIR, "skills", "clean-slice", "SKILL.md"), "utf8");
    for (const needle of [
      "dia-slice-worker", "brief 四件套", "solo:", "总-分校验", "无法判定", "写域",
      "跨 worktree 并行写允许", "同一 worktree 内单写者", "dia-verifier", "persistent", "swarm", "integration",
    ]) {
      expect(skill).toContain(needle);
    }
    expect(skill).not.toContain("并行只能发生读");

    const swarmSkill = readFileSync(join(KIT_DIR, "skills", "swarm", "SKILL.md"), "utf8");
    expect(swarmSkill).toMatch(/^---\nname: swarm\n/);
    for (const needle of ["Frame", "Fan out", "Aggregate", "Report", "done predicate", "partition", "race", "mixed", "SHA", "gap", "gap ≠ pass"]) {
      expect(swarmSkill).toContain(needle);
    }

    const integrationSkill = readFileSync(join(KIT_DIR, "skills", "integration", "SKILL.md"), "utf8");
    expect(integrationSkill).toMatch(/^---\nname: integration\n/);
    for (const needle of ["唯一 lander", "merge", "cherry-pick", "组合树", "fail-closed", "bisect", "dia-verifier", "dia wt clean", "persistent"]) {
      expect(integrationSkill).toContain(needle);
    }
  });

  test("安装：渲染 worker agent md + 宿主 skill 软链，verify 通过", () => {
    const r = kit.install(KIT_DIR);
    expect(r.id).toBe("clean-slice");
    expect(r.changed).toBe(true);

    const workerPath = join(home, ".config/opencode/agents/dia-slice-worker.md");
    expect(existsSync(workerPath)).toBe(true);
    expect(readFileSync(workerPath, "utf8")).toContain("mode: subagent");
    const verifierPath = join(home, ".config/opencode/agents/dia-verifier.md");
    expect(existsSync(verifierPath)).toBe(true);
    expect(readFileSync(verifierPath, "utf8")).toContain("mode: subagent");
    expect(readFileSync(verifierPath, "utf8")).toContain("effect: deny");

    for (const name of ["clean-slice", "swarm", "integration"]) {
      for (const dest of [`~/.config/opencode/skill/${name}`, `~/.agents/skills/${name}`, `~/.dsh/skills/${name}`]) {
        const p = join(home, dest.slice(2));
        expect(lstatSync(p).isSymbolicLink()).toBe(true);
        expect(existsSync(join(p, "SKILL.md"))).toBe(true);
      }
    }

    expect(kit.verify("clean-slice").ok).toBe(true);
    // 知识页进入 kb 聚合检索的 kit 列表（tags 可见）
    expect(kit.installed().find((k) => k.id === "clean-slice")?.tags).toContain("clean-slice");
  });

  test("kit 升级：备份旧内容后覆盖；dry-run 不写；remove 不再误报 skipped", () => {
    const dest = join(home, ".config/opencode/agents/up-w.md");
    kit.install(makeFilePathKit("up-k", "0.1.0", "v1\n"));
    expect(readFileSync(dest, "utf8")).toBe("v1\n");

    // dry-run 升级：不写盘、不产生备份
    const backupsBefore = backupContents().length;
    const dry = kit.install(makeFilePathKit("up-k", "0.2.0", "v2\n"), { dryRun: true });
    expect(dry.rendered.length).toBeGreaterThan(0);
    expect(readFileSync(dest, "utf8")).toBe("v1\n");
    expect(backupContents().length).toBe(backupsBefore);

    // 版本 bump 后内容变化：无需 --force，自动备份旧文件再覆盖
    const r2 = kit.install(makeFilePathKit("up-k", "0.2.0", "v2\n"));
    expect(r2.changed).toBe(true);
    expect(readFileSync(dest, "utf8")).toBe("v2\n");
    expect(backupContents().some((b) => b.text === "v1\n")).toBe(true);
    expect(kit.verify("up-k").ok).toBe(true);

    // remove：升级后多版本 lock 不再把旧 sha 误报 skipped
    const rm = kit.remove("up-k");
    expect(rm.skipped).toEqual([]);
    expect(rm.removed).toContain(dest);
    expect(existsSync(dest)).toBe(false);
  });

  test("kit 回滚 / 同版本内容刷新 / 手改保护 / --force", () => {
    const dest = join(home, ".config/opencode/agents/up-w.md");
    // 回滚：0.2.0 之后重新装回 0.1.0（当前内容匹配新版 lock → 托管）
    kit.install(makeFilePathKit("up-k", "0.2.0", "v2\n"));
    kit.install(makeFilePathKit("up-k", "0.1.0", "v1\n"));
    expect(readFileSync(dest, "utf8")).toBe("v1\n");
    expect(kit.verify("up-k", "0.1.0").ok).toBe(true);

    // 同版本内容变化（未 bump）：旧内容匹配当前 lock → 允许备份后刷新
    kit.install(makeFilePathKit("up-k", "0.1.0", "v1b\n"));
    expect(readFileSync(dest, "utf8")).toBe("v1b\n");

    // 用户手改内容不匹配任何 lock 记录 → 拒绝覆盖；--force 才覆盖并备份手改内容
    writeFileSync(dest, "hand-edited\n");
    expect(() => kit.install(makeFilePathKit("up-k", "0.1.0", "v1b\n"))).toThrow(/E_CONFLICT/);
    expect(() => kit.install(makeFilePathKit("up-k", "0.1.0", "v1c\n"), { force: true })).not.toThrow();
    expect(readFileSync(dest, "utf8")).toBe("v1c\n");
    expect(backupContents().some((b) => b.text === "hand-edited\n")).toBe(true);
    expect(kit.remove("up-k").skipped).toEqual([]);
  });

  test("跨 kit 同路径冲突：不会被别的 kit 的旧 lock 当成托管", () => {
    const dest = join(home, ".config/opencode/agents/shared-w.md");
    kit.install(makeFilePathKit("cross-a", "0.1.0", "A\n", "~/.config/opencode/agents/shared-w.md"));
    expect(readFileSync(dest, "utf8")).toBe("A\n");
    expect(() => kit.install(makeFilePathKit("cross-b", "0.1.0", "B\n", "~/.config/opencode/agents/shared-w.md")))
      .toThrow(/E_CONFLICT/);
    expect(readFileSync(dest, "utf8")).toBe("A\n");
    expect(kit.list().some((k) => k.id === "cross-b")).toBe(false);
  });
});
