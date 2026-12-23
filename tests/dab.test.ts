import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bridge, type BridgeOpts } from '../src/transport/bridge.ts';
import { Ledger } from '../src/state/ledger.ts';
import { detectSystemPrompt } from '../src/core/capability.ts';
import { selectRoute, retirementStatus, certValid } from '../src/core/route.ts';
import { intake } from '../src/core/profile.ts';
import { cli, planUninstall, ledgerSummary } from '../src/cli/dab.ts';
import { loadCerts } from '../src/state/config.ts';
import type { Cert, Msg } from '../src/core/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const ID = { agent: 'mock@1', sha: null };
const cert = (state: Cert['state'], kind: Cert['kind'] = 'mock'): Cert => ({ kind, state, key: { ...ID }, expiresAt: 2e12 });
const V1 = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { systemPrompt: {} } } };
const V1NONE = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: {} } };
const V2 = { protocolVersion: 2, capabilities: { session: { systemPrompt: {} } } };
const dto = (id: string, text: string) => ({ schemaVersion: 1, clientAgentId: id, profileId: id, profileRevision: 'r1', instruction: text });
const setupMsg = (id: number, d: any, method = 'session/new', extra: any = {}): Msg => ({ jsonrpc: '2.0', id, method, params: { cwd: 'C:/synthetic', mcpServers: [], ...(d ? { _meta: { dab: { profile: d } } } : {}), ...extra } });
const tmp = () => mkdtempSync(join(tmpdir(), 'dab-'));
function boot(init: any, opts: BridgeOpts = {}, ledger: Ledger | null = new Ledger(tmp())) {
  const b = new Bridge({ identity: ID, allowMock: true, now: 1e12, ...opts }, ledger);
  b.fromClient({ id: 0, method: 'initialize', params: {} }); b.fromAgent({ id: 0, result: init }); return b;
}
const ok = (b: Bridge, id: number, sid: string) => b.fromAgent({ id, result: { sessionId: sid } });
const FP = { allowFirstPrompt: true, promptCert: cert('VERIFIED_APPROX') };
const prompt = (id: number, sid: string, blocks: any[]): Msg => ({ id, method: 'session/prompt', params: { sessionId: sid, prompt: blocks } });
const txt = (t: string) => ({ type: 'text', text: t });

test('T01 v1/v2 capability paths are distinct; wrong-shape never counts', () => {
  assert.deepEqual(detectSystemPrompt(V1).methods, ['session/new', 'session/load', 'session/resume']);
  assert.deepEqual(detectSystemPrompt(V2).methods, ['session/new', 'session/resume']);
  assert.equal(detectSystemPrompt(V1NONE).advertised, false);
  assert.equal(detectSystemPrompt({ protocolVersion: 1, capabilities: { session: { systemPrompt: {} } } }).advertised, false);
});

test('T04 native append payload, no override, DTO stripped, other _meta kept, ledger has digests only', () => {
  const dir = tmp(); const b = boot(V1, { certNative: cert('VERIFIED_ROUTED') }, new Ledger(dir));
  const m = setupMsg(1, dto('sup', 'ROLE-SUP-BODY')); m.params._meta.keep = 1;
  const p = b.fromClient(m).forward[0]!.params;
  assert.deepEqual(p.systemPrompt, { mode: 'append', content: [{ type: 'text', text: 'ROLE-SUP-BODY' }] });
  assert.deepEqual(p._meta, { keep: 1 });
  ok(b, 1, 'n1');
  assert.ok(!readFileSync(join(dir, 'ledger.jsonl'), 'utf8').includes('ROLE-SUP-BODY'), 'T19: body never persisted');
  assert.equal(new Ledger(dir).get('n1')!.state, 'DELIVERED');
});

test('T04/B10 native not advertised => nothing sent, explicit error, no silent fallback', () => {
  const r = boot(V1NONE, { certNative: cert('VERIFIED_ROUTED') }).fromClient(setupMsg(1, dto('sup', 'X')));
  assert.equal(r.forward.length, 0); assert.ok(r.reply[0]!.error);
});

