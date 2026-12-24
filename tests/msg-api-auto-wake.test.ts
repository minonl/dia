import { describe, expect, test, beforeEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 唤醒策略按 kind 自动（用户无感）：question/handoff/reply → resume:true；notify → resume:false + delivery=queue。
// 全部走 tests/fixtures/fake-opencode-api.sh，零联网；断言 fake bin 的 transcript（防「说排队其实唤醒了」）。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const fakeBin = join(import.meta.dir, "fixtures", "fake-opencode-api.sh");
const SENTINEL = "SENTINEL-BODY-DO-NOT-PUSH";

let root: string;
let transcript: string;

const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...(process.env as Record<string, string>),
    DIA_ROOT: root,
    DIA_HOME: root,
    DIA_DATA_DIR: root,
    DIA_MSG_WEBHOOK_URL: "",
    DIA_MSG_OPENCODE_API: "auto",
    DIA_MSG_API_BIN: fakeBin,
    FAKE_API_TRANSCRIPT: transcript,
    ...env,
  },
});

const session = (id: string, host: string) => {
  writeFileSync(join(root, "collab", "sessions", `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host, display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
  }));
};

const inboxPath = (id: string) => join(root, "collab", "inbox", "ses_b", `${id}.json`);
const inboxMsg = (id: string) => JSON.parse(readFileSync(inboxPath(id), "utf8"));
const rewriteInbox = (id: string, fn: (m: any) => void) => {
  const m = inboxMsg(id);
  fn(m);
  writeFileSync(inboxPath(id), JSON.stringify(m, null, 1) + "\n");
};
const lines = (): string[] => (existsSync(transcript) ? readFileSync(transcript, "utf8").split("\n").filter(Boolean) : []);
const idOf = (stdout: string) => stdout.split("\t")[0];
const eventFile = () => join(root, "collab", "events", new Date().toISOString().slice(0, 7) + ".jsonl");
const deliverLog = (id: string) => join(root, "collab", "deliver", `api-${id}.log`);
const dailyLog = () => join(root, "collab", "log", `deliver-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.jsonl`);

/** 造一条「已在邮箱、未注入、到期可重投」的消息：发送时让 fake bin 回 409。 */
const pendingBusy = (kind: string, extra: string[] = []) => {
  const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", kind, ...extra],
    { FAKE_API_SCENARIO: "409" });
  expect(r.status).toBe(0);
  const id = idOf(r.stdout);
  rewriteInbox(id, (m) => { m.next_retry_at = new Date(0).toISOString(); });
  return id;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-autowake-"));
  transcript = join(root, "api.log");
  mkdirSync(join(root, "collab", "sessions"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  // tmux 假 bin：ses_b 没登记 pane，理论上不会被调用；放一个空壳防「真 tmux 被 spawn」
  writeFileSync(join(root, "bin", "tmux"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(root, "bin", "tmux"), 0o755);
  session("ses_b", "opencode");
  session("ses_s", "opencode");
  session("ses_cli", "claude");
});

describe("唤醒按 kind 自动（用户无感）", () => {
  test("question + 空闲 → resume:true，notified=opencode-api(woken)", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "question", "--body", SENTINEL]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=opencode-api(woken)");
    const id = idOf(r.stdout);
    const m = inboxMsg(id);
    expect(m.wake).toBeUndefined();                  // 自动：不往消息里塞覆盖
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.delivery).toBe("steer");
    expect(m.api_delivery.wake_by).toBe("kind");
    const call = lines().at(-1)!;
    expect(call).toContain('"resume":true');
    expect(call).toContain('"delivery":"steer"');
    expect(call).not.toContain(SENTINEL);            // 正文永不下发
    // 可读投递日志 + 按天 JSONL
    expect(readFileSync(deliverLog(id), "utf8")).toContain("resume=true(kind)");
    const day = readFileSync(dailyLog(), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(day.some((x: any) => x.msg_id === id && x.resume === true && x.ok === true)).toBe(true);
  });

  test("handoff + 空闲 → resume:true", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "handoff"]);
    expect(r.stdout).toContain("notified=opencode-api(woken)");
    expect(lines().at(-1)).toContain('"resume":true');
    expect(inboxMsg(idOf(r.stdout)).api_delivery.resume).toBe(true);
  });

  test("notify + 空闲 → resume:false + delivery:queue，notified=opencode-api(queued)，且 transcript 确为 false", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify"]);
    expect(r.stdout).toContain("notified=opencode-api(queued)");
    const m = inboxMsg(idOf(r.stdout));
    expect(m.api_delivery.resume).toBe(false);
    expect(m.api_delivery.delivery).toBe("queue");
    expect(m.api_delivery.wake_by).toBe("kind");
    expect(lines().at(-1)).toContain('"resume":false');
    expect(lines().at(-1)).toContain('"delivery":"queue"');
    expect(readFileSync(deliverLog(m.id), "utf8")).toContain("resume=false(kind) delivery=queue");
  });

  test("reply + 空闲 → resume:true + delivery:steer（答完问题要让等待方继续）", () => {
    // reply 是答复对方的问题：等答复的一方可能已空闲，必须唤醒继续动作
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "reply"]);
    expect(r.stdout).toContain("notified=opencode-api(woken)");
    const m = inboxMsg(idOf(r.stdout));
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.delivery).toBe("steer");
    expect(m.api_delivery.wake_by).toBe("kind");
    expect(lines().at(-1)).toContain('"resume":true');
    expect(lines().at(-1)).toContain('"delivery":"steer"');
  });
});

describe("接收方忙：排队 + 退避，不烧 token", () => {
  test("handoff + 409 → E_API_BUSY + next_retry_at，attempts=1，未入队（零 token）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "handoff"],
      { FAKE_API_SCENARIO: "409" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=mailbox-only(E_API_BUSY)");
    const id = idOf(r.stdout);
    const m = inboxMsg(id);
    expect(m.state).toBe("pending");
    expect(m.attempts).toBe(1);
    expect(m.next_retry_at).toBeTruthy();
    expect(m.api_queued_at).toBeUndefined();          // 没进 prompt 队列 = 没跑 turn = token 零变化
    expect(m.api_delivery).toBeUndefined();
    const ev = readFileSync(eventFile(), "utf8");
    expect(ev).toContain('"error_code":"E_API_BUSY"');
    expect(ev).toContain('"resume":true');            // 忙也要如实记「本来想唤醒」
    expect(readFileSync(deliverLog(id), "utf8")).toContain("code=E_API_BUSY");
  });

  test("重投沿用 kind：question 失败后重投仍 resume:true", () => {
    const id = pendingBusy("question");
    const r = run(["msg", "retry"], { FAKE_API_SCENARIO: "ok" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    expect(lines().at(-1)).toContain('"resume":true');
    const m = inboxMsg(id);
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.wake_by).toBe("kind");
    expect(m.attempts).toBe(2);
    expect(m.next_retry_at).toBeUndefined();
  });

  test("重投沿用 kind：notify 失败后重投仍 resume:false（不会因为重试被唤醒）", () => {
    const id = pendingBusy("notify");
    const r = run(["msg", "retry"], { FAKE_API_SCENARIO: "ok" });
    expect(r.status).toBe(0);
    expect(lines().at(-1)).toContain('"resume":false');
    expect(inboxMsg(id).api_delivery.resume).toBe(false);
  });
});

describe("显式覆盖（一般不需要）", () => {
  test("--wake 覆盖 notify → resume:true", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify", "--wake"]);
    expect(r.stdout).toContain("notified=opencode-api(woken)");
    const m = inboxMsg(idOf(r.stdout));
    expect(m.wake).toBe(true);
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.wake_by).toBe("override");
    expect(lines().at(-1)).toContain('"resume":true');
  });

  test("--no-wake 覆盖 question → resume:false", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "question", "--no-wake"]);
    expect(r.stdout).toContain("notified=opencode-api(queued)");
    const m = inboxMsg(idOf(r.stdout));
    expect(m.wake).toBe(false);                        // false 也要落盘，重投才知道是显式覆盖
    expect(m.api_delivery.resume).toBe(false);
    expect(m.api_delivery.wake_by).toBe("override");
    expect(lines().at(-1)).toContain('"resume":false');
  });

  test("--wake 与 --no-wake 同时给 → E_USAGE", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--wake", "--no-wake"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("E_USAGE");
    expect(lines().length).toBe(0);
  });
});

describe("--requires-reply 隐含唤醒（保留原 kind）", () => {
  test("notify + --requires-reply → woken，wake_by=requires-reply，kind 不被偷改", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify", "--requires-reply"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=opencode-api(woken)");
    const m = inboxMsg(idOf(r.stdout));
    expect(m.kind).toBe("notify");                       // 语义不漂移：仍是 notify
    expect(m.requires_reply).toBe(true);
    expect(m.wake).toBeUndefined();
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.wake_by).toBe("requires-reply");
    expect(lines().at(-1)).toContain('"resume":true');
  });

  test("notify + --requires-reply + --no-wake → queued，wake_by=override（显式覆盖优先）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify", "--requires-reply", "--no-wake"]);
    expect(r.stdout).toContain("notified=opencode-api(queued)");
    const m = inboxMsg(idOf(r.stdout));
    expect(m.api_delivery.resume).toBe(false);
    expect(m.api_delivery.delivery).toBe("queue");
    expect(m.api_delivery.wake_by).toBe("override");
    expect(lines().at(-1)).toContain('"resume":false');
    expect(lines().at(-1)).toContain('"delivery":"queue"');
  });

  test("reply + --requires-reply → woken（显式要求回复）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "reply", "--requires-reply"]);
    expect(r.stdout).toContain("notified=opencode-api(woken)");
    expect(inboxMsg(idOf(r.stdout)).api_delivery.wake_by).toBe("kind");
  });

  test("普通 dia msg reply 也会唤醒等待方（requires_reply=false，但 kind=reply 属唤醒类）", () => {
    const q = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "q", "--kind", "question"]);
    const qid = idOf(q.stdout);
    const rep = run(["msg", "reply", qid, "--body", "收到", "--session", "ses_b"]);
    expect(rep.status).toBe(0);
    const replyId = rep.stdout.split("\t")[0];
    const m = JSON.parse(readFileSync(join(root, "collab", "inbox", "ses_s", `${replyId}.json`), "utf8"));
    expect(m.kind).toBe("reply");
    expect(m.requires_reply).toBe(false);
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.delivery).toBe("steer");
    expect(m.api_delivery.wake_by).toBe("kind");
    expect(lines().at(-1)).toContain('"resume":true');
  });

  test("dia msg reply --no-wake → resume:false + delivery:queue，wake_by=override（压制唤醒）", () => {
    const q = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "q", "--kind", "question"]);
    const qid = idOf(q.stdout);
    const rep = run(["msg", "reply", qid, "--body", "收到", "--session", "ses_b", "--no-wake"]);
    expect(rep.status).toBe(0);
    const replyId = rep.stdout.split("\t")[0];
    const m = JSON.parse(readFileSync(join(root, "collab", "inbox", "ses_s", `${replyId}.json`), "utf8"));
    expect(m.kind).toBe("reply");
    expect(m.wake).toBe(false);
    expect(m.api_delivery.resume).toBe(false);
    expect(m.api_delivery.delivery).toBe("queue");
    expect(m.api_delivery.wake_by).toBe("override");
    expect(lines().at(-1)).toContain('"resume":false');
    expect(lines().at(-1)).toContain('"delivery":"queue"');
  });

  test("dia reply --wake 与 --no-wake 同时给 → E_USAGE", () => {
    const q = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "q", "--kind", "question"]);
    const qid = idOf(q.stdout);
    const rep = run(["reply", qid, "--body", "收到", "--session", "ses_b", "--wake", "--no-wake"]);
    expect(rep.status).toBe(2);
    expect(rep.stderr).toContain("E_USAGE");
  });
});

describe("dia msg status：状态 + 时间线（只读）", () => {
  test("时间线与真实事件一致（含 queued → 手动 woken 的转折）", () => {
    const send = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify"]);
    const id = idOf(send.stdout);
    expect(send.stdout).toContain("(queued)");
    // 排过队之后再手动唤醒一次：时间线必须能看出这个转折
    const again = run(["msg", "deliver", "ses_b", id, "--transport", "opencode-api", "--wake", "--wait"]);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("opencode-api");

    const r = run(["msg", "status", id, "--json"]);
    expect(r.status).toBe(0);
    const st = JSON.parse(r.stdout);
    expect(st.id).toBe(id);
    expect(st.state).toBe("pending");
    expect(st.channel).toBe("opencode-api");
    expect(st.attempts).toBe(2);
    expect(st.resume).toBe(true);
    const steps = st.timeline.map((x: any) => x.step);
    for (const s of ["created", "send.accepted", "inject.attempted", "inject.verified"]) expect(steps).toContain(s);
    const verified = st.timeline.filter((x: any) => x.step === "inject.verified").map((x: any) => x.detail);
    expect(verified.length).toBe(2);
    expect(verified[0]).toContain("resume=false");
    expect(verified[1]).toContain("resume=true");
    // 时间线顺序 = 真实事件顺序（created 在最前）
    expect(steps[0]).toBe("created");
    expect(steps.indexOf("send.accepted")).toBeLessThan(steps.indexOf("inject.verified"));
  });

  test("失败事件也在时间线里（E_API_BUSY + next_retry_at）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "handoff"],
      { FAKE_API_SCENARIO: "409" });
    const id = idOf(r.stdout);
    const st = JSON.parse(run(["msg", "status", id, "--json"]).stdout);
    expect(st.attempts).toBe(1);
    expect(st.next_retry_at).toBeTruthy();
    const failed = st.timeline.find((x: any) => x.step === "inject.failed");
    expect(failed.detail).toContain("E_API_BUSY");
    expect(failed.detail).toContain("resume=true");
  });

  test("人类可读输出：state/channel/attempts + timeline", () => {
    const send = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "看下缓存", "--kind", "question"]);
    const id = idOf(send.stdout);
    const r = run(["msg", "status", id]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("state=pending");
    expect(r.stdout).toContain("channel=opencode-api");
    expect(r.stdout).toContain("attempts=1");
    expect(r.stdout).toContain("resume=true(kind)");
    expect(r.stdout).toContain("timeline");
    expect(r.stdout).toContain("created");
    expect(r.stdout).toContain(`完整快照：dia msg show ${id}`);
  });

  test("mailbox-only（通道未尝试）不显示 resume=false(kind)：给 resume=- / null", () => {
    const send = run(["msg", "send", "--to", "ses_cli", "--session", "ses_s", "--subject", "s"]);
    expect(send.stdout).toContain("notified=mailbox-only(E_NO_CHANNEL)");
    const id = idOf(send.stdout);
    const st = JSON.parse(run(["msg", "status", id, "--json"]).stdout);
    expect(st.resume).toBeNull();
    expect(st.wake_by).toBeNull();
    const human = run(["msg", "status", id]);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain("resume=-");
    expect(human.stdout).not.toContain("resume=false");
  });

  test("不存在的 id → exit 21 + E_NOT_FOUND", () => {
    const r = run(["msg", "status", "m-nope"]);
    expect(r.status).toBe(21);
    expect(r.stderr).toContain("E_NOT_FOUND");
  });
});
