#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  estimateTokens,
  parseOutputMeta,
  redact,
  seededShuffle,
  sha256,
} from "./eval-lib.ts";
import { validateDecision } from "./gate-check.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = join(SCRIPT_DIR, "pilot.config.json");

type Json = any;

interface CliArgs {
  config: string;
  smoke: boolean;
  dryRun: boolean;
  fixtures: string[] | null;
  arms: string[] | null;
  configArms: string[] | null;
  repeats: number | null;
  decision: string | null;
}

interface GateCheckInfo {
  status: "passed" | "skipped_dry_run";
  required: boolean;
  decision_file: string | null;
  decision_sha: string | null;
  decision_id: string | null;
  audit_id: string | null;
  note: string;
}

type GateCheckResult = { ok: true; info: GateCheckInfo } | { ok: false; error: string };

interface BundleInfo {
  id: string;
  version: string | null;
  hash: string;
  entries: Array<{ id: string; text: string; detail?: string | null; version?: string | null }>;
}

interface PlaceboInfo {
  text: string;
  targetArm: string;
  targetBundleId: string;
  conciseChars: number;
  conciseTokensEst: number;
  targetChars: number;
  targetTokensEst: number;
  actualChars: number;
  actualTokensEst: number;
  deltaChars: number;
  toleranceChars: number;
  withinTolerance: boolean;
  sha256: string;
  sourceFile: string;
  regenerated: boolean;
  policy: string;
  charsPerToken: number;
}

interface OrderInfo {
  mode: "sequential" | "seeded_shuffle";
  seed: number | null;
}

function parseCsvList(value: string, flag: string): string[] {
  const items = value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (!items.length) throw new Error(`${flag} 需要至少一个值`);
  return items;
}

function parsePositiveInt(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} 必须为正整数: ${value}`);
  return n;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    config: DEFAULT_CONFIG,
    smoke: false,
    dryRun: false,
    fixtures: null,
    arms: null,
    configArms: null,
    repeats: null,
    decision: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const takeValue = (flag: string): string => {
      const next = argv[++i];
      if (!next) throw new Error(`${flag} 需要一个值`);
      return next;
    };
    if (a === "--smoke") args.smoke = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--config") args.config = resolve(takeValue("--config"));
    else if (a.startsWith("--config=")) args.config = resolve(a.slice("--config=".length));
    else if (a === "--fixtures") args.fixtures = parseCsvList(takeValue("--fixtures"), "--fixtures");
    else if (a.startsWith("--fixtures=")) args.fixtures = parseCsvList(a.slice("--fixtures=".length), "--fixtures");
    else if (a === "--arms") args.arms = parseCsvList(takeValue("--arms"), "--arms");
    else if (a.startsWith("--arms=")) args.arms = parseCsvList(a.slice("--arms=".length), "--arms");
    else if (a === "--config-arms") args.configArms = parseCsvList(takeValue("--config-arms"), "--config-arms");
    else if (a.startsWith("--config-arms=")) {
      args.configArms = parseCsvList(a.slice("--config-arms=".length), "--config-arms");
    } else if (a === "--repeats") args.repeats = parsePositiveInt(takeValue("--repeats"), "--repeats");
    else if (a.startsWith("--repeats=")) args.repeats = parsePositiveInt(a.slice("--repeats=".length), "--repeats");
    else if (a === "--decision") args.decision = resolve(takeValue("--decision"));
    else if (a.startsWith("--decision=")) args.decision = resolve(a.slice("--decision=".length));
    else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  return args;
}

function resolveFrom(baseDir: string, p: string): string {
  return isAbsolute(p) ? p : resolve(baseDir, p);
}

function configuredDecisionFile(cfg: Json, configDir: string): string | null {
  const gatesCfg = cfg?.gates;
  if (!gatesCfg || typeof gatesCfg !== "object") return null;
  const raw = gatesCfg.decision_file;
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  return resolveFrom(configDir, raw);
}

/**
 * 非 dry-run 实验的前置强制门禁：必须存在有效 gate_reviews。
 * dry-run 允许跳过并在 info/输出/manifest 中注明 skipped_dry_run。
 * decision 路径优先级：--decision（相对 cwd） > 配置 gates.decision_file（相对 config 目录）。
 */
function evaluateGateCheck(args: CliArgs, cfg: Json, configDir: string): GateCheckResult {
  if (args.dryRun) {
    const decisionPath = args.decision ?? configuredDecisionFile(cfg, configDir);
    const info: GateCheckInfo = {
      status: "skipped_dry_run",
      required: false,
      decision_file: decisionPath,
      decision_sha: null,
      decision_id: null,
      audit_id: null,
      note: "dry-run 跳过 gate-check（skipped_dry_run）",
    };
    return { ok: true, info };
  }

  const gatesCfg = cfg?.gates;
  if (gatesCfg !== undefined && gatesCfg !== null && typeof gatesCfg !== "object") {
    return { ok: false, error: "gate-check 拒绝运行：配置 gates 必须为对象（含 gates.decision_file）" };
  }
  if (
    gatesCfg &&
    typeof gatesCfg === "object" &&
    gatesCfg.decision_file !== undefined &&
    gatesCfg.decision_file !== null &&
    typeof gatesCfg.decision_file !== "string"
  ) {
    return { ok: false, error: "gate-check 拒绝运行：配置 gates.decision_file 必须为字符串或 null" };
  }

  const decisionPath = args.decision ?? configuredDecisionFile(cfg, configDir);
  if (!decisionPath) {
    return {
      ok: false,
      error:
        "gate-check 拒绝运行：非 dry-run 运行前必须提供有效 gate_reviews 与 audit 审计记录（见 docs/design/iteration-pilot.md §6）。" +
        "请通过 --decision <decision.json> 或配置 gates.decision_file 指定 decision 文件；" +
        "若只验证链路请加 --dry-run（dry-run 会跳过门禁并在 manifest 注明）。",
    };
  }

  let decisionText: string;
  try {
    decisionText = readFileSync(decisionPath, "utf8");
  } catch (e: any) {
    return {
      ok: false,
      error: `gate-check ERROR: 无法读取 decision 文件 ${decisionPath}: ${e?.message ?? String(e)}`,
    };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(decisionText);
  } catch (e: any) {
    return {
      ok: false,
      error: `gate-check ERROR: decision 文件不是合法 JSON (${decisionPath}): ${e?.message ?? String(e)}`,
    };
  }

  const errs = validateDecision(doc);
  if (errs.length) {
    return {
      ok: false,
      error: `gate-check FAIL (${errs.length}):\n${errs.map((e) => `- ${e}`).join("\n")}`,
    };
  }

  const decisionId =
    doc && typeof doc === "object" && !Array.isArray(doc) && typeof (doc as Json).id === "string"
      ? ((doc as Json).id as string)
      : null;
  const auditId =
    doc &&
    typeof doc === "object" &&
    !Array.isArray(doc) &&
    (doc as Json).audit &&
    typeof (doc as Json).audit === "object" &&
    !Array.isArray((doc as Json).audit) &&
    typeof (doc as Json).audit.audit_id === "string"
      ? ((doc as Json).audit.audit_id as string)
      : null;
  const info: GateCheckInfo = {
    status: "passed",
    required: true,
    decision_file: decisionPath,
    decision_sha: sha256(decisionText),
    decision_id: decisionId,
    audit_id: auditId,
    note: "gate-check OK: 3 gates before/after critiques + audit record + evidence present",
  };
  return { ok: true, info };
}

function copyDirContents(srcDir: string, dstDir: string): void {
  if (!existsSync(srcDir)) throw new Error(`源目录不存在: ${srcDir}`);
  mkdirSync(dstDir, { recursive: true });
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, ent.name);
    const dst = join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyDirContents(src, dst);
    } else {
      copyFileSync(src, dst);
      chmodSync(dst, statSync(src).mode & 0o777);
    }
  }
}

function runGit(gitBin: string, args: string[], cwd: string): string {
  const res = spawnSync(gitBin, args, { cwd, encoding: "utf8" });
  if (res.error) throw new Error(`git ${args[0]} 失败: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`git ${args[0]} 失败(exit=${res.status}): ${String(res.stderr || "").trim()}`);
  }
  return String(res.stdout || "");
}

