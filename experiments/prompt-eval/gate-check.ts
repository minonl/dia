#!/usr/bin/env bun
/**
 * 校验 decision/记录是否包含三道门的「前后批评」闭环。
 * 用法: bun experiments/prompt-eval/gate-check.ts --decision <decision.json>
 * 退出码 0=通过，1=不通过；不 hardcode 评分阈值（只检查必填字段/证据）。
 *
 * 校验函数同时导出供 run-pilot.ts 等复用（非 dry-run 前置强制检查）。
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

function nonEmptyString(v: unknown): boolean {
  return typeof v === "string" && v.trim().length > 0;
}
function stringArray(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim().length > 0);
}

/**
 * 校验 decision 文档中的 gate_reviews 三道门。
 * 返回空数组表示通过；否则返回逐条错误说明。
 */
export function validateGateReviews(doc: unknown): string[] {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return ["decision 顶层必须为 JSON 对象"];
  }
  const errs: string[] = [];
  const gates = (doc as Record<string, unknown>).gate_reviews;
  if (!gates || typeof gates !== "object" || Array.isArray(gates)) {
    return ["缺少 gate_reviews 对象"];
  }
  for (const name of GATES) {
    const g = (gates as Record<string, unknown>)[name] as Gate | undefined;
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

function main(): number {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.decision) throw new Error("用法: gate-check.ts --decision <decision.json>");
    const doc = JSON.parse(readFileSync(resolve(args.decision), "utf8")) as unknown;
    const errs = validateGateReviews(doc);
    if (errs.length) {
      console.error(`gate-check FAIL (${errs.length}):`);
      for (const e of errs) console.error(`- ${e}`);
      return 1;
    }
    console.log("gate-check OK: 3 gates before/after critiques + evidence present");
    return 0;
  } catch (e) {
    console.error(`gate-check ERROR: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(main());
}
