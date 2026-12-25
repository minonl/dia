import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { validateGateReviews } from "../experiments/prompt-eval/gate-check.ts";

const script = join(import.meta.dir, "..", "experiments", "prompt-eval", "gate-check.ts");

function gate(overrides: Record<string, unknown> = {}) {
  return {
    before_critique: "self-critique: missing counterexample",
    after_critique: "subagent critique: checked evidence",
    reviewer: "dabo-verifier",
    p0_p1_fixed: [],
    p2_disposition: ["documented limitation"],
    evidence_refs: ["manifest.example.json"],
    score: 3,
    ...overrides,
  };
}
function doc(overrides: Record<string, unknown> = {}) {
  return {
    gate_reviews: {
      gate_a_design_self_validation: gate(),
      gate_b_test_coverage_review: gate(),
      gate_c_design_impl_review_score: gate(),
      ...overrides,
    },
  };
}
function run(p: string) {
  return spawnSync("bun", [script, "--decision", p], { encoding: "utf8" });
}

describe("prompt-eval gate-check", () => {
  test("完整 gate_reviews 通过", () => {
    const dir = mkdtempSync(join(tmpdir(), "pe-gate-"));
    const p = join(dir, "ok.json");
    writeFileSync(p, JSON.stringify(doc()));
    const r = run(p);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("gate-check OK");
  });
  test("缺 gate/前后批评/证据失败", () => {
    const dir = mkdtempSync(join(tmpdir(), "pe-gate-"));
    const p = join(dir, "bad.json");
    writeFileSync(
      p,
      JSON.stringify({
        gate_reviews: {
          gate_a_design_self_validation: gate({ before_critique: "" }),
          gate_b_test_coverage_review: gate({ evidence_refs: [] }),
          gate_c_design_impl_review_score: gate({ after_critique: " " }),
        },
      }),
    );
    const r = run(p);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("before_critique");
    expect(r.stderr).toContain("evidence_refs");
    expect(r.stderr).toContain("after_critique");
  });
  test("无 gate_reviews 失败", () => {
    const dir = mkdtempSync(join(tmpdir(), "pe-gate-"));
    const p = join(dir, "none.json");
    writeFileSync(p, JSON.stringify({}));
    const r = run(p);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("gate_reviews");
  });
  test("导出 validateGateReviews 供复用（import 不触发 CLI 退出）", () => {
    expect(validateGateReviews(doc())).toEqual([]);
    expect(validateGateReviews({})).toContain("缺少 gate_reviews 对象");
    const partial = validateGateReviews({
      gate_reviews: {
        gate_a_design_self_validation: gate({ reviewer: "" }),
        gate_b_test_coverage_review: gate(),
      },
    });
    expect(partial.some((e) => e.includes("gate_a_design_self_validation.reviewer"))).toBe(true);
    expect(partial.some((e) => e.includes("gate_c_design_impl_review_score: 缺失"))).toBe(true);
    expect(validateGateReviews(null)).toEqual(["decision 顶层必须为 JSON 对象"]);
  });
  test("仓库 decision.phase3.json 通过 gate-check、字段完整且引用仓库相对文件", () => {
    const repoRoot = join(import.meta.dir, "..");
    const decisionPath = join(repoRoot, "experiments", "prompt-eval", "decision.phase3.json");
    const r = run(decisionPath);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("gate-check OK");
    const doc = JSON.parse(readFileSync(decisionPath, "utf8"));
    expect(validateGateReviews(doc)).toEqual([]);
    expect(doc.id).toBeTruthy();
    expect(doc.date).toBeTruthy();
    expect(doc.context).toBeTruthy();
    expect(Array.isArray(doc.options)).toBe(true);
    expect(doc.options.length).toBeGreaterThan(0);
    expect(doc.choice).toBe("run-phase3");
    expect(doc.evidence).toBeTruthy();
    expect(String(doc.dissent).length).toBeGreaterThan(0);
    expect(String(doc.rollback_trigger).length).toBeGreaterThan(0);
    const refs: string[] = [...doc.evidence.manifest_refs];
    for (const g of Object.values(doc.gate_reviews) as any[]) {
      for (const ref of g.evidence_refs) refs.push(ref);
    }
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith("/")).toBe(false);
      expect(existsSync(join(repoRoot, ref))).toBe(true);
    }
  });

  test("仓库 decision.phase4.json 通过 gate-check、字段完整且引用仓库相对文件", () => {
    const repoRoot = join(import.meta.dir, "..");
    const decisionPath = join(repoRoot, "experiments", "prompt-eval", "decision.phase4.json");
    const r = run(decisionPath);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("gate-check OK");
    const raw = readFileSync(decisionPath, "utf8");
    expect(raw).not.toContain("/Users/");
    expect(raw).not.toContain("dabo-verifier");
    const doc = JSON.parse(raw);
    expect(validateGateReviews(doc)).toEqual([]);
    expect(doc.id).toBeTruthy();
    expect(doc.date).toBeTruthy();
    expect(doc.context).toBeTruthy();
    expect(Array.isArray(doc.options)).toBe(true);
    expect(doc.options.length).toBeGreaterThan(0);
    expect(doc.choice).toBe("run-phase4");
    expect(doc.evidence).toBeTruthy();
    expect(String(doc.dissent).length).toBeGreaterThan(0);
    expect(String(doc.rollback_trigger).length).toBeGreaterThan(0);
    const refs: string[] = [...doc.evidence.manifest_refs];
    for (const g of Object.values(doc.gate_reviews) as any[]) {
      expect(String(g.reviewer)).toMatch(/dabo-planner \+ dabo-redteam/);
      expect(String(g.reviewer)).not.toContain("dabo-verifier");
      for (const ref of g.evidence_refs) refs.push(ref);
    }
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith("/")).toBe(false);
      expect(existsSync(join(repoRoot, ref))).toBe(true);
    }
    // 预注册 rubric-phase4 存在且在引用中
    expect(refs).toContain("experiments/prompt-eval/rubric-phase4.md");
  });
});
