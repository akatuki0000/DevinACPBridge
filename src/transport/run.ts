// stdio runner: node run.ts --config <dab.json> [-- <agent argv...>]. stdout is protocol-only; diagnostics go to stderr/ledger.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync, readFileSync, writeFileSync, mkdirSync, renameSync, appendFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { Bridge } from './bridge.ts';
import { Ledger } from '../state/ledger.ts';
import { loadConfig, loadCerts } from '../state/config.ts';
import type { Msg } from '../core/types.ts';

export async function sha256File(p: string): Promise<string> {
  const h = createHash('sha256');
  await new Promise<void>((res, rej) => createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res()).on('error', rej));
  return h.digest('hex');
}

/** Resolve the agent to an absolute file. A bare name is looked up in PATH only (never the current directory). Only real executables (.exe on Windows). */
export function resolveExe(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };
  if (isAbsolute(name) || /[\\/]/.test(name)) return isFile(name) ? name : null;
  const exts = process.platform === 'win32' ? ['.exe'] : [''];
  for (const dir of (env['PATH'] ?? env['Path'] ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const e of exts) { const c = join(dir, /\.[a-z]+$/i.test(name) && e ? name : name + e); if (isFile(c)) return c; }
  }
  return null;
}

/** The pinned executable can be hundreds of MB (devin.exe is 261 MB: ~7 s to hash, against Paseo's 10 s ACP startup budget), so the hash is cached per
 *  (path, size, mtime) next to the ledger. Trade-off: a replacement that keeps size AND mtime is not noticed; set agent.rehashEveryStart=true to always hash. */
