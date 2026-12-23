// dab doctor|status|plan <retire|uninstall>|cert-template. Read-only: nothing here writes, installs or deletes.
import { existsSync } from 'node:fs';
import { loadConfig, loadCerts, type DabConfig } from '../state/config.ts';
import { Ledger, LedgerCorrupt } from '../state/ledger.ts';
import { certValid, retirementStatus } from '../core/route.ts';
import { sha256File } from '../transport/run.ts';
import type { Cert } from '../core/types.ts';

type Out = (s: string) => void;

export function ledgerSummary(dir: string): { ok: boolean; counts: Record<string, number>; error?: string } {
  try { const m = new Ledger(dir).load(); const counts: Record<string, number> = {}; for (const b of m.values()) counts[b.state] = (counts[b.state] ?? 0) + 1; return { ok: true, counts }; }
  catch (e) { if (e instanceof LedgerCorrupt) return { ok: false, counts: {}, error: e.message }; throw e; }
}

/** The CLI never starts the agent, so the agent's self-reported name@version (identity key "agent") can only be checked at run time by the proxy.
 *  Everything else (state, expiry, executable sha256) is checked here; a cert is only reported as valid if it passes those. */
export function certReport(certs: Record<string, Cert>, identity: Record<string, string | null> | undefined, now = Date.now()) {
  return Object.fromEntries(['profile_native', 'profile_first_prompt', 'profile_hook'].map((k) => {
    const c = certs[k];
    if (!c) return [k, 'UNCERTIFIED'];
    const { agent: runtimeAgent, ...staticKey } = c.key ?? {};
    const checkable = { ...c, key: staticKey };
    const ok = Object.keys(staticKey).length === 0 ? certValid({ ...c, key: { '__runtime__': '1' } }, { '__runtime__': '1' }, now) : certValid(checkable, identity, now);
    const until = c.expiresAt ? new Date(c.expiresAt).toISOString() : 'no expiry';
    return [k, ok ? `${c.state} (valid until ${until}; agent name@version "${runtimeAgent ?? '*'}" is verified at run time)` : `${c.state} -> EXPIRED/REVOKED/INVALID (state, date or executable sha256 mismatch)`];
  }));
}

export async function doctor(cfg: DabConfig, out: Out, opts: { identity?: Record<string, string | null> } = {}): Promise<number> {
  let problems = 0; let shaForCert: string | null = null;
  out('DAB doctor (read-only; agent is not started)');
  out(`policy=${cfg.policy} allowFirstPrompt=${cfg.allowFirstPrompt} deliveryOwner=${cfg.deliveryOwner} maxProfileBytes=${cfg.maxProfileBytes}`);
  if (cfg.deliveryOwner === 'dab' && cfg.allowFirstPrompt) out('NOTE: if another component (e.g. a first-message plugin) also injects profiles, set deliveryOwner=external to avoid double injection.');
  if (!cfg.allowFirstPrompt) out('NOTE: allowFirstPrompt=false: no approximation route is permitted; profile sessions fail loudly until you consent.');
  if (existsSync(cfg.agent.exe)) {
    const sha = await sha256File(cfg.agent.exe); shaForCert = sha;
    out(`agent: ${cfg.agent.exe} sha256=${sha}${cfg.agent.sha256 ? (cfg.agent.sha256 === sha ? ' (matches config)' : ' MISMATCH vs config') : ' (no pin in config)'}`);
    if (cfg.agent.sha256 && cfg.agent.sha256 !== sha) problems++;
  } else out(`agent: "${cfg.agent.exe}" resolved via PATH at run time (no hash pin possible)`);
  const ls = ledgerSummary(cfg.ledgerDir);
  out(ls.ok ? `ledger: ok ${JSON.stringify(ls.counts)}` : `ledger: CORRUPT (${ls.error}) -> profile sessions are refused (fail-closed)`);
  if (!ls.ok) problems++;
  const certs = loadCerts(cfg.ledgerDir);
  for (const [k, v] of Object.entries(certReport(certs, opts.identity ?? { sha: shaForCert }))) out(`cert ${k}: ${v}`);
  return problems ? 1 : 0;
}

export function status(cfg: DabConfig, out: Out, identity?: Record<string, string | null>) {
  const certs = loadCerts(cfg.ledgerDir); const rep = certReport(certs, identity ?? { sha: cfg.agent.sha256 ?? null });
  out('feature profile_delivery');
  out(`  native      : ${rep['profile_native']}`);
  out(`  first-prompt: ${rep['profile_first_prompt']}  (consent allowFirstPrompt=${cfg.allowFirstPrompt})`);
  out(`  hook        : disabled in this release`);
  out(`  owner       : ${cfg.deliveryOwner}`);
}

export function planRetire(cfg: DabConfig, out: Out, o: { directClient?: boolean } = {}) {
  const certs = loadCerts(cfg.ledgerDir);
  const r = retirementStatus({ features: { profile_delivery: { native: certs['profile_native'] ? { state: certs['profile_native'].state } : { state: 'UNKNOWN' } } }, directRouteProven: !!o.directClient });
  out(`retire plan (PLAN ONLY, nothing is applied): overall=${r.overall} ${JSON.stringify(r.features)}`);
  if (!o.directClient) out('WARNING: this client has no certified direct route; automatic switch is NOT available. A manual, approved config change would be required.');
  if (r.overall !== 'RETIREABLE') out('Retirement is not executable: requires VERIFIED_DIRECT for every active feature, proven reopen path, and explicit user approval.');
}

export function planUninstall(cfg: DabConfig, out: Out, extra: { configPath?: string; pluginDir?: string } = {}) {
  out('uninstall plan (PLAN ONLY). DAB-owned items that would be removed:');
  const owned = [cfg.ledgerDir, extra.configPath, extra.pluginDir].filter((x): x is string => !!x);
  for (const p of owned) out(`  - ${p}${existsSync(p) ? '' : ' (absent)'}`);
  out('Never touched: Devin sessions/auth/config, ~/.paseo/config.json, other plugins, shared hook files, PATH.');
}

export function certTemplate(): string {
  return JSON.stringify({ profile_first_prompt: { kind: 'real', state: 'VERIFIED_APPROX', key: { agent: 'affogato@<version>', sha: '<devin sha256 pinned in dab.json>' }, expiresAt: Date.now() + 30 * 864e5, evidence: 'docs/POC_EVIDENCE.md#gate-b' } }, null, 2);
}

export async function cli(argv: string[], out: Out = (s) => console.log(s)): Promise<number> {
  const ci = argv.indexOf('--config'); const cfg = loadConfig(ci >= 0 ? argv[ci + 1] : undefined);
  const cmd = argv[0];
  if (cmd === 'doctor') return doctor(cfg, out);
  if (cmd === 'status') { status(cfg, out); return 0; }
  if (cmd === 'plan' && argv[1] === 'retire') { planRetire(cfg, out, { directClient: argv.includes('--direct-client') }); return 0; }
  if (cmd === 'plan' && argv[1] === 'uninstall') { planUninstall(cfg, out, { ...(ci >= 0 ? { configPath: argv[ci + 1]! } : {}) }); return 0; }
  if (cmd === 'cert-template') { out(certTemplate()); return 0; }
  out('usage: dab <doctor|status|plan retire|plan uninstall|cert-template> [--config dab.json]');
  return 2;
}
if (process.argv[1]?.endsWith('dab.ts')) cli(process.argv.slice(2)).then((c) => process.exit(c));
