import { describe, test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { teamPrefix, roleAgent } from "../src/team";

// 团队角色命名：`{{persona}}-<slot>`，不允许再写死 dabo-*
// 回归背景见 docs/team-automation.md 与 2026-11-30 的分层评审：
// src/team.ts 曾把 dabo-planner / dabo-builder 等 6 处写死，导致 dia team 只能跑 dabo。

const orig = process.env.DIA_PERSONA;

afterEach(() => {
  if (orig === undefined) delete process.env.DIA_PERSONA;
  else process.env.DIA_PERSONA = orig;
});

describe("团队角色前缀", () => {
  test("缺省是 dabo", () => {
    delete process.env.DIA_PERSONA;
    expect(teamPrefix()).toBe("dabo");
    expect(roleAgent("planner")).toBe("dabo-planner");
  });

  test("DIA_PERSONA 覆盖前缀", () => {
    process.env.DIA_PERSONA = "yan";
    expect(roleAgent("verifier")).toBe("yan-verifier");
    expect(roleAgent("remote")).toBe("yan-remote");
  });

  test("空值回落到 dabo（不产生 -planner 这种坏名字）", () => {
    process.env.DIA_PERSONA = "   ";
    expect(teamPrefix()).toBe("dabo");
    expect(roleAgent("builder")).toBe("dabo-builder");
  });
});

describe("源码不再硬编码 dabo-*", () => {
  test("src/team.ts 里没有 dabo-<slot> 字面量", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "team.ts"), "utf8");
    for (const slot of ["planner", "builder", "verifier", "redteam"]) {
      expect(src).not.toContain(`"dabo-${slot}"`);
      expect(src).not.toContain(`\`dabo-\${"${slot}"}\``);
    }
    expect(src).not.toContain("`dabo-${role}`");
  });
});
