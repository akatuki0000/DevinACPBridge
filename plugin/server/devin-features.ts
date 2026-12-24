// Adapted from paseo-plugin-devin v0.2.2 (MIT, Copyright (c) 2026 edynasty); see plugin/THIRD_PARTY_NOTICES.md. Changes are marked "DAB:".
import { execCommand } from "@getpaseo/plugin/server";
import type { AcpConfigureContext, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConfigState,
  ProviderConnection,
  ProviderEvent,
  ProviderMetric,
  ProviderPersistence,
  ProviderRegistration,
  ProviderSetting,
  ProviderUsage,
} from "@getpaseo/plugin/server/provider";
import {
  FUSION_MODEL_ID,
  OPTION_FUSION_LEAD,
  OPTION_FUSION_SIDEKICK,
  OPTION_SPEED,
  type DevinUiCatalog,
} from "../shared/devin-catalog.ts";
import {
  aggregateSessionCostFromMessages,
  buildPricingIndex,
  buildSessionMetrics,
  buildTurnMetrics,
  computeTokensCostUsd,
  createUsageReader,
  diffSessionCostSnapshots,
  preloadNodeSqlite,
  resolveModelDisplayGroup,
  resolveModelPricing,
  roundUsd,
  type ModelPricingIndex,
  type SessionCostSnapshot,
} from "./devin-cost.ts";
import {
  atHigherSpeed,
  buildDevinCatalogIndex,
  devinCliModelsOutputSchema,
  parseFusionNativeModelId,
  resolveFusionPairing,
  type AcpModelOption,
  type DevinCatalogIndex,
  type DevinCliModelsOutput,
} from "./devin-models.ts";

const CLI_MODELS_CACHE_TTL_MS = 60_000;
const CLI_MODELS_MAX_BUFFER = 8 * 1024 * 1024;

interface SessionRuntimeState {
  leadId?: string;
  sidekickId?: string;
  desiredThinking?: string;
  desiredSpeed?: string;
}

export interface DevinCliModelsLoader {
  load(options?: {
    env?: Record<string, string>;
    refresh?: boolean;
    signal?: AbortSignal;
  }): Promise<DevinCliModelsOutput | null>;
  getCached(): DevinCliModelsOutput | null;
}

export function createCliModelsLoader(agentExe: () => string): DevinCliModelsLoader {
  let cached: { data: DevinCliModelsOutput; expiresAt: number } | null = null;
  let inFlight: Promise<DevinCliModelsOutput | null> | null = null;
  // DAB: prices that could not be refreshed for an hour are no longer shown
  const usable = () => (cached && cached.expiresAt + 3_600_000 > Date.now() ? cached.data : null);

  return {
    getCached() {
      return usable();
    },
    async load(options) {
      const now = Date.now();
      if (!options?.refresh && cached && cached.expiresAt > now) {
        return cached.data;
      }
      if (!options?.refresh && inFlight) {
        return inFlight;
      }
      const task = execCommand(agentExe(), ["models", "list", "--format", "json"], {   // DAB: the agent itself, not the proxy command
        ...(options?.env ? { env: options.env } : {}),
        timeout: 15_000,
        maxBuffer: CLI_MODELS_MAX_BUFFER,
        signal: options?.signal,
      })
        .then(({ stdout }) => {
          const parsed = devinCliModelsOutputSchema.safeParse(JSON.parse(stdout));
          if (!parsed.success) return usable();
          cached = { data: parsed.data, expiresAt: Date.now() + CLI_MODELS_CACHE_TTL_MS };
          return parsed.data;
        })
        .catch(() => usable())
        .finally(() => {
          if (inFlight === task) inFlight = null;
        });

      inFlight = task;
      return task;
    },
  };
}

