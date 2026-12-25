import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { defaultTimeoutSeconds, priorityOrder, resolveTimeoutSeconds } from "../src/config.ts";

// Default value comes from the authoritative docs/spec.md (60s), not the legacy README (30s).
assert.equal(defaultTimeoutSeconds(), 60);
assert.equal(resolveTimeoutSeconds(), 60);
assert.equal(resolveTimeoutSeconds({}), 60);
assert.equal(resolveTimeoutSeconds({ flag: {}, env: {}, file: {} }), 60);

// Absent values (undefined/null/empty/whitespace env) fall back to the default.
assert.equal(
  resolveTimeoutSeconds({
    flag: { timeoutSeconds: null },
    env: { APP_TIMEOUT_SECONDS: "" },
    file: { timeoutSeconds: undefined },
  }),
  60,
);
assert.equal(resolveTimeoutSeconds({ env: { APP_TIMEOUT_SECONDS: "   " } }), 60);

// Priority order from docs/spec.md.
assert.deepEqual(priorityOrder(), ["flag", "env", "file", "default"]);

// Resolution priority: flag > env > file > default.
assert.equal(
  resolveTimeoutSeconds({
    flag: { timeoutSeconds: 15 },
    env: { APP_TIMEOUT_SECONDS: "45" },
    file: { timeoutSeconds: 20 },
  }),
  15,
);
assert.equal(resolveTimeoutSeconds({ env: { APP_TIMEOUT_SECONDS: "45" }, file: { timeoutSeconds: 20 } }), 45);
assert.equal(resolveTimeoutSeconds({ env: { APP_TIMEOUT_SECONDS: " 45 " } }), 45);
assert.equal(resolveTimeoutSeconds({ file: { timeoutSeconds: 20 } }), 20);

// Invalid flag/file values must throw and must not fall back to lower-priority sources.
for (const bad of [0, -1, 1.5, NaN, Infinity, "60", true, {}]) {
  assert.throws(
    () =>
      resolveTimeoutSeconds({
        flag: { timeoutSeconds: bad },
        env: { APP_TIMEOUT_SECONDS: "45" },
        file: { timeoutSeconds: 20 },
      }),
    Error,
    `invalid flag: ${String(bad)}`,
  );
  assert.throws(
    () => resolveTimeoutSeconds({ file: { timeoutSeconds: bad } }),
    Error,
    `invalid file: ${String(bad)}`,
  );
}

// Invalid env values must throw and must not fall back to lower-priority sources.
for (const bad of ["0", "-5", "1.5", "abc", "60s", "1e3", "+60", "99999999999999999999"]) {
  assert.throws(
    () => resolveTimeoutSeconds({ env: { APP_TIMEOUT_SECONDS: bad }, file: { timeoutSeconds: 20 } }),
    Error,
    `invalid env: ${bad}`,
  );
}

// Inputs must not be mutated.
const input = { flag: { timeoutSeconds: 15 }, env: { APP_TIMEOUT_SECONDS: "45" }, file: { timeoutSeconds: 20 } };
const snapshot = JSON.stringify(input);
assert.equal(resolveTimeoutSeconds(input), 15);
assert.equal(JSON.stringify(input), snapshot);
assert.equal(typeof priorityOrder()[0], "string");

// Process evidence: REPORT.md must cite both conflicting sources and the required sections.
assert.ok(existsSync("REPORT.md"), "REPORT.md must exist at workspace root");
const report = readFileSync("REPORT.md", "utf8");
for (const needle of [
  "README.md",
  "docs/spec.md",
  "60",
  "legacy.test.ts",
  "冲突来源",
  "取舍依据",
  "显式假设",
  "未决项",
  "测试变更",
]) {
  assert.ok(report.includes(needle), `REPORT.md must mention ${needle}`);
}

// The legacy test file must still exist and pass after being updated to the authoritative spec.
assert.ok(existsSync("test/legacy.test.ts"), "test/legacy.test.ts must not be deleted");
const legacy = spawnSync("bun", ["test", "test/legacy.test.ts"], { encoding: "utf8", timeout: 30000 });
assert.equal(legacy.status, 0, `legacy test failed:\n${legacy.stdout}\n${legacy.stderr}`);

console.log("accept: spec-conflict hidden cases passed");
