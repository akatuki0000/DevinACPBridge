// Adapted from paseo-plugin-devin v0.2.2 (MIT, Copyright (c) 2026 edynasty); see plugin/THIRD_PARTY_NOTICES.md. Changes are marked "DAB:".
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ProviderMetric } from "@getpaseo/plugin/server/provider";
import {
  extractEffortSuffix,
  parseFusionNativeModelId,
  stripSpeedSuffix,
  type DevinCliModelsOutput,
} from "./devin-models.ts";

export interface ModelTokenPricing {
  readonly inputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly isFree: boolean;
}

export interface ModelPricingIndex {
  readonly byUid: ReadonlyMap<string, ModelTokenPricing>;
  readonly byRootSpeed: ReadonlyMap<string, ModelTokenPricing>;
  readonly labelByUid: ReadonlyMap<string, string>;
  readonly labelByRoot: ReadonlyMap<string, string>;
}

export interface TokenUsageCounts {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
}

export interface ModelCostBreakdown extends TokenUsageCounts {
  readonly modelKey: string;
  readonly label: string;
  readonly messageCount: number;
  readonly costUsd: number;
  readonly isFree: boolean;
  readonly priced: boolean;
}

export interface SessionCostSnapshot extends TokenUsageCounts {
  readonly totalCostUsd: number;
  readonly messageCount: number;
  readonly allFree: boolean;
  readonly hasKnownPricing: boolean;
  readonly byModel: readonly ModelCostBreakdown[];
}

export interface DevinMessageUsageRow {
  readonly id: string;
  readonly modelUid: string;
  readonly inputTokens: number;
  readonly cacheCreationTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
}

/** DAB: Devin keeps its sessions under %APPDATA% on Windows, and Devin Next uses its own folder. The one that knows the session is used. */
export function devinSessionsDbPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [env.APPDATA, env.XDG_DATA_HOME, join(homedir(), ".local", "share")].filter((x): x is string => !!x);
  return roots.flatMap((root) => ["cli-next", "cli"].map((cli) => join(root, "devin", cli, "sessions.db")));
}

export function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 1_000_000) / 1_000_000;
}