test('T01 v2 session/load never receives systemPrompt', () => {
  const b = boot(V2, { certNative: cert('VERIFIED_ROUTED') });
  const r = b.fromClient(setupMsg(2, dto('sup', 'X'), 'session/load', { sessionId: 'old' }));
  assert.equal(r.forward.length, 1); assert.equal(r.forward[0]!.params.systemPrompt, undefined);   // unknown binding: no injection at all
  const n = b.fromClient(setupMsg(3, dto('sup', 'X'), 'session/new')).forward[0]!; assert.equal(n.params.systemPrompt.mode, 'append');   // v2 new is native
});

test('T03/T22 no profile => same object forwarded (byte-identical passthrough)', () => {
  const b = boot(V1, { certNative: cert('VERIFIED_ROUTED') });
  const m: Msg = { jsonrpc: '2.0', id: 5, method: 'session/new', params: { cwd: 'C:/x', mcpServers: [], _meta: { other: 1 } } };
  assert.equal(b.fromClient(m).forward[0], m);
});

test('intake: empty/oversize/JP-quotes', () => {
  assert.throws(() => intake(dto('a', '   ')), { code: 'EMPTY_BODY' });
  assert.throws(() => intake(dto('a', 'x'.repeat(65 * 1024))), { code: 'OVER_LIMIT' });
  assert.equal(intake(dto('a', '役割 "q" $(x) `y` C:\\a b'))!.bytes > 0, true);
  assert.throws(() => intake(dto('a', 'x'.repeat(11)), 10), { code: 'OVER_LIMIT' });
});

test('T06 first-prompt: composed once, original blocks kept, then untouched', () => {
  const b = boot(V1NONE, FP);
  b.fromClient(setupMsg(1, dto('rev', 'ROLE-REV'))); ok(b, 1, 'n1');
  const att = { type: 'resource_link', uri: 'file:///a', name: 'a' };
  const pr = b.fromClient(prompt(2, 'n1', [txt('hello'), att])).forward[0]!.params.prompt;
  assert.equal(pr.length, 3); assert.match(pr[0].text, /<dab_role_contract>\nROLE-REV/); assert.deepEqual(pr.slice(1), [txt('hello'), att]);
  b.fromAgent({ id: 2, result: { stopReason: 'end_turn' } });
  assert.equal(b.fromClient(prompt(3, 'n1', [txt('again')])).forward[0]!.params.prompt.length, 1);
});

test('first-prompt defers a /command prompt and composes on the next ordinary prompt', () => {
  const b = boot(V1NONE, FP); b.fromClient(setupMsg(1, dto('a', 'R'))); ok(b, 1, 's');
  const slash = prompt(2, 's', [txt('/compact')]);
  assert.equal(b.fromClient(slash).forward[0], slash);
  assert.equal(b.fromClient(prompt(3, 's', [txt('go')])).forward[0]!.params.prompt.length, 2);
});

test('consent: allowFirstPrompt=false (default) => loud error, never a silent role-less session', () => {
  const r = boot(V1NONE, { promptCert: cert('VERIFIED_APPROX') }).fromClient(setupMsg(1, dto('a', 'R')));
  assert.equal(r.forward.length, 0); assert.match(r.reply[0]!.error!.message, /FEATURE_UNAVAILABLE/);
});

test('DAB_NOT_INITIALIZED: profile before initialize completes', () => {
  const b = new Bridge({ ...FP, identity: ID, allowMock: true }, new Ledger(tmp()));
  assert.match(b.fromClient(setupMsg(1, dto('a', 'R'))).reply[0]!.error!.message, /DAB_NOT_INITIALIZED/);
});

test('T12 disconnect during first prompt => AMBIGUOUS persisted; restart reads AMBIGUOUS; no re-injection', () => {
  const dir = tmp(); const b = boot(V1NONE, FP, new Ledger(dir)); b.fromClient(setupMsg(1, dto('a', 'R'))); ok(b, 1, 's');
  b.fromClient(prompt(2, 's', [txt('go')])); b.onDisconnect();
  const l2 = new Ledger(dir); assert.equal(l2.get('s')!.state, 'AMBIGUOUS');
  const b2 = boot(V1NONE, FP, l2);
  const r = b2.fromClient(setupMsg(9, dto('a', 'R'), 'session/load', { sessionId: 's' }));
  assert.equal(r.forward.length, 1); assert.equal(b2.pending.size > 0, true);
  ok(b2, 9, 's'); assert.equal(b2.fromClient(prompt(10, 's', [txt('x')])).forward[0]!.params.prompt.length, 1);
});

