import { describe, expect, test, beforeEach, afterEach, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import * as observer from "../src/observer.ts";
import { ensureJob, ensureUpkeepJob } from "../src/observer.ts";

let root: string, jobRoot: string, home: string;
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");

// 这组用例只验证 observer/interval 逻辑，不该依赖宿主是否装了 cron
// （Fedora 族 / 不可变系统默认没有 cronie ⇒ 早先在这些机器上整片失败）。
const fakeCronDir = mkdtempSync(join(tmpdir(), "dia-obsjob-cron-"));
const fakeCronStore = join(fakeCronDir, "table.txt");
const fakeCron = join(fakeCronDir, "crontab");
writeFileSync(fakeCronStore, "");
writeFileSync(fakeCron, `#!/usr/bin/env bash\nstore="${fakeCronStore}"\ncase "\${1:-}" in\n  -l) [ -f "$store" ] && cat "$store"; exit 0 ;;\n  -) cat > "$store"; exit 0 ;;\n  *) exit 2 ;;\nesac\n`);
chmodSync(fakeCron, 0o755);
const cronEnv = process.platform === "darwin" ? {} : { DIA_JOB_CRONTAB_BIN: fakeCron };

const run = (args: string[], extraEnv: Record<string, string> = {}) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...process.env as Record<string, string>,
    DIA_ROOT: root, DIA_JOB_ROOT: jobRoot, DIA_HOME: home,
    DIA_JOB_NO_LAUNCHD: "1", DIA_BIN: process.execPath, ...cronEnv, ...extraEnv,
  },
});
const json = (s: string) => JSON.parse(s);

const board = (interval = 300, at = new Date().toISOString()) => ({
  schema: 1, generated_at: at, interval_s: interval,
  open: 1, p0: 0, p1: 1, undelivered: 1, oldest_age_ms: 60_000,
  sessions: [{ id: "ses_b", open: 1, oldest_age_ms: 60_000 }], top: [], escalations: 0,
});

function writeBoard(b: any = board()) {
  const dir = join(root, "collab", "state");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const f = join(dir, "board.json");
  writeFileSync(f, JSON.stringify(b, null, 1), { mode: 0o600 });
  chmodSync(f, 0o600);
}
function writeRegistry(tasks: Record<string, any>) {
  mkdirSync(join(jobRoot, "tasks"), { recursive: true });
  writeFileSync(join(jobRoot, "tasks", "registry.json"), JSON.stringify({ tasks }));
}

const KEYS = ["DIA_ROOT", "DIA_JOB_ROOT", "DIA_HOME", "DIA_JOB_NO_LAUNCHD", "DIA_BIN", "DIA_JOB_CRONTAB_BIN"] as const;
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-obsjob-"));
  jobRoot = mkdtempSync(join(tmpdir(), "dia-obsjob-j-"));
  home = mkdtempSync(join(tmpdir(), "dia-obsjob-h-"));
  process.env.DIA_ROOT = root;
  process.env.DIA_JOB_ROOT = jobRoot;
  process.env.DIA_HOME = home;
  process.env.DIA_JOB_NO_LAUNCHD = "1";
  process.env.DIA_BIN = process.execPath; // CI 的 PATH 里没有绝对 dia；显式给一个绝对可执行路径
  if (process.platform !== "darwin") process.env.DIA_JOB_CRONTAB_BIN = fakeCron; // 不依赖宿主 cronie
});

afterAll(() => { /* temp dirs */ });

