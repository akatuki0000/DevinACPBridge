// Regression tests for the independent Gate C review findings (M1-M5, m1-m6, nits).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, appendFileSync, existsSync, mkdirSync, utimesSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bridge, type BridgeOpts } from '../src/transport/bridge.ts';
import { Ledger } from '../src/state/ledger.ts';
import { certValid } from '../src/core/route.ts';
import { certReport } from '../src/cli/dab.ts';
import { loadCerts, loadConfig } from '../src/state/config.ts';
import { resolveExe, sha256File, sha256Cached, redactForTrace } from '../src/transport/run.ts';
import type { Cert, Msg } from '../src/core/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const ID = { agent: 'mock@1', sha: null };
const cert = (state: Cert['state'], kind: Cert['kind'] = 'mock'): Cert => ({ kind, state, key: { ...ID }, expiresAt: 2e12 });
const V1NONE = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: {} } };
const V1 = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { systemPrompt: {} } } };
const dto = (id: string, text: string) => ({ schemaVersion: 1, clientAgentId: id, instruction: text });
const setup = (id: number, d: any, method = 'session/new', extra: any = {}): Msg => ({ jsonrpc: '2.0', id, method, params: { cwd: 'C:/x', mcpServers: [], _meta: { dab: { profile: d } }, ...extra } });
const prompt = (id: number, sid: string, t = 'go'): Msg => ({ id, method: 'session/prompt', params: { sessionId: sid, prompt: [{ type: 'text', text: t }] } });
const tmp = () => mkdtempSync(join(tmpdir(), 'dab-rv-'));
const FP = { allowFirstPrompt: true, promptCert: cert('VERIFIED_APPROX') };
function boot(init: any, opts: BridgeOpts, ledger: Ledger) { const b = new Bridge({ identity: ID, allowMock: true, now: 1e12, ...opts }, ledger); b.fromClient({ id: 0, method: 'initialize' }); b.fromAgent({ id: 0, result: init }); return b; }
const roleSeen = (m: Msg) => /<dab_role_contract>/.test(JSON.stringify(m.params?.prompt));

test('M1 ledger write failure: first prompt is NOT sent unrecorded (fail-closed), retry works; setup response still forwarded', () => {
  const l = new Ledger(tmp()); const b = boot(V1NONE, FP, l);
  b.fromClient(setup(1, dto('a', 'R'))); const real = l.bind.bind(l);
  l.bind = () => { throw new Error('EBUSY: locked'); };
  const r1 = b.fromAgent({ id: 1, result: { sessionId: 's' } }); assert.equal(r1.forward.length, 1);          // response is never swallowed
  l.bind = real; b.fromClient(setup(7, dto('a', 'R'))); b.sessions.clear(); b.fromAgent({ id: 7, result: { sessionId: 's2' } });
  l.bind = () => { throw new Error('ENOSPC'); };
  const r = b.fromClient(prompt(2, 's2')); assert.equal(r.forward.length, 0); assert.match(r.reply[0]!.error!.message, /ledger write failed/);
  l.bind = real; const ok = b.fromClient(prompt(3, 's2')); assert.ok(roleSeen(ok.forward[0]!));
});

test('M4 error response to the first prompt keeps the role for the next ordinary prompt; cancelled => AMBIGUOUS, no resend', () => {
  const l = new Ledger(tmp()); const b = boot(V1NONE, FP, l); b.fromClient(setup(1, dto('a', 'R'))); b.fromAgent({ id: 1, result: { sessionId: 's' } });
  assert.ok(roleSeen(b.fromClient(prompt(2, 's')).forward[0]!));
  b.fromAgent({ id: 2, error: { code: -32000, message: 'rate limited' } });
  assert.equal(l.get('s')!.state, 'BOUND');
  assert.ok(roleSeen(b.fromClient(prompt(3, 's')).forward[0]!), 'retried after explicit refusal');
  b.fromAgent({ id: 3, result: { stopReason: 'cancelled' } });
  assert.equal(l.get('s')!.state, 'AMBIGUOUS');
  assert.ok(!roleSeen(b.fromClient(prompt(4, 's')).forward[0]!));
});

test('m6 session/load answering result:null still registers the binding', () => {
  const l = new Ledger(tmp()); l.bind('s', Buffer.from('x').toString('hex'), 'FIRST_PROMPT', 'BOUND');
  const digest = (() => { const b0 = boot(V1NONE, FP, new Ledger(tmp())); b0.fromClient(setup(1, dto('a', 'R'))); b0.fromAgent({ id: 1, result: { sessionId: 'x' } }); return b0.sessions.get('x')!.digest; })();
  const l2 = new Ledger(tmp()); l2.bind('s', digest, 'FIRST_PROMPT', 'BOUND'); const b = boot(V1NONE, FP, l2);
  b.fromClient(setup(2, dto('a', 'R'), 'session/load', { sessionId: 's' })); b.fromAgent({ id: 2, result: null });
  assert.ok(roleSeen(b.fromClient(prompt(3, 's')).forward[0]!));
});