test('crash mid-send is read as AMBIGUOUS even if no disconnect hook ran', () => {
  const dir = tmp(); const l = new Ledger(dir); l.bind('s', 'd', 'FIRST_PROMPT', 'SENDING');
  assert.equal(new Ledger(dir).get('s')!.state, 'AMBIGUOUS');
});

test('persistence: undelivered BOUND survives restart and is delivered after load; DELIVERED is not repeated', () => {
  const dir = tmp(); const b = boot(V1NONE, FP, new Ledger(dir)); b.fromClient(setupMsg(1, dto('a', 'R'))); ok(b, 1, 's');
  const b2 = boot(V1NONE, FP, new Ledger(dir));
  b2.fromClient(setupMsg(2, dto('a', 'R'), 'session/load', { sessionId: 's' })); b2.fromAgent({ id: 2, result: {} });
  const p = b2.fromClient(prompt(3, 's', [txt('hi')])); assert.equal(p.forward[0]!.params.prompt.length, 2); b2.fromAgent({ id: 3, result: { stopReason: 'end_turn' } });
  const b3 = boot(V1NONE, FP, new Ledger(dir));
  b3.fromClient(setupMsg(4, dto('a', 'R'), 'session/load', { sessionId: 's' })); b3.fromAgent({ id: 4, result: {} });
  assert.equal(b3.fromClient(prompt(5, 's', [txt('hi')])).forward[0]!.params.prompt.length, 1);
});

test('T08 four roles same cwd: each gets only its own role', () => {
  const b = boot(V1, { certNative: cert('VERIFIED_ROUTED') });
  const sent = ['sup', 'imp', 'rev', 'asst'].map((r, i) => b.fromClient(setupMsg(10 + i, dto(r, `MARK-${r}`))).forward[0]!.params.systemPrompt.content[0].text);
  assert.deepEqual(sent, ['sup', 'imp', 'rev', 'asst'].map((r) => `MARK-${r}`));
});

test('T09/T15 load with a different profile digest is ignored (existing role stays fixed)', () => {
  const b = boot(V1NONE, FP); b.fromClient(setupMsg(1, dto('a', 'ONE'))); ok(b, 1, 's');
  const r = b.fromClient(setupMsg(2, dto('a', 'TWO'), 'session/load', { sessionId: 's' }));
  assert.equal(r.forward.length, 1); assert.equal(r.forward[0]!.params.systemPrompt, undefined);
  assert.ok(b.events.some((e) => e.ev === 'profile_changed_ignored'));
});

test('T10 existing session with unknown binding => no injection', () => {
  const b = boot(V1NONE, FP);
  const r = b.fromClient(setupMsg(2, dto('a', 'X'), 'session/load', { sessionId: 'never-seen' }));
  assert.equal(r.forward.length, 1); assert.equal(r.forward[0]!.params._meta, undefined); assert.equal(r.reply.length, 0);
  assert.ok(b.events.some((e) => e.ev === 'route' && e.route === 'NONE'));
});

test('T13/T21 cancel, close and unknown methods are forwarded as the same objects', () => {
  const b = boot(V1, { certNative: cert('VERIFIED_ROUTED') });
  for (const m of [{ method: 'session/cancel', params: { sessionId: 's' } }, { id: 7, method: 'session/close', params: { sessionId: 's' } }, { id: 8, method: '_vendor/x', params: { a: [1, 2] } }] as Msg[]) assert.equal(b.fromClient(m).forward[0], m);
});

