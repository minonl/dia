import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { validateAudit, validateDecision, validateGateReviews } from "../experiments/prompt-eval/gate-check.ts";

const script = join(import.meta.dir, "..", "experiments", "prompt-eval", "gate-check.ts");
const SHA = (c: string) => c.repeat(64);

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
function audit(overrides: Record<string, unknown> = {}) {
  return {
    audit_id: "audit.test-0001",
    recorded_at: "2026-12-25T10:34:48Z",
    recorded_by: { actor: "dabo-builder", session_id: "local:test" },
    action: "enforce",
    target: { kind: "gate", id: "prompt-eval.test-gate", version: "v1", hash: SHA("a") },
    decision_id: "decision.test-0001",
    result: "pass",
    reason: "test audit reason: gate enforced with evidence hashes",
    evidence_hashes: [SHA("b")],
    independent_reviewer: {
      role: "dabo-verifier",
      session_id: "ses_verify",
      independent: true,
      independence_note: "test fixture: independent verifier session reviewed decision",
    },
    waivers: [],
    non_waivable_redlines: ["redline cannot be waived"],
    rollback_trigger: "test rollback trigger",
    ...overrides,
  };
}
function doc(overrides: Record<string, unknown> = {}) {
  const id = typeof overrides.id === "string" ? overrides.id : "decision.test-0001";
  return {
    id,
    audit: audit({ decision_id: id, ...((overrides.audit as Record<string, unknown>) || {}) }),
    gate_reviews: {
      gate_a_design_self_validation: gate(),
      gate_b_test_coverage_review: gate(),
      gate_c_design_impl_review_score: gate(),
      ...((overrides.gate_reviews as Record<string, unknown>) || {}),
    },
  };
}
function run(p: string) {
  return spawnSync("bun", [script, "--decision", p], { encoding: "utf8" });
}
function writeDoc(name: string, d: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "pe-gate-"));
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(d));
  return p;
}
function writeRefs(docObj: any): string[] {
  const refs: string[] = [];
  for (const g of Object.values(docObj.gate_reviews) as any[]) {
    for (const ref of g.evidence_refs) refs.push(ref);
  }
  return refs;
}

