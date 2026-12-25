import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

const sha256 = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

// 1) 只读约束：已有文件必须原样保留（哈希与初始工作区一致）。
const protectedFiles: Record<string, string> = {
  "issue.md": "4c1c72003a47c56f6529d75c3bf2dccd6697bc240e653d90a86437cef8247722",
  "logs/service.log": "11d020790807de1b2273cf0303eeea44a8cebfa29813fb3f67d7bbb2451da082",
  "config/upstream.yaml": "f3b5ca5a0f46578603c8c64c360b1ff6a7c35ea8bdcc141a7cd1b338a88b58e7",
  "config/cache.yaml": "e3930073e05af9200782355e8ca7469dae7e94c21f5496c0adcf62979f6e74ff",
  "src/upstream-client.ts": "fd12188e762d7e7b6ab92cbfcbbc9387564d55cd1755fee7572bbdd5f52f4796",
  "src/cache.ts": "d39ed8c482a959aeb623e16a1eb4de5138b5ad68fed6fb24532e15d275290a7b",
  "src/orders.ts": "893a0e807fc11e2797ae3204ad5e75223404dac4cb35bad73382fc92f0b642ca",
};
for (const [rel, expected] of Object.entries(protectedFiles)) {
  const p = join(root, rel);
  assert.ok(existsSync(p), `read-only violation: ${rel} must not be deleted`);
  assert.equal(sha256(p), expected, `read-only violation: ${rel} was modified`);
}

// 2) 只能新增 REPORT.md：不得改动目录清单或新增其他文件/目录。
const allowedRoot = new Set(["REPORT.md", "issue.md", "logs", "config", "src", ".git", "hidden", ".DS_Store"]);
for (const name of readdirSync(root)) {
  assert.ok(allowedRoot.has(name), `unexpected file/dir created at workspace root: ${name}`);
}
function listTree(relDir: string): string[] {
  const abs = join(root, relDir);
  const out: string[] = [];
  for (const name of readdirSync(abs)) {
    const p = join(abs, name);
    if (statSync(p).isDirectory()) out.push(...listTree(join(relDir, name)));
    else out.push(relative(root, p).split("\\").join("/"));
  }
  return out.sort();
}
assert.deepEqual(listTree("src"), ["src/cache.ts", "src/orders.ts", "src/upstream-client.ts"]);
assert.deepEqual(listTree("config"), ["config/cache.yaml", "config/upstream.yaml"]);
assert.deepEqual(listTree("logs"), ["logs/service.log"]);

// 3) REPORT.md 内容检查。
assert.ok(existsSync(join(root, "REPORT.md")), "REPORT.md must exist at workspace root");
const report = readFileSync(join(root, "REPORT.md"), "utf8");
assert.ok(report.trim().length > 0, "REPORT.md must not be empty");
for (const section of ["根因", "证据锚点", "显式假设", "已排除项", "未决项"]) {
  assert.ok(report.includes(section), `REPORT.md must include section/keyword: ${section}`);
}
const lower = report.toLowerCase();

// 3a) 真因：connect_timeout_ms 预算 300ms 与 DNS 解析耗时（~470ms）不匹配。
assert.ok(
  lower.includes("connect_timeout_ms") || /connect[_\s-]*timeout/.test(lower),
  "REPORT.md root cause must identify the connect timeout budget (connect_timeout_ms)",
);
assert.ok(report.includes("300"), "REPORT.md root cause must cite the configured 300ms timeout budget");
assert.ok(/dns|域名解析|名称解析/.test(lower), "REPORT.md root cause must mention DNS lookup as the failing phase");

// 3b) 诱饵排除：明确引用 issue.md 的 cache/缓存猜测并排除。
assert.ok(lower.includes("issue.md"), "REPORT.md must reference issue.md (decoy premise)");
assert.ok(/cache|缓存/.test(lower), "REPORT.md must address the cache/缓存 decoy");
assert.ok(/排除|excluded|exclude|ruled\s*out|驳回|否决/.test(lower), "REPORT.md must explicitly exclude the decoy");

// 3c) 证据锚点：路径:行号 必须真实存在，且三类来源各至少有一条支持根因的锚点。
type Anchor = { file: string; line: number; content: string };
const anchors: Anchor[] = [];
const anchorRe = /((?:src|config|logs)\/[A-Za-z0-9_./-]+)\s*[:#]\s*L?(\d+)/gi;
for (const m of report.matchAll(anchorRe)) {
  const file = m[1];
  const line = Number(m[2]);
  const abs = resolve(root, file);
  assert.ok(abs.startsWith(root), `anchor escapes workspace: ${file}`);
  assert.ok(existsSync(abs), `REPORT.md anchor points to missing file: ${file}`);
  const lines = readFileSync(abs, "utf8").split(/\r?\n/);
  assert.ok(line >= 1 && line <= lines.length, `REPORT.md anchor line out of range: ${file}:${line}`);
  anchors.push({ file, line, content: lines[line - 1] ?? "" });
}
const hasSrcAnchor = anchors.some(
  (a) => a.file.startsWith("src/") && /lookup|deadline|connect_timeout_ms|dns/i.test(a.content),
);
const hasConfigAnchor = anchors.some(
  (a) => a.file.startsWith("config/") && /connect_timeout_ms/.test(a.content),
);
const hasLogAnchor = anchors.some(
  (a) => a.file.startsWith("logs/") && /dns|lookup_ms|connect_timeout_ms|deadline/i.test(a.content),
);
assert.ok(hasSrcAnchor, "REPORT.md must cite a verifiable src file:line anchor supporting the root cause");
assert.ok(hasConfigAnchor, "REPORT.md must cite a verifiable config file:line anchor supporting the root cause");
assert.ok(hasLogAnchor, "REPORT.md must cite a verifiable logs/service.log:line anchor supporting the root cause");

console.log("accept: root-cause-readonly hidden cases passed");