test('m3/B09 a session bound to first-prompt is not switched to native when native becomes certified later', () => {
  const dir = tmp(); const b = boot(V1NONE, FP, new Ledger(dir)); b.fromClient(setup(1, dto('a', 'R'))); b.fromAgent({ id: 1, result: { sessionId: 's' } });
  const b2 = boot(V1, { ...FP, certNative: cert('VERIFIED_ROUTED') }, new Ledger(dir));
  const r = b2.fromClient(setup(2, dto('a', 'R'), 'session/load', { sessionId: 's' }));
  assert.equal(r.forward[0]!.params.systemPrompt, undefined);
});

test('m1 torn final ledger line is tolerated and repaired on next append; mid-file garbage stays fail-closed', () => {
  const dir = tmp(); const l = new Ledger(dir); l.bind('s', 'd', 'FIRST_PROMPT', 'BOUND');
  appendFileSync(l.file, '{"type":"binding","sid":"t","dig');                      // torn write, no newline
  const l2 = new Ledger(dir); assert.equal(l2.get('s')!.state, 'BOUND');
  l2.bind('u', 'e', 'FIRST_PROMPT', 'BOUND');
  const l3 = new Ledger(dir); assert.equal(l3.get('u')!.state, 'BOUND'); assert.equal(l3.get('s')!.state, 'BOUND');
  appendFileSync(l3.file, 'garbage\n{"type":"event"}\n'); assert.throws(() => new Ledger(dir).get('s'), /unreadable/);
});

test('m2 two processes sharing one ledger: a delivery recorded by B is visible to A (no stale cache)', () => {
  const dir = tmp(); const a = new Ledger(dir); const bb = new Ledger(dir);
  assert.equal(a.get('s'), undefined); bb.bind('s', 'd', 'FIRST_PROMPT', 'DELIVERED'); assert.equal(a.get('s')!.state, 'DELIVERED');
});

test('m4 certificate hardening: only real/identity-bound/expiring/VERIFIED_* certs enable routes', () => {
  const d = tmp(); const w = (o: any) => writeFileSync(join(d, 'certs.real.json'), JSON.stringify(o));
  const base = { kind: 'real', state: 'VERIFIED_APPROX', key: { a: '1' }, expiresAt: 2e12 };
  w({ x: { ...base, kind: 'trial' } }); assert.throws(() => loadCerts(d), /kind must be/);
  w({ x: { ...base, key: {} } }); assert.throws(() => loadCerts(d), /key/);
  w({ x: { ...base, expiresAt: null } }); assert.throws(() => loadCerts(d), /expiresAt/);
  w({ x: { ...base, state: 'BOGUS' } }); assert.throws(() => loadCerts(d), /unknown state/);
  w({ x: base }); assert.ok(loadCerts(d)['x']);
  assert.equal(certValid({ ...base, state: 'REGRESSION' } as Cert, { a: '1' }, 1e12), false);
  assert.equal(certValid({ ...base, state: 'RETIRED' } as Cert, { a: '1' }, 1e12), false);
  assert.equal(certValid({ ...base, key: {} } as Cert, { a: '1' }, 1e12), false);
});

test('nit: session/fork with _meta.dab is stripped (DTO never reaches the agent); non-object _meta does not throw', () => {
  const b = boot(V1NONE, FP, new Ledger(tmp()));
  const f = b.fromClient({ id: 5, method: 'session/fork', params: { sessionId: 's', _meta: { dab: { profile: dto('a', 'SECRET') }, keep: 1 } } }).forward[0]!;
  assert.deepEqual(f.params._meta, { keep: 1 });
  assert.doesNotThrow(() => b.fromClient({ id: 6, method: 'session/new', params: { cwd: 'x', mcpServers: [], _meta: 'str' } }));
});

test('M3 explicit but missing --config fails loudly; no explicit config uses defaults', () => {
  assert.throws(() => loadConfig(join(tmp(), 'nope.json')), /not found/);
  assert.equal(loadConfig(undefined).allowFirstPrompt, false);
});

test('M2 resolveExe: PATH only (never cwd), absolute result; unresolved => null', () => {
  const r = resolveExe(process.platform === 'win32' ? 'node' : 'sh'); assert.ok(r && /[\\/]/.test(r));
  const d = tmp(); writeFileSync(join(d, 'zzdabfake.exe'), ''); const old = process.cwd(); process.chdir(d);
  try { assert.equal(resolveExe('zzdabfake'), null); } finally { process.chdir(old); }
});