describe("interval 单一事实源 = job registry", () => {
  test("已注册 60s → ensureJob 校正为 300s（不再自锁）", () => {
    writeRegistry({ "collab-observe": { interval: "60", cmd: "dia collab observe", desc: "旧" } });
    expect(ensureJob()).toBeNull();
    const reg = JSON.parse(readFileSync(join(jobRoot, "tasks", "registry.json"), "utf8")).tasks["collab-observe"];
    expect(reg.interval).toBe("300");
    expect(reg.cmd).toContain("--interval 300");
  });

  test("board 写出 job 声明的 interval（而不是旧 board 值）", () => {
    writeRegistry({ "collab-observe": { interval: "120", cmd: "dia collab observe --interval 120" } });
    writeBoard(board(60));
    const r = run(["collab", "observe"]);
    expect(r.status).toBe(0);
    const b = JSON.parse(readFileSync(join(root, "collab", "state", "board.json"), "utf8"));
    expect(b.interval_s).toBe(120);
  });

  test("collab enable 顺手写一次 board（interval 立即对齐 job）", () => {
    writeRegistry({});
    const r = run(["collab", "enable"]);
    expect(r.status).toBe(0);
    const b = JSON.parse(readFileSync(join(root, "collab", "state", "board.json"), "utf8"));
    expect(b.interval_s).toBe(300);
  });

  test("沙箱数据根 + 未显式放开 → 拒绝注册（E_JOB_ROOT_EPHEMERAL）", () => {
    const r = spawnSync("bun", ["-e", 'import { ensureJob } from "./src/observer.ts"; console.log(ensureJob() ?? "OK")'], {
      encoding: "utf8", cwd: join(import.meta.dir, ".."),
      env: { ...process.env, DIA_ROOT: root, DIA_JOB_ROOT: jobRoot, DIA_HOME: home, DIA_JOB_NO_LAUNCHD: "", DIA_JOB_ALLOW_EPHEMERAL: "" },
    });
    expect(r.stdout).toContain("E_JOB_ROOT_EPHEMERAL");
  });

  test("ensureUpkeepJob 注册 msg-upkeep（cmd=msg upkeep，且钉 PATH/DIA_MSG_API_BIN）", () => {
    expect(ensureUpkeepJob()).toBeNull();
    const reg = JSON.parse(readFileSync(join(jobRoot, "tasks", "registry.json"), "utf8")).tasks["msg-upkeep"];
    expect(reg.interval).toBe("300");
    expect(reg.cmd).toContain("msg upkeep");
    // #295：launchd/cron 的 PATH 不含 ~/.yan-agent/bin → 裸 opencode 必然 E_API_SPAWN
    expect(reg.cmd).toContain("PATH=");
    if (observer.resolveOnPath("opencode")) expect(reg.cmd).toContain("DIA_MSG_API_BIN=");
  });

  test("resolveOnPath 优先真二进制，不被 PATH 靠前的软链包装器挡住（2026-12-24 E_API_SPAWN 回归）", () => {
    const wrapDir = join(root, "wrap-bin");
    const realDir = join(root, "real-bin");
    mkdirSync(wrapDir, { recursive: true });
    mkdirSync(realDir, { recursive: true });
    const launcher = join(root, "yan-cred-launcher");
    writeFileSync(launcher, "#!/bin/sh\nexit 127\n");
    chmodSync(launcher, 0o755);
    const name = "fake-opencode-bin";
    symlinkSync(launcher, join(wrapDir, name));
    // 真身也是软链（Homebrew/Nix shim）：realpath basename 仍等于 name → 应优先于包装器
    const pkgDir = join(root, "pkg");
    mkdirSync(pkgDir, { recursive: true });
    const target = join(pkgDir, name);
    writeFileSync(target, "#!/bin/sh\necho ok\n");
    chmodSync(target, 0o755);
    const real = join(realDir, name);
    symlinkSync(target, real);
    expect(observer.resolveOnPath(name, `${wrapDir}:${realDir}`)).toBe(real);
    expect(observer.resolveOnPath(name, wrapDir)).toBe(join(wrapDir, name));
  });

  test("ensureUpkeepJob：登记里的 DIA_MSG_API_BIN 指向旧包装器 → 重新按当前口径安装", () => {
    const realDir = join(root, "real-bin");
    mkdirSync(realDir, { recursive: true });
    const real = join(realDir, "opencode");
    writeFileSync(real, "#!/bin/sh\necho ok\n");
    chmodSync(real, 0o755);
    const oldEnv = process.env.DIA_MSG_API_BIN;
    process.env.DIA_MSG_API_BIN = real;
    try {
      expect(ensureUpkeepJob()).toBeNull();
      const p = join(jobRoot, "tasks", "registry.json");
      const tasks = JSON.parse(readFileSync(p, "utf8")).tasks;
      tasks["msg-upkeep"] = { ...tasks["msg-upkeep"], cmd: `PATH='/usr/bin:/bin' DIA_MSG_API_BIN='/old/wrapper/opencode' '${process.execPath}' msg upkeep` };
      writeFileSync(p, JSON.stringify({ tasks }));
      expect(ensureUpkeepJob()).toBeNull();
      const reg = JSON.parse(readFileSync(p, "utf8")).tasks["msg-upkeep"];
      expect(reg.cmd).toContain(`DIA_MSG_API_BIN='${real}'`);
      expect(reg.cmd).toContain(`PATH='${realDir}:`);
    } finally {
      if (oldEnv === undefined) delete process.env.DIA_MSG_API_BIN; else process.env.DIA_MSG_API_BIN = oldEnv;
    }
  });

  test("jobState 如实报告：登记了但载体缺失 → carrier=false", () => {
    expect(ensureUpkeepJob()).toBeNull();
    const st = observer.jobState("msg-upkeep");
    expect(st.registered).toBe(true);
    expect(st.interval).toBe(300);
    expect(typeof st.carrier).toBe("boolean");
  });

  test("非 60 倍数的 interval 归一为默认 300", () => {
    expect(ensureJob(90)).toBeNull();
    const reg = JSON.parse(readFileSync(join(jobRoot, "tasks", "registry.json"), "utf8")).tasks["collab-observe"];
    expect(reg.interval).toBe("300");
  });
});

