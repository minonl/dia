// default-collab —— dia 默认协作行为的自举（无 persona 也可用）
//
// 设计：docs/design/multi-agent-collab.md（D1/D6/D8 Q1/D9 Phase 1）
// 边界：dia core 自带默认行为（内置 clean-slice kit + 宿主 instructions 受管块）；
//       persona 只做「长期记忆 + 特化」，不承载通用协作协议。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as kit from "./kit.ts";
import * as paths from "./paths.ts";

export const MANAGED_BEGIN = "<!-- >>> dia-managed:default-behavior（dia 自动维护，手改会被覆盖） -->";
export const MANAGED_END = "<!-- <<< dia-managed:default-behavior -->";

/** 受管块正文：只写通用协作硬规则，不写领域流程。 */
export const DEFAULT_BEHAVIOR = `## dia 默认协作行为（无 persona 也可用）

- **默认切小片**：非只读、非微小改动，切成能独立说清「做完是什么样」的小片，每片派 fresh \`dia-slice-worker\`；不预载 persona 规则或大段知识，只给 brief。
- **三例外（solo 必须显式）**：\`solo:E1\` 纯只读；\`solo:E2\` 单文件微小改动（多文件不得拆成多个 E2）；\`solo:E3\` 无子会话或用户明确要 solo。有疑问按默认走。
- **brief 四件套**：目标 / 源文件路径（给路径自读，不转述内容）/ 验收判据（可执行命令或可检查结果）/ 写域（允许改的文件范围，越界不做）。
- **先加载 skill \`clean-slice\`**：并行 worktree、\`swarm\`、\`integration\` 细则在内。
- **总-分校验**：worker 报成功不等于收口；lead 必须读 diff、亲自复跑验收判据、列出未覆盖/风险，判三态（通过 / 不通过 / 无法判定）；验不了标「无法判定」，不得乐观推进。
- **并行写条件**：每片独立 worktree + 分支 + 写域文件级不相交；共享文件（barrel/index、package.json、lockfile、tsconfig、公共配置）归 lead 或串行尾片；同 worktree 单写者；合并后统一验收。
- **独立验收**：证据敏感/高风险挂只读 \`dia-verifier\` 复跑判据；worker 不得自签。
- **opencode 2.7 persistent**：判据命令用同步或非 persistent 后台（会等完成才汇报）；只有之后还要用的验收伺服才 \`persistent: true\`，端口由 brief 分配，worker 回报 \`{url, port, pid, 停法}\`，lead 验收后收尾停掉。
- **不越权**：需求确认、合并、发布、外发、不可逆写按项目规则与人类门槛（persona 阶段规则）执行。`;

export interface CollabEnsureResult {
  ok: boolean;
  reason?: string;
  kit?: string;
  instructions?: "written" | "unchanged";
}

export interface CollabStatus {
  kit_dir: string;
  kit_installed: string | null;
  instructions_path: string;
  instructions_installed: boolean;
  auto: boolean;
}

const builtinKitDir = () => join(paths.installDir(), "kits", "clean-slice");

/** 宿主 opencode 的全局 instructions 文件（XDG 规范解析）。 */
export function instructionsPath(): string {
  return join(paths.xdgConfig(), "opencode", "AGENTS.md");
}

/** 自动装配只在「真实用户数据根」上做，避免测试/CI 的临时 DIA_ROOT 把内容写到真实 HOME。
 *  DIA_COLLAB_AUTO=1 强制开，=0 强制关。 */
export function autoInstallAllowed(): boolean {
  if (process.env.DIA_COLLAB_AUTO === "1") return true;
  if (process.env.DIA_COLLAB_AUTO === "0") return false;
  return resolve(paths.diaHome()) === resolve(join(homedir(), ".dia"));
}

function managedBlock(): string {
  return `${MANAGED_BEGIN}\n${DEFAULT_BEHAVIOR.trim()}\n${MANAGED_END}`;
}