function uniqueDir(parent: string, base: string): { dir: string; suffix: string } {
  mkdirSync(parent, { recursive: true });
  for (let attempt = 0; attempt < 32; attempt++) {
    const suffix = randomBytes(3).toString("hex");
    const dir = join(parent, `${base}-${suffix}`);
    try {
      mkdirSync(dir);
      return { dir, suffix };
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
  throw new Error(`无法创建唯一目录: ${join(parent, base)}-*`);
}

function resolveBundle(registry: Json, bundleId: string): BundleInfo {
  const bundle = (registry.bundles || []).find((b: Json) => b.id === bundleId);
  if (!bundle) throw new Error(`registry 中找不到 bundle: ${bundleId}`);
  const byId = new Map<string, Json>();
  for (const entry of registry.entries || []) byId.set(entry.id, entry);
  const entries = (bundle.entry_ids || []).map((id: string) => {
    const entry = byId.get(id);
    if (!entry) throw new Error(`bundle ${bundleId} 引用了不存在的条目: ${id}`);
    if (typeof entry.text !== "string") throw new Error(`条目 ${id} 缺少 text`);
    const detail = typeof entry.detail === "string" && entry.detail.length > 0 ? entry.detail : null;
    return {
      id: entry.id as string,
      text: entry.text as string,
      detail,
      version: entry.version ?? null,
    };
  });
  const hash = sha256(
    JSON.stringify({
      id: bundle.id,
      version: bundle.version ?? null,
      entries: entries.map((e) => ({
        id: e.id,
        version: e.version ?? null,
        text: e.text,
        detail: e.detail ?? null,
      })),
    }),
  );
  return { id: bundle.id, version: bundle.version ?? null, hash, entries };
}

function formatBundleEntries(bundle: BundleInfo, cfg: Json): string {
  const entrySep = cfg.prompt_assembly?.entry_separator ?? "\n";
  const detailSep = cfg.prompt_assembly?.entry_detail_separator ?? "\n";
  return bundle.entries
    .map((e) => (e.detail ? `${e.text}${detailSep}${e.detail}` : e.text))
    .join(entrySep);
}

type PromptArmType = "task_only" | "task_plus_bundle" | "task_plus_placebo";

interface PromptPackInfo {
  id: string;
  version: string | null;
  status: string | null;
  hash: string;
  text: string;
  source: string;
}

interface ParamRecord {
  name: string;
  value: unknown;
  supported: boolean;
  applied: boolean;
  status: "supported/applied" | "unsupported/recorded";
  flag?: string;
}

interface ResolvedArm {
  name: string;
  source: "arms" | "config_arms";
  configArmId: string | null;
  rawEntry: Json;
  baseArm: string | null;
  armType: string;
  promptType: PromptArmType;
  bundleId: string | null;
  promptPackId: string | null;
  effectiveAgent: string;
  effectiveModel: string;
  effectiveVariant: string | null;
  effectiveModelSpec: string;
  modelProfile: string | null;
  modelProfileSource: string;
  modelProfileBase: string | null;
  thinkingInfo: Json;
  paramsRequested: Record<string, unknown>;
  paramRecords: ParamRecord[];
  paramArgs: string[];
  promptPack: PromptPackInfo | null;
  configSnapshot: Json | null;
  configSnapshotHash: string | null;
}

function resolvePromptType(
  typeRaw: unknown,
  bundleIdRaw: unknown,
  label: string,
): { promptType: PromptArmType; bundleId: string | null } {
  const t = String(typeRaw ?? "");
  if (t === "task_only" || t === "model_profile") return { promptType: "task_only", bundleId: null };
  if (t === "task_plus_bundle") {
    if (typeof bundleIdRaw !== "string" || !bundleIdRaw.trim()) throw new Error(`${label} 缺少 bundle_id`);
    return { promptType: "task_plus_bundle", bundleId: bundleIdRaw };
  }
  if (t === "task_plus_placebo") return { promptType: "task_plus_placebo", bundleId: null };
  throw new Error(`${label} 未知 arm/配置臂 type: ${t || "(空)"}`);
}

function readParamFlags(cfg: Json): Record<string, string> {
  const raw = cfg.opencode?.param_flags;
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("opencode.param_flags 必须为对象");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string" || !v.trim()) throw new Error(`opencode.param_flags.${k} 必须为非空字符串`);
    out[k] = v;
  }
  return out;
}

function resolveParams(
  rawParams: unknown,
  paramFlags: Record<string, string>,
  label: string,
): { params: Record<string, unknown>; paramRecords: ParamRecord[]; paramArgs: string[] } {
  const params: Record<string, unknown> = {};
  if (rawParams !== undefined && rawParams !== null) {
    if (typeof rawParams !== "object" || Array.isArray(rawParams)) {
      throw new Error(`${label} 的 params 必须为对象`);
    }
    for (const [k, v] of Object.entries(rawParams as Record<string, unknown>)) params[k] = v;
  }
  const paramRecords: ParamRecord[] = [];
  const paramArgs: string[] = [];
  for (const [name, value] of Object.entries(params)) {
    const flag = paramFlags[name];
    if (flag) {
      paramRecords.push({ name, value, supported: true, applied: true, status: "supported/applied", flag });
      if (value !== null && value !== undefined) paramArgs.push(flag, String(value));
    } else {
      paramRecords.push({ name, value, supported: false, applied: false, status: "unsupported/recorded" });
    }
  }
  return { params, paramRecords, paramArgs };
}

function resolveModelSpec(
  modelRaw: unknown,
  variantRaw: unknown,
  label: string,
): { model: string; variant: string | null; spec: string } {
  if (typeof modelRaw !== "string" || !modelRaw.trim()) throw new Error(`${label} 缺少 model`);
  let model = modelRaw;
  let variant: string | null;
  if (variantRaw === null || variantRaw === undefined || variantRaw === "") variant = null;
  else if (typeof variantRaw === "string") variant = variantRaw;
  else throw new Error(`${label} 的 variant 必须为字符串或 null`);
  const idx = model.indexOf("#");
  if (idx >= 0) {
    const embedded = model.slice(idx + 1);
    model = model.slice(0, idx);
    if (!model) throw new Error(`${label} 的 model 非法: ${modelRaw}`);
    if (variant !== null && variant !== embedded) {
      throw new Error(`${label} 的 model 已包含 #${embedded}，不能再指定 variant=${variant}`);
    }
    variant = embedded || null;
  }
  return { model, variant, spec: variant ? `${model}#${variant}` : model };
}

function resolvePromptPack(registry: Json, cfg: Json, configDir: string, packId: string): PromptPackInfo {
  const sources: Json[] = [];
  if (Array.isArray(registry?.prompt_packs)) sources.push(...registry.prompt_packs);
  if (Array.isArray(cfg?.prompt_packs)) sources.push(...cfg.prompt_packs);
  const pack = sources.find((p: Json) => p && p.id === packId);
  if (!pack) throw new Error(`找不到 prompt_pack: ${packId}`);
  let text: string;
  let source: string;
  if (typeof pack.text === "string") {
    text = pack.text;
    source = "inline";
  } else if (typeof pack.file === "string" && pack.file.trim().length > 0) {
    text = readFileSync(resolveFrom(configDir, pack.file), "utf8");
    source = pack.file;
  } else {
    throw new Error(`prompt_pack ${packId} 缺少 text 或 file`);
  }
  if (!text.length) throw new Error(`prompt_pack ${packId} 文本为空`);
  const version = typeof pack.version === "string" ? pack.version : null;
  const status = typeof pack.status === "string" ? pack.status : null;
  const hash = sha256(JSON.stringify({ id: pack.id as string, version, text }));
  return { id: pack.id as string, version, status, hash, text, source };
}

function resolveAllArms(cfg: Json, configDir: string): Record<string, ResolvedArm> {
  const arms =
    cfg.arms && typeof cfg.arms === "object" && !Array.isArray(cfg.arms)
      ? (cfg.arms as Record<string, Json>)
      : {};
  let configArms: Json[] = [];
  if (cfg.config_arms !== undefined && cfg.config_arms !== null) {
    if (!Array.isArray(cfg.config_arms)) throw new Error("config_arms 必须为数组");
    configArms = cfg.config_arms;
  }
  const paramFlags = readParamFlags(cfg);
  const thinkingSupport =
    typeof cfg.opencode?.thinking_support === "string" && cfg.opencode.thinking_support.trim().length > 0
      ? cfg.opencode.thinking_support.trim()
      : "unsupported/recorded";
  const thinkingNote =
    typeof cfg.opencode?.thinking_note === "string"
      ? cfg.opencode.thinking_note
      : "thinking 仅记录，不传给 opencode";
  const defaultAgent = String(cfg.opencode?.agent ?? "");
  const defaultModel = String(cfg.opencode?.model ?? "");
  const defaultVariantRaw = cfg.opencode?.variant ?? null;
  const out: Record<string, ResolvedArm> = {};

  const buildCommon = (
    name: string,
    source: ResolvedArm["source"],
    entry: Json,
    configArmId: string | null,
    baseArm: string | null,
    armType: string,
    promptType: PromptArmType,
    bundleId: string | null,
  ): ResolvedArm => {
    const label = configArmId ? `config_arm ${configArmId}` : `arm ${name}`;
    const agentRaw = entry.agent === undefined || entry.agent === null || entry.agent === "" ? defaultAgent : entry.agent;
    if (typeof agentRaw !== "string" || !agentRaw.trim()) throw new Error(`${label} 缺少 agent`);
    const modelRaw = entry.model === undefined || entry.model === null || entry.model === "" ? defaultModel : entry.model;
    const variantRaw =
      Object.prototype.hasOwnProperty.call(entry, "variant") && entry.variant !== undefined
        ? entry.variant
        : defaultVariantRaw;
    const mv = resolveModelSpec(modelRaw, variantRaw, label);
    const thinkingReqRaw = entry.thinking ?? null;
    if (thinkingReqRaw !== null && typeof thinkingReqRaw !== "string") {
      throw new Error(`${label} 的 thinking 必须为字符串或 null`);
    }
    const thinkingReq = thinkingReqRaw && thinkingReqRaw.length > 0 ? thinkingReqRaw : null;
    const { params, paramRecords, paramArgs } = resolveParams(entry.params, paramFlags, label);
    let promptPackId: string | null = null;
    if (entry.prompt_pack !== undefined && entry.prompt_pack !== null) {
      if (typeof entry.prompt_pack !== "string" || !entry.prompt_pack.trim()) {
        throw new Error(`${label} 的 prompt_pack 必须为非空字符串或 null`);
      }
      promptPackId = entry.prompt_pack;
    }
    const thinkingInfo = {
      requested: thinkingReq,
      applied: false,
      status: thinkingReq === null ? "not_set" : thinkingSupport,
      note: thinkingNote,
    };
    const baseProfile =
      typeof cfg.opencode?.model_profile === "string" && cfg.opencode.model_profile.trim().length > 0
        ? cfg.opencode.model_profile.trim()
        : null;
    const isConfigArm = source === "config_arms" && configArmId !== null;
    const modelProfile = isConfigArm ? `config_arm:${configArmId}` : baseProfile;
    const modelProfileSource = isConfigArm ? "config_arm" : baseProfile ? "opencode.model_profile" : "none";
    return {
      name,
      source,
      configArmId,
      rawEntry: entry,
      baseArm,
      armType,
      promptType,
      bundleId,
      promptPackId,
      effectiveAgent: agentRaw,
      effectiveModel: mv.model,
      effectiveVariant: mv.variant,
      effectiveModelSpec: mv.spec,
      modelProfile,
      modelProfileSource,
      modelProfileBase: baseProfile,
      thinkingInfo,
      paramsRequested: params,
      paramRecords,
      paramArgs,
      promptPack: null,
      configSnapshot: null,
      configSnapshotHash: null,
    };
  };

  for (const [name, entry] of Object.entries(arms)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`arm ${name} 必须为对象`);
    const armType = String(entry.type ?? "");
    const { promptType, bundleId } = resolvePromptType(armType, entry.bundle_id, `arm ${name}`);
    out[name] = buildCommon(name, "arms", entry, null, null, armType, promptType, bundleId);
  }

  const seen = new Set<string>();
  for (const ca of configArms) {
    if (!ca || typeof ca !== "object" || Array.isArray(ca)) throw new Error("config_arms 条目必须为对象");
    const id = ca.id;
    if (typeof id !== "string" || !id.trim()) throw new Error("config_arms 条目缺少 id");
    if (out[id]) throw new Error(`config_arms id 与已有 arm 冲突: ${id}`);
    if (seen.has(id)) throw new Error(`config_arms id 重复: ${id}`);
    seen.add(id);
    const baseArm = typeof ca.base_arm === "string" && ca.base_arm.trim() ? ca.base_arm : null;
    if (!baseArm && !ca.type) throw new Error(`config_arm ${id} 需要 base_arm 或 type`);
    let armType: string;
    let promptType: PromptArmType;
    let bundleId: string | null;
    if (baseArm) {
      const baseEntry = arms[baseArm];
      if (!baseEntry) throw new Error(`config_arm ${id} 的 base_arm 不存在: ${baseArm}`);
      const baseResolved = resolvePromptType(String(baseEntry.type ?? ""), baseEntry.bundle_id, `arm ${baseArm}`);
      promptType = baseResolved.promptType;
      bundleId = baseResolved.bundleId;
      armType = typeof ca.type === "string" && ca.type.trim() ? ca.type : String(baseEntry.type ?? "");
    } else {
      if (typeof ca.type !== "string" || !ca.type.trim()) throw new Error(`config_arm ${id} 缺少 type`);
      const r = resolvePromptType(ca.type, ca.bundle_id, `config_arm ${id}`);
      promptType = r.promptType;
      bundleId = r.bundleId;
      armType = ca.type;
    }
    out[id] = buildCommon(id, "config_arms", ca, id, baseArm, armType, promptType, bundleId);
  }
  return out;
}