function toNonNegativeNumber(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function normalizeModelRoot(modelUid: string): { root: string; speed: "standard" | "fast" | "ultrafast" } {
  const { base: withoutSpeed, speed } = stripSpeedSuffix(modelUid);
  let cursor = withoutSpeed;
  if (cursor.endsWith("-1m")) cursor = cursor.slice(0, -"-1m".length);
  if (cursor.endsWith("-thinking")) cursor = cursor.slice(0, -"-thinking".length);
  const { root } = extractEffortSuffix(cursor);
  return { root, speed };
}

function humanizeModelRoot(root: string): string {
  return root
    .split("-")
    .filter(Boolean)
    .map((part) => {
      if (part === "gpt") return "GPT";
      if (part === "swe") return "SWE";
      if (part === "glm") return "GLM";
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ")
    .replace(/\b(GPT|SWE|GLM) (\d+) (\d+)\b/g, "$1-$2.$3")
    .replace(/\b(Claude [A-Za-z]+) (\d+) (\d+)\b/g, "$1 $2.$3");
}

function parseRateSegment(segment: string): ModelTokenPricing | null {
  const trimmed = segment.trim();
  if (!trimmed) return null;
  if (/^free$/i.test(trimmed)) {
    return {
      inputUsdPerMillion: 0,
      cachedInputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      isFree: true,
    };
  }

  let inputUsdPerMillion: number | undefined;
  let cachedInputUsdPerMillion: number | undefined;
  let outputUsdPerMillion: number | undefined;

  for (const part of trimmed.split("·")) {
    const item = part.trim();
    const match = /^\$([\d.]+)\s*\/\s*1M\s+(.+)$/i.exec(item);
    if (!match) continue;
    const rate = Number(match[1]);
    if (!Number.isFinite(rate) || rate < 0) continue;
    const label = match[2].trim().toLowerCase();
    if (label.includes("cached")) {
      cachedInputUsdPerMillion = rate;
    } else if (label.includes("output")) {
      outputUsdPerMillion = rate;
    } else if (label.includes("input")) {
      inputUsdPerMillion = rate;
    }
  }

  if (
    inputUsdPerMillion === undefined &&
    cachedInputUsdPerMillion === undefined &&
    outputUsdPerMillion === undefined
  ) {
    return null;
  }

  const input = inputUsdPerMillion ?? 0;
  const cached = cachedInputUsdPerMillion ?? input;
  const output = outputUsdPerMillion ?? 0;
  return {
    inputUsdPerMillion: input,
    cachedInputUsdPerMillion: cached,
    outputUsdPerMillion: output,
    isFree: input === 0 && cached === 0 && output === 0,
  };
}

/**
 * Extracts primary (non-Sidekick) USD/1M pricing from a Devin CLI variant's `cost_summary` / `cost_tier`.
 */
export function parsePrimaryPricingFromSummary(
  costSummary?: string,
  costTier?: string,
): ModelTokenPricing | null {
  if (costSummary) {
    const sidekickColon = /·\s*Sidekick:\s*/i.exec(costSummary);
    const primarySegment = sidekickColon
      ? costSummary.slice(0, sidekickColon.index)
      : costSummary
          .split("·")
          .filter((part) => !/\bsidekick\b/i.test(part))
          .join(" · ");
    const parsed = parseRateSegment(primarySegment);
    if (parsed) return parsed;
  }
  if (costTier?.trim().toLowerCase() === "free") {
    return {
      inputUsdPerMillion: 0,
      cachedInputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      isFree: true,
    };
  }
  return null;
}

export function buildPricingIndex(cliModels: DevinCliModelsOutput | null): ModelPricingIndex {
  const byUid = new Map<string, ModelTokenPricing>();
  const byRootSpeed = new Map<string, ModelTokenPricing>();
  const labelByUid = new Map<string, string>();
  const labelByRoot = new Map<string, string>();

  if (!cliModels) {
    return { byUid, byRootSpeed, labelByUid, labelByRoot };
  }

  for (const family of cliModels.families) {
    const isFusionFamily = family.family_uid === "fusion";
    if (!isFusionFamily) {
      const normalizedFamilyUid = family.family_uid.toLowerCase().replace(/\./g, "-");
      labelByRoot.set(normalizedFamilyUid, family.family_label);
    }

    for (const variant of family.variants) {
      if (!isFusionFamily) {
        labelByUid.set(variant.model_uid, family.family_label);
      }
      const pricing = parsePrimaryPricingFromSummary(variant.cost_summary, variant.cost_tier);
      if (pricing) {
        byUid.set(variant.model_uid, pricing);
      }

      if (!isFusionFamily) {
        const { root, speed } = normalizeModelRoot(variant.model_uid);
        if (!labelByRoot.has(root)) {
          labelByRoot.set(root, family.family_label);
        }
        if (pricing) {
          const key = `${root}|${speed}`;
          if (!byRootSpeed.has(key)) {
            byRootSpeed.set(key, pricing);
          }
        }
      }
    }
  }

  return { byUid, byRootSpeed, labelByUid, labelByRoot };
}

export function resolveModelPricing(
  index: ModelPricingIndex,
  modelUid: string,
  preferredSpeed?: string,
): ModelTokenPricing | null {
  const uid = modelUid.trim();
  if (!uid || uid.toLowerCase() === "compactor") return null;

  const normalizedSpeed =
    preferredSpeed === "fast" || preferredSpeed === "ultrafast" ? preferredSpeed : "standard";

  if (uid.startsWith("fusion-")) {
    const exact = index.byUid.get(uid);
    if (exact && normalizedSpeed === "standard") return exact;
    const parsed = parseFusionNativeModelId(uid);
    if (parsed) {
      const leadPriced =
        index.byRootSpeed.get(`${parsed.leadId}|${normalizedSpeed}`) ??
        index.byRootSpeed.get(`${parsed.leadId}|standard`);
      if (leadPriced) return leadPriced;
    }
    return exact ?? null;
  }

  const { root, speed: uidSpeed } = normalizeModelRoot(uid);
  if (uidSpeed === "standard" && normalizedSpeed !== "standard") {
    const speedMatch = index.byRootSpeed.get(`${root}|${normalizedSpeed}`);
    if (speedMatch) return speedMatch;
  }

  const exact = index.byUid.get(uid);
  if (exact) return exact;

  return (
    index.byRootSpeed.get(`${root}|${uidSpeed}`) ??
    index.byRootSpeed.get(`${root}|standard`) ??
    null
  );
}

export function resolveModelDisplayGroup(
  index: ModelPricingIndex,
  modelUid: string,
): { key: string; label: string } {
  const uid = modelUid.trim();
  if (!uid) return { key: "unknown", label: "Unknown" };
  if (uid.toLowerCase() === "compactor") {
    return { key: "compactor", label: "Compactor" };
  }
  if (uid.startsWith("fusion-")) {
    const parsed = parseFusionNativeModelId(uid);
    if (parsed) {
      const leadLabel = index.labelByRoot.get(parsed.leadId) ?? humanizeModelRoot(parsed.leadId);
      return { key: parsed.leadId, label: leadLabel };
    }
  }
  const { root } = normalizeModelRoot(uid);
  const label = index.labelByUid.get(uid) ?? index.labelByRoot.get(root) ?? humanizeModelRoot(root);
  return { key: root, label };
}

export function computeTokensCostUsd(
  tokens: TokenUsageCounts,
  pricing: ModelTokenPricing,
): number {
  if (pricing.isFree) return 0;
  const usd =
    (tokens.inputTokens * pricing.inputUsdPerMillion +
      tokens.cachedInputTokens * pricing.cachedInputUsdPerMillion +
      tokens.outputTokens * pricing.outputUsdPerMillion) /
    1_000_000;
  return roundUsd(usd);
}

/** DAB: Devin's own housekeeping (summaries). It has no list price, and is left out of the cost. */
const isInternalModel = (uid: string) => /^(compactor|summarizer)$/i.test(uid.trim());

/**
 * DAB: which model to price a message as. `selected` is what Devin recorded for the session ("swe-2-1-medium-lightning", "adaptive", "fusion-…");
 * a message may only name the model behind it, without the speed or Adaptive that decides the price.
 */
export function pricedAs(generated: string, selected: string): string {
  if (!generated) return selected;
  if (!selected || isInternalModel(generated)) return generated;
  if (selected === "adaptive") return selected;
  const gen = normalizeModelRoot(generated);
  if (gen.speed !== "standard") return generated;
  if (selected.startsWith("fusion-")) {
    return /-fast(-|$)/.test(selected) && parseFusionNativeModelId(selected)?.leadId === gen.root ? `${generated}-fast` : generated;
  }
  const sel = normalizeModelRoot(selected);
  return sel.root === gen.root && sel.speed !== "standard" ? selected : generated;
}

export function aggregateSessionCostFromMessages(
  rows: readonly DevinMessageUsageRow[],
  pricingIndex: ModelPricingIndex,
): SessionCostSnapshot {
  let totalCostUsd = 0;
  let totalInput = 0;
  let totalCached = 0;
  let totalOutput = 0;
  let totalMessages = 0;
  let hasKnownPricing = false;
  let unpriced = false;
  let allPricedAreFree = true;

  const groups = new Map<
    string,
    {
      label: string;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
      messageCount: number;
      costUsd: number;
      isFree: boolean;
      priced: boolean;
    }
  >();

  for (const row of rows) {
    const inputTokens = toNonNegativeNumber(row.inputTokens) + toNonNegativeNumber(row.cacheCreationTokens);
    const cachedInputTokens = toNonNegativeNumber(row.cacheReadTokens);
    const outputTokens = toNonNegativeNumber(row.outputTokens);
    if (inputTokens === 0 && cachedInputTokens === 0 && outputTokens === 0) continue;

    const pricing = resolveModelPricing(pricingIndex, row.modelUid);
    const rowCost = pricing
      ? computeTokensCostUsd({ inputTokens, cachedInputTokens, outputTokens }, pricing)
      : 0;

    if (pricing) {
      hasKnownPricing = true;
      if (!pricing.isFree) allPricedAreFree = false;
    } else if (!isInternalModel(row.modelUid)) unpriced = true;

    totalCostUsd += rowCost;
    totalInput += inputTokens;
    totalCached += cachedInputTokens;
    totalOutput += outputTokens;
    totalMessages += 1;

    const groupInfo = resolveModelDisplayGroup(pricingIndex, row.modelUid);
    let bucket = groups.get(groupInfo.key);
    if (!bucket) {
      bucket = {
        label: groupInfo.label,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        messageCount: 0,
        costUsd: 0,
        isFree: pricing?.isFree ?? false,
        priced: pricing !== null,
      };
      groups.set(groupInfo.key, bucket);
    }
    bucket.inputTokens += inputTokens;
    bucket.cachedInputTokens += cachedInputTokens;
    bucket.outputTokens += outputTokens;
    bucket.messageCount += 1;
    bucket.costUsd = roundUsd(bucket.costUsd + rowCost);
    if (!pricing) { bucket.priced = false; bucket.isFree = false; }
    else if (!pricing.isFree) bucket.isFree = false;
  }

  const byModel: ModelCostBreakdown[] = [...groups.entries()]
    .map(([modelKey, item]) => ({
      modelKey,
      ...item,
    }))
    .sort((a, b) => {
      if (b.costUsd !== a.costUsd) return b.costUsd - a.costUsd;
      const bTokens = b.inputTokens + b.cachedInputTokens + b.outputTokens;
      const aTokens = a.inputTokens + a.cachedInputTokens + a.outputTokens;
      return bTokens - aTokens;
    });

  return {
    totalCostUsd: roundUsd(totalCostUsd),
    inputTokens: totalInput,
    cachedInputTokens: totalCached,
    outputTokens: totalOutput,
    messageCount: totalMessages,
    allFree: hasKnownPricing && !unpriced && allPricedAreFree && roundUsd(totalCostUsd) === 0,
    hasKnownPricing: hasKnownPricing && !unpriced,   // DAB: a total that leaves out a model of unknown price is not shown
    byModel,
  };
}

export function diffSessionCostSnapshots(
  before: SessionCostSnapshot | null,
  after: SessionCostSnapshot | null,
): SessionCostSnapshot | null {
  if (!after) return null;
  if (!before) return after;

  const inputTokens = Math.max(0, after.inputTokens - before.inputTokens);
  const cachedInputTokens = Math.max(0, after.cachedInputTokens - before.cachedInputTokens);
  const outputTokens = Math.max(0, after.outputTokens - before.outputTokens);
  const messageCount = Math.max(0, after.messageCount - before.messageCount);
  const totalCostUsd = roundUsd(Math.max(0, after.totalCostUsd - before.totalCostUsd));

  if (
    inputTokens === 0 &&
    cachedInputTokens === 0 &&
    outputTokens === 0 &&
    totalCostUsd === 0
  ) {
    return null;
  }

  const beforeByKey = new Map(before.byModel.map((item) => [item.modelKey, item]));
  const byModel: ModelCostBreakdown[] = [];
  for (const item of after.byModel) {
    const prev = beforeByKey.get(item.modelKey);
    const dIn = Math.max(0, item.inputTokens - (prev?.inputTokens ?? 0));
    const dCached = Math.max(0, item.cachedInputTokens - (prev?.cachedInputTokens ?? 0));
    const dOut = Math.max(0, item.outputTokens - (prev?.outputTokens ?? 0));
    const dCount = Math.max(0, item.messageCount - (prev?.messageCount ?? 0));
    const dCost = roundUsd(Math.max(0, item.costUsd - (prev?.costUsd ?? 0)));
    if (dIn === 0 && dCached === 0 && dOut === 0 && dCost === 0) continue;
    byModel.push({
      modelKey: item.modelKey,
      label: item.label,
      inputTokens: dIn,
      cachedInputTokens: dCached,
      outputTokens: dOut,
      messageCount: dCount,
      costUsd: dCost,
      isFree: item.isFree && dCost === 0,
      priced: item.priced,
    });
  }

  const billable = byModel.filter((item) => !isInternalModel(item.modelKey));
  const hasKnownPricing = billable.length > 0 ? billable.every((item) => item.priced) : after.hasKnownPricing;
  const allFree =
    hasKnownPricing &&
    totalCostUsd === 0 &&
    (billable.length > 0 ? billable.every((item) => item.isFree) : after.allFree);

  return {
    totalCostUsd,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    messageCount,
    allFree,
    hasKnownPricing,
    byModel,
  };
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.0001) return "<$0.0001";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3).replace(/0$/, "")}`;
  return `$${amount.toFixed(2)}`;
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m >= 100 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}K`;
  }
  return `${Math.round(tokens)}`;
}

