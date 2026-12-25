#!/usr/bin/env bun
/**
 * 校验 decision/记录是否包含三道门的「前后批评」闭环，以及体制性过程的审计记录（audit）。
 * 用法: bun experiments/prompt-eval/gate-check.ts --decision <decision.json>
 * 退出码 0=通过，1=不通过；不 hardcode 评分阈值（只检查必填字段/证据/审计结构）。
 *
 * 校验函数同时导出供 run-pilot.ts 等复用（非 dry-run 前置强制检查）：
 * - validateGateReviews(doc): 仅校验 gate_reviews 三道门
 * - validateAudit(doc): 仅校验 decision.audit 审计记录
 * - validateDecision(doc): gate_reviews + audit（CLI/runner 使用）
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const GATES = [
  "gate_a_design_self_validation",
  "gate_b_test_coverage_review",
  "gate_c_design_impl_review_score",
] as const;

export type Gate = {
  before_critique?: unknown;
  after_critique?: unknown;
  reviewer?: unknown;
  p0_p1_fixed?: unknown;
  p2_disposition?: unknown;
  evidence_refs?: unknown;
  score?: unknown;
};

export const AUDIT_ACTIONS = [
  "rule_change",
  "enforce",
  "pass",
  "reject",
  "waive",
  "override",
] as const;
export const AUDIT_RESULTS = ["pass", "fail", "reject", "waived"] as const;
export const AUDIT_TARGET_KINDS = ["rule", "gate", "bundle"] as const;
const SHA256_RE = /^[0-9a-f]{64}$/i;

export type Waiver = {
  approver?: unknown;
  reason?: unknown;
  expiry?: unknown;
  compensating_control?: unknown;
  post_review?: unknown;
  redline?: unknown;
};

export type Audit = {
  audit_id?: unknown;
  recorded_at?: unknown;
  recorded_by?: unknown;
  action?: unknown;
  target?: unknown;
  decision_id?: unknown;
  result?: unknown;
  reason?: unknown;
  evidence_hashes?: unknown;
  independent_reviewer?: unknown;
  waivers?: unknown;
  non_waivable_redlines?: unknown;
  rollback_trigger?: unknown;
};

function parseArgs(argv: string[]): { decision?: string } {
  const out: { decision?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--decision") out.decision = argv[++i];
    else if (a.startsWith("--decision=")) out.decision = a.slice("--decision=".length);
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function nonEmptyString(v: unknown): boolean {
  return typeof v === "string" && v.trim().length > 0;
}
function stringArray(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim().length > 0);
}
function sha256Hex(v: unknown): boolean {
  return typeof v === "string" && SHA256_RE.test(v);
}

/**
 * 校验 decision 文档中的 gate_reviews 三道门。
 * 返回空数组表示通过；否则返回逐条错误说明。
 */
export function validateGateReviews(doc: unknown): string[] {
  if (!isPlainObject(doc)) {
    return ["decision 顶层必须为 JSON 对象"];
  }
  const errs: string[] = [];
  const gates = doc.gate_reviews;
  if (!isPlainObject(gates)) {
    return ["缺少 gate_reviews 对象"];
  }
  for (const name of GATES) {
    const g = gates[name] as Gate | undefined;
    if (!g || typeof g !== "object") {
      errs.push(`${name}: 缺失`);
      continue;
    }
    if (!nonEmptyString(g.before_critique)) errs.push(`${name}.before_critique: 必填非空（自我批评或子 agent 批评）`);
    if (!nonEmptyString(g.after_critique)) errs.push(`${name}.after_critique: 必填非空（结果自评或独立复核）`);
    if (!nonEmptyString(g.reviewer)) errs.push(`${name}.reviewer: 必填非空（批评/复核来源）`);
    if (!Array.isArray(g.p0_p1_fixed)) errs.push(`${name}.p0_p1_fixed: 必填数组（可为空数组）`);
    if (!stringArray(g.p2_disposition)) errs.push(`${name}.p2_disposition: 必填字符串数组（修/豁免+风险）`);
    if (!Array.isArray(g.evidence_refs) || g.evidence_refs.length === 0) {
      errs.push(`${name}.evidence_refs: 必填非空数组（证据引用）`);
    }
    if (g.score !== null && g.score !== undefined && typeof g.score !== "number") {
      errs.push(`${name}.score: 若提供必须为数字或 null`);
    }
  }
  return errs;
}