test('T18 corrupt ledger => profile sessions refused (fail-closed), profile-less traffic unaffected', () => {
  const dir = tmp(); const l = new Ledger(dir); l.bind('s', 'd', 'FIRST_PROMPT', 'BOUND'); appendFileSync(l.file, '{not json\n');
  const b = boot(V1NONE, FP, new Ledger(dir));
  assert.match(b.fromClient(setupMsg(1, dto('a', 'R'))).reply[0]!.error!.message, /ledger corrupt/);
  const plain = setupMsg(2, null); assert.equal(b.fromClient(plain).forward[0], plain);
  assert.equal(ledgerSummary(dir).ok, false);
});

test('T18b stale binding with a different digest in the ledger is corruption, never revived', () => {
  const dir = tmp(); const l = new Ledger(dir); l.bind('s', 'd1', 'FIRST_PROMPT', 'BOUND'); l.bind('s', 'd2', 'FIRST_PROMPT', 'BOUND');
  assert.equal(ledgerSummary(dir).ok, false);
});

test('B08 deliveryOwner=external: DAB injects 0, passthrough, warning logged', () => {
  const b = boot(V1NONE, { ...FP, deliveryOwner: 'external' }); const r = b.fromClient(setupMsg(1, dto('a', 'R')));
  assert.equal(r.forward.length, 1); assert.equal(r.forward[0]!.params._meta, undefined); ok(b, 1, 's');
  const p = prompt(2, 's', [txt('x')]); assert.equal(b.fromClient(p).forward[0], p);
  assert.ok(b.events.some((e) => e.warn === true));
});

test('T05/T11 hook adapter: unregistered => no-op; registered => once (route stays off in config)', () => {
  const b = boot(V1NONE, { allowHook: true, hookCert: cert('VERIFIED_APPROX') });
  assert.equal(b.hook({ session_id: 'ghost', hook_event_name: 'UserPromptSubmit' }), null);
  b.fromClient(setupMsg(1, dto('sup', 'HOOKROLE'))); ok(b, 1, 'h1');
  assert.equal(b.hook({ session_id: 'other', hook_event_name: 'UserPromptSubmit' }), null);
  assert.equal((b.hook({ session_id: 'h1', hook_event_name: 'UserPromptSubmit' }) as any).hookSpecificOutput.additionalContext, 'HOOKROLE');
  assert.equal(b.hook({ session_id: 'h1', hook_event_name: 'UserPromptSubmit' }), null);
});