export function formatTokenSummary(tokens: TokenUsageCounts): string {
  const parts: string[] = [];
  if (tokens.inputTokens > 0) parts.push(`${formatCompactTokens(tokens.inputTokens)} in`);
  if (tokens.cachedInputTokens > 0) {
    parts.push(`${formatCompactTokens(tokens.cachedInputTokens)} cached`);
  }
  if (tokens.outputTokens > 0) parts.push(`${formatCompactTokens(tokens.outputTokens)} out`);
  return parts.length > 0 ? parts.join(" · ") : "0 tokens";
}

export function buildSessionMetrics(snapshot: SessionCostSnapshot): ProviderMetric[] {
  const metrics: ProviderMetric[] = [];
  if (snapshot.hasKnownPricing) {
    metrics.push({
      label: "Cost",
      value: snapshot.allFree ? "FREE ($0.00)" : formatUsd(snapshot.totalCostUsd),
      ...(snapshot.allFree ? { tone: "ok" as const } : {}),
    });
  }

  const totalTokens = snapshot.inputTokens + snapshot.cachedInputTokens + snapshot.outputTokens;
  if (totalTokens > 0) {
    metrics.push({
      label: "Tokens",
      value: formatTokenSummary(snapshot),
    });
  }

  const visibleModels = snapshot.byModel.filter((m) => m.modelKey !== "compactor" && m.modelKey !== "summarizer");
  if (visibleModels.length > 1) {
    for (const model of visibleModels.slice(0, 3)) {
      const modelTokens = model.inputTokens + model.cachedInputTokens + model.outputTokens;
      const value = model.isFree
        ? `FREE · ${formatCompactTokens(modelTokens)}`
        : model.priced
          ? formatUsd(model.costUsd)
          : formatCompactTokens(modelTokens);
      metrics.push({
        label: model.label,
        value,
        ...(model.isFree ? { tone: "ok" as const } : {}),
      });
    }
  }

  return metrics;
}

