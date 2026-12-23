import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Cert, Policy } from '../core/types.ts';

export type DabConfig = {
  policy: Policy; allowFirstPrompt: boolean; allowHook: boolean; allowMessageRevert: boolean; deliveryOwner: 'dab' | 'external';
  maxProfileBytes: number; ledgerDir: string; agent: { exe: string; args: string[]; sha256?: string; rehashEveryStart: boolean };
};
// NOT under %LOCALAPPDATA%/%APPDATA%: the Claude desktop app (and other packaged apps) see a private copy of those folders, so a daemon started elsewhere would not find it.
export const defaultStateDir = () => process.env.DAB_STATE_DIR ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.devin-acp-bridge');
export const defaultLedgerDir = () => defaultStateDir();

export function loadConfig(path: string | undefined): DabConfig {
  if (path && !existsSync(path)) throw new Error(`config file not found: ${path}`);   // an explicit but missing config must never fall back to defaults (would drop pins/deliveryOwner)
  const raw: any = path ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const policies = ['AUTO', 'NATIVE_ONLY', 'CONTEXT_ALLOWED', 'PROMPT_FALLBACK_ALLOWED', 'DISABLED'];
  if (raw.policy !== undefined && !policies.includes(raw.policy)) throw new Error(`invalid policy ${raw.policy}`);
  if (raw.deliveryOwner !== undefined && !['dab', 'external'].includes(raw.deliveryOwner)) throw new Error('invalid deliveryOwner');
  return {
    policy: raw.policy ?? 'AUTO',
    allowFirstPrompt: raw.allowFirstPrompt === true,       // consent must be explicit; default OFF
    allowHook: false,                                      // hook route is out of Gate C scope: always off
    allowMessageRevert: raw.allowMessageRevert === true,   // opt-in: relies on an undocumented Devin extension
    deliveryOwner: raw.deliveryOwner ?? 'dab',
    maxProfileBytes: Number.isInteger(raw.maxProfileBytes) ? raw.maxProfileBytes : 64 * 1024,
    ledgerDir: raw.ledgerDir ?? defaultLedgerDir(),
    agent: { exe: raw.agent?.exe ?? 'devin', rehashEveryStart: raw.agent?.rehashEveryStart === true, args: Array.isArray(raw.agent?.args) && raw.agent.args.every((a: unknown) => typeof a === 'string') ? raw.agent.args : ['acp'], ...(raw.agent?.sha256 ? { sha256: String(raw.agent.sha256).toLowerCase() } : {}) },
  };
}

/** Real certification ledger. A kind:"mock" entry in the real file is rejected (mock and real are separate files). */
export function loadCerts(dir: string, file = 'certs.real.json'): Record<string, Cert> {
  const p = join(dir, file);
  if (!existsSync(p)) return {};
  const c = JSON.parse(readFileSync(p, 'utf8')) as Record<string, Cert>;
  for (const [k, v] of Object.entries(c)) {
    if (file !== 'certs.real.json') continue;
    if (v.kind === 'mock') throw new Error(`mock cert "${k}" in real ledger`);
    if (v.kind !== 'real') throw new Error(`cert "${k}": kind must be "real"`);
    if (!v.key || typeof v.key !== 'object' || Object.keys(v.key).length === 0) throw new Error(`cert "${k}": key (identity) is required`);
    if (typeof v.expiresAt !== 'number') throw new Error(`cert "${k}": expiresAt is required (no unlimited certification)`);
    if (!/^(UNKNOWN|UNSUPPORTED|ADVERTISED|VERIFIED_ROUTED|VERIFIED_DIRECT|VERIFIED_APPROX|REGRESSION|RETIRED)$/.test(v.state)) throw new Error(`cert "${k}": unknown state`);
  }
  return c;
}
