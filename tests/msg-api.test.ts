import { describe, expect, test } from "bun:test";
import { apiChannelMode, apiEligible, apiPointerText, classifyApiResult, POINTER_HEAD } from "../src/msg-api.ts";

const msg = {
  id: "m-abc123",
  subject: "请看一下 msg 缓存层的 LRU 命中",
  kind: "notify",
  class_snapshot: 1,
  from: { session_id: "ses_a", display_name: "规划位" },
  to: { session_id: "ses_b" },
};

describe("apiChannelMode", () => {
  test("默认 auto（空/未设/不认识的值都退回 auto）", () => {
    expect(apiChannelMode({})).toBe("auto");
    expect(apiChannelMode({ DIA_MSG_OPENCODE_API: "" })).toBe("auto");
    expect(apiChannelMode({ DIA_MSG_OPENCODE_API: "auto" })).toBe("auto");
    expect(apiChannelMode({ DIA_MSG_OPENCODE_API: "whatever" })).toBe("auto");
  });

  test("off / force 及其别名", () => {
    for (const v of ["off", "0", "false", "NO", "disable"]) expect(apiChannelMode({ DIA_MSG_OPENCODE_API: v })).toBe("off");
    for (const v of ["force", "on", "1", "TRUE", "yes"]) expect(apiChannelMode({ DIA_MSG_OPENCODE_API: v })).toBe("force");
  });
});

describe("apiEligible", () => {
  test("auto：host=opencode + ses_* 才可用", () => {
    expect(apiEligible({ host: "opencode", session_id: "ses_a" }, "auto")).toEqual({ ok: true });
    expect(apiEligible({ host: "claude", session_id: "ses_a" }, "auto")).toEqual({ ok: false, reason: "E_NO_CHANNEL" });
    expect(apiEligible(null, "auto")).toEqual({ ok: false, reason: "E_NO_CHANNEL" });
    // 没有会话登记记录（host 未知）的 ses_* → 先按 id 试 API（真实存在性由 404 裁决），不再 E_NO_CHANNEL
    expect(apiEligible({ session_id: "ses_a" }, "auto")).toEqual({ ok: true });
    expect(apiEligible({ host: "opencode", session_id: "track:tr-1" }, "auto")).toEqual({ ok: false, reason: "E_NO_CHANNEL" });
  });

  test("off 一律不可用（急停）；force 放 host 但 id 仍必须是 ses_*", () => {
    expect(apiEligible({ host: "opencode", session_id: "ses_a" }, "off")).toEqual({ ok: false, reason: "E_API_OFF" });
    expect(apiEligible({ host: "claude", session_id: "ses_a" }, "force")).toEqual({ ok: true });
    expect(apiEligible({ host: "claude", session_id: "agent-x" }, "force")).toEqual({ ok: false, reason: "E_NO_CHANNEL" });
  });
});

describe("apiPointerText", () => {
  test("首行是固定口令，含 id / 读正文指引", () => {
    const t = apiPointerText(msg);
    expect(t.split("\n")[0]).toBe(POINTER_HEAD);
    expect(t).toContain("id=m-abc123");
    expect(t).toContain("dia msg show m-abc123");
    expect(t).toContain("kind=notify");
    expect(t).toContain("class=P1");
    expect(t).toContain("from=规划位(ses_a)");
  });

  test("≤900 字节；超长 subject 截断且带省略号", () => {
    const t = apiPointerText({ ...msg, subject: "很".repeat(3000) });
    expect(new TextEncoder().encode(t).length).toBeLessThanOrEqual(900);
    expect(t).toContain("subject=");
    expect(t).toContain("…");
    expect(t).toContain("dia msg show m-abc123");
  });

  test("不含正文（函数签名里根本没有 body 字段）", () => {
    const t = apiPointerText({ ...msg, body: "SENTINEL-BODY" } as any);
    expect(t).not.toContain("SENTINEL-BODY");
    expect(t).not.toContain("body=");
  });
});

describe("classifyApiResult", () => {
  const okJson = '{"data":{"id":"msg_23f04fb52001GLFB6NSLLQPKEv","sessionID":"ses_x","time":{"created":1},"type":"user","payload":{"text":"x"},"delivery":"steer"}}';

  test("exit 0 + \"type\":\"user\" → ok，并取回 message id", () => {
    expect(classifyApiResult(0, okJson, "")).toEqual({ ok: true, message_id: "msg_23f04fb52001GLFB6NSLLQPKEv" });
  });

  test("exit 0 但输出是垃圾 → E_API_UNVERIFIED（不认假成功）", () => {
    expect(classifyApiResult(0, "not json", "")).toEqual({ ok: false, code: "E_API_UNVERIFIED" });
    expect(classifyApiResult(0, "", "")).toEqual({ ok: false, code: "E_API_UNVERIFIED" });
  });

  test("409 → E_API_BUSY；404 → E_API_NO_SESSION；其余 HTTP → E_API_HTTP_<n>", () => {
    expect(classifyApiResult(1, '{"_tag":"ConflictError","message":"busy"}\nHTTP 409 Conflict', ""))
      .toEqual({ ok: false, code: "E_API_BUSY" });
    expect(classifyApiResult(1, '{"_tag":"SessionNotFoundError"}\nHTTP 404 Not Found', ""))
      .toEqual({ ok: false, code: "E_API_NO_SESSION" });
    expect(classifyApiResult(1, '{"_tag":"InvalidRequestError"}\nHTTP 400 Bad Request', ""))
      .toEqual({ ok: false, code: "E_API_HTTP_400" });
    expect(classifyApiResult(1, "HTTP 500 Internal Server Error", ""))
      .toEqual({ ok: false, code: "E_API_HTTP_500" });
  });

  test("超时 / 二进制缺失 各自成码", () => {
    expect(classifyApiResult(null, "", "", { timedOut: true })).toEqual({ ok: false, code: "E_API_TIMEOUT" });
    expect(classifyApiResult(null, "", "", { spawnError: "ENOENT" })).toEqual({ ok: false, code: "E_API_SPAWN" });
    expect(classifyApiResult(127, "", "sh: opencode: command not found")).toEqual({ ok: false, code: "E_API_SPAWN" });
    expect(classifyApiResult(3, "", "boom")).toEqual({ ok: false, code: "E_API_EXIT" });
  });
});
