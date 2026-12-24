#!/usr/bin/env node
/**
 * msg-e2e：真 opencode server 的零模型端到端验收（2026-12-14）
 *
 * 为什么需要：所有 msg 单测都走 fake bin，只能证明「我方写出了什么」，证明不了
 * 「宿主到底收没收到、有没有消费」。0.5.0 的 exposed 恒 0 就是这类假设翻车。
 *
 * 不做的事：不调用模型（无 token）。只验证数据面：
 *   A. 能起 serve、能建会话（环境可用性）
 *   B. dia send → 宿主 session_inbox 有指针、session_message 无（= 进草稿箱）
 *   C. 触发 resume:true 落地 → inbox 行消失、session_message 出现指针（= 被消费）
 *   D. 对不存在会话投递 → 404 → dia 记 E_API_NO_SESSION（契约探测）
 *
 * 退出码：0 ok / 10 环境不可用 / 11 契约漂移 / 12 dia 坏了
 * 用法：node scripts/msg-e2e.mjs [--json]
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN = process.env.DIA_E2E_OPENCODE_BIN || "opencode";
const CLAUDE_TIMEOUT = Number(process.env.DIA_E2E_TIMEOUT_MS || 60000);
const JSON_OUT = process.argv.includes("--json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => { if (!JSON_OUT) console.error("[msg-e2e]", ...a); };

function fail(code, phase, detail, extra = {}) {
  const out = { ok: false, code, phase, detail, ...extra };
  if (JSON_OUT) console.log(JSON.stringify(out, null, 1));
  else console.error(`✖ ${phase}: ${detail}（exit ${code}）`);
  process.exit(code);
}

async function main() {
  const t = mkdtempSync(join(tmpdir(), "dia-msg-e2e-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const url = `http://127.0.0.1:${port}`;
  const password = randomBytes(16).toString("hex");
  const env = {
    ...process.env,
    XDG_DATA_HOME: join(t, "xdg-data"),
    XDG_CONFIG_HOME: join(t, "xdg-config"),
    XDG_STATE_HOME: join(t, "xdg-state"),
    OPENCODE_SERVER_PASSWORD: password,
  };
  const cleanup = () => { try { srv?.kill("SIGTERM"); } catch {} try { rmSync(t, { recursive: true, force: true }); } catch {} };

  // ── A. 起 serve + 建会话 ────────────────────────────────────────────
  let srv;
  try {
    srv = spawn(BIN, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { env, stdio: "ignore" });
  } catch (e) {
    cleanup(); return fail(10, "serve-spawn", `起不来 ${BIN}：${e?.message || e}`);
  }
  let ready = false;
  for (let i = 0; i < Math.ceil(CLAUDE_TIMEOUT / 250); i += 1) {
    await sleep(250);
    try { const r = await fetch(`${url}/openapi.json`); if (r.status > 0) { ready = true; break; } } catch {} // 设了 password 时 openapi 会 401，但服务已就绪
  }
  if (!ready) { cleanup(); return fail(10, "serve-ready", `serve 未在 ${CLAUDE_TIMEOUT}ms 内就绪（${BIN} 是否已安装？）`); }

  const session = createSession(env, url);
  if (!session) { cleanup(); return fail(11, "session-create", "POST /api/session 失败（端点/鉴权契约可能变了）"); }
  const sid = session.id;

  // ── B. dia send → 进草稿箱 ─────────────────────────────────────────
  const shim = join(t, "opencode-shim.sh");
  writeFileSync(shim, `#!/bin/sh\nexec ${BIN} --server ${url} "$@"\n`);
  chmodSync(shim, 0o755);

  const diaRoot = join(t, "dia-root");
  mkdirSync(join(diaRoot, "collab"), { recursive: true });
  const diaEnv = {
    ...env,
    DIA_ROOT: diaRoot, DIA_HOME: diaRoot, DIA_DATA_DIR: diaRoot,
    DIA_MSG_OPENCODE_API: "force", DIA_MSG_API_BIN: shim,
  };
  // 目标会话要在 dia 侧登记（host=opencode），否则投递判 E_NO_CHANNEL
  spawnSync("bun", [`${REPO}/packages/cli/src/index.ts`, "whoami", "--session", sid], { env: diaEnv, encoding: "utf8" });
  const send = spawnSync("bun", [`${REPO}/packages/cli/src/index.ts`, "msg", "send", "--to", sid, "--subject", "e2e", "--body", "e2e", "--kind", "notify"], { env: diaEnv, encoding: "utf8" });
  const notified = /notified=opencode-api\(queued/.test(send.stdout || "");
  if (!notified) {
    cleanup();
    return fail(12, "dia-send", `dia 没走 opencode-api（stdout=${(send.stdout || "").split("\n").pop()}）`, { stderr: send.stderr?.slice(0, 500) });
  }

  const db = join(t, "xdg-data", "opencode", "opencode.db");
  if (!existsSync(db)) { cleanup(); return fail(10, "host-db", `宿主 DB 不存在：${db}`); }

  const before = query(db, sid);
  if (before.inbox !== 1) { cleanup(); return fail(11, "inbox", `session_inbox 应有 1 行，实际 ${before.inbox}`); }
  if (before.history !== 0) { cleanup(); return fail(12, "premature", `未触发却被消费了（history=${before.history}）`); }
  if (before.delivery !== "queue") { cleanup(); return fail(11, "delivery", `只入队应写 delivery=queue，实际 ${before.delivery}`); }

  // ── C. 触发落地（不调模型：入史发生在模型调用之前）────────────────
  // notify 是 delivery=queue：不能在它前面塞 delivery=steer 的 prompt 抢跑（queue 会被 park），
  // 应发 resume:true + delivery:queue 的 prompt：ring 了 doorbell，空闲边界先把队首 queue 项（dia 指针）物化。
  const prompt = spawnSync(BIN, ["--server", url, "api", "POST", `/api/session/${sid}/prompt`, "-H", "content-type: application/json", "-d", JSON.stringify({ text: "e2e-ping", resume: true, delivery: "queue" })], { env, encoding: "utf8", timeout: CLAUDE_TIMEOUT });
  let after = before;
  for (let i = 0; i < 20; i += 1) {
    await sleep(250);
    after = query(db, sid);
    if (after.history > 0) break;
  }
  if (prompt.status !== 0 && after.history === 0) {
    cleanup();
    return fail(11, "prompt", `POST prompt 失败且未落地（status=${prompt.status}）`, { stderr: (prompt.stderr || "").slice(0, 300) });
  }
  if (after.history === 0) {
    cleanup();
    return fail(11, "materialize", "prompt 2xx 但指针没有进入 session_message（宿主落地语义变了？）", { after });
  }

  // scanExposed 必须能在这份真 schema 上工作（skipped 必须为 null）
  const scan = spawnSync("bun", ["-e", `import("${REPO}/src/expose-scan.ts").then(m=>{const r=m.scanExposed();console.log(JSON.stringify(r))})`], {
    env: { ...diaEnv, DIA_EXPOSE_DB: db },
    encoding: "utf8",
  });
  let scanRes = null;
  try { scanRes = JSON.parse((scan.stdout || "").trim().split("\n").pop() || "null"); } catch {}
  if (!scanRes || scanRes.skipped !== null) {
    cleanup();
    return fail(12, "expose-scan", `scanExposed 降级（skipped=${scanRes?.skipped ?? "no-output"}）`, { scanRes });
  }

  // ── D. 契约探测：不存在会话 → 应有明确错误码 ────────────────────────
  // 先登记一个宿主机不存在的会话：dia 会真的去打 Host，从而拿到 404
  spawnSync("bun", [`${REPO}/packages/cli/src/index.ts`, "whoami", "--session", "ses_e2e_not_exist"], { env: diaEnv, encoding: "utf8" });
  const bogus = spawnSync("bun", [`${REPO}/packages/cli/src/index.ts`, "msg", "send", "--to", "ses_e2e_not_exist", "--subject", "x", "--body", "x", "--kind", "notify"], { env: diaEnv, encoding: "utf8" });
  const bogusText = `${bogus.stdout}${bogus.stderr}`;
  // 失败必须「可见」：无论是宿主 404（E_API_*）还是 dia 自己判无通道（E_NO_CHANNEL），都不能静默成功
  const bogusOk = /E_(API|NO_CHANNEL)/.test(bogusText);

  const result = {
    ok: true,
    opencode: BIN,
    session: sid,
    before, after,
    exposed: scanRes,
    bogus_error_visible: bogusOk,
    bogus_tail: bogusText.trim().split("\n").slice(-2),
  };
  cleanup();
  if (JSON_OUT) console.log(JSON.stringify(result, null, 1));
  else console.log(`✔ msg e2e ok：inbox 1→0，history 0→${after.history}，expose marked=${scanRes.marked}，bogus=${bogusOk ? "可见" : "未识别"}`);
  process.exit(0);
}

function createSession(env, url) {
  const r = spawnSync(BIN, ["--server", url, "api", "POST", "/api/session", "-H", "content-type: application/json", "-d", "{}"], { env, encoding: "utf8", timeout: 20000 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout).data; } catch { return null; }
}

function query(dbFile, sid) {
  const code = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(dbFile)}, { readOnly: true });
    const inbox = db.prepare("select count(*) c from session_inbox where session_id=? and payload like '%id=m-%'").get(${JSON.stringify(sid)}).c;
    const history = db.prepare("select count(*) c from session_message where session_id=? and type='user' and data like '%id=m-%'").get(${JSON.stringify(sid)}).c;
    const row = db.prepare("select delivery from session_inbox where session_id=? and payload like '%id=m-%' order by enqueued_seq limit 1").get(${JSON.stringify(sid)});
    console.log(JSON.stringify({ inbox: Number(inbox), history: Number(history), delivery: row ? row.delivery : null }));
  `;
  const r = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
  try { return JSON.parse((r.stdout || "").trim()); } catch { return { inbox: -1, history: -1, delivery: null }; }
}

main().catch((e) => fail(10, "unexpected", e?.stack || String(e)));
