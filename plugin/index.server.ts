// Independent Paseo provider plugin "devin-dab". It does NOT replace or modify the existing devin-provider plugin.
// It captures the profile text Paseo hands to transformer.sessionOpen and forwards it, as an internal DTO in session/new|load `_meta`,
// to the DAB proxy, which strips it and decides the delivery route.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import type { ProviderRegistration } from '@getpaseo/plugin/server/provider';
import { runAcpProvider, type AcpTransformer } from '@getpaseo/plugin/server/acp';

import { materialize } from './server/materialize.ts';
import { mainConfig, reviewConfig } from './server/status.ts';
import { createRevertSupport } from './server/revert.ts';
import { createDevinFeatures } from './server/devin-features.ts';
import { createController } from './server/controller.ts';
import { SWE_CHECK, sweCheckTransformer, withSweCheck } from './server/swe-check.ts';
import { setChannelRpc, statusRpc, updateRpc } from './shared/dab.ts';

export const DAB_PROVIDER_ID = 'devin-dab';
const stateDir = () => process.env.DAB_STATE_DIR ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.devin-acp-bridge');
const WATCH_MS = 10 * 60e3;

export const dabTransformer: AcpTransformer = {
  sessionOpen({ systemPrompt }) {
    if (typeof systemPrompt !== 'string' || systemPrompt.trim() === '') return {};      // no profile => nothing is added (passthrough)
    // sessionOpen has no agent id; the DTO id is a per-open nonce. The proxy binds by the real ACP session id.
    return { metadata: { dab: { profile: { schemaVersion: 1, clientAgentId: `open-${randomUUID()}`, instruction: systemPrompt, deliveryPolicy: 'auto' } } } };
  },
};

const acpOptions = { startupTimeoutMs: Number(process.env.DAB_STARTUP_TIMEOUT_MS ?? 30000) };   // Paseo's default is 10 s; the proxy adds process start and (first-time) hashing on top of Devin's own start-up (1-8 s)

// Optional second provider for Devin's dedicated review agent (`devin acp --agent-type review --model swe-check`). It has its own config, ledger and
// certificate (<state>/review/dab.json), because the agent type behaves differently and must be certified on its own. It is registered only if that config exists.
export const DAB_REVIEW_PROVIDER_ID = 'devin-dab-review';

function messageRevertEnabled(config: string): boolean {
  try { return JSON.parse(readFileSync(config, 'utf8')).allowMessageRevert === true; } catch { return false; }
}

const agentOf = (config: string): any => { try { return JSON.parse(readFileSync(config, 'utf8')).agent ?? {}; } catch { return {}; } };
/** Paseo keeps the model list per launch command, which stays the same when Devin changes: add the pinned Devin to the key. */
const withPin = (p: ProviderRegistration, config: string): ProviderRegistration => ({ ...p, getCatalogCacheKey: async (o) => { const k = await p.getCatalogCacheKey?.(o); return k && `${k}:${agentOf(config).sha256 ?? ''}:1`; } });
const agentExe = (config: string): string => { const { exe } = agentOf(config); return typeof exe === 'string' && exe ? exe : 'devin'; };

export default function contribute(server: PluginServerContext) {
  const state = stateDir();
  const runtime = materialize(state);
  // An explicit DAB_CONFIG is passed as-is (the proxy fails loudly if it is missing). Without it, the default file is used only if it exists.
  const main = mainConfig(state);
  const configArgs: string[] = [process.env.DAB_CONFIG ? '--config' : '--config-if-exists', main];   // first-time setup creates the file after this point
  const review = reviewConfig(state);
  const revert = messageRevertEnabled(main) ? createRevertSupport() : null;   // without the option Paseo's own handling of rewind stays in place
  const devin = createDevinFeatures(() => agentExe(main));               // model families, Speed, Fusion, cost
  const provider = devin.wrap(runAcpProvider({
    id: DAB_PROVIDER_ID,
    label: 'Devin (DAB)',
    description: 'Devin CLI via Devin ACP Bridge (profile delivery)',
    command: ['node', runtime.runTs, ...configArgs],   // the agent (agent.exe in dab.json, default `devin`) is resolved and hash-checked by the proxy
    transformers: [dabTransformer, ...(revert ? [revert.transformer] : []), devin.transformer],
    acpOptions,
  }));
  server.registerProvider(withPin(revert ? revert.wrap(provider) : provider, main));
  if (existsSync(review)) {
    const args = agentOf(review).args; const sweCheck = Array.isArray(args) && args[args.indexOf('--model') + 1] === SWE_CHECK;   // then the list holds that one model
    const reviewer = runAcpProvider({
      id: DAB_REVIEW_PROVIDER_ID,
      label: 'Devin Review (DAB)',
      description: 'Devin review agent (SWE-check) via Devin ACP Bridge (profile delivery)',
      command: ['node', runtime.runTs, '--config', review],
      transformers: sweCheck ? [dabTransformer, sweCheckTransformer] : [dabTransformer],
      acpOptions,
    });
    server.registerProvider(withPin(!sweCheck ? reviewer : {
      ...reviewer, connect: async (r) => { const c = await reviewer.connect(r); return { ...c, send: (input) => c.send(withSweCheck(input)) }; },
    }, review));
  }
  const controller = createController({ stateDir: state, recertify: runtime.recertify }, server.notifications);
  server.handle(statusRpc, () => controller.status());
  server.handle(setChannelRpc, async ({ channel }) => { controller.setChannel(channel); return {}; });
  server.handle(updateRpc, () => controller.start());                   // only ever started by the user
  const check = () => { void controller.watch().catch((e) => console.error('devin-dab: check failed:', String((e as Error).message))); };
  const first = setTimeout(check, 5000); const timer = setInterval(check, WATCH_MS);
  return () => { clearTimeout(first); clearInterval(timer); };
}