export async function sha256Cached(file: string, cacheDir: string, force = false): Promise<{ sha: string; cached: boolean }> {
  const st = statSync(file); const key = file.toLowerCase(); const cacheFile = join(cacheDir, 'exe-hash-cache.json');
  let cache: Record<string, { size: number; mtimeMs: number; sha: string }> = {};
  try { cache = JSON.parse(readFileSync(cacheFile, 'utf8')); } catch { /* none or unreadable: recompute */ }
  const hit = cache[key];
  if (!force && hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs && /^[0-9a-f]{64}$/.test(hit.sha)) return { sha: hit.sha, cached: true };
  const sha = await sha256File(file);
  try { mkdirSync(cacheDir, { recursive: true }); const tmp = `${cacheFile}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ ...cache, [key]: { size: st.size, mtimeMs: st.mtimeMs, sha } })); renameSync(tmp, cacheFile); } catch { /* cache is an optimisation only */ }
  return { sha, cached: false };
}

/** Redacted wire summary for diagnostics (DAB_TRACE_FILE). Never contains prompt text, profile text, _meta bodies, MCP headers/env or tokens. */
export function redactForTrace(m: Msg): Record<string, unknown> {
  const o: Record<string, unknown> = { ...(m.id !== undefined ? { id: m.id } : {}), ...(m.method ? { method: m.method } : {}) };
  const p = m.params ?? {};
  if (m.method === 'session/prompt') o['params'] = { sessionId: p.sessionId, blocks: Array.isArray(p.prompt) ? p.prompt.map((b: any) => ({ type: b?.type, chars: typeof b?.text === 'string' ? b.text.length : undefined })) : null };
  else if (m.method === 'session/new' || m.method === 'session/load' || m.method === 'session/resume') o['params'] = { ...(p.sessionId ? { sessionId: p.sessionId } : {}), cwd: p.cwd, mcpServers: Array.isArray(p.mcpServers) ? p.mcpServers.map((s: any) => ({ name: s?.name, type: s?.type })) : undefined, metaKeys: p._meta && typeof p._meta === 'object' ? Object.keys(p._meta) : undefined, hasSystemPrompt: p.systemPrompt !== undefined };
  else if (m.method === 'session/update') o['params'] = { sessionId: p.sessionId, update: p.update?.sessionUpdate };   // replayed messages and answers are conversation text
  else if (m.method?.startsWith('_')) o['params'] = { keys: Object.keys(p) };                                              // vendor payloads may quote prompts
  else if (m.method) o['params'] = p;                                  // control calls (set_mode / set_config_option / set_model ...) carry no secrets
  if (m.error) o['error'] = m.error;
  if (m.result !== undefined && m.result !== null) {
    const r = m.result as Record<string, any>;
    o['result'] = { keys: Object.keys(r).slice(0, 14), ...(r['configOptions'] ? { configOptions: (r['configOptions'] as any[]).map((c) => ({ id: c.id ?? c.name, current: c.currentValue ?? c.current, n: Array.isArray(c.options) ? c.options.length : undefined })) } : {}), ...(r['modes'] ? { currentModeId: r['modes'].currentModeId } : {}), ...(r['models'] ? { currentModelId: r['models'].currentModelId } : {}), ...(r['stopReason'] ? { stopReason: r['stopReason'] } : {}) };
  }
  return o;
}

export function killOwnTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;       // only while our own child is still alive (avoid PID reuse)
  try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else child.kill('SIGTERM'); } catch { /* already gone */ }
}

const UPDATE_HINT = 'Paseo のサイドバー「DAB: 要更新」または Command Center の「DAB の状態と更新」から更新してください。';
/** Paseo discards the proxy's stderr, so a refusal has to be the JSON-RPC answer to `initialize` to reach the user. */
function refuseInitialize(message: string): Promise<number> {
  process.stderr.write(`DAB: ${message}\n`);
  return new Promise<number>((res) => {
    const rl = createInterface({ input: process.stdin });
    rl.on('line', (line) => { let m: any; try { m = JSON.parse(line); } catch { return; } if (m?.id === undefined) return; process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: `DAB: ${message}` } }) + '\n', () => { rl.close(); res(3); }); });
    rl.on('close', () => res(3));
  });
}

const isObj0 = (x: unknown): boolean => typeof x === 'object' && x !== null && !Array.isArray(x);
const fail = (msg: string, code = 3) => { process.stderr.write(`DAB: ${msg}\n`); return code; };

export async function main(argv: string[]): Promise<number> {
  const ci = argv.indexOf('--config'); const oi = argv.indexOf('--config-if-exists'); const sep = argv.indexOf('--');
  const optional = oi >= 0 && existsSync(argv[oi + 1] ?? '') ? argv[oi + 1] : undefined;
  let cfg; try { cfg = loadConfig(ci >= 0 ? argv[ci + 1] : optional); } catch (e) { return fail(String((e as Error).message)); }
  const agentArgv = sep >= 0 && argv.length > sep + 1 ? argv.slice(sep + 1) : [cfg.agent.exe, ...cfg.agent.args];
  const exe = resolveExe(agentArgv[0]!);
  if (!exe) return fail(`agent "${agentArgv[0]}" not found (PATH lookup supports .exe only)`, 127);
  let verifiedSha: string | null = null;
  if (cfg.agent.sha256) {                                              // S11: refuse an unexpected executable; hash the file that will actually be spawned
    verifiedSha = (await sha256Cached(exe, cfg.ledgerDir, cfg.agent.rehashEveryStart)).sha;
    if (verifiedSha !== cfg.agent.sha256) return refuseInitialize(`agent sha256 mismatch for ${exe} (expected ${cfg.agent.sha256.slice(0, 12)}…, got ${verifiedSha.slice(0, 12)}…); refusing to start. ${UPDATE_HINT}`);
  }
  let ledger: Ledger, certs; try { ledger = new Ledger(cfg.ledgerDir); certs = loadCerts(cfg.ledgerDir); } catch (e) { return fail(`state error: ${(e as Error).message}`); }
  const bridge = new Bridge({
    policy: cfg.policy, allowFirstPrompt: cfg.allowFirstPrompt, allowHook: cfg.allowHook, allowRevert: cfg.allowMessageRevert, deliveryOwner: cfg.deliveryOwner, maxProfileBytes: cfg.maxProfileBytes,
    certNative: certs['profile_native'] ?? null, hookCert: certs['profile_hook'] ?? null, promptCert: certs['profile_first_prompt'] ?? null,
    identityFrom: (init) => ({ agent: `${init?.agentInfo?.name ?? '?'}@${init?.agentInfo?.version ?? '?'}`, sha: verifiedSha }),   // sha is the verified hash, never a configured value
  }, ledger);
  const child = spawn(exe, agentArgv.slice(1), { stdio: ['pipe', 'pipe', 'inherit'], shell: false });
  const spawnFailed = new Promise<number>((res) => child.on('error', (e) => res(fail(`cannot start agent: ${e.message}`, 127))));
  child.stdin!.on('error', () => { /* agent gone: handled by close */ });
  process.stdout.on('error', () => { killOwnTree(child); });
  const traceFile = process.env['DAB_TRACE_FILE'];
  const trace = (dir: string, m: unknown) => { if (traceFile && isObj0(m)) { try { appendFileSync(traceFile, JSON.stringify({ t: Date.now(), dir, ...redactForTrace(m as Msg) }) + '\n'); } catch { /* diagnostics only */ } } };
  const out = (m: Msg | null, raw: string) => process.stdout.write((m ? JSON.stringify(m) : raw) + '\n');
  const toAgent = (m: Msg | null, raw: string) => { if (!child.stdin!.destroyed) child.stdin!.write((m ? JSON.stringify(m) : raw) + '\n'); };
  const isObj = (x: unknown): x is Msg => typeof x === 'object' && x !== null && !Array.isArray(x);
  createInterface({ input: process.stdin }).on('line', (line) => {
    let m: unknown; try { m = JSON.parse(line); } catch { toAgent(null, line); return; }
    if (!isObj(m)) { toAgent(null, line); return; }                    // valid JSON but not a request object: not ours to judge
    try {
      const r = bridge.fromClient(m);
      trace('c>p', m); for (const f of r.forward) { trace('p>a', f); toAgent(f === m ? null : f, line); }
      for (const x of r.reply) out(x, '');
    } catch (e) {                                                       // unexpected: never crash, never leak the internal DTO
      process.stderr.write(`DAB: internal error: ${(e as Error).message}\n`);
      if (line.includes('"dab"')) { if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'DAB internal error (profile not delivered)' } }, ''); }
      else toAgent(null, line);
    }
  });
  createInterface({ input: child.stdout! }).on('line', (line) => {
    let m: unknown; try { m = JSON.parse(line); } catch { process.stderr.write(`DAB: non-JSON agent output ignored on stdout: ${line.slice(0, 80)}\n`); return; }   // S02: stdout carries protocol only
    if (!isObj(m)) { out(null, line); return; }
    trace('a>p', m); try { const r = bridge.fromAgent(m); for (const f of r.forward) out(f === m ? null : f, line); for (const q of r.reply) { trace('p>a', q); toAgent(q, ''); } } catch { out(null, line); }
  });
  const grace = Number(process.env['DAB_KILL_GRACE_MS'] ?? 5000);
  process.stdin.on('end', () => { child.stdin!.end(); const t = setTimeout(() => killOwnTree(child), grace); t.unref(); });   // client closed: give the agent time to exit, then kill our own tree
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => killOwnTree(child));
  const closed = new Promise<number>((res) => child.on('close', (code) => { bridge.onDisconnect(); res(code ?? 1); }));   // 'close' = stdout fully drained
  return await Promise.race([closed, spawnFailed]);
}
if (process.argv[1]?.endsWith('run.ts')) main(process.argv.slice(2)).then((c) => process.exit(c));
