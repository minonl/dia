import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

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
});