function synthesizeAcpOptionsFromCli(cli: DevinCliModelsOutput): AcpModelOption[] {
  const options: AcpModelOption[] = [];
  for (const family of cli.families) {
    if (family.family_uid === "fusion") {
      // Emit one canonical ACP entry per (leadId, sidekickId) pair
      const seenPairs = new Set<string>();
      for (const variant of family.variants) {
        if (
          variant.model_uid.includes("-fast-") ||
          variant.model_uid.endsWith("-fast") ||
          variant.model_uid.endsWith("-priority") ||
          variant.model_uid.endsWith("-lightning")
        ) {
          continue;
        }
        const parsed = parseFusionNativeModelId(variant.model_uid);
        if (!parsed) continue;
        const pairKey = `${parsed.leadId}::${parsed.sidekickId}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        options.push({ id: variant.model_uid, label: variant.label });
      }
      continue;
    }
    const primary = family.variants[0];
    if (primary) {
      options.push({ id: primary.model_uid, label: family.family_label });
    }
  }
  return options;
}

export function createDevinTransformer(deps: {
  cliLoader: DevinCliModelsLoader;
  getIndex: () => DevinCatalogIndex | null;
  setIndex: (index: DevinCatalogIndex) => void;
  getEnv: () => Record<string, string> | undefined;
}): AcpTransformer {
  const sessions = new Map<string, SessionRuntimeState>();

  function sessionStateFor(sessionId: string): SessionRuntimeState {
    let state = sessions.get(sessionId);
    if (!state) {
      state = {};
      sessions.set(sessionId, state);
    }
    return state;
  }

  function ensureIndexFromAcpModels(
    acpModels: readonly AcpModelOption[],
    acpDefaultModel?: string,
  ): DevinCatalogIndex {
    const existing = deps.getIndex();
    if (existing && existing.cliModels === deps.cliLoader.getCached()) return existing;   // DAB: rebuilt when prices arrive, change or go stale
    const built = buildDevinCatalogIndex({
      acpModels,
      acpDefaultModel,
      cliModels: deps.cliLoader.getCached(),
    });
    deps.setIndex(built);
    return built;
  }

  async function applyFusionPairing(
    context: AcpConfigureContext,
    state: SessionRuntimeState,
    targetAcpModelId: string,
    opts: { preserveThinking: boolean; preserveSpeed: boolean },
  ): Promise<void> {
    const beforeValues = await context.config.read();
    const prevThinking =
      state.desiredThinking ??
      (typeof beforeValues.thought_level === "string" ? beforeValues.thought_level : undefined);
    const prevSpeed =
      state.desiredSpeed ??
      (typeof beforeValues.speed === "string" ? beforeValues.speed : undefined);

    if (beforeValues.model !== targetAcpModelId) {
      await context.config.set("model", targetAcpModelId);
    }

    const afterCatalog = context.catalog();
    const afterValues = await context.config.read();

    if (
      opts.preserveThinking &&
      prevThinking &&
      afterCatalog.thinkingOptions?.some((option) => option.id === prevThinking) &&
      afterValues.thought_level !== prevThinking
    ) {
      await context.config.set("thought_level", prevThinking);
    }

    if (
      opts.preserveSpeed &&
      prevSpeed &&
      "speed" in afterValues &&
      afterValues.speed !== prevSpeed
    ) {
      try {
        await context.config.set("speed", prevSpeed);
      } catch {
        // Selected pairing may not support the previous speed (e.g. Fast unavailable on this sidekick).
      }
    }
  }

  return {
    async discover(catalog) {
      if (catalog.models.length === 0) return catalog;
      const cliModels = await deps.cliLoader.load({ env: deps.getEnv() });
      const index = buildDevinCatalogIndex({
        acpModels: catalog.models.map((model) => ({ id: model.id, label: model.label })),
        acpDefaultModel: catalog.defaultModel,
        cliModels,
      });
      deps.setIndex(index);

      return {
        ...catalog,
        models: [...index.paseoModels],
        defaultModel: index.defaultModelId ?? catalog.defaultModel,
        defaultThinkingOption: index.defaultThinkingOptionId ?? catalog.defaultThinkingOption,
      };
    },

    async configure(change, context) {
      const liveCatalog = context.catalog();
      const index = ensureIndexFromAcpModels(
        liveCatalog.models.map((m) => ({ id: m.id, label: m.label })),
        liveCatalog.defaultModel,
      );
      const state = sessionStateFor(context.sessionId);

      if (change.target === "model") {
        if (change.value === FUSION_MODEL_ID) {
          const pairing = resolveFusionPairing(index, state.leadId, state.sidekickId);
          if (!pairing) {
            throw new Error("Fusion is not available for this Devin account.");
          }
          state.leadId = pairing.leadId;
          state.sidekickId = pairing.sidekickId;
          await context.config.set("model", pairing.acpModelId);
          return "handled";
        }
        if (change.value && change.value.startsWith("fusion-")) {
          const parsed =
            index.fusionByAcpId.get(change.value) ?? parseFusionNativeModelId(change.value);
          if (parsed) {
            state.leadId = parsed.leadId;
            state.sidekickId = parsed.sidekickId;
          }
          state.desiredThinking = undefined;
          state.desiredSpeed = undefined;
          await context.config.set("model", change.value);
          return "handled";
        }
        state.desiredThinking = undefined;
        state.desiredSpeed = undefined;
        return "pass";
      }

      if (
        change.target === "setting" &&
        (change.id === OPTION_FUSION_LEAD || change.id === OPTION_FUSION_SIDEKICK)
      ) {
        const nextValue = typeof change.value === "string" && change.value.length > 0 ? change.value : undefined;
        if (change.id === OPTION_FUSION_LEAD) {
          state.leadId = nextValue;
        } else {
          state.sidekickId = nextValue;
        }

        const currentValues = await context.config.read();
        const activeNativeModel =
          typeof currentValues.model === "string" ? currentValues.model : undefined;
        if (!activeNativeModel || !activeNativeModel.startsWith("fusion-")) {
          // Non-Fusion session: store preference quietly without failing session.open.
          return "handled";
        }

        const activeParsed =
          index.fusionByAcpId.get(activeNativeModel) ?? parseFusionNativeModelId(activeNativeModel);
        const leadId = state.leadId ?? activeParsed?.leadId;
        const sidekickId = state.sidekickId ?? activeParsed?.sidekickId;
        const pairing = resolveFusionPairing(index, leadId, sidekickId);
        if (!pairing) return "handled";

        state.leadId = pairing.leadId;
        state.sidekickId = pairing.sidekickId;
        await applyFusionPairing(context, state, pairing.acpModelId, {
          preserveThinking: true,
          preserveSpeed: true,
        });
        return "handled";
      }

      if (change.target === "thinking") {
        if (change.value === null) {
          state.desiredThinking = undefined;
          return "handled";
        }
        state.desiredThinking = change.value;
        const available = context.catalog().thinkingOptions ?? [];
        if (available.length === 0 || !available.some((opt) => opt.id === change.value)) {
          // Model does not expose this effort level (e.g. Adaptive or Gemini 4 Neon Fusion).
          return "handled";
        }
        await context.config.set("thought_level", change.value);
        return "handled";
      }

      if (change.target === "setting" && change.id === OPTION_SPEED) {
        const targetSpeed = change.value === null ? "standard" : String(change.value);
        state.desiredSpeed = targetSpeed;
        const currentValues = await context.config.read();
        if (!("speed" in currentValues)) {
          return "handled";
        }
        if (currentValues.speed === targetSpeed) {
          return "handled";
        }
        try {
          await context.config.set("speed", targetSpeed);
        } catch (error) {
          // Ignore unsupported speed value when switching models with different speed tiers.
          if (targetSpeed === "standard") throw error;   // DAB: still at the paid speed; say so
        }
        return "handled";
      }

      return "pass";
    },

    config(configState, context): ProviderConfigState {
      void deps.cliLoader.load({ env: deps.getEnv() });   // DAB: cached for a minute; keeps prices current for the next event
      const index = ensureIndexFromAcpModels(
        configState.models.map((model) => ({ id: model.id, label: model.label })),
        configState.model,
      );
      const state = sessionStateFor(context.sessionId);
      const nativeModel = configState.model;
      const baseSettings = (configState.settings ?? []).filter(
        (setting) => setting.id !== OPTION_FUSION_LEAD && setting.id !== OPTION_FUSION_SIDEKICK,
      );

      if (nativeModel && nativeModel.startsWith("fusion-") && index.uiCatalog.fusion) {
        const parsed =
          index.fusionByAcpId.get(nativeModel) ?? parseFusionNativeModelId(nativeModel);
        const leadId = parsed?.leadId ?? state.leadId ?? index.uiCatalog.fusion.defaultLeadId;
        const sidekickId =
          parsed?.sidekickId ?? state.sidekickId ?? index.uiCatalog.fusion.defaultSidekickId;
        state.leadId = leadId;
        state.sidekickId = sidekickId;

        const leadEntry =
          index.leadsById.get(leadId) ?? index.uiCatalog.fusion.leads[0];
        const validSidekickIds = leadEntry?.sidekickIds ?? [];
        const sidekickOptions = validSidekickIds
          .map((id) => index.sidekicksById.get(id))
          .filter((item): item is NonNullable<typeof item> => item !== undefined)
          .map((item) => ({ value: item.id, label: item.label }));

        const fusionSettings: ProviderSetting[] = [
          {
            type: "select",
            id: OPTION_FUSION_LEAD,
            label: "Lead",
            description: "Frontier lead model for Fusion planning and reasoning",
            value: leadId,
            options: index.uiCatalog.fusion.leads.map((lead) => ({
              value: lead.id,
              label: lead.label,
            })),
          },
          {
            type: "select",
            id: OPTION_FUSION_SIDEKICK,
            label: "Sidekick",
            description: "Cost-efficient sidekick model for Fusion implementation",
            value: sidekickId,
            options:
              sidekickOptions.length > 0
                ? sidekickOptions
                : index.uiCatalog.fusion.sidekicks.map((sk) => ({
                    value: sk.id,
                    label: sk.label,
                  })),
          },
          ...baseSettings,
        ];

        return {
          ...configState,
          model: FUSION_MODEL_ID,
          models: [...index.paseoModels],
          settings: fusionSettings,
        };
      }

      const speed = baseSettings.find((setting) => setting.id === OPTION_SPEED)?.value;
      const faster = typeof speed === "string" && speed !== "standard" ? index.singleById.get(nativeModel ?? "") : undefined;   // DAB: priced at the selected speed
      return {
        ...configState,
        models: index.paseoModels.map((model) => (faster && model.id === nativeModel ? { ...model, ...atHigherSpeed(faster) } : model)),
        settings: baseSettings,
      };
    },
  };
}

interface SessionCostTracker {
  nativeSessionId?: string;
  activeModelId?: string;
  activeLeadId?: string;
  activeSpeed?: string;
  lastSnapshot: SessionCostSnapshot | null;
  turnStartSnapshot: SessionCostSnapshot | null;
  pending?: boolean;
  turnStartUnknown?: boolean;
  lastUsage?: ProviderUsage;
  lastMetricsKey?: string;
  lastFallbackUsageKey?: string;
  fallback: {
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    totalCostUsd: number;
    messageCount: number;
    allFree: boolean;
    hasKnownPricing: boolean;
    unpriced?: boolean;
    modelKey?: string;
    modelLabel?: string;
  };
}

function extractNativeSessionId(persistence?: ProviderPersistence): string | undefined {
  if (!persistence || typeof persistence.data !== "object" || persistence.data === null) {
    return undefined;
  }
  const raw = (persistence.data as Record<string, unknown>).sessionId;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

function createEmptyCostTracker(): SessionCostTracker {
  return {
    lastSnapshot: null,
    turnStartSnapshot: null,
    fallback: {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
      messageCount: 0,
      allFree: true,
      hasKnownPricing: false,
    },
  };
}

function fallbackSnapshotFrom(tracker: SessionCostTracker): SessionCostSnapshot | null {
  const fb = tracker.fallback.unpriced ? { ...tracker.fallback, hasKnownPricing: false } : tracker.fallback;
  if (
    fb.messageCount === 0 &&
    fb.inputTokens === 0 &&
    fb.cachedInputTokens === 0 &&
    fb.outputTokens === 0 &&
    fb.totalCostUsd === 0
  ) {
    return null;
  }
  return {
    totalCostUsd: roundUsd(fb.totalCostUsd),
    inputTokens: fb.inputTokens,
    cachedInputTokens: fb.cachedInputTokens,
    outputTokens: fb.outputTokens,
    messageCount: fb.messageCount,
    allFree: fb.hasKnownPricing && fb.allFree && roundUsd(fb.totalCostUsd) === 0,
    hasKnownPricing: fb.hasKnownPricing,
    byModel:
      fb.modelKey && fb.modelLabel
        ? [
            {
              modelKey: fb.modelKey,
              label: fb.modelLabel,
              inputTokens: fb.inputTokens,
              cachedInputTokens: fb.cachedInputTokens,
              outputTokens: fb.outputTokens,
              messageCount: fb.messageCount,
              costUsd: roundUsd(fb.totalCostUsd),
              isFree: fb.hasKnownPricing && fb.allFree && roundUsd(fb.totalCostUsd) === 0,
              priced: fb.hasKnownPricing,
            },
          ]
        : [],
  };
}

function mergeTurnMetrics(
  existing: readonly ProviderMetric[] | undefined,
  extra: readonly ProviderMetric[] | undefined,
): readonly ProviderMetric[] | undefined {
  if (!extra || extra.length === 0) return existing;
  if (!existing || existing.length === 0) return extra;
  const existingLabels = new Set(existing.map((m) => m.label.toLowerCase()));
  const merged = [...existing];
  for (const metric of extra) {
    if (!existingLabels.has(metric.label.toLowerCase())) {
      merged.push(metric);
    }
  }
  return merged;
}

export function wrapConnectionWithCostTracking(
  connection: ProviderConnection,
  options: {
    supportsSessionMetrics: boolean;
    getPricingIndex: () => ModelPricingIndex;
    readSessionSnapshot: (
      nativeSessionId: string,
      pricingIndex: ModelPricingIndex,
      onReady: () => void,
    ) => SessionCostSnapshot | "pending" | null;
  },
): ProviderConnection {
  const readSnapshot = options.readSessionSnapshot;

  const capabilities =
    options.supportsSessionMetrics && !connection.capabilities.includes("session.metrics")
      ? [...connection.capabilities, "session.metrics"]
      : connection.capabilities;

  const trackers = new Map<string, SessionCostTracker>();

  function trackerFor(sessionId: string): SessionCostTracker {
    let tracker = trackers.get(sessionId);
    if (!tracker) {
      tracker = createEmptyCostTracker();
      trackers.set(sessionId, tracker);
    }
    return tracker;
  }

  // DAB: null while the history is still being read, so no partial total is shown; `whenReady` runs afterwards
  function resolveSnapshot(tracker: SessionCostTracker, whenReady: () => void = () => {}): SessionCostSnapshot | null {
    const pricingIndex = options.getPricingIndex();
    tracker.pending = false;
    if (tracker.nativeSessionId) {
      const dbSnapshot = readSnapshot(tracker.nativeSessionId, pricingIndex, whenReady);
      if (dbSnapshot === "pending") { tracker.pending = true; return null; }
      if (dbSnapshot && dbSnapshot.messageCount > 0) {
        return dbSnapshot;
      }
    }
    return fallbackSnapshotFrom(tracker);
  }

  function emitSessionMetricsIfChanged(
    listener: (event: ProviderEvent) => void,
    sessionId: string,
    tracker: SessionCostTracker,
    snapshot: SessionCostSnapshot | null,
  ): void {
    if (!options.supportsSessionMetrics || !snapshot) return;
    const metrics = buildSessionMetrics(snapshot);
    if (metrics.length === 0) return;
    const key = JSON.stringify(metrics);
    if (tracker.lastMetricsKey === key) return;
    tracker.lastMetricsKey = key;
    listener({
      type: "session.metrics",
      sessionId,
      metrics,
    });
  }

  return {
    version: connection.version,
    capabilities,
    send(input) {
      return connection.send(input);
    },
    close() {
      trackers.clear();
      return connection.close();
    },
    onEvent(listener) {
      return connection.onEvent((event) => {
        if (event.type === "session.opened") {
          const tracker = trackerFor(event.sessionId);
          tracker.nativeSessionId = extractNativeSessionId(event.persistence);
          const nextCaps =
            options.supportsSessionMetrics && !event.capabilities.includes("session.metrics")
              ? [...event.capabilities, "session.metrics"]
              : event.capabilities;
          listener(nextCaps === event.capabilities ? event : { ...event, capabilities: nextCaps });

          const show = () => {
            if (trackers.get(event.sessionId) !== tracker) return;
            const snapshot = resolveSnapshot(tracker, show);
            if (!snapshot) return;
            tracker.lastSnapshot = snapshot;
            emitSessionMetricsIfChanged(listener, event.sessionId, tracker, snapshot);
          };
          show();
          return;
        }

        if (event.type === "session.persistence") {
          const tracker = trackerFor(event.sessionId);
          tracker.nativeSessionId = extractNativeSessionId(event.persistence) ?? tracker.nativeSessionId;
          listener(event);
          return;
        }

        if (event.type === "session.config") {
          const tracker = trackerFor(event.sessionId);
          tracker.activeModelId = event.config.model;
          const leadSetting = event.config.settings?.find((s) => s.id === OPTION_FUSION_LEAD);
          if (leadSetting && typeof leadSetting.value === "string") {
            tracker.activeLeadId = leadSetting.value;
          }
          const speedSetting = event.config.settings?.find((s) => s.id === OPTION_SPEED);
          if (speedSetting && typeof speedSetting.value === "string") {
            tracker.activeSpeed = speedSetting.value;
          }
          listener(event);
          return;
        }

        if (event.type === "session.usage") {
          const tracker = trackerFor(event.sessionId);
          const pricingIndex = options.getPricingIndex();
          const read = tracker.nativeSessionId
            ? readSnapshot(tracker.nativeSessionId, pricingIndex, () => {})
            : null;
          let snapshot = read === "pending" || read?.messageCount === 0 ? null : read;

          // Fallback accumulator when local sessions.db has no record (e.g. cloud sessions)
          if (!snapshot && read !== "pending" && event.turnId) {
            const inTok = event.usage.inputTokens ?? 0;
            const cachedTok = event.usage.cachedInputTokens ?? 0;
            const outTok = event.usage.outputTokens ?? 0;
            const usageKey = `${event.turnId}|${inTok}|${cachedTok}|${outTok}`;
            if ((inTok > 0 || cachedTok > 0 || outTok > 0) && tracker.lastFallbackUsageKey !== usageKey) {
              tracker.lastFallbackUsageKey = usageKey;
              const effectiveModel =
                tracker.activeModelId === FUSION_MODEL_ID
                  ? tracker.activeLeadId ?? ""
                  : tracker.activeModelId ?? "";
              const pricing = effectiveModel
                ? resolveModelPricing(pricingIndex, effectiveModel, tracker.activeSpeed)
                : null;
              const uncachedIn = Math.max(0, inTok - cachedTok);
              const deltaUsd = pricing
                ? computeTokensCostUsd(
                    { inputTokens: uncachedIn, cachedInputTokens: cachedTok, outputTokens: outTok },
                    pricing,
                  )
                : 0;
              tracker.fallback.inputTokens += uncachedIn;
              tracker.fallback.cachedInputTokens += cachedTok;
              tracker.fallback.outputTokens += outTok;
              tracker.fallback.totalCostUsd = roundUsd(tracker.fallback.totalCostUsd + deltaUsd);
              tracker.fallback.messageCount += 1;
              if (pricing) {
                tracker.fallback.hasKnownPricing = true;
                if (!pricing.isFree) tracker.fallback.allFree = false;
              } else tracker.fallback.unpriced = true;
              if (effectiveModel) {
                const group = resolveModelDisplayGroup(pricingIndex, effectiveModel);
                tracker.fallback.modelKey = group.key;
                tracker.fallback.modelLabel = group.label;
              }
            }
            snapshot = fallbackSnapshotFrom(tracker);
          }

          const hasUpstreamCost =
            typeof event.usage.totalCostUsd === "number" &&
            Number.isFinite(event.usage.totalCostUsd) &&
            event.usage.totalCostUsd > 0;
          const totalCostUsd = hasUpstreamCost
            ? event.usage.totalCostUsd
            : snapshot?.hasKnownPricing
              ? snapshot.totalCostUsd
              : event.usage.totalCostUsd;

          const enrichedUsage: ProviderUsage =
            totalCostUsd !== undefined ? { ...event.usage, totalCostUsd } : event.usage;
          tracker.lastUsage = enrichedUsage;
          if (snapshot) {
            tracker.lastSnapshot = snapshot;
          }

          listener(
            enrichedUsage === event.usage ? event : { ...event, usage: enrichedUsage },
          );
          emitSessionMetricsIfChanged(listener, event.sessionId, tracker, snapshot);
          return;
        }

        if (event.type === "session.turn") {
          const tracker = trackerFor(event.sessionId);
          if (event.state === "started") {
            tracker.turnStartSnapshot = resolveSnapshot(tracker) ?? tracker.lastSnapshot;
            tracker.turnStartUnknown = tracker.pending;
            listener(event);
            return;
          }

          if (event.state === "completed") {
            const afterSnapshot = resolveSnapshot(tracker);
            const delta = tracker.turnStartUnknown ? null : diffSessionCostSnapshots(tracker.turnStartSnapshot, afterSnapshot);
            const turnMetrics = buildTurnMetrics(delta);
            tracker.turnStartSnapshot = null;
            if (afterSnapshot) {
              tracker.lastSnapshot = afterSnapshot;
            }
            const mergedMetrics = mergeTurnMetrics(event.metrics, turnMetrics);
            listener(
              mergedMetrics !== event.metrics ? { ...event, metrics: mergedMetrics } : event,
            );

            if (
              afterSnapshot?.hasKnownPricing &&
              tracker.lastUsage &&
              tracker.lastUsage.totalCostUsd !== afterSnapshot.totalCostUsd
            ) {
              tracker.lastUsage = {
                ...tracker.lastUsage,
                totalCostUsd: afterSnapshot.totalCostUsd,
              };
              listener({
                type: "session.usage",
                sessionId: event.sessionId,
                turnId: event.turnId,
                usage: tracker.lastUsage,
              });
            }
            emitSessionMetricsIfChanged(listener, event.sessionId, tracker, afterSnapshot);
            return;
          }

          tracker.turnStartSnapshot = null;
          listener(event);
          return;
        }

        if (event.type === "session.closed") {
          trackers.delete(event.sessionId);
          listener(event);
          return;
        }

        listener(event);
      });
    },
  };
}

/** DAB: Devin's model families, Speed, Fusion and cost tracking for DAB's own provider. `agentExe` names the Devin CLI (agent.exe in dab.json). */
export function createDevinFeatures(agentExe: () => string) {
  const cliLoader = createCliModelsLoader(agentExe);
  const usage = createUsageReader();
  let index: DevinCatalogIndex | null = null;
  let pricedFrom: DevinCliModelsOutput | null = null;
  let pricing: ModelPricingIndex = buildPricingIndex(null);
  let env: Record<string, string> | undefined;
  const getPricingIndex = () => { const cli = cliLoader.getCached(); if (cli !== pricedFrom) { pricedFrom = cli; pricing = buildPricingIndex(cli); } return pricing; };

  const transformer = createDevinTransformer({ cliLoader, getIndex: () => index, setIndex: (next) => { index = next; }, getEnv: () => env });

  function wrap(registration: ProviderRegistration): ProviderRegistration {
    return { ...registration, async connect(request) {
      if (request.launch?.env) env = request.launch.env as Record<string, string>;
      const warm = cliLoader.getCached() ? undefined : Promise.race([cliLoader.load({ env }), new Promise((r) => { setTimeout(r, 1_200).unref?.(); })]);
      const [, connection] = await Promise.all([preloadNodeSqlite(), registration.connect(request), warm]);
      return wrapConnectionWithCostTracking(connection, {
        supportsSessionMetrics: request.capabilities.includes("session.metrics"),
        getPricingIndex,
        readSessionSnapshot: (id, prices, onReady) => { const rows = usage.read(id, onReady); return Array.isArray(rows) ? aggregateSessionCostFromMessages(rows, prices) : rows; },
      });
    } };
  }

  async function getUiCatalog(options?: { refresh?: boolean }): Promise<DevinUiCatalog> {
    const cliModels = await cliLoader.load({ env, refresh: options?.refresh });   // cached for a minute
    if (index && index.cliModels === cliModels) return index.uiCatalog;
    if (!cliModels && !index) return { models: [], fusion: null, updatedAt: Date.now() };
    if (!index) return buildDevinCatalogIndex({ acpModels: synthesizeAcpOptionsFromCli(cliModels!), cliModels }).uiCatalog;   // before the first session: shown, not kept
    index = buildDevinCatalogIndex({ acpModels: index.acpModels, acpDefaultModel: index.acpDefaultModel, cliModels });
    return index.uiCatalog;
  }

  return { transformer, wrap, getUiCatalog };
}