function hydrateArm(arm: ResolvedArm, registry: Json, cfg: Json, configDir: string): ResolvedArm {
  if (arm.promptPack === null && arm.promptPackId) {
    arm.promptPack = resolvePromptPack(registry, cfg, configDir, arm.promptPackId);
  }
  if (arm.configArmId && arm.configSnapshot === null) {
    arm.configSnapshot = {
      config_arm_id: arm.configArmId,
      entry: arm.rawEntry,
      resolved: {
        base_arm: arm.baseArm,
        arm_type: arm.armType,
        prompt_type: arm.promptType,
        bundle_id: arm.bundleId,
        prompt_pack: arm.promptPack
          ? {
              id: arm.promptPack.id,
              version: arm.promptPack.version,
              status: arm.promptPack.status,
              hash: arm.promptPack.hash,
            }
          : null,
        effective_agent: arm.effectiveAgent,
        effective_model: arm.effectiveModel,
        effective_variant: arm.effectiveVariant,
        effective_model_spec: arm.effectiveModelSpec,
        model_profile: arm.modelProfile,
        model_profile_source: arm.modelProfileSource,
        model_profile_base: arm.modelProfileBase,
        thinking: arm.thinkingInfo,
        params_requested: arm.paramsRequested,
        param_records: arm.paramRecords,
        param_args: arm.paramArgs,
      },
    };
    arm.configSnapshotHash = sha256(JSON.stringify(arm.configSnapshot));
  }
  return arm;
}

