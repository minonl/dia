import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

export type Json = any;

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function redact(text: string): string {
  let out = text;
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]");
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]");
  out = out.replace(
    /\b([A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)[A-Z0-9_]*)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',}]+)/gi,
    (_m, name: string, sep: string) => `${name}${sep}[REDACTED]`,
  );
  return out;
}

export function estimateTokens(text: string, charsPerToken: number): number {
  if (!Number.isFinite(charsPerToken) || charsPerToken <= 0) {
    throw new Error(`tokens_est.chars_per_token 必须为正数: ${charsPerToken}`);
  }
  return Math.ceil(text.length / charsPerToken);
}

export function seededShuffle<T>(items: T[], seed: number): T[] {
  if (!Number.isInteger(seed)) throw new Error(`shuffle seed 必须为整数: ${seed}`);
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function parseOutputMeta(stdout: string): {
  sessionId: string | null;
  tokens: Json;
  toolCalls: number;
  parseErrors: number;
  stepFinishCount: number;
  replyText: string;
} {
  let sessionId: string | null = null;
  const toolIds = new Set<string>();
  let toolCallsWithoutId = 0;
  const acc = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  let tokenEvents = 0;
  let parseErrors = 0;
  let stepFinishCount = 0;
  const replyParts: string[] = [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

  for (const line of stdout.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    let obj: Json;
    try {
      obj = JSON.parse(raw);
    } catch {
      parseErrors++;
      continue;
    }
    if (!obj || typeof obj !== "object") continue;
    const part = obj.part && typeof obj.part === "object" ? obj.part : {};
    const sid =
      obj.sessionID ??
      obj.session_id ??
      part.sessionID ??
      obj.properties?.sessionID ??
      obj.info?.sessionID ??
      null;
    if (!sessionId && typeof sid === "string" && sid) sessionId = sid;

    const isTool =
      obj.type === "tool_use" ||
      obj.type === "tool" ||
      part.type === "tool" ||
      part.type === "tool_use";
    if (isTool) {
      const id = part.id ?? part.partID ?? obj.id ?? null;
      if (typeof id === "string" && id) toolIds.add(id);
      else toolCallsWithoutId++;
    }

    if (part.type === "text" && typeof part.text === "string" && part.text) {
      replyParts.push(part.text);
    } else if (obj.type === "text" && typeof obj.text === "string" && obj.text) {
      replyParts.push(obj.text);
    }

    const isFinish = obj.type === "step_finish" || part.type === "step-finish";
    if (isFinish) stepFinishCount++;
    const tk = isFinish ? (part.tokens ?? obj.tokens ?? obj.properties?.tokens ?? null) : null;
    if (tk && typeof tk === "object") {
      tokenEvents++;
      acc.input += num(tk.input);
      acc.output += num(tk.output);
      acc.reasoning += num(tk.reasoning);
      acc.cacheRead += num(tk.cache?.read ?? tk.cache_read);
      acc.cacheWrite += num(tk.cache?.write ?? tk.cache_write);
    }
  }

  const tokens =
    tokenEvents > 0
      ? {
          input: acc.input,
          output: acc.output,
          reasoning: acc.reasoning,
          cache_read: acc.cacheRead,
          cache_write: acc.cacheWrite,
          total: acc.input + acc.output + acc.reasoning,
        }
      : null;
  return {
    sessionId,
    tokens,
    toolCalls: toolIds.size + toolCallsWithoutId,
    parseErrors,
    stepFinishCount,
    replyText: replyParts.join("\n"),
  };
}

export function runOpencodeHelp(
  bin: string,
  timeoutMs: number,
  env?: Record<string, string | undefined>,
): {
  ok: boolean;
  helpText: string;
  supportsSession: boolean;
  supportsContinue: boolean;
  error: string | null;
} {
  const res = spawnSync(bin, ["run", "--help"], {
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 4 * 1024 * 1024,
    ...(env ? { env: env as NodeJS.ProcessEnv } : {}),
  });
  const out = `${String(res.stdout ?? "")}${res.stderr ? `\n${String(res.stderr)}` : ""}`;
  const spawnErr = res.error ? res.error.message : null;
  const ok = !spawnErr && res.status === 0;
  const err = ok ? null : spawnErr ?? `exit ${res.status}`;
  const timedOut = (res.error as any)?.code === "ETIMEDOUT";
  return {
    ok,
    helpText: out,
    supportsSession: /(?:^|\s)--session\b/m.test(out),
    supportsContinue: /(?:^|\s)--continue\b/m.test(out),
    error: timedOut ? `opencode run --help timeout after ${timeoutMs}ms` : err,
  };
}