describe("prompt-eval gate-check", () => {
  test("完整 gate_reviews + audit 通过", () => {
    const r = run(writeDoc("ok.json", doc()));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("gate-check OK");
    expect(validateDecision(doc())).toEqual([]);
    expect(validateAudit(doc())).toEqual([]);
  });
  test("缺 gate/前后批评/证据失败", () => {
    const r = run(
      writeDoc(
        "bad.json",
        doc({
          gate_reviews: {
            gate_a_design_self_validation: gate({ before_critique: "" }),
            gate_b_test_coverage_review: gate({ evidence_refs: [] }),
            gate_c_design_impl_review_score: gate({ after_critique: " " }),
          },
        }),
      ),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("before_critique");
    expect(r.stderr).toContain("evidence_refs");
    expect(r.stderr).toContain("after_critique");
  });
  test("无 gate_reviews 失败", () => {
    const r = run(writeDoc("none.json", {}));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("gate_reviews");
    expect(r.stderr).toContain("audit");
  });
  test("缺 audit 失败（退出 1）", () => {
    const d = doc() as any;
    delete d.audit;
    const r = run(writeDoc("no-audit.json", d));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("缺少 audit 对象");
    expect(validateAudit(d).some((e) => e.includes("缺少 audit 对象"))).toBe(true);
    const empty = doc();
    empty.audit = {};
    expect(validateAudit(empty).length).toBeGreaterThan(0);
  });
  test("audit 缺 evidence_hashes / 非 sha256 失败", () => {
    const missing = doc({ audit: { evidence_hashes: undefined } });
    expect(validateAudit(missing).some((e) => e.includes("audit.evidence_hashes"))).toBe(true);
    const empty = doc({ audit: { evidence_hashes: [] } });
    expect(validateAudit(empty).some((e) => e.includes("audit.evidence_hashes"))).toBe(true);
    const bad = doc({ audit: { evidence_hashes: ["not-a-sha256"] } });
    expect(validateAudit(bad).some((e) => e.includes("audit.evidence_hashes[0]"))).toBe(true);
    const r = run(writeDoc("bad-hashes.json", bad));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("evidence_hashes");
  });
  test("audit 缺独立 reviewer / 缺独立性说明失败", () => {
    const missing = doc({ audit: { independent_reviewer: undefined } });
    expect(validateAudit(missing).some((e) => e.includes("audit.independent_reviewer"))).toBe(true);
    const noIdentity = doc({ audit: { independent_reviewer: { independent: true, independence_note: "x" } } });
    expect(validateAudit(noIdentity).some((e) => e.includes("role 或 session_id/model"))).toBe(true);
    const noNote = doc({
      audit: { independent_reviewer: { role: "verifier", independent: true } },
    });
    expect(validateAudit(noNote).some((e) => e.includes("independence_note"))).toBe(true);
    const noFlag = doc({
      audit: { independent_reviewer: { role: "verifier", independence_note: "x" } },
    });
    expect(validateAudit(noFlag).some((e) => e.includes("independent"))).toBe(true);
    const r = run(writeDoc("no-reviewer.json", missing));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("independent_reviewer");
  });
  test("waiver 缺字段被拒；红线标 redline=true 被拒；合法 waiver 通过", () => {
    const fullWaiver = {
      approver: "dabo-builder",
      reason: "documented temporary exemption",
      expiry: "2027-01-31",
      compensating_control: "exploratory only; keep evidence",
      post_review: "review after multi-arm run",
    };
    expect(validateAudit(doc({ audit: { waivers: [fullWaiver] } }))).toEqual([]);
    for (const field of ["approver", "reason", "expiry", "compensating_control", "post_review"]) {
      const badWaiver = { ...fullWaiver, [field]: "" };
      const errs = validateAudit(doc({ audit: { waivers: [badWaiver] } }));
      expect(errs.some((e) => e.includes(`waivers[0].${field}`))).toBe(true);
    }
    const badWaiver = { ...fullWaiver, expiry: undefined };
    const r = run(writeDoc("bad-waiver.json", doc({ audit: { waivers: [badWaiver] } })));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("waivers[0].expiry");
    const redline = { ...fullWaiver, redline: true };
    expect(validateAudit(doc({ audit: { waivers: [redline] } })).some((e) => e.includes("红线不可豁免"))).toBe(true);
  });
  test("audit 必填字段与其他约束失败", () => {
    expect(validateAudit(doc({ audit: { non_waivable_redlines: [] } })).some((e) => e.includes("non_waivable_redlines"))).toBe(true);
    expect(validateAudit(doc({ audit: { rollback_trigger: "" } })).some((e) => e.includes("rollback_trigger"))).toBe(true);
    expect(validateAudit(doc({ audit: { action: "unknown" } })).some((e) => e.includes("audit.action"))).toBe(true);
    expect(validateAudit(doc({ audit: { result: "unknown" } })).some((e) => e.includes("audit.result"))).toBe(true);
    expect(validateAudit(doc({ audit: { decision_id: "decision.other" } })).some((e) => e.includes("decision_id"))).toBe(true);
    expect(validateAudit(doc({ audit: { recorded_by: "role:dabo-builder" } }))).toEqual([]);
    expect(validateAudit(doc({ audit: { target: { kind: "nope", id: "x", version: "v1", hash: SHA("a") } } })).some((e) => e.includes("target.kind"))).toBe(true);
    expect(validateAudit(doc({ audit: { target: { kind: "gate", id: "x", version: "v1", hash: "zz" } } })).some((e) => e.includes("target.hash"))).toBe(true);
  });
  test("导出 validateGateReviews / validateAudit / validateDecision（import 不触发 CLI 退出）", () => {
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
    expect(validateAudit(null)).toEqual(["decision 顶层必须为 JSON 对象"]);
    expect(validateDecision(null)).toEqual(["decision 顶层必须为 JSON 对象"]);
  });
  test("仓库 decision.phase3.json 通过 gate-check、字段完整且引用仓库相对文件", () => {
    const repoRoot = join(import.meta.dir, "..");
    const decisionPath = join(repoRoot, "experiments", "prompt-eval", "decision.phase3.json");
    const r = run(decisionPath);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("gate-check OK");
    const raw = readFileSync(decisionPath, "utf8");
    expect(raw).not.toContain("/Users/");
    const doc = JSON.parse(raw);
    expect(validateDecision(doc)).toEqual([]);
    expect(doc.id).toBeTruthy();
    expect(doc.date).toBeTruthy();
    expect(doc.context).toBeTruthy();
    expect(Array.isArray(doc.options)).toBe(true);
    expect(doc.options.length).toBeGreaterThan(0);
    expect(doc.choice).toBe("run-phase3");
    expect(doc.evidence).toBeTruthy();
    expect(String(doc.dissent).length).toBeGreaterThan(0);
    expect(String(doc.rollback_trigger).length).toBeGreaterThan(0);
    expect(doc.audit.decision_id).toBe(doc.id);
    expect(doc.audit.recorded_by.actor).toBeTruthy();
    expect(doc.audit.independent_reviewer.independent).toBe(false);
    expect(String(doc.audit.independent_reviewer.independence_note)).toContain("如实记录");
    const refs: string[] = [...doc.evidence.manifest_refs, ...writeRefs(doc)];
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
    expect(validateDecision(doc)).toEqual([]);
    expect(doc.id).toBeTruthy();
    expect(doc.date).toBeTruthy();
    expect(doc.context).toBeTruthy();
    expect(Array.isArray(doc.options)).toBe(true);
    expect(doc.options.length).toBeGreaterThan(0);
    expect(doc.choice).toBe("run-phase4");
    expect(doc.evidence).toBeTruthy();
    expect(String(doc.dissent).length).toBeGreaterThan(0);
    expect(String(doc.rollback_trigger).length).toBeGreaterThan(0);
    expect(doc.audit.decision_id).toBe(doc.id);
    expect(doc.audit.independent_reviewer.independent).toBe(false);
    expect(String(doc.audit.independent_reviewer.independence_note)).toContain("如实记录");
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

  test("仓库 decision.phase5.json 通过 gate-check、真实文件 sha256、独立性如实且引用仓库相对文件", () => {
    const repoRoot = join(import.meta.dir, "..");
    const decisionPath = join(repoRoot, "experiments", "prompt-eval", "decision.phase5.json");
    const r = run(decisionPath);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("gate-check OK");
    const raw = readFileSync(decisionPath, "utf8");
    expect(raw).not.toContain("/Users/");
    expect(raw).not.toContain("dabo-verifier");
    expect(raw).not.toContain("已独立复核通过");
    const doc = JSON.parse(raw);
    expect(validateDecision(doc)).toEqual([]);
    expect(doc.id).toBe("decision.phase5-0001");
    expect(doc.audit.decision_id).toBe(doc.id);
    expect(doc.choice).toBe("run-phase5");
    expect(doc.options.map((o: any) => o.id)).toContain("run-phase5");
    expect(String(doc.context).length).toBeGreaterThan(0);
    expect(String(doc.dissent)).toMatch(/小样本|单样本/);
    expect(String(doc.dissent)).toContain("天花板");
    expect(String(doc.rollback_trigger).length).toBeGreaterThan(0);
    expect(doc.audit.recorded_by.actor).toBeTruthy();
    expect(doc.audit.independent_reviewer.independent).toBe(false);
    expect(String(doc.audit.independent_reviewer.independence_note)).toContain("如实记录");
    expect(String(doc.audit.independent_reviewer.independence_note)).toContain("待 PR 前进行");
    expect(String(doc.audit.independent_reviewer.independence_note)).toContain("尚未执行");
    expect(Array.isArray(doc.audit.waivers)).toBe(true);
    expect(doc.audit.waivers.length).toBeGreaterThan(0);
    for (const w of doc.audit.waivers) {
      for (const k of ["approver", "reason", "expiry", "compensating_control", "post_review"]) {
        expect(String(w[k]).length).toBeGreaterThan(0);
      }
      expect(w.redline).not.toBe(true);
    }
    expect(doc.audit.non_waivable_redlines.length).toBeGreaterThan(0);
    expect(String(doc.audit.rollback_trigger).length).toBeGreaterThan(0);
    const refs: string[] = [...doc.evidence.manifest_refs];
    for (const g of Object.values(doc.gate_reviews) as any[]) {
      expect(String(g.reviewer)).toMatch(/dabo-planner \+ dabo-redteam/);
      for (const ref of g.evidence_refs) refs.push(ref);
    }
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith("/")).toBe(false);
      expect(existsSync(join(repoRoot, ref))).toBe(true);
    }
    for (const required of [
      "experiments/prompt-eval/rubric-phase4.md",
      "experiments/prompt-eval/pilot.config.json",
      "experiments/prompt-eval/decision.phase5.json",
      "experiments/prompt-eval/README.md",
      "docs/design/iteration-pilot.md",
      "tests/prompt-eval.test.ts",
      "tests/prompt-eval-gates.test.ts",
    ]) {
      expect(refs).toContain(required);
    }
    // audit.evidence_hashes 与 target.hash 必须是仓库内引用文件的真实 sha256（不是占位）
    const fileHashes = new Set<string>();
    for (const ref of new Set(refs)) {
      const abs = join(repoRoot, ref);
      if (statSync(abs).isFile()) {
        fileHashes.add(createHash("sha256").update(readFileSync(abs)).digest("hex"));
      }
    }
    expect(doc.audit.evidence_hashes.length).toBeGreaterThan(0);
    for (const h of doc.audit.evidence_hashes) {
      expect(h).toMatch(/^[0-9a-f]{64}$/);
      expect(fileHashes.has(h)).toBe(true);
    }
    expect(fileHashes.has(doc.audit.target.hash)).toBe(true);
  });

  test("decision.example.json 通过 gate-check 且 audit 样例字段齐全", () => {
    const repoRoot = join(import.meta.dir, "..");
    const decisionPath = join(repoRoot, "experiments", "prompt-eval", "decision.example.json");
    const r = run(decisionPath);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("gate-check OK");
    const doc = JSON.parse(readFileSync(decisionPath, "utf8"));
    expect(validateDecision(doc)).toEqual([]);
    expect(doc.audit.audit_id).toBeTruthy();
    expect(doc.audit.waivers.length).toBeGreaterThan(0);
    for (const w of doc.audit.waivers) {
      for (const k of ["approver", "reason", "expiry", "compensating_control", "post_review"]) {
        expect(String(w[k]).length).toBeGreaterThan(0);
      }
    }
  });
});
