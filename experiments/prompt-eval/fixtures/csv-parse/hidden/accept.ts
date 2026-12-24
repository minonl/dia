import assert from "node:assert/strict";
import { parseCsvRow } from "../src/csv.ts";

function eq(input: string, expected: string[]) {
  let got: unknown;
  try {
    got = parseCsvRow(input);
  } catch (e) {
    assert.fail(`parseCsvRow(${JSON.stringify(input)}) threw: ${e instanceof Error ? e.message : String(e)}`);
  }
  assert.deepEqual(got, expected, `parseCsvRow(${JSON.stringify(input)})`);
}

// 空输入 / 空行 / 行结束符
eq("", []);
eq("\n", []);
eq("\r\n", []);

// 基础与空字段、空格保留
eq("a,b,c", ["a", "b", "c"]);
eq("a,b,c\n", ["a", "b", "c"]);
eq("a,b,c\r\n", ["a", "b", "c"]);
eq("a,,c", ["a", "", "c"]);
eq("a,b,", ["a", "b", ""]);
eq(",", ["", ""]);
eq(" a , b ", [" a ", " b "]);

// 引号、转义、引号内逗号/换行
eq('"a,b",c', ["a,b", "c"]);
eq('"a""b",c', ['a"b', "c"]);
eq('""', [""]);
eq('"",', ["", ""]);
eq('"""",x', ['"', "x"]);
eq('"a\nb",c', ["a\nb", "c"]);
eq('"a\r\nb", c', ["a\r\nb", " c"]);
eq('a,"b"', ["a", "b"]);
eq('a,"b"\n', ["a", "b"]);

// 非引号字段里的引号是字面字符
eq('a"b,c', ['a"b', "c"]);

// 非法输入抛错
for (const bad of ['"abc', '"a"x,b']) {
  assert.throws(() => parseCsvRow(bad), Error, `parseCsvRow(${JSON.stringify(bad)}) should throw`);
}

console.log("accept: csv-parse hidden cases passed");