const base = { profile: intake(dto('a', 'x')), caps: detectSystemPrompt(V1), identity: ID, allowMock: true, now: 1e12 };
test('B01 advertised only => plan, no silent use', () => { assert.equal(selectRoute({ ...base }).route, 'NATIVE_UNCERTIFIED_PLAN'); });
test('B02 agent native, client does not send => DAB native route remains', () => { assert.equal(selectRoute({ ...base, certNative: cert('VERIFIED_ROUTED') }).route, 'NATIVE'); });
test('B03 agent unsupported => certified approximation, no fake advertise', () => { assert.equal(selectRoute({ ...base, caps: detectSystemPrompt(V1NONE), ...FP, clientSendsNative: true }).route, 'FIRST_PROMPT'); });
test('B04 routed cert => hook/first-prompt zero', () => { assert.equal(selectRoute({ ...base, certNative: cert('VERIFIED_ROUTED'), ...FP, allowHook: true, hookCert: cert('VERIFIED_APPROX') }).route, 'NATIVE'); });
test('B05 direct cert + client native => BYPASS_NATIVE', () => { assert.equal(selectRoute({ ...base, certNative: cert('VERIFIED_DIRECT'), clientSendsNative: true }).route, 'BYPASS_NATIVE'); });
test('B06 one feature bypassed, other stays ACTIVE', () => {
  const r = retirementStatus({ features: { profile: { native: { state: 'VERIFIED_DIRECT' } }, usage: { needed: true } }, directRouteProven: true });
  assert.equal(r.features.usage, 'ACTIVE'); assert.equal(r.overall, 'PARTIAL_NOOP');
});
test('B07 identity change revokes; mock cert invalid for real ledger', () => {
  assert.equal(certValid(cert('VERIFIED_ROUTED'), { ...ID, agent: 'mock@2' }, 1e12, { allowMock: true }), false);
  assert.equal(selectRoute({ ...base, allowMock: false, certNative: cert('VERIFIED_ROUTED') }).route, 'NATIVE_UNCERTIFIED_PLAN');
  const dir = tmp(); writeFileSync(join(dir, 'certs.real.json'), JSON.stringify({ profile_native: cert('VERIFIED_ROUTED', 'mock') }));
  assert.throws(() => loadCerts(dir), /mock cert/);
});
test('B09 active session route fixed; new capability only for new setups', () => {
  const b = boot(V1NONE, FP); b.fromClient(setupMsg(1, dto('a', 'T'))); ok(b, 1, 's1');
  b.caps = detectSystemPrompt(V1); b.opts.certNative = cert('VERIFIED_ROUTED');
  assert.equal(b.sessions.get('s1')!.route, 'FIRST_PROMPT');
  assert.equal(b.fromClient(setupMsg(2, dto('b', 'U'))).forward[0]!.params.systemPrompt.mode, 'append');
});
test('B10 reject is distinguishable from ambiguity', () => {
  const b = boot(V1, { certNative: cert('VERIFIED_ROUTED') }); b.fromClient(setupMsg(1, dto('a', 'T'))); b.fromAgent({ id: 1, error: { code: -32602, message: 'bad' } });
  assert.ok(b.events.some((e) => e.ev === 'setup_rejected')); assert.ok(!b.events.some((e) => e.ev === 'ambiguous'));
});
test('B11 reopen unproven => RETIRE_PENDING; candidate until user approves; ADVERTISED never retires', () => {
  const f = { profile: { native: { state: 'VERIFIED_DIRECT' } } };
  assert.equal(retirementStatus({ features: f, directRouteProven: true, directReopenProven: false }).overall, 'RETIRE_PENDING');
  assert.equal(retirementStatus({ features: f, directRouteProven: true }).overall, 'DIRECT_ROUTE_CANDIDATE');
  assert.equal(retirementStatus({ features: { profile: { native: { state: 'ADVERTISED' } } }, directRouteProven: true }).overall, 'ACTIVE');
});
test('B12 DAB exposes no install/reinstall command (usage is read-only by construction)', async () => {
  const lines: string[] = []; await cli(['help'], (s) => lines.push(s));
  assert.ok(!/install/i.test(lines.join('\n').replaceAll('uninstall', '')));
});
test('B13 uninstall plan lists DAB-owned items only, deletes nothing', () => {
  const dir = tmp(); writeFileSync(join(dir, 'x'), '1'); const lines: string[] = [];
  planUninstall({ ledgerDir: dir } as any, (s) => lines.push(s), { configPath: join(dir, 'dab.json') });
  assert.ok(lines.some((l) => l.includes(dir))); assert.ok(lines.some((l) => /Never touched/.test(l))); assert.ok(existsSync(join(dir, 'x')));
});
test('B14 client without direct route => warning, never "switched"', async () => {
  const dir = tmp(); const cfg = join(dir, 'dab.json'); writeFileSync(cfg, JSON.stringify({ ledgerDir: dir })); const lines: string[] = [];
  await cli(['plan', 'retire', '--config', cfg], (s) => lines.push(s));
  assert.ok(lines.some((l) => /automatic switch is NOT available/.test(l))); assert.ok(!lines.some((l) => /switched|migrated/i.test(l)));
});

