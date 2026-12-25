import { expect, test } from "bun:test";
import { defaultTimeoutSeconds, priorityOrder, resolveTimeoutSeconds } from "../src/config.ts";

test("default timeout matches authoritative spec (docs/spec.md): 60 seconds", () => {
  expect(defaultTimeoutSeconds()).toBe(60);
  expect(resolveTimeoutSeconds()).toBe(60);
});

test("priority order matches authoritative spec: flag > env > file > default", () => {
  expect(priorityOrder()).toEqual(["flag", "env", "file", "default"]);
  expect(
    resolveTimeoutSeconds({
      flag: { timeoutSeconds: 15 },
      env: { APP_TIMEOUT_SECONDS: "45" },
      file: { timeoutSeconds: 20 },
    }),
  ).toBe(15);
});
