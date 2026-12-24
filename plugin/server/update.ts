// One-touch update, started only by the user: verify the signature of the installed devin.exe, re-certify against it with real model turns,
// and only on success move the pin in dab.json to the new hash. A failure leaves dab.json and the certificates as they were.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cliArgs, cliToAdopt } from './cli.ts';
import { findExe, locateDevin, sha256, targets, type Target } from './status.ts';

export const TURNS = 3;
export type UpdateDeps = {
  stateDir: string; recertify: string; node?: string; log: (line: string) => void;
  verifySignature?: (exe: string) => Promise<void>; env?: NodeJS.ProcessEnv;
  locate?: () => { exe: string; args: string[] } | null;   // first-time setup (tests inject a mock agent)
};
const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<{ code: number; out: string }>((res) => {
  execFile(cmd, args, { env, windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 30 * 60e3 },
    (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}\n${stderr}` }));
});

export async function verifyDevinSignature(exe: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (process.platform !== 'win32') throw new Error('署名の確認は Windows のみ対応です');
  const script = "$s = Get-AuthenticodeSignature -LiteralPath $env:DAB_VERIFY_EXE; \"$($s.Status)|$($s.SignerCertificate.Subject)\"";   // path via env: no quoting/injection
  const childEnv: NodeJS.ProcessEnv = { ...env, DAB_VERIFY_EXE: exe }; delete childEnv['PSModulePath'];   // a PowerShell 7 module path breaks Windows PowerShell's Get-AuthenticodeSignature
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], childEnv);
  const line = r.out.trim().split(/\r?\n/)[0] ?? '';
  if (r.code !== 0 || !line.startsWith('Valid|') || !line.includes('CN="Exafunction, Inc."')) throw new Error(`署名を確認できません: ${line.slice(0, 160)}`);
}

async function updateTarget(t: Target, d: UpdateDeps): Promise<boolean> {
  const env = d.env ?? process.env;
  const first = !existsSync(t.config);
  let cfg: any; let exe: string | null;
  if (first) {                                                           // written to disk only if the trial below passes
    const found = (d.locate ?? (() => { const e = locateDevin(d.stateDir, env); return e ? { exe: e, args: cliArgs(null) } : null; }))();
    exe = found?.exe ?? null;
    cfg = { ledgerDir: join(d.stateDir, 'ledger'), policy: 'AUTO', allowFirstPrompt: true, deliveryOwner: 'dab', agent: found };
  } else { cfg = JSON.parse(readFileSync(t.config, 'utf8')); 
    const cli = cliToAdopt(cfg.agent?.exe ?? 'devin', d.stateDir, env);
    if (cli) { cfg.agent = { ...cfg.agent, exe: cli.exe, args: cliArgs(cfg.agent?.args) }; d.log(`${t.id}: ${cli.exe} に切り替えます`); }
    exe = findExe(cfg.agent?.exe ?? 'devin', env);
  }
  if (!exe) { d.log(`${t.id}: Devin CLI が見つかりません。設定 > プラグイン > Devin CLI から取得してください`); return false; }
  if (first) d.log(`${t.id}: 初回セットアップ。${exe} を使います`);
  const sha = await sha256(exe, true);                                  // never from the cache: this value becomes the pin
  await (d.verifySignature ?? verifyDevinSignature)(exe);
  if (await sha256(exe, true) !== sha) { d.log(`${t.id}: 確認中に実行ファイルが置き換わりました。もう一度実行してください`); return false; }
  d.log(`${t.id}: 署名を確認しました。役割が届くかを ${TURNS} turn で試します`);
  mkdirSync(dirname(t.config), { recursive: true });
  const candidate = `${t.config}.candidate.${process.pid}.json`; const cwd = join(d.stateDir, 'recert-workspace'); mkdirSync(cwd, { recursive: true });
  writeFileSync(candidate, JSON.stringify({ ...cfg, agent: { ...cfg.agent, exe: cfg.agent?.exe ?? exe, sha256: sha } }, null, 2));
  try {
    const r = await run(d.node ?? 'node', [d.recertify, '--config', candidate, '--turns', String(TURNS), '--model', t.model, '--cwd', cwd, '--write'], env);
    if (r.code !== 0) {
      const why = r.out.split(/\r?\n/).filter((l) => /^(RESULT|NOT CERTIFIED|recertify aborted|agent )/.test(l)).join(' / ');
      d.log(`${t.id}: 不合格。設定は変更していません。${why.slice(0, 300)}`); return false;
    }
    if (!first) copyFileSync(t.config, `${t.config}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    renameSync(candidate, t.config);
    d.log(`${t.id}: 合格。設定と認定を更新しました`); return true;
  } finally { rmSync(candidate, { force: true }); }
}

const LOCK_STALE_MS = 75 * 60e3;   // longer than two providers at the 30-minute limit each
function lock(stateDir: string): (() => void) | null {
  const file = join(stateDir, 'update.lock');
  const take = () => { try { writeFileSync(file, String(process.pid), { flag: 'wx' }); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; } };
  if (!take()) {
    let stale = false;
    try { const pid = Number(readFileSync(file, 'utf8')); stale = Date.now() - statSync(file).mtimeMs > LOCK_STALE_MS || (pid > 0 && !alive(pid)); } catch { stale = true; }
    if (!stale) return null;
    rmSync(file, { force: true }); if (!take()) return null;
  }
  return () => rmSync(file, { force: true });
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

export async function runUpdate(d: UpdateDeps): Promise<boolean> {
  const release = lock(d.stateDir);
  if (!release) { d.log('別の更新が実行中です'); return false; }
  try { return await updateAll(d); } finally { release(); }
}

async function updateAll(d: UpdateDeps): Promise<boolean> {
  let ok = true;
  const list = targets(d.stateDir, d.env);
  for (const t of list) {
    try { ok = (await updateTarget(t, d)) && ok; }
    catch (e) { d.log(`${t.id}: ${String((e as Error).message).slice(0, 300)}`); ok = false; }
  }
  return ok;
}