/**
 * 校验 decision.audit：规则/门禁强制等体制性过程需留下可复核审计记录。
 * 返回空数组表示通过；否则返回逐条错误说明。
 */
export function validateAudit(doc: unknown): string[] {
  if (!isPlainObject(doc)) {
    return ["decision 顶层必须为 JSON 对象"];
  }
  const audit = doc.audit;
  if (!isPlainObject(audit)) {
    return ["缺少 audit 对象（体制性过程需审计记录：audit_id/recorded_at/recorded_by/action/target/decision_id/result/reason/evidence_hashes/independent_reviewer/waivers/non_waivable_redlines/rollback_trigger）"];
  }
  const errs: string[] = [];
  const a = audit as Audit;

  if (!nonEmptyString(a.audit_id)) errs.push("audit.audit_id: 必填非空字符串");
  if (!nonEmptyString(a.recorded_at) || Number.isNaN(Date.parse(String(a.recorded_at)))) {
    errs.push("audit.recorded_at: 必填可解析的 ISO 时间字符串");
  }

  const by = a.recorded_by;
  if (nonEmptyString(by)) {
    // 允许非空字符串（如角色标识）；推荐 {actor, session_id}
  } else if (isPlainObject(by)) {
    if (!nonEmptyString(by.actor)) errs.push("audit.recorded_by.actor: 必填非空（角色标识，不含个人敏感信息）");
    if (!nonEmptyString(by.session_id)) errs.push("audit.recorded_by.session_id: 必填非空");
  } else {
    errs.push("audit.recorded_by: 必填（非空字符串或 {actor, session_id}；用角色而非个人敏感信息）");
  }

  if (!nonEmptyString(a.action) || !(AUDIT_ACTIONS as readonly string[]).includes(String(a.action))) {
    errs.push(`audit.action: 必填且为 ${AUDIT_ACTIONS.join("|")} 之一`);
  }

  const target = a.target;
  if (!isPlainObject(target)) {
    errs.push("audit.target: 必填对象（{kind, id, version, hash}）");
  } else {
    if (!nonEmptyString(target.kind) || !(AUDIT_TARGET_KINDS as readonly string[]).includes(String(target.kind))) {
      errs.push(`audit.target.kind: 必填且为 ${AUDIT_TARGET_KINDS.join("|")} 之一`);
    }
    if (!nonEmptyString(target.id)) errs.push("audit.target.id: 必填非空（rule/gate/bundle 标识）");
    if (!nonEmptyString(target.version)) errs.push("audit.target.version: 必填非空（版本）");
    if (!sha256Hex(target.hash)) errs.push("audit.target.hash: 必填 sha256（64 位十六进制）");
  }

  if (!nonEmptyString(a.decision_id)) {
    errs.push("audit.decision_id: 必填非空");
  } else if (nonEmptyString(doc.id) && a.decision_id !== doc.id) {
    errs.push("audit.decision_id: 必须与 decision.id 一致");
  }

  if (!nonEmptyString(a.result) || !(AUDIT_RESULTS as readonly string[]).includes(String(a.result))) {
    errs.push(`audit.result: 必填且为 ${AUDIT_RESULTS.join("|")} 之一`);
  }
  if (!nonEmptyString(a.reason)) errs.push("audit.reason: 必填非空（决策/门禁理由）");

  const hashes = a.evidence_hashes;
  if (!Array.isArray(hashes) || hashes.length === 0) {
    errs.push("audit.evidence_hashes: 必填非空数组（sha256 十六进制）");
  } else {
    for (let i = 0; i < hashes.length; i++) {
      if (!sha256Hex(hashes[i])) errs.push(`audit.evidence_hashes[${i}]: 必须为 sha256（64 位十六进制）`);
    }
  }

  const reviewer = a.independent_reviewer;
  if (!isPlainObject(reviewer)) {
    errs.push("audit.independent_reviewer: 必填对象（含角色/session_id/model 与独立性说明）");
  } else {
    const hasIdentity =
      nonEmptyString(reviewer.role) || nonEmptyString(reviewer.session_id) || nonEmptyString(reviewer.model);
    if (!hasIdentity) {
      errs.push("audit.independent_reviewer: 需含非空 role 或 session_id/model");
    }
    if (typeof reviewer.independent !== "boolean") {
      errs.push("audit.independent_reviewer.independent: 必填布尔值（如实记录是否独立复核）");
    }
    if (!nonEmptyString(reviewer.independence_note)) {
      errs.push("audit.independent_reviewer.independence_note: 必填非空（说明独立性/实际复核情况，不虚构）");
    }
  }

  const waivers = a.waivers;
  if (!Array.isArray(waivers)) {
    errs.push("audit.waivers: 必填数组（可为空数组）");
  } else {
    for (let i = 0; i < waivers.length; i++) {
      const w = waivers[i] as Waiver | null | undefined;
      if (!isPlainObject(w)) {
        errs.push(`audit.waivers[${i}]: 必须为对象`);
        continue;
      }
      if (!nonEmptyString(w.approver)) errs.push(`audit.waivers[${i}].approver: 必填非空`);
      if (!nonEmptyString(w.reason)) errs.push(`audit.waivers[${i}].reason: 必填非空`);
      if (!nonEmptyString(w.expiry)) errs.push(`audit.waivers[${i}].expiry: 必填非空（到期时间/条件）`);
      if (!nonEmptyString(w.compensating_control)) errs.push(`audit.waivers[${i}].compensating_control: 必填非空`);
      if (!nonEmptyString(w.post_review)) errs.push(`audit.waivers[${i}].post_review: 必填非空`);
      if (w.redline === true) {
        errs.push(`audit.waivers[${i}]: 红线不可豁免（redline 不得为 true）`);
      }
    }
  }

  if (!Array.isArray(a.non_waivable_redlines) || a.non_waivable_redlines.length === 0) {
    errs.push("audit.non_waivable_redlines: 必填非空字符串数组（红线不可豁免说明）");
  } else if (!stringArray(a.non_waivable_redlines)) {
    errs.push("audit.non_waivable_redlines: 每项必须为非空字符串");
  }

  if (!nonEmptyString(a.rollback_trigger)) errs.push("audit.rollback_trigger: 必填非空（回退触发条件）");
  return errs;
}

/**
 * 组合校验：gate_reviews 三道门 + audit 审计记录。
 * gate-check CLI 与 run-pilot.ts 非 dry-run 前置门禁统一使用本函数。
 */
export function validateDecision(doc: unknown): string[] {
  if (!isPlainObject(doc)) {
    return ["decision 顶层必须为 JSON 对象"];
  }
  return [...validateGateReviews(doc), ...validateAudit(doc)];
}

function main(): number {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.decision) throw new Error("用法: gate-check.ts --decision <decision.json>");
    const doc = JSON.parse(readFileSync(resolve(args.decision), "utf8")) as unknown;
    const errs = validateDecision(doc);
    if (errs.length) {
      console.error(`gate-check FAIL (${errs.length}):`);
      for (const e of errs) console.error(`- ${e}`);
      return 1;
    }
    console.log("gate-check OK: 3 gates before/after critiques + audit record + evidence present");
    return 0;
  } catch (e) {
    console.error(`gate-check ERROR: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(main());
}