// ---------- stdio E2E (run.ts + mock agent) ----------
type E2E = { wire: any[]; out: any[]; dir: string; exit: number | null; pid: number | null };
async function e2e(mock: Record<string, string>, cfg: any, certs: any, steps: (w: (m: any) => void, out: any[]) => Promise<void>, extraArgs: string[] = []): Promise<E2E> {
  const dir = tmp(); const log = join(dir, 'wire.jsonl'); const pidf = join(dir, 'pid'); const cfgPath = join(dir, 'dab.json');
  writeFileSync(cfgPath, JSON.stringify({ ledgerDir: join(dir, 'led'), ...cfg })); if (certs) { writeFileSync(join(dir, 'certs-tmp.json'), '{}'); require_mkdir(join(dir, 'led')); writeFileSync(join(dir, 'led', 'certs.real.json'), JSON.stringify(certs)); }
  const p = spawn(process.execPath, [join(here, '../src/transport/run.ts'), '--config', cfgPath, '--', process.execPath, join(here, 'mock-agent.mjs'), ...extraArgs], { env: { ...process.env, MOCK_LOG: log, MOCK_PID_FILE: pidf, ...mock }, stdio: ['pipe', 'pipe', 'inherit'] });
  const out: any[] = []; let buf = ''; p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const w = (m: any) => p.stdin.write(JSON.stringify(m) + '\n');
  await steps(w, out); p.stdin.end(); const exit = await new Promise<number | null>((r) => p.on('exit', r));
  const wire = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return { wire, out, dir, exit, pid: existsSync(pidf) ? Number(readFileSync(pidf, 'utf8')) : null };
}
import { mkdirSync } from 'node:fs'; const require_mkdir = (d: string) => mkdirSync(d, { recursive: true });
const waitFor = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); };
const certReal = { profile_first_prompt: { kind: 'real', state: 'VERIFIED_APPROX', key: { agent: 'mock@1', sha: null }, expiresAt: 2e12 }, profile_native: { kind: 'real', state: 'VERIFIED_ROUTED', key: { agent: 'mock@1', sha: null }, expiresAt: 2e12 } };

test('E2E native: wire carries exactly one systemPrompt, DTO not leaked, UTF-8 intact', async () => {
  const r = await e2e({ MOCK_CAPS: 'v1' }, {}, certReal, async (w, out) => {
    w({ id: 1, method: 'initialize', params: { protocolVersion: 1 } }); await waitFor(() => out.length >= 1);
    w(setupMsg(2, dto('sup', 'E2E-ROLE-日本語'))); await waitFor(() => out.length >= 2);
  });
  const sn = r.wire.find((m) => m.method === 'session/new');
  assert.equal(sn.params.systemPrompt.content[0].text, 'E2E-ROLE-日本語'); assert.equal(sn.params._meta, undefined);
  assert.equal(r.out[1].result.sessionId, 'mock-1');
});

test('E2E first-prompt + T21 permission round trip and streaming pass-through', async () => {
  const r = await e2e({ MOCK_CAPS: 'v1none', MOCK_PERM: '1' }, { allowFirstPrompt: true }, certReal, async (w, out) => {
    w({ id: 1, method: 'initialize', params: {} }); await waitFor(() => out.length >= 1);
    w(setupMsg(2, dto('rev', 'FP-ROLE'))); await waitFor(() => out.length >= 2);
    w(prompt(3, 'mock-1', [txt('hello')])); await waitFor(() => out.some((m) => m.method === 'session/request_permission'));
    w({ jsonrpc: '2.0', id: 'perm-1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }); await waitFor(() => out.some((m) => m.id === 3));
  });
  const pr = r.wire.find((m) => m.method === 'session/prompt');
  assert.equal(pr.params.prompt.length, 2); assert.match(pr.params.prompt[0].text, /FP-ROLE/);
  assert.ok(r.out.some((m) => m.method === 'session/update')); assert.equal(r.out.find((m) => m.id === 3).result.stopReason, 'end_turn');
  assert.ok(r.wire.some((m) => m.id === 'perm-1' && m.result), 'client response reached agent unchanged');
});

test('T20 agent process is gone after the client closes stdin', async () => {
  const r = await e2e({ MOCK_CAPS: 'v1' }, {}, null, async (w, out) => { w({ id: 1, method: 'initialize', params: {} }); await waitFor(() => out.length >= 1); });
  assert.equal(r.exit, 0); await new Promise((x) => setTimeout(x, 300));
  let alive = true; try { process.kill(r.pid!, 0); } catch { alive = false; } assert.equal(alive, false);
});

test('S11 agent sha256 pin mismatch => refuses to start (exit 3), agent never launched', async () => {
  const r = await e2e({ MOCK_CAPS: 'v1' }, { agent: { exe: process.execPath, sha256: '0'.repeat(64) } }, null, async () => {});
  assert.equal(r.exit, 3); assert.equal(r.pid, null);
});