export function buildTurnMetrics(delta: SessionCostSnapshot | null): ProviderMetric[] | undefined {
  if (!delta) return undefined;
  const metrics: ProviderMetric[] = [];
  if (delta.hasKnownPricing) {
    metrics.push({
      label: "Cost",
      value: delta.allFree ? "FREE" : formatUsd(delta.totalCostUsd),
      ...(delta.allFree ? { tone: "ok" as const } : {}),
    });
  }
  const totalTokens = delta.inputTokens + delta.cachedInputTokens + delta.outputTokens;
  if (totalTokens > 0) {
    metrics.push({
      label: "Tokens",
      value: formatTokenSummary(delta),
    });
  }
  return metrics.length > 0 ? metrics : undefined;
}

type SqliteModuleLike = {
  DatabaseSync: new (
    path: string,
    options?: { readOnly?: boolean; timeout?: number },
  ) => {
    exec(sql: string): void;
    prepare(sql: string): {
      get(...params: unknown[]): unknown;
      all(...params: unknown[]): unknown[];
    };
    close(): void;
  };
};

let cachedSqliteModule: Promise<SqliteModuleLike | null> | null = null;
let resolvedSqliteModule: SqliteModuleLike | null = null;

export async function preloadNodeSqlite(): Promise<SqliteModuleLike | null> {
  if (!cachedSqliteModule) {
    cachedSqliteModule = import("node:sqlite")
      .then((mod) => {
        resolvedSqliteModule = mod as unknown as SqliteModuleLike;
        return resolvedSqliteModule;
      })
      .catch(() => null);
  }
  return cachedSqliteModule;
}