function parseOrder(cfg: Json): OrderInfo {
  const o = cfg.order || {};
  const mode = String(o.mode ?? "sequential");
  if (mode === "sequential") return { mode: "sequential", seed: null };
  if (mode === "seeded_shuffle") {
    const seed = Number(o.seed);
    if (!Number.isInteger(seed)) throw new Error(`order.seed 必须为整数: ${JSON.stringify(o.seed)}`);
    return { mode: "seeded_shuffle", seed };
  }
  throw new Error(`未知 order.mode: ${mode}`);
}

function readCharsPerToken(cfg: Json): number {
  const cpt = Number(cfg.tokens_est?.chars_per_token);
  if (!Number.isFinite(cpt) || cpt <= 0) {
    throw new Error(`tokens_est.chars_per_token 必须为正数: ${JSON.stringify(cfg.tokens_est?.chars_per_token)}`);
  }
  return cpt;
}

function fitPlaceboText(raw: string, target: number): string {
  if (target < 0) throw new Error(`placebo 目标长度不能为负: ${target}`);
  if (target === 0) return "";
  if (!raw) throw new Error("placebo 基础文本为空，无法按目标长度重生成");
  return raw.repeat(Math.ceil(target / raw.length)).slice(0, target);
}

function placeboEvidence(p: PlaceboInfo): Json {
  return {
    source_file: p.sourceFile,
    target_arm: p.targetArm,
    target_bundle_id: p.targetBundleId,
    concise_chars: p.conciseChars,
    concise_tokens_est: p.conciseTokensEst,
    target_chars: p.targetChars,
    target_tokens_est: p.targetTokensEst,
    actual_chars: p.actualChars,
    actual_tokens_est: p.actualTokensEst,
    delta_chars: p.deltaChars,
    tolerance_chars: p.toleranceChars,
    within_tolerance: p.withinTolerance,
    sha256: p.sha256,
    regenerated: p.regenerated,
    policy: p.policy,
    chars_per_token: p.charsPerToken,
  };
}

