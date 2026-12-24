// Read-only check of whether each provider's pin and certificate still match the installed Devin. No Devin process, no model turn.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { delimiter, isAbsolute, join } from 'node:path';
import { channelFor, cliExe, cliToAdopt } from './cli.ts';
import type { TargetStatus } from '../shared/dab.ts';

export type Target = { id: string; config: string; model: string };
// The one place that decides which config each provider uses (the providers, the status check and the update must agree).
export const mainConfig = (stateDir: string, env: NodeJS.ProcessEnv = process.env) => env['DAB_CONFIG'] || join(stateDir, 'dab.json');
export const reviewConfig = (stateDir: string, env: NodeJS.ProcessEnv = process.env) => env['DAB_REVIEW_CONFIG'] || join(stateDir, 'review', 'dab.json');
export const targets = (stateDir: string, env: NodeJS.ProcessEnv = process.env): Target[] => [
  { id: 'devin-dab', config: mainConfig(stateDir, env), model: 'swe-2-1-medium' },   // set explicitly: Devin's default can be a paid model
  { id: 'devin-dab-review', config: reviewConfig(stateDir, env), model: 'default' },   // the review agent has a fixed model
].filter((t) => t.id === 'devin-dab' || existsSync(t.config));   // the main provider is listed even before its config exists (first-time setup)

const EXPIRY_WARNING_MS = 3 * 864e5;
const hashes = new Map<string, { size: number; mtimeMs: number; sha: string }>();
export async function sha256(file: string, force = false): Promise<string> {
  const st = statSync(file); const hit = hashes.get(file);
  if (!force && hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.sha;
  const h = createHash('sha256');
  await new Promise<void>((res, rej) => createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res()).on('error', rej));
  const sha = h.digest('hex'); hashes.set(file, { size: st.size, mtimeMs: st.mtimeMs, sha }); return sha;
}

export function findExe(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };
  if (isAbsolute(name) || /[\\/]/.test(name)) return isFile(name) ? name : null;
  const file = process.platform === 'win32' && !/\.exe$/i.test(name) ? `${name}.exe` : name;
  return (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter(Boolean).map((d) => join(d, file)).find(isFile) ?? null;
}

/** For first-time setup only: the installed Devin CLI. */
export const locateDevin = (stateDir: string, env: NodeJS.ProcessEnv = process.env): string | null => cliExe(channelFor(stateDir, env), env);

export async function checkTarget(t: Target, stateDir: string, now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<TargetStatus> {
  const out = (state: TargetStatus['state'], detail: string, expiresAt: number | null = null): TargetStatus => ({ id: t.id, state, detail, expiresAt });
  if (!existsSync(t.config)) return out('not_configured', '設定がありません。セットアップを実行してください');
  try {
    const cfg = JSON.parse(readFileSync(t.config, 'utf8'));
    const name = cfg.agent?.exe ?? 'devin'; const exe = findExe(name, env); const cli = cliToAdopt(name, stateDir, env);
    if (!exe && cli) return out('update_required', `設定した Devin が見つかりません。${cli.detail}`);
    if (!exe) return out('broken', `Devin の実行ファイルが見つかりません: ${cfg.agent?.exe ?? 'devin'}`);
    const sha = await sha256(exe);
    if (cfg.agent?.sha256 && String(cfg.agent.sha256).toLowerCase() !== sha) return out('update_required', 'Devin が更新されています(ハッシュが固定値と違います)');
    const certFile = join(cfg.ledgerDir ?? stateDir, 'certs.real.json');
    const cert = existsSync(certFile) ? JSON.parse(readFileSync(certFile, 'utf8')).profile_first_prompt : null;
    if (cli) return out('update_required', cli.detail, cert?.key?.sha === sha ? cert.expiresAt ?? null : null);   // the pinned one keeps working until the new one passed
    if (!cert) return out('update_required', '認定がありません');
    if (!String(cert.state).startsWith('VERIFIED_') || cert.key?.sha !== sha) return out('update_required', '認定が現在の Devin と一致しません');
    if (!(cert.expiresAt > now)) return out('update_required', '認定の期限が切れています', cert.expiresAt ?? null);
    if (cert.expiresAt - now < EXPIRY_WARNING_MS) return out('expiring', '認定の期限が近づいています', cert.expiresAt);
    return out('ok', '認定は現在の Devin と一致しています', cert.expiresAt);
  } catch (e) { return out('broken', `状態を確認できません: ${String((e as Error).message).slice(0, 200)}`); }
}
export const checkAll = (stateDir: string) => Promise.all(targets(stateDir).map((t) => checkTarget(t, stateDir)));