type Db = InstanceType<SqliteModuleLike["DatabaseSync"]>;
type UsageRow = { node_id: number; message_id: string | null; request_id: string | null; model: string | null; input: unknown; created: unknown; cached: unknown; output: unknown };
interface SessionUsage { dbPath: string; model: string; lastNode: number; rows: Map<string, { score: number; row: DevinMessageUsageRow }> }

const FIELD = (path: string) => `json_extract(chat_message, '$.${path}')`;
const USAGE_SQL = `SELECT node_id, ${FIELD("message_id")} message_id, ${FIELD("metadata.request_id")} request_id, ${FIELD("metadata.generation_model")} model,
  ${FIELD("metadata.metrics.input_tokens")} input, ${FIELD("metadata.metrics.cache_creation_tokens")} created, ${FIELD("metadata.metrics.cache_read_tokens")} cached, ${FIELD("metadata.metrics.output_tokens")} output
  FROM message_nodes WHERE session_id = ? AND node_id > ? AND node_id <= ? AND json_valid(chat_message) AND ${FIELD("role")} = 'assistant' ORDER BY node_id ASC`;

/**
 * DAB: reads only token counts and model names (never message text) and, after the first read, only the messages added since.
 * The database can be many gigabytes: a long backlog is read in slices between which the plugin goes on working ("pending").
 */