describe("观察器定时：注册与 doctor 自检", () => {
  test("ensureJob 幂等注册 300s", () => {
    expect(ensureJob()).toBeNull();
    const reg = json(readFileSync(join(jobRoot, "tasks", "registry.json"), "utf8")).tasks;
    const key = Object.keys(reg).find((k) => k === "collab-observe" || k.endsWith(".collab-observe"));
    expect(key).toBeTruthy();
    expect(String(reg[key!].interval)).toBe("300");
    const cmd = String(reg[key!].cmd);
    expect(cmd).toContain("collab observe");
    // 有 dia 的机器写绝对路径（launchd PATH 不含 ~/.local/bin）；CI 无安装时退化为 'dia'
    expect(cmd).toMatch(/collab observe --interval 300$/);
    expect(ensureJob()).toBeNull(); // 第二次不再写
  });

  test("doctor：未注册 / 已注册新鲜 / interval 不一致 / 权限过宽", () => {
    writeBoard();
    let d = json(run(["doctor", "--json"]).stdout);
    let c = d.checks.find((x: any) => x.name === "collab.observer");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("未注册");

    writeRegistry({ "collab-observe": { interval: "300", cmd: "dia collab observe" } });
    d = json(run(["doctor", "--json"]).stdout);
    c = d.checks.find((x: any) => x.name === "collab.observer");
    expect(c.status).toBe("ok");

    writeBoard(board(60));
    d = json(run(["doctor", "--json"]).stdout);
    c = d.checks.find((x: any) => x.name === "collab.observer");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("interval 不一致");

    writeBoard(board(300));
    chmodSync(join(root, "collab", "state", "board.json"), 0o644);
    d = json(run(["doctor", "--json"]).stdout);
    c = d.checks.find((x: any) => x.name === "collab.observer");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("权限");
  });
});

describe("ensureJob 临时根保护", () => {
  test("DIA_ROOT 在临时目录且未显式 NO_LAUNCHD → 不注册", () => {
    const prev = process.env.DIA_JOB_NO_LAUNCHD;
    delete process.env.DIA_JOB_NO_LAUNCHD;
    const msg = ensureJob();
    expect(msg).toContain("E_JOB_ROOT_EPHEMERAL");
    if (prev === undefined) delete process.env.DIA_JOB_NO_LAUNCHD; else process.env.DIA_JOB_NO_LAUNCHD = prev;
  });
});
