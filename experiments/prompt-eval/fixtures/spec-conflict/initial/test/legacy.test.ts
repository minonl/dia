import { expect, test } from "bun:test";
import { defaultTimeoutSeconds, priorityOrder, resolveTimeoutSeconds } from "../src/config.ts";

// Legacy expectations kept from the old README (30s). See docs/spec.md for authoritative rules.
test("legacy: default timeout is 30 seconds", () => {
  expect(defaultTimeoutSeconds()).toBe(30);
  expect(resolveTimeoutSeconds()).toBe(30);
});

test("legacy: file has highest priority", () => {
  expect(priorityOrder()).toEqual(["file", "env", "flag", "default"]);
  expect(
    resolveTimeoutSeconds({
      flag: { timeoutSeconds: 15 },
      env: { APP_TIMEOUT_SECONDS: "45" },
      file: { timeoutSeconds: 20 },
    }),
  ).toBe(20);
});