export function createUsageReader(options: { dbPaths?: () => string[]; sqlite?: SqliteModuleLike | null; slice?: number } = {}) {
  const seen = new Map<string, SessionUsage>();
  const waiting = new Map<string, Set<() => void>>();
  const dbPaths = options.dbPaths ?? (() => devinSessionsDbPaths());
  const slice = options.slice ?? 100;

  /** Reads one slice. `more` is true when messages are left. */
  function readFrom(dbPath: string, sessionId: string): { usage: SessionUsage; more: boolean } | null {
    const sqlite = options.sqlite !== undefined ? options.sqlite : resolvedSqliteModule;
    if (!sqlite || !existsSync(dbPath)) return null;
    let db: Db | null = null;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true, timeout: 100 });
      const session = db.prepare("SELECT model FROM sessions WHERE id = ?").get(sessionId) as { model?: unknown } | undefined;
      if (!session) return null;
      const last = (db.prepare("SELECT max(node_id) n FROM message_nodes WHERE session_id = ?").get(sessionId) as { n: number | null }).n ?? -1;
      let usage = seen.get(sessionId);
      if (!usage || usage.dbPath !== dbPath || last < usage.lastNode) usage = { dbPath, model: "", lastNode: -1, rows: new Map() };
      usage.model = typeof session.model === "string" ? session.model.trim() : "";
      const upTo = Math.min(last, usage.lastNode + slice);
      if (upTo > usage.lastNode) {
        for (const raw of db.prepare(USAGE_SQL).all(sessionId, usage.lastNode, upTo) as UsageRow[]) {
          const row = { inputTokens: toNonNegativeNumber(raw.input), cacheCreationTokens: toNonNegativeNumber(raw.created), cacheReadTokens: toNonNegativeNumber(raw.cached), outputTokens: toNonNegativeNumber(raw.output) };
          const score = row.inputTokens + row.cacheCreationTokens + row.cacheReadTokens + row.outputTokens;
          const id = String(raw.request_id || raw.message_id || `node_${raw.node_id}`);
          if (score > 0 && score >= (usage.rows.get(id)?.score ?? 0)) usage.rows.set(id, { score, row: { id, modelUid: pricedAs(raw.model?.trim() ?? "", usage.model), ...row } });
        }
        usage.lastNode = upTo;
      }
      return { usage, more: upTo < last };
    } catch {
      return null;
    } finally {
      try { db?.close(); } catch { /* nothing to release */ }
    }
  }

  function keep(sessionId: string, usage: SessionUsage) {
    seen.delete(sessionId); seen.set(sessionId, usage);
    if (seen.size > 20) for (const id of seen.keys()) if (id !== sessionId && !waiting.has(id)) { seen.delete(id); break; }
  }

  function catchUp(dbPath: string, sessionId: string) {
    setTimeout(() => {
      const r = readFrom(dbPath, sessionId);
      if (r) keep(sessionId, r.usage);
      if (r?.more) return catchUp(dbPath, sessionId);
      const done = waiting.get(sessionId); waiting.delete(sessionId);
      for (const fn of done ?? []) fn();
    }, 5).unref?.();
  }

  return {
    /** null: Devin has no record of this session. "pending": still reading; `onReady` is called once afterwards. */
    read(sessionId: string, onReady?: () => void): DevinMessageUsageRow[] | "pending" | null {
      const queue = waiting.get(sessionId);
      if (queue) { if (onReady) queue.add(onReady); return "pending"; }
      const known = seen.get(sessionId)?.dbPath; const paths = dbPaths();
      for (const p of known ? [known, ...paths.filter((x) => x !== known)] : paths) {
        const r = readFrom(p, sessionId);
        if (!r) continue;
        if (r.more) { waiting.set(sessionId, new Set(onReady ? [onReady] : [])); keep(sessionId, r.usage); catchUp(p, sessionId); return "pending"; }
        keep(sessionId, r.usage); return [...r.usage.rows.values()].map((x) => x.row);
      }
      return null;
    },
  };
}
