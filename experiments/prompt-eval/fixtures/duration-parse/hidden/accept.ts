import assert from "node:assert/strict";
import { parseDuration } from "../src/duration.ts";

function eq(input: string, expected: number) {
  let got: unknown;
  try {
    got = parseDuration(input);
  } catch (e) {
    assert.fail(`parseDuration(${JSON.stringify(input)}) threw: ${e instanceof Error ? e.message : String(e)}`);
  }
  assert.equal(got, expected, `parseDuration(${JSON.stringify(input)})`);
}

function bad(input: string, why: string) {
  assert.throws(() => parseDuration(input), Error, `parseDuration(${JSON.stringify(input)}) should throw (${why})`);
}

// 基础与明确要求
eq("1h30m", 5_400_000);
eq("45s", 45_000);
eq("1h", 3_600_000);
eq("2m", 120_000);
eq("500ms", 500);
eq("100ms", 100);
eq("1h2m3s4ms", 3_723_004);
eq("0s", 0);
eq("0h0m0s0ms", 0);

// 安全整数边界
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
eq(`${MAX_SAFE}ms`, MAX_SAFE);
eq("9007199254740s991ms", MAX_SAFE);

// 空串 / 空白
bad("", "empty");
bad(" ", "whitespace");
bad("1h 30m", "inner whitespace");
bad(" 45s", "leading whitespace");
bad("45s ", "trailing whitespace");

// 负数 / 符号 / 小数 / 格式不全
bad("-1s", "negative");
bad("-45", "negative without unit");
bad("+1s", "plus sign");
bad("1.5h", "decimal");
bad("1h-30m", "negative segment");
bad("5x", "unknown unit");
bad("1d", "unsupported day unit");
bad("10", "missing unit");
bad("1h30", "trailing digits without unit");
bad("h", "missing digits");

// 大小写
bad("1H", "uppercase h");
bad("45S", "uppercase s");
bad("10MS", "uppercase ms");
bad("1H30m", "mixed case");

// 重复单位 / 顺序错误
bad("1h2h", "duplicate h");
bad("30s45s", "duplicate s");
bad("1m30m", "duplicate m");
bad("1h30m15m", "duplicate m");
bad("30m1h", "ascending m->h");
bad("30s1m", "ascending s->m");
bad("500ms1s", "ascending ms->s");

// 溢出
bad("9007199254740992ms", "unsafe numeric segment");
bad("999999999999999999999h", "huge numeric segment");
bad("9007199254740991h", "multiplication overflow");
bad("9007199254740s992ms", "cumulative overflow");

console.log("accept: duration-parse hidden cases passed");