function preflightManifest(
  cfg: Json,
  configSha: string,
  runsDir: string,
  dryRun: boolean,
  order: OrderInfo,
  placebo: PlaceboInfo,
  gateCheck: GateCheckInfo,
  error: string,
): string {
  const ts = new Date().toISOString();
  const slug = ts.replace(/[-:.]/g, "");
  const { dir: runDir, suffix } = uniqueDir(runsDir, `preflight-placebo-${slug}`);
  const runId = `preflight-placebo-${slug}-${suffix}`;
  const manifest = {
    schema_version: cfg.schema_version ?? null,
    run_id: runId,
    ts,
    status: "fail",
    dry_run: dryRun,
    arm: "placebo",
    arm_type: "task_plus_placebo",
    prompt_type: "task_plus_placebo",
    config_arm_id: null,
    config_snapshot: null,
    config_snapshot_hash: null,
    bundle_id: null,
    bundle_version: null,
    bundle_hash: null,
    prompt_pack_id: null,
    prompt_pack_version: null,
    prompt_pack_hash: null,
    prompt_pack_status: null,
    fixture: null,
    fixture_rep: null,
    snapshot_sha: null,
    model_profile: cfg.opencode?.model_profile ?? null,
    model_profile_source: cfg.opencode?.model_profile ? "opencode.model_profile" : "none",
    model_profile_base: cfg.opencode?.model_profile ?? null,
    model: cfg.opencode?.model ?? null,
    agent: cfg.opencode?.agent ?? null,
    effective_agent: cfg.opencode?.agent ?? null,
    effective_model: cfg.opencode?.model ?? null,
    effective_variant: cfg.opencode?.variant ?? null,
    effective_model_spec: cfg.opencode?.model ?? null,
    requested_params: {},
    param_records: [],
    thinking: {
      requested: null,
      applied: false,
      status: "not_set",
      note: typeof cfg.opencode?.thinking_note === "string" ? cfg.opencode.thinking_note : "thinking 仅记录，不传给 opencode",
    },
    prompt_sha: null,
    prompt_chars: 0,
    prompt_tokens_est: 0,
    session_id: null,
    tokens: null,
    elapsed_ms: 0,
    tool_calls: 0,
    exit_status: null,
    accept_rc: null,
    error,
    order_mode: order.mode,
    order_seed: order.seed,
    plan_index: null,
    plan_size: null,
    placebo: placeboEvidence(placebo),
    gate_check: gateCheck,
    isolation: null,
    artifacts: { manifest: "manifest.json" },
    config_sha: configSha,
  };
  writeFileSync(join(runDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return runDir;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const configPath = resolve(args.config);
  const configText = readFileSync(configPath, "utf8");
  const cfg: Json = JSON.parse(configText);
  const configDir = dirname(configPath);
  const configSha = sha256(configText);

  // 实验前置强制门禁：非 dry-run 必须通过 gate-check；dry-run 跳过并注明。
  const gateResult = evaluateGateCheck(args, cfg, configDir);
  if (!gateResult.ok) {
    console.error(gateResult.error);
    return 1;
  }
  const gateCheck = gateResult.info;
  console.log(
    gateCheck.status === "passed"
      ? `gate-check OK: decision=${gateCheck.decision_file} sha=${gateCheck.decision_sha}`
      : `gate-check: ${gateCheck.note}`,
  );

  const registryPath = resolveFrom(configDir, cfg.paths.registry);
  const fixturesDir = resolveFrom(configDir, cfg.paths.fixtures_dir);
  const runsDir = resolveFrom(configDir, cfg.paths.runs_dir);
  const registry: Json = JSON.parse(readFileSync(registryPath, "utf8"));
  const order = parseOrder(cfg);
  const charsPerToken = readCharsPerToken(cfg);

  const activeFixtures = (cfg.fixtures || []).filter((f: Json) => f.status === "active");
  if (!activeFixtures.length) throw new Error("配置中没有 status=active 的 fixture");

  let selectedArms: string[] = cfg.arm_order || Object.keys(cfg.arms || {});
  let repeats = Number(cfg.repeats);
  let fixtures: Json[] = activeFixtures;
  if (args.smoke) {
    const smoke = cfg.smoke || {};
    fixtures = activeFixtures.slice(0, Number(smoke.fixture_count));
    selectedArms = smoke.arms || selectedArms;
    repeats = Number(smoke.repeats);
    if (!fixtures.length) throw new Error("smoke 没有可用 fixture");
  }
  // CLI 覆盖（配置驱动的子集/重复选择；仍然不改变配置文件本身）
  if (args.fixtures) {
    const known = new Set(activeFixtures.map((f: Json) => String(f.id)));
    for (const id of args.fixtures) {
      if (!known.has(id)) throw new Error(`--fixtures 未匹配 status=active 的 fixture: ${id}`);
    }
    const wanted = new Set(args.fixtures);
    fixtures = activeFixtures.filter((f: Json) => wanted.has(String(f.id)));
    if (!fixtures.length) throw new Error("--fixtures 没有选中任何 fixture");
  }
  if (args.arms) selectedArms = args.arms;
  if (args.repeats !== null) repeats = args.repeats;

  // 配置臂选择：CLI --config-arms 优先于配置 config_arm_selection；显式选择时替换已选 arm 生成配置矩阵计划。
  const configArmSelectionSource = args.configArms ?? cfg.config_arm_selection;
  let configArmIds: string[] = [];
  if (configArmSelectionSource !== null && configArmSelectionSource !== undefined) {
    if (!Array.isArray(configArmSelectionSource)) throw new Error("config_arm_selection 必须为字符串数组");
    configArmIds = configArmSelectionSource.map((v: unknown) => String(v));
  }
  if (configArmIds.length) {
    const knownConfigArmIds = new Set(
      (Array.isArray(cfg.config_arms) ? cfg.config_arms : [])
        .map((ca: Json) => ca?.id)
        .filter((v: unknown) => typeof v === "string"),
    );
    for (const id of configArmIds) {
      if (!knownConfigArmIds.has(id)) {
        throw new Error(`--config-arms/config_arm_selection 未匹配 config_arms 中的 id: ${id}`);
      }
    }
    selectedArms = configArmIds;
  }

  if (!selectedArms.length) throw new Error("没有选中任何 arm");
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error(`repeats 必须为正整数: ${repeats}`);

  const resolvedArms = resolveAllArms(cfg, configDir);
  const armConfigs: Record<string, ResolvedArm> = {};
  for (const armName of selectedArms) {
    const resolved = resolvedArms[armName];
    if (!resolved) throw new Error(`配置中不存在 arm: ${armName}`);
    armConfigs[armName] = hydrateArm(resolved, registry, cfg, configDir);
  }

  // 解析所有 bundle 臂（placebo 目标长度依赖配置指定的 target_arm，通常是 concise）
  const bundlesByArm: Record<string, BundleInfo> = {};
  const bundleTextByArm: Record<string, string> = {};
  for (const [armName, resolved] of Object.entries(resolvedArms)) {
    if (resolved.promptType !== "task_plus_bundle") continue;
    if (!resolved.bundleId) throw new Error(`arm ${armName} 缺少 bundle_id`);
    const bundle = resolveBundle(registry, resolved.bundleId);
    bundlesByArm[armName] = bundle;
    bundleTextByArm[armName] = formatBundleEntries(bundle, cfg);
  }

  const needPlacebo = selectedArms.some((a) => armConfigs[a].promptType === "task_plus_placebo");
  let placebo: PlaceboInfo | null = null;
  if (needPlacebo) {
    const pcfg = cfg.placebo || {};
    const targetArm = String(pcfg.target_arm ?? Object.keys(bundleTextByArm)[0] ?? "");
    const targetBundle = bundlesByArm[targetArm];
    const conciseAddedForTarget = bundleTextByArm[targetArm];
    if (!targetArm || !targetBundle || conciseAddedForTarget === undefined) {
      throw new Error(`placebo.target_arm 必须指向一个 task_plus_bundle arm: ${targetArm || "(未配置)"}`);
    }
    if ((pcfg.match ?? "concise_added_chars") !== "concise_added_chars") {
      throw new Error(`不支持的 placebo.match: ${pcfg.match}`);
    }
    const sourceFile = resolveFrom(configDir, pcfg.text_file);
    const raw = readFileSync(sourceFile, "utf8");
    const tolerance = Number(pcfg.tolerance_chars);
    if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error(`placebo.tolerance_chars 非法: ${pcfg.tolerance_chars}`);
    const offset = Number(pcfg.offset_chars ?? 0);
    const target = conciseAddedForTarget.length + offset;
    const policy = String(pcfg.on_length_mismatch ?? "fail");
    let text = raw;
    let regenerated = false;
    if (Math.abs(text.length - target) > tolerance) {
      if (policy === "regenerate") {
        text = fitPlaceboText(raw, target);
        regenerated = true;
      } else if (policy !== "fail") {
        throw new Error(`未知 placebo.on_length_mismatch: ${policy}`);
      }
    }
    const actual = text.length;
    const within = Math.abs(actual - target) <= tolerance;
    placebo = {
      text,
      targetArm,
      targetBundleId: targetBundle.id,
      conciseChars: conciseAddedForTarget.length,
      conciseTokensEst: estimateTokens(conciseAddedForTarget, charsPerToken),
      targetChars: target,
      targetTokensEst: Math.ceil(target / charsPerToken),
      actualChars: actual,
      actualTokensEst: estimateTokens(text, charsPerToken),
      deltaChars: actual - target,
      toleranceChars: tolerance,
      withinTolerance: within,
      sha256: sha256(text),
      sourceFile: pcfg.text_file,
      regenerated,
      policy,
      charsPerToken,
    };
    if (!within) {
      const err = `E_PLACEBO_LENGTH: actual=${actual} target=${target} tolerance=${tolerance} policy=${policy}`;
      if (policy === "fail") {
        const dir = preflightManifest(cfg, configSha, runsDir, args.dryRun, order, placebo, gateCheck, err);
        console.error(`${err}（已写失败 manifest: ${dir}/manifest.json）`);
        return 1;
      }
      // regenerate 理论上必落在容差内；防御性检查
      throw new Error(err);
    }
  }

  const taskSep = cfg.prompt_assembly?.task_body_separator ?? "\n\n";

  const basePlan: Array<{ fixture: Json; arm: string; rep: number }> = [];
  for (let rep = 1; rep <= repeats; rep++) {
    for (const arm of selectedArms) {
      for (const fixture of fixtures) basePlan.push({ fixture, arm, rep });
    }
  }
  const orderedPlan =
    order.mode === "seeded_shuffle" && order.seed !== null
      ? seededShuffle(basePlan, order.seed)
      : basePlan;
  const plan = orderedPlan.map((item, planIndex) => ({ ...item, planIndex }));

  const results: Json[] = [];

  for (const item of plan) {
    const resolvedArm = armConfigs[item.arm];
    const fixture = item.fixture;
    const fixtureDir = resolveFrom(fixturesDir, fixture.dir);
    const taskPath = join(fixtureDir, fixture.task);
    const initialDir = join(fixtureDir, fixture.initial);
    const acceptPath = join(fixtureDir, fixture.accept);
    const hiddenPath = join(fixtureDir, fixture.hidden);
    if (!existsSync(taskPath)) throw new Error(`fixture task 不存在: ${taskPath}`);
    if (!existsSync(initialDir)) throw new Error(`fixture initial 不存在: ${initialDir}`);
    if (!existsSync(acceptPath)) throw new Error(`fixture accept 不存在: ${acceptPath}`);
    if (!existsSync(hiddenPath)) throw new Error(`fixture hidden 不存在: ${hiddenPath}`);

    const taskText = readFileSync(taskPath, "utf8");
    let bundle: BundleInfo | null = null;
    let addedText = "";
    let armPlacebo: Json = null;
    if (resolvedArm.promptType === "task_only") {
      addedText = "";
    } else if (resolvedArm.promptType === "task_plus_bundle") {
      bundle = bundlesByArm[item.arm];
      if (!bundle) throw new Error(`arm ${item.arm} 未解析到 bundle`);
      addedText = formatBundleEntries(bundle, cfg);
    } else if (resolvedArm.promptType === "task_plus_placebo") {
      if (!placebo) throw new Error("placebo arm 缺少 placebo 文本");
      addedText = placebo.text;
      armPlacebo = placeboEvidence(placebo);
    } else {
      throw new Error(`未知 arm prompt_type: ${resolvedArm.promptType}`);
    }
    if (resolvedArm.promptPack) {
      const entrySep = cfg.prompt_assembly?.entry_separator ?? "\n";
      addedText = addedText ? `${addedText}${entrySep}${resolvedArm.promptPack.text}` : resolvedArm.promptPack.text;
    }
    const prompt = addedText ? `${taskText}${taskSep}${addedText}` : taskText;
    const promptSha = sha256(prompt);

    const ts = new Date().toISOString();
    const slug = ts.replace(/[-:.]/g, "");
    const baseRunId = `${slug}-${fixture.id}-${item.arm}-r${item.rep}${order.mode === "seeded_shuffle" ? `-plan${item.planIndex}` : ""}`;
    const { dir: runDir, suffix } = uniqueDir(runsDir, baseRunId);
    const runId = `${baseRunId}-${suffix}`;

    writeFileSync(join(runDir, "prompt.txt"), prompt);
    writeFileSync(join(runDir, "output.jsonl"), "");
    writeFileSync(join(runDir, "stderr.log"), "");
    writeFileSync(join(runDir, "accept.log"), args.dryRun ? "dry-run: model and acceptance skipped\n" : "");

    const baseManifest: Json = {
      schema_version: cfg.schema_version ?? null,
      run_id: runId,
      ts,
      status: "error",
      dry_run: args.dryRun,
      arm: item.arm,
      arm_type: resolvedArm.armType,
      prompt_type: resolvedArm.promptType,
      config_arm_id: resolvedArm.configArmId,
      config_snapshot: resolvedArm.configSnapshot,
      config_snapshot_hash: resolvedArm.configSnapshotHash,
      bundle_id: bundle?.id ?? null,
      bundle_version: bundle?.version ?? null,
      bundle_hash: bundle?.hash ?? null,
      prompt_pack_id: resolvedArm.promptPack?.id ?? resolvedArm.promptPackId,
      prompt_pack_version: resolvedArm.promptPack?.version ?? null,
      prompt_pack_hash: resolvedArm.promptPack?.hash ?? null,
      prompt_pack_status: resolvedArm.promptPack?.status ?? null,
      fixture: fixture.id,
      fixture_rep: item.rep,
      snapshot_sha: null,
      model_profile: resolvedArm.modelProfile,
      model_profile_source: resolvedArm.modelProfileSource,
      model_profile_base: resolvedArm.modelProfileBase,
      model: resolvedArm.effectiveModel,
      agent: resolvedArm.effectiveAgent,
      effective_agent: resolvedArm.effectiveAgent,
      effective_model: resolvedArm.effectiveModel,
      effective_variant: resolvedArm.effectiveVariant,
      effective_model_spec: resolvedArm.effectiveModelSpec,
      requested_params: resolvedArm.paramsRequested,
      param_records: resolvedArm.paramRecords,
      thinking: resolvedArm.thinkingInfo,
      prompt_sha: promptSha,
      prompt_chars: prompt.length,
      prompt_tokens_est: estimateTokens(prompt, charsPerToken),
      session_id: null,
      tokens: null,
      elapsed_ms: 0,
      tool_calls: 0,
      exit_status: null,
      accept_rc: null,
      error: null,
      output_parse_errors: 0,
      order_mode: order.mode,
      order_seed: order.seed,
      plan_index: item.planIndex,
      plan_size: plan.length,
      placebo: armPlacebo,
      gate_check: gateCheck,
      isolation: null,
      artifacts: {
        manifest: "manifest.json",
        prompt: "prompt.txt",
        output: "output.jsonl",
        stderr: "stderr.log",
        accept_log: "accept.log",
      },
      config_sha: configSha,
    };

    const iso = cfg.isolation || {};
    const gitCfg = cfg.git || {};
    let runTmp: string | null = null;
    try {
      runTmp = mkdtempSync(join(tmpdir(), iso.tmp_prefix ?? "pe-"));
      const workDir = join(runTmp, iso.work_subdir ?? "work");
      const dataDir = join(runTmp, iso.data_subdir ?? "xdg-data");
      const stateDir = join(runTmp, iso.state_subdir ?? "xdg-state");
      const cacheDir = join(runTmp, iso.cache_subdir ?? "xdg-cache");
      const configIsoDir = join(runTmp, iso.config_subdir ?? "xdg-config");
      const dbPath = join(runTmp, iso.db_file ?? "opencode.db");
      for (const d of [workDir, dataDir, stateDir, cacheDir, configIsoDir]) mkdirSync(d, { recursive: true });

      copyDirContents(initialDir, workDir);
      runGit(gitCfg.bin ?? "git", ["init", "-q"], workDir);
      runGit(gitCfg.bin ?? "git", ["add", "-A"], workDir);
      runGit(
        gitCfg.bin ?? "git",
        [
          "-c",
          `user.name=${gitCfg.user_name ?? "prompt-eval"}`,
          "-c",
          `user.email=${gitCfg.user_email ?? "prompt-eval@local"}`,
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          gitCfg.commit_message ?? "fixture initial snapshot",
        ],
        workDir,
      );
      const snapshotSha = runGit(gitCfg.bin ?? "git", ["rev-parse", "HEAD"], workDir).trim();
      baseManifest.snapshot_sha = snapshotSha;
      baseManifest.isolation = {
        tmp_dir: runTmp,
        work_dir: workDir,
        db_path: iso.set_opencode_db === false ? null : dbPath,
        xdg_data_home: iso.set_xdg_data_home === false ? null : dataDir,
        xdg_state_home: iso.set_xdg_state_home === false ? null : stateDir,
        xdg_cache_home: iso.set_xdg_cache_home === false ? null : cacheDir,
        xdg_config_home: iso.set_xdg_config_home === true ? configIsoDir : null,
      };

      const cleanupTmp = () => {
        if (iso.keep_work_dir === false && runTmp) rmSync(runTmp, { recursive: true, force: true });
      };

      if (args.dryRun) {
        baseManifest.status = "dry_run";
        writeFileSync(join(runDir, "manifest.json"), JSON.stringify(baseManifest, null, 2) + "\n");
        cleanupTmp();
        results.push(baseManifest);
        const cfgSuffix = resolvedArm.configArmId ? ` config_arm=${resolvedArm.configArmId}` : "";
        console.log(
          `run=${runId} arm=${item.arm}${cfgSuffix} fixture=${fixture.id} status=dry_run model_spec=${resolvedArm.effectiveModelSpec} dir=${runDir}`,
        );
        continue;
      }

      const childEnv: Record<string, string | undefined> = { ...process.env };
      for (const k of iso.unset_env || []) delete childEnv[k];
      if (cfg.opencode?.env && typeof cfg.opencode.env === "object") {
        for (const [k, v] of Object.entries(cfg.opencode.env)) childEnv[k] = String(v);
      }
      if (iso.set_xdg_data_home !== false) childEnv.XDG_DATA_HOME = dataDir;
      if (iso.set_xdg_state_home !== false) childEnv.XDG_STATE_HOME = stateDir;
      if (iso.set_xdg_cache_home !== false) childEnv.XDG_CACHE_HOME = cacheDir;
      if (iso.set_xdg_config_home === true) childEnv.XDG_CONFIG_HOME = configIsoDir;
      if (iso.set_opencode_db !== false) childEnv.OPENCODE_DB = dbPath;

      const opencodeBin = cfg.opencode?.bin ?? "opencode";
      const opencodeArgs = [
        "run",
        ...(cfg.opencode?.run_flags || []),
        ...resolvedArm.paramArgs,
        "--agent",
        resolvedArm.effectiveAgent,
        "--model",
        resolvedArm.effectiveModelSpec,
        prompt,
      ];
      const started = Date.now();
      const res = spawnSync(opencodeBin, opencodeArgs, {
        cwd: workDir,
        env: childEnv as NodeJS.ProcessEnv,
        encoding: "utf8",
        timeout: Number(cfg.timeout_ms),
        killSignal: "SIGKILL",
        maxBuffer: Number(cfg.opencode?.max_buffer_bytes ?? 64 * 1024 * 1024),
      });
      baseManifest.elapsed_ms = Date.now() - started;
      const stdout = String(res.stdout ?? "");
      const stderr = String(res.stderr ?? "");
      const redactOn = cfg.evidence?.redact !== false;
      writeFileSync(join(runDir, "output.jsonl"), redactOn ? redact(stdout) : stdout);
      writeFileSync(join(runDir, "stderr.log"), redactOn ? redact(stderr) : stderr);

      const meta = parseOutputMeta(stdout);
      baseManifest.session_id = meta.sessionId;
      baseManifest.tokens = meta.tokens;
      baseManifest.tool_calls = meta.toolCalls;
      baseManifest.output_parse_errors = meta.parseErrors;
      baseManifest.exit_status = typeof res.status === "number" ? res.status : null;

      const timedOut = (res.error as any)?.code === "ETIMEDOUT";
      if (timedOut) {
        baseManifest.status = "timeout";
        baseManifest.error = `opencode timeout after ${cfg.timeout_ms}ms`;
      } else if (res.error && typeof res.status !== "number") {
        baseManifest.status = "error";
        baseManifest.error = `opencode spawn error: ${res.error.message}`;
      } else if (res.status !== 0) {
        baseManifest.status = "error";
        baseManifest.error = `opencode exit ${res.status}`;
      } else {
        const acc = spawnSync(acceptPath, [workDir], {
          cwd: fixtureDir,
          env: childEnv as NodeJS.ProcessEnv,
          encoding: "utf8",
          timeout: Number(cfg.accept_timeout_ms),
          killSignal: "SIGKILL",
          maxBuffer: Number(cfg.opencode?.max_buffer_bytes ?? 64 * 1024 * 1024),
        });
        const accOut = String(acc.stdout ?? "");
        const accErr = String(acc.stderr ?? "");
        const accLog = accOut + (accErr ? `${accOut && !accOut.endsWith("\n") ? "\n" : ""}${accErr}` : "");
        writeFileSync(join(runDir, "accept.log"), redactOn ? redact(accLog) : accLog);
        const accTimedOut = (acc.error as any)?.code === "ETIMEDOUT";
        if (accTimedOut) {
          baseManifest.status = "timeout";
          baseManifest.error = `accept timeout after ${cfg.accept_timeout_ms}ms`;
        } else if (acc.error && typeof acc.status !== "number") {
          baseManifest.status = "error";
          baseManifest.error = `accept spawn error: ${acc.error.message}`;
        } else {
          baseManifest.accept_rc = acc.status;
          if (acc.status === 0) baseManifest.status = "pass";
          else baseManifest.status = "fail";
        }
      }

      writeFileSync(join(runDir, "manifest.json"), JSON.stringify(baseManifest, null, 2) + "\n");
      cleanupTmp();
      results.push(baseManifest);
      console.log(
        `run=${runId} arm=${item.arm} fixture=${fixture.id} status=${baseManifest.status} accept_rc=${baseManifest.accept_rc} dir=${runDir}`,
      );
    } catch (e: any) {
      baseManifest.status = "error";
      baseManifest.error = `runner error: ${e?.message ?? String(e)}`;
      writeFileSync(join(runDir, "manifest.json"), JSON.stringify(baseManifest, null, 2) + "\n");
      results.push(baseManifest);
      console.error(`run=${runId} arm=${item.arm} fixture=${fixture.id} status=error dir=${runDir}`);
      if (iso.keep_work_dir === false && runTmp) rmSync(runTmp, { recursive: true, force: true });
    }
  }

  const counts: Record<string, number> = {};
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;
  console.log(`summary runs=${results.length} ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  if (args.dryRun) return results.every((r) => r.status === "dry_run") ? 0 : 1;
  return results.every((r) => r.status === "pass") ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((e: any) => {
    console.error(redact(String(e?.stack ?? e)));
    process.exit(1);
  });