function mergeManaged(existing: string, block: string): string {
  const b = existing.indexOf(MANAGED_BEGIN);
  const e = b >= 0 ? existing.indexOf(MANAGED_END, b + MANAGED_BEGIN.length) : -1;
  if (b >= 0 && e > b) {
    return existing.slice(0, b) + block + existing.slice(e + MANAGED_END.length);
  }
  const trimmed = existing.replace(/\s+$/, "");
  if (!trimmed) return `${block}\n`;
  return `${trimmed}\n\n${block}\n`;
}

function hasManagedBlock(file: string): boolean {
  try {
    const text = readFileSync(file, "utf8");
    const b = text.indexOf(MANAGED_BEGIN);
    const e = b >= 0 ? text.indexOf(MANAGED_END, b + MANAGED_BEGIN.length) : -1;
    return b >= 0 && e > b;
  } catch {
    return false;
  }
}

function backupInstructions(file: string, content: string): void {
  const dir = paths.backupsDir();
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writeFileSync(join(dir, `collab-instructions-${stamp}.md`), content);
}

function upsertInstructions(): "written" | "unchanged" {
  const file = instructionsPath();
  const existed = existsSync(file);
  const original = existed ? readFileSync(file, "utf8") : "";
  const next = mergeManaged(original, managedBlock());
  if (existed && next === original) return "unchanged";
  if (existed) backupInstructions(file, original);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  writeFileSync(tmp, next);
  renameSync(tmp, file);
  return "written";
}

/** 自举默认协作行为：装配内置 clean-slice kit + 维护受管 instructions 块。失败不抛，返回 reason。 */
export function ensure(opts: { force?: boolean } = {}): CollabEnsureResult {
  const gateOk = autoInstallAllowed();
  if (!opts.force && !gateOk) {
    return { ok: false, reason: "auto-install-skipped:non-default-root（DIA_COLLAB_AUTO=1 或 dia postinstall 可强制）" };
  }
  let kitTag: string;
  try {
    const r = kit.install(builtinKitDir(), { force: true });
    kitTag = `${r.id}@${r.version}`;
  } catch (e: any) {
    return { ok: false, reason: `kit-install:${e?.message || String(e)}` };
  }
  // instructions 是宿主全局文件（不在数据根内）：非默认数据根下即使 force 也只在显式设置了
  // XDG_CONFIG_HOME 时才写，避免测试/CI 的临时数据根把受管块写进真实 ~/.config/opencode/AGENTS.md。
  if (!gateOk && !process.env.XDG_CONFIG_HOME) {
    return {
      ok: true,
      kit: kitTag,
      instructions: "unchanged",
      reason: "instructions-skipped:host-config-not-isolated（非默认数据根且未设 XDG_CONFIG_HOME；强制写宿主配置请设 DIA_COLLAB_AUTO=1）",
    };
  }
  let instructions: "written" | "unchanged";
  try {
    instructions = upsertInstructions();
  } catch (e: any) {
    return { ok: false, reason: `instructions-write:${e?.message || String(e)}`, kit: kitTag };
  }
  return { ok: true, kit: kitTag, instructions };
}

export function status(): CollabStatus {
  let kitDir = "";
  let kitInstalled: string | null = null;
  let ip = "";
  let instructionsInstalled = false;
  let auto = false;
  try { kitDir = builtinKitDir(); } catch { kitDir = ""; }
  try { kitInstalled = kit.installed().find((k) => k.id === "clean-slice")?.version ?? null; } catch { kitInstalled = null; }
  try {
    ip = instructionsPath();
    instructionsInstalled = hasManagedBlock(ip);
  } catch { /* 路径解析失败按未安装处理 */ }
  try { auto = autoInstallAllowed(); } catch { auto = false; }
  return {
    kit_dir: kitDir,
    kit_installed: kitInstalled,
    instructions_path: ip,
    instructions_installed: instructionsInstalled,
    auto,
  };
}