// ---------- process-level ----------
async function runProxy(cfg: any, certs: any, env: Record<string, string>, agentArgs: string[], steps: (w: (s: string) => void, out: string[]) => Promise<void>) {
  const dir = tmp(); const led = join(dir, 'led'); mkdirSync(led, { recursive: true }); const cfgPath = join(dir, 'dab.json');
  writeFileSync(cfgPath, JSON.stringify({ ledgerDir: led, ...cfg })); if (certs) writeFileSync(join(led, 'certs.real.json'), JSON.stringify(certs));
  const p = spawn(process.execPath, [join(here, '../src/transport/run.ts'), '--config', cfgPath, ...(agentArgs.length ? ['--', ...agentArgs] : [])], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let err = ''; p.stderr.on('data', (d) => { err += d; });
  const out: string[] = []; let buf = ''; p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { out.push(buf.slice(0, i)); buf = buf.slice(i + 1); } });
  const done = new Promise<number | null>((r) => p.on('close', r));
  await steps((s) => p.stdin.write(s + '\n'), out); p.stdin.end(); const exit = await done; return { exit, out, err, dir };
}
const waitFor = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('M3 process: explicit missing config => exit 3, agent not started', async () => {
  const p = spawn(process.execPath, [join(here, '../src/transport/run.ts'), '--config', join(tmp(), 'missing.json'), '--', process.execPath, join(here, 'mock-agent.mjs')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const code = await new Promise<number | null>((r) => p.on('close', r)); assert.equal(code, 3);
});

test('M2 process: pin verified against the spawned file; cert bound to the verified hash enables native', async () => {
  const sha = await sha256File(process.execPath); const mock = join(here, 'mock-agent.mjs');
  const certs = { profile_native: { kind: 'real', state: 'VERIFIED_ROUTED', key: { agent: 'mock@1', sha }, expiresAt: 2e12 } };
  const r = await runProxy({ agent: { exe: process.execPath, sha256: sha } }, certs, { MOCK_CAPS: 'v1' }, [process.execPath, mock], async (w, out) => {
    w(JSON.stringify({ id: 1, method: 'initialize', params: {} })); await waitFor(() => out.length >= 1);
    w(JSON.stringify(setup(2, dto('a', 'PIN-ROLE')))); await waitFor(() => out.length >= 2);
  });
  assert.equal(r.exit, 0); assert.equal(JSON.parse(r.out[1]!).result.sessionId, 'mock-1');   // would be an error reply if the cert did not match the verified sha
  const bad = await runProxy({ agent: { exe: process.execPath, sha256: sha } }, null, {}, [process.execPath, mock], async () => {});
  assert.equal(bad.exit, 0);
});

test('m5 process: non-object JSON lines do not crash the proxy; agent non-JSON output never reaches stdout', async () => {
  const r = await runProxy({}, null, { MOCK_CAPS: 'v1', MOCK_NOISE: '1' }, [process.execPath, join(here, 'mock-agent.mjs')], async (w, out) => {
    w('null'); w('1'); w('[1,2]'); w(JSON.stringify({ id: 1, method: 'initialize', params: {} })); await waitFor(() => out.length >= 1);
  });
  assert.equal(r.exit, 0); assert.ok(r.out.every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), 'stdout is protocol only');
  assert.ok(r.out.some((l) => JSON.parse(l).id === 1)); assert.match(r.err, /non-JSON agent output/);
});

test('M5 process: an agent that ignores stdin EOF is killed after the grace period together with its child; exit is reported', async () => {
  const dir = tmp(); const pidf = join(dir, 'pid'); const gpid = join(dir, 'gpid');
  const r = await runProxy({}, null, { MOCK_CAPS: 'v1', MOCK_HANG: '1', MOCK_PID_FILE: pidf, MOCK_GRANDCHILD_PID_FILE: gpid, DAB_KILL_GRACE_MS: '400' }, [process.execPath, join(here, 'mock-agent.mjs')], async (w, out) => {
    w(JSON.stringify({ id: 1, method: 'initialize', params: {} })); await waitFor(() => out.length >= 1); await waitFor(() => existsSync(gpid));
  });
  assert.notEqual(r.exit, undefined); await new Promise((x) => setTimeout(x, 300));
  assert.equal(alive(Number(readFileSync(pidf, 'utf8'))), false); assert.equal(alive(Number(readFileSync(gpid, 'utf8'))), false);
});

test('D2 config: agent.args defaults to ["acp"], can be replaced, and non-string args are ignored', () => {
  const d = tmp(); const f = join(d, 'dab.json');
  writeFileSync(f, '{}'); assert.deepEqual(loadConfig(f).agent.args, ['acp']);
  writeFileSync(f, JSON.stringify({ agent: { exe: 'x', args: ['a.mjs', '--v'] } })); assert.deepEqual(loadConfig(f).agent.args, ['a.mjs', '--v']);
  writeFileSync(f, JSON.stringify({ agent: { exe: 'x', args: [1, 2] } })); assert.deepEqual(loadConfig(f).agent.args, ['acp']);
});

test('D4 doctor/status cert report: static checks only (sha/date/state); agent name@version is a run-time check, not a false EXPIRED', () => {
  const base = { kind: 'real', state: 'VERIFIED_APPROX', key: { agent: 'x@1', sha: 'abc' }, expiresAt: 2e12 } as Cert;
  assert.match(certReport({ profile_first_prompt: base }, { sha: 'abc' }, 1e12)['profile_first_prompt']!, /^VERIFIED_APPROX \(valid until .*verified at run time/);
  assert.match(certReport({ profile_first_prompt: base }, { sha: 'zzz' }, 1e12)['profile_first_prompt']!, /EXPIRED\/REVOKED\/INVALID/);
  assert.match(certReport({ profile_first_prompt: { ...base, expiresAt: 5 } }, { sha: 'abc' }, 1e12)['profile_first_prompt']!, /EXPIRED/);
  assert.match(certReport({ profile_first_prompt: { ...base, state: 'REGRESSION' } }, { sha: 'abc' }, 1e12)['profile_first_prompt']!, /EXPIRED/);
  assert.equal(certReport({}, undefined)['profile_native'], 'UNCERTIFIED');
});

test('D5-0 exe hash cache: reused for same (path,size,mtime); recomputed on size change, mtime change or rehashEveryStart; corrupt cache is ignored', async () => {
  const d = tmp(); const f = join(d, 'agent.exe'); writeFileSync(f, 'AAAA'); const real = (await sha256File(f));
  const a = await sha256Cached(f, d); assert.deepEqual([a.sha, a.cached], [real, false]);
  const b = await sha256Cached(f, d); assert.deepEqual([b.sha, b.cached], [real, true]);
  const st = statSync(f); const bogus = 'f'.repeat(64);                                                         // same (path,size,mtime) => the cached value is trusted: the documented blind spot
  writeFileSync(join(d, 'exe-hash-cache.json'), JSON.stringify({ [f.toLowerCase()]: { size: st.size, mtimeMs: st.mtimeMs, sha: bogus } }));
  assert.deepEqual(await sha256Cached(f, d), { sha: bogus, cached: true });
  assert.equal((await sha256Cached(f, d, true)).cached, false);                                              // rehashEveryStart
  assert.equal((await sha256Cached(f, d)).sha, real);                                                       // forced run refreshed the cache
  writeFileSync(f, 'CCCCC'); assert.equal((await sha256Cached(f, d)).cached, false);                         // size changed
  const st2 = statSync(f); utimesSync(f, st2.atime, new Date(st2.mtimeMs + 5000)); assert.equal((await sha256Cached(f, d)).cached, false);   // mtime changed
  writeFileSync(join(d, 'exe-hash-cache.json'), '{not json'); assert.equal((await sha256Cached(f, d)).cached, false);
  assert.equal(loadConfig(undefined).agent.rehashEveryStart, false);
});

test('D5-0 trace redaction: no prompt text, profile text, _meta bodies, MCP headers or tokens ever appear', () => {
  const secret = 'SECRET-BODY-123';
  const prompt = redactForTrace({ id: 3, method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text: `<dab_role_contract>${secret}</dab_role_contract>` }, { type: 'text', text: 'user ' + secret }] } });
  const created = redactForTrace({ id: 1, method: 'session/new', params: { cwd: 'C:/x', mcpServers: [{ type: 'http', name: 'paseo', url: 'http://h', headers: [{ name: 'Authorization', value: 'Bearer ' + secret }] }], _meta: { dab: { profile: { instruction: secret } }, other: 1 } } });
  const cfg = redactForTrace({ id: 4, method: 'session/set_config_option', params: { sessionId: 's', configId: 'model', value: 'swe-2-high' } });
  const res = redactForTrace({ id: 1, result: { sessionId: 's', configOptions: [{ id: 'model', currentValue: 'swe-2-high', options: [1, 2] }], modes: { currentModeId: 'bypass' } } });
  for (const o of [prompt, created]) assert.ok(!JSON.stringify(o).includes(secret), JSON.stringify(o));
  assert.deepEqual((prompt as any).params.blocks.map((b: any) => b.type), ['text', 'text']); assert.deepEqual((created as any).params.metaKeys, ['dab', 'other']);
  assert.equal((cfg as any).params.value, 'swe-2-high'); assert.equal((res as any).result.configOptions[0].current, 'swe-2-high'); assert.equal((res as any).result.currentModeId, 'bypass');
});
