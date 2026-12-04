#!/bin/sh
# fake `opencode api`：零联网，只按 FAKE_API_SCENARIO 回放 S0 实测到的形状。
#   FAKE_API_SCENARIO=ok             → exit 0，stdout = 200 响应体（含 "type":"user"）
#                    409            → exit 1，stdout 末尾 "HTTP 409 Conflict"
#                    404            → exit 1，stdout 末尾 "HTTP 404 Not Found"
#                    500            → exit 1，stdout 末尾 "HTTP 500 Internal Server Error"
#                    timeout        → 睡到被父进程 SIGTERM（配合 DIA_MSG_API_TIMEOUT_MS）
#                    exit0-garbage  → exit 0 但 stdout 不是 JSON（假成功陷阱）
#                    exit1-silent   → exit 1 且无 HTTP 行（未知失败）
# 每次调用把 argv 追加到 FAKE_API_TRANSCRIPT（逐行一次调用），便于断言 body 内容。
[ -n "$FAKE_API_TRANSCRIPT" ] && printf '%s\n' "$*" >> "$FAKE_API_TRANSCRIPT"
case "${FAKE_API_SCENARIO:-ok}" in
  ok)
    printf '{"data":{"id":"msg_fake0001abcdef","sessionID":"ses_fake","time":{"created":1796353620819},'
    printf '"type":"user","payload":{"text":"queued"},"delivery":"queue"}}\n'
    exit 0 ;;
  409) printf '{"_tag":"ConflictError","message":"session busy"}\nHTTP 409 Conflict\n'; exit 1 ;;
  slow-ok)
    # 慢成功：给「job 与 short-retry 并发投同一条消息」用例留出竞争窗口（持锁期间另一个必然撞锁）
    sleep "${FAKE_API_SLEEP:-0.5}"
    printf '{"data":{"id":"msg_fake0001abcdef","sessionID":"ses_fake","type":"user","payload":{"text":"queued"},"delivery":"queue"}}\n'
    exit 0 ;;
  busy-then-ok)
    # 第一次 409（写 FAKE_API_STATE 标记），之后 ok —— 给「短重试（retry-soon）」用例造「先忙后通」
    if [ -n "$FAKE_API_STATE" ] && [ -f "$FAKE_API_STATE" ]; then
      printf '{"data":{"id":"msg_fake0001abcdef","sessionID":"ses_fake","type":"user","payload":{"text":"queued"},"delivery":"queue"}}\n'
      exit 0
    fi
    [ -n "$FAKE_API_STATE" ] && : > "$FAKE_API_STATE"
    printf '{"_tag":"ConflictError","message":"session busy"}\nHTTP 409 Conflict\n'; exit 1 ;;
  404) printf '{"_tag":"SessionNotFoundError","sessionID":"ses_fake","message":"Session not found"}\nHTTP 404 Not Found\n'; exit 1 ;;
  500) printf '{"_tag":"InternalError","message":"boom"}\nHTTP 500 Internal Server Error\n'; exit 1 ;;
  timeout) exec sleep "${FAKE_API_SLEEP:-30}" ;;
  exit0-garbage) printf 'not-json\n'; exit 0 ;;
  exit1-silent) exit 1 ;;
  *) exit 1 ;;
esac
