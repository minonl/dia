import { describe, expect, test, beforeEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 唤醒闸门（kind gate）：**是否唤醒在选通道之前算一次**，tmux / ACP 只在 wake=true 时才走。
// 为什么必须先钉死：tmux 注入末尾会 `send-keys Enter`（提交）、ACP 会跑完整一轮 —— 两者都是「强制唤醒」，
// 对 kind=notify 无条件唤醒等于「notify 也烧 token」。本机 0 pane / 0 acp_cmd 掩盖了这个 bug。
// 全部假 bin（fake-tmux / fake-opencode-api / fake acp），零联网。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const fixtures = join(import.meta.dir, "fixtures");
const fakeApi = join(fixtures, "fake-opencode-api.sh");

let root: string;
let bin: string;
let tmuxLog: string;
let apiLog: string;

const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...(process.env as Record<string, string>),
    DIA_ROOT: root,
    DIA_HOME: root,
    DIA_DATA_DIR: root,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_TMUX_LOG: tmuxLog,
    FAKE_API_TRANSCRIPT: apiLog,
    DIA_MSG_WEBHOOK_URL: "",
    DIA_MSG_OPENCODE_API: "auto",
    DIA_MSG_API_BIN: fakeApi,
    ...env,
  },
});

function session(id: string, extra: Record<string, unknown> = {}) {
  const dir = join(root, "collab", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host: "opencode", display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
    ...extra,
  }));
}

const tmuxCalls = (): string => (existsSync(tmuxLog) ? readFileSync(tmuxLog, "utf8") : "");
const apiCalls = (): string[] => (existsSync(apiLog) ? readFileSync(apiLog, "utf8").split("\n").filter(Boolean) : []);
const events = (): string => {
  const f = join(root, "collab", "events", `${new Date().toISOString().slice(0, 7)}.jsonl`);
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
/** ACP 子进程的日志文件就是「是否 spawn 过」的铁证（startAcpNotify 总会先开这个 fd）。 */
const acpSpawns = (): string[] => {
  const dir = join(root, "collab", "deliver");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.startsWith("acp-auto-"));
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-wakegate-"));
  bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, src] of [["tmux", join(fixtures, "fake-tmux.sh")]] as [string, string][]) {
    writeFileSync(join(bin, name), readFileSync(src));
    chmodSync(join(bin, name), 0o755);
  }
  // 假 acp 命令：被 spawn 就会留下 acp-auto-<id>.log（内容无所谓，这里直接让它立刻失败退出）
  writeFileSync(join(bin, "fake-acp.sh"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "fake-acp.sh"), 0o755);
  tmuxLog = join(root, "tmux.log");
  apiLog = join(root, "api.log");
  session("ses_s", { host: "opencode" });
});

describe("kind 闸门：唤醒判断在选通道之前", () => {
  test("有 pane + kind=notify → 不注入（fake tmux 0 次调用），落 opencode-api(queued) 并留 skip_reason=kind", () => {
    session("ses_b", { host: "opencode", pane: "%1", pane_pid: "123", pane_start: "1", pane_cwd: "/tmp" });
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify"],
      { FAKE_TMUX_SCENARIO: "idle", FAKE_API_SCENARIO: "ok" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=opencode-api(queued)");
    // 一次 tmux 都不许调（连 capture-pane 都不该有）
    expect(tmuxCalls()).toBe("");
    expect(existsSync(tmuxLog)).toBe(false);
    // 跳过必须可解释：事件里有 inject.skipped + skip_reason=kind + transport=tmux
    const ev = events();
    expect(ev).toContain('"event":"inject.skipped"');
    expect(ev).toContain('"skip_reason":"kind"');
    expect(ev).toContain('"transport":"tmux"');
    // 且真的只入队（fake bin 收到 resume:false + delivery:queue）
    expect(apiCalls().at(-1)).toContain('"resume":false');
    expect(apiCalls().at(-1)).toContain('"delivery":"queue"');
  });

  test("有 pane + kind=reply → 走 tmux（答完问题要唤醒等待方）", () => {
    session("ses_b", { host: "opencode", pane: "%1", pane_pid: "123", pane_start: "1", pane_cwd: "/tmp" });
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "reply"],
      { FAKE_TMUX_SCENARIO: "idle" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=tmux");
    expect(tmuxCalls()).toContain("paste-buffer");
  });

  test("有 pane + kind=question → 仍注入，notified=tmux", () => {
    session("ses_b", { host: "opencode", pane: "%1", pane_pid: "123", pane_start: "1", pane_cwd: "/tmp" });
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "question"],
      { FAKE_TMUX_SCENARIO: "idle" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=tmux");
    expect(tmuxCalls()).toContain("paste-buffer");
    expect(events()).not.toContain('"event":"inject.skipped"');
  });

  test("有 acp_cmd + kind=notify → 不跑 ACP（0 次 spawn），落 opencode-api(queued)", () => {
    session("ses_b", { host: "opencode", acp_cmd: `sh ${join(bin, "fake-acp.sh")}` });
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify"],
      { FAKE_API_SCENARIO: "ok" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=opencode-api(queued)");
    expect(acpSpawns()).toEqual([]);
    const ev = events();
    expect(ev).toContain('"event":"inject.skipped"');
    expect(ev).toContain('"transport":"acp"');
    expect(ev).toContain('"skip_reason":"kind"');
  });

  test("有 acp_cmd + kind=handoff → 仍走 ACP（notified=acp(queued) 且真的 spawn）", () => {
    session("ses_b", { host: "opencode", acp_cmd: `sh ${join(bin, "fake-acp.sh")}` });
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "handoff"],
      { FAKE_API_SCENARIO: "ok" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=acp(queued)");
    expect(acpSpawns().length).toBe(1);
    expect(apiCalls()).toEqual([]);   // 没落到 api 通道
  });

  test("--wake 覆盖 notify → 允许走 tmux（显式覆盖 > kind）", () => {
    session("ses_b", { host: "opencode", pane: "%1", pane_pid: "123", pane_start: "1", pane_cwd: "/tmp" });
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify", "--wake"],
      { FAKE_TMUX_SCENARIO: "idle" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=tmux");
    expect(tmuxCalls()).toContain("paste-buffer");
  });
});
