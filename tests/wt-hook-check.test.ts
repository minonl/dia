import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wtHookCheck } from "../src/doctor";

const ORIG_CWD = process.cwd();
const KEYS = ["DIA_ROOT", "DIA_DATA_DIR", "DIA_HOME", "DIA_WT_SHELL_RC"];
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];
let dir = "";

afterEach(() => {
  process.chdir(ORIG_CWD);
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

describe("wt.hook 检查（simple-git-hooks 管理器）", () => {
  test("RC + shell export 在位 → ok（不再误判成缺钩子版本标记）", () => {
    dir = mkdtempSync(join(tmpdir(), "dia-wthook-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    mkdirSync(join(dir, ".git", "dia"), { recursive: true });
    writeFileSync(join(dir, ".git", "dia", "config.json"), JSON.stringify({ hooksManager: "simple-git-hooks" }));
    const data = join(dir, "data");
    mkdirSync(join(data, "hooks"), { recursive: true });
    writeFileSync(join(data, "hooks", "simple-git-hooks-rc.sh"), "dia wt guard \"$(basename \"$0\")\"\n");
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, ".zshenv"), 'export SIMPLE_GIT_HOOKS_RC="x"\n');
    process.env.DIA_ROOT = data;
    delete process.env.DIA_DATA_DIR;
    process.env.DIA_HOME = home;
    delete process.env.DIA_WT_SHELL_RC;
    process.chdir(dir);
    const c = wtHookCheck();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("SIMPLE_GIT_HOOKS_RC");
  });

  test("缺 RC → warn 且给修复命令", () => {
    dir = mkdtempSync(join(tmpdir(), "dia-wthook-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    mkdirSync(join(dir, ".git", "dia"), { recursive: true });
    writeFileSync(join(dir, ".git", "dia", "config.json"), JSON.stringify({ hooksManager: "simple-git-hooks" }));
    process.env.DIA_ROOT = join(dir, "data");
    delete process.env.DIA_DATA_DIR;
    process.env.DIA_HOME = join(dir, "home");
    delete process.env.DIA_WT_SHELL_RC;
    process.chdir(dir);
    const c = wtHookCheck();
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("dia wt adopt . --apply");
  });
});
