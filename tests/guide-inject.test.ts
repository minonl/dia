import { describe, expect, test } from "bun:test";
import { diaIndexBlock, hasDiaIndex, stripDiaIndex, withDiaIndex } from "../src/dia-index.ts";

// persona 渲染产物里的「dia 能力索引」块（安装即发现，见 docs/agent-guidance.md §5）。
// 三条不变量：幂等、正文逐字节保留、换行符跟随正文。

describe("persona 注入块（安装即发现）", () => {
  const body = "---\ndescription: x\n---\nYou are x.\n";

  test("幂等：注入两次 == 注入一次；正文逐字节保留", () => {
    const once = withDiaIndex(body);
    expect(withDiaIndex(once)).toBe(once);
    expect(hasDiaIndex(once)).toBe(true);
    expect(stripDiaIndex(once).trimEnd()).toBe(body.trimEnd());
    expect(once.startsWith(body.trimEnd())).toBe(true);
  });

  test("12 行以内，且含关键入口（msg/wt/job/capabilities）", () => {
    const block = diaIndexBlock();
    const lines = block.split("\n");
    expect(lines.length).toBeLessThanOrEqual(14);
    expect(block).toContain("dia guide msg");
    expect(block).toContain("dia guide wt");
    expect(block).toContain("dia guide job");
    expect(block).toContain("dia capabilities --json");
    expect(block).toContain("不要读源码猜");
  });

  test("CRLF 正文：注入块跟随 CRLF，不混裸 LF", () => {
    const crlf = "---\r\ndescription: x\r\n---\r\nbody\r\n";
    const out = withDiaIndex(crlf);
    expect(/(^|[^\r])\n/.test(out)).toBe(false);
    expect(stripDiaIndex(out).trim()).toBe(crlf.trim());
  });
});
