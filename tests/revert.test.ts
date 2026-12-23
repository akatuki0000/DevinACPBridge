// Message rewind: proxy bookkeeping (pure) and the plugin-side provider wrapper (fake inner connection). No Devin, no model turns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { Bridge } from '../src/transport/bridge.ts';
import { Ledger } from '../src/state/ledger.ts';
import { redactForTrace } from '../src/transport/run.ts';
import { createRevertSupport } from '../plugin/server/revert.ts';

const MARK = 'cognition.ai/clientMessageId';
const INIT = { protocolVersion: 1, agentCapabilities: { _meta: { 'cognition.ai/revert': true }, sessionCapabilities: {} } };
const CERT = { kind: 'real', state: 'VERIFIED_APPROX', key: { a: '1' }, expiresAt: 2e12 } as const;
const role = { dab: { profile: { schemaVersion: 1, clientAgentId: 'x', instruction: 'ROLE' } } };
const setup = (method: string, sid?: string) => ({ id: 1, method, params: { cwd: 'C:/x', mcpServers: [], ...(sid ? { sessionId: sid } : {}), _meta: structuredClone(role) } });
const prompt = (id: number, text = 'go') => ({ id, method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text }] } });
function boot(ledger: Ledger, allowRevert = true, init: any = INIT) {
  const b = new Bridge({ allowRevert, allowFirstPrompt: true, promptCert: CERT, identity: { a: '1' }, now: 1e12 }, ledger);
  const f = b.fromClient({ id: 0, method: 'initialize', params: { clientCapabilities: {} } }).forward[0]!; b.fromAgent({ id: 0, result: init }); return { b, f };
}
function turn(b: Bridge, id: number, step: string) {
  const o = b.fromClient(prompt(id)); const mark = o.reply[0]?.params.id; const r = b.fromAgent({ id, result: { stopReason: 'end_turn', _meta: { 'cognition.ai/userMessageId': step } } });
  return { o, mark, r };
}
const DIGEST = (() => { const l = new Ledger(mkdtempSync(join(tmpdir(), 'dab-rev-'))); const { b } = boot(l); b.fromClient(setup('session/new')); b.fromAgent({ id: 1, result: { sessionId: 's' } }); return l.get('s')!.digest; })();
/** Answer an execute and the proxy's own check of what is left. */
function finish(b: Bridge, id: number, left: string[]) {
  const q = b.fromAgent({ id, result: {} }); assert.equal(q.forward.length, 0, 'success is not reported before the check'); assert.equal(q.reply[0]!.method, '_cognition.ai/revert/listSteps');
  return b.fromAgent({ id: q.reply[0]!.id, result: { steps: left.map((stepId) => ({ kind: 'prompt', stepId })) } }).forward[0]!;
}
const fresh = () => new Ledger(mkdtempSync(join(tmpdir(), 'dab-rev-')));

test('off by default: nothing is declared, marked or accepted', () => {
  const { b, f } = boot(fresh(), false); assert.deepEqual(f.params.clientCapabilities, {});
  b.fromClient(setup('session/new')); assert.equal(b.fromAgent({ id: 1, result: { sessionId: 's' } }).forward.length, 1);
  assert.equal(b.fromClient(prompt(2)).reply.length, 0);
  assert.match(b.fromClient({ id: 9, method: '_dab/revert', params: { stepId: 'x' } }).reply[0]!.error!.message, /not available/);
});

test('declares support, marks every block, links the mark to the Devin step', () => {
  const { b, f } = boot(fresh()); assert.equal(f.params.clientCapabilities._meta['cognition.ai/revert'], true);
  assert.deepEqual(b.fromClient(setup('session/new')).reply.map((m) => m.method), ['_dab/ready'], 'announced before any replay'); b.fromAgent({ id: 1, result: { sessionId: 's' } });
  const t = turn(b, 2, 'st1'); const blocks = t.o.forward[0]!.params.prompt;
  assert.equal(blocks.length, 2); assert.ok(blocks.every((x: any) => x._meta[MARK] === t.mark));
  assert.deepEqual(t.r.forward[0]!.params, { id: t.mark, stepId: 'st1' }); assert.equal(t.r.forward.length, 2);
});

test('rewinding past the role re-arms it for the next prompt; rewinding after it does not; a failed rewind keeps it armed', () => {
  const l = fresh(); const { b } = boot(l); b.fromClient(setup('session/new')); b.fromAgent({ id: 1, result: { sessionId: 's' } });
  turn(b, 2, 'st1'); turn(b, 3, 'st2');
  const rev = (id: number, stepId: string, scope = 'conversation') => b.fromClient({ id, method: '_dab/revert', params: { stepId, scope } });
  const a = rev(4, 'st2'); assert.deepEqual(a.forward[0]!.params, { sessionId: 's', stepId: 'st2', skipFileUndo: true }); assert.equal(l.get('s')!.state, 'DELIVERED'); assert.ok(finish(b, 4, ['st1']).result);
  assert.equal(rev(5, 'st1', 'both').forward[0]!.params.skipFileUndo, false); assert.equal(l.get('s')!.state, 'BOUND');
  b.fromAgent({ id: 5, error: { code: -1, message: 'no' } }); assert.equal(l.get('s')!.state, 'BOUND', 'Devin may have rewound before failing');
  assert.match(b.fromClient(prompt(7)).reply.at(-1)!.error!.message, /reload the agent/);           // never continue without the role in this process
  const next = boot(l).b; next.fromClient(setup('session/load', 's')); next.fromAgent({ id: 1, result: {} });
  assert.match(JSON.stringify(next.fromClient(prompt(8)).forward[0]!.params.prompt), /dab_role_contract/);
});

test('replay after a restart: marks and step ids are recovered, including the role step', () => {
  const l = fresh(); l.bind('s', DIGEST, 'FIRST_PROMPT', 'DELIVERED'); const { b } = boot(l);
  b.fromClient(setup('session/load', 's'));
  const chunk = (text: string, mark: string | null, stepId: string) => b.fromAgent({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text, ...(mark ? { _meta: { [MARK]: mark } } : {}) }, _meta: { [MARK]: stepId } } } }).forward;
  const c = chunk('<dab_role_contract>\nR', 'm1', 'st1'); assert.deepEqual(c[0]!.params, { id: 'm1', stepId: 'st1' }); assert.equal(c[1]!.params.update.messageId, 'm1');
  assert.equal(chunk('x', null, 'st2')[1]!.params.update.messageId, 'st2'); b.fromAgent({ id: 1, result: null });
  b.fromClient({ id: 2, method: '_dab/revert', params: { stepId: 'st2' } }); assert.equal(l.get('s')!.state, 'DELIVERED'); finish(b, 2, ['st1']);
  b.fromClient({ id: 3, method: '_dab/revert', params: { stepId: 'st1' } }); assert.equal(l.get('s')!.state, 'BOUND');
});

test('provider wrapper: capability, message id, token and the revert request', async () => {
  const { transformer, wrap } = createRevertSupport(); let fire: (e: any) => void = () => {}; const sent: any[] = [], got: any[] = [];
  const reg = wrap({ id: 'p', label: 'P', connect: async () => ({ version: 1, capabilities: ['session.configure'], send: async (i: any) => { sent.push(i); }, onEvent: (f: any) => { fire = f; return () => {}; }, close: async () => {} }) } as any);
  const c = await reg.connect({ versions: [1], capabilities: ['session.revert.conversation', 'session.revert.both'] }); c.onEvent((e) => got.push(e));
  const say = (method: string, params: any) => transformer.notification!({ method, params }, { sessionId: 'b' });
  say('_dab/ready', {}); fire({ type: 'session.opened', sessionId: 'b', capabilities: ['x'] });
  assert.deepEqual(got[0].capabilities, ['x', 'session.revert.conversation', 'session.revert.both']);
  fire({ type: 'timeline.item', sessionId: 'b', item: { type: 'user_message', id: 'c1', clientMessageId: 'c1', text: 't' } }); fire({ type: 'session.turn', sessionId: 'b' });
  assert.equal(got.length, 1, 'held until the proxy names the prompt');
  say('_dab/prompt', { id: 'm1' }); assert.deepEqual(got.slice(1).map((e) => e.type), ['timeline.item', 'session.turn']); assert.equal(got[1].item.messageId, 'm1');
  say('_dab/step', { id: 'm1', stepId: 'st1' }); assert.equal(got[3].item.revertToken, 'st1'); assert.equal(got[3].item.text, 't');
  await c.send({ type: 'session.revert', requestId: 'r', sessionId: 'b', token: 'st1', scope: 'conversation' });
  assert.deepEqual(sent[0], { type: 'session.configure', requestId: 'r', sessionId: 'b', changes: { settings: { 'dab.revert': { stepId: 'st1', scope: 'conversation' } } } });
  const asked: any[] = []; const ctx: any = { request: async (m: string, p: any) => { asked.push([m, p]); return {}; } };
  assert.equal(await transformer.configure!({ target: 'setting', id: 'dab.revert', value: { stepId: 'st1' } }, ctx), 'handled'); assert.equal(asked[0][0], '_dab/revert');
  assert.equal(await transformer.configure!({ target: 'model', value: 'm' }, ctx), 'pass');
  await c.send({ type: 'session.revert', requestId: 'f', sessionId: 'b', token: 'st1', scope: 'files' }); assert.equal(got.at(-1).type, 'request.failed');
});

test('a late stepsUpdated never links a prompt to an older step; a cancelled prompt without an id gets no token', () => {
  const { b } = boot(fresh()); b.fromClient(setup('session/new')); b.fromAgent({ id: 1, result: { sessionId: 's' } });
  b.fromClient(prompt(2)); assert.equal(b.fromAgent({ id: 2, result: { stopReason: 'cancelled' } }).forward.length, 1);
  const mark = b.fromClient(prompt(3)).reply[0]!.params.id;
  assert.equal(b.fromAgent({ method: '_cognition.ai/revert/stepsUpdated', params: { sessionId: 's', steps: [{ kind: 'prompt', stepId: 'st1' }] } }).forward.length, 1);
  assert.deepEqual(b.fromAgent({ id: 3, result: { stopReason: 'end_turn', _meta: { 'cognition.ai/userMessageId': 'st2' } } }).forward[0]!.params, { id: mark, stepId: 'st2' });
});

test('rewind is refused when the role could not be restored (changed or missing profile), while a turn runs, and with several sessions', () => {
  const l = fresh(); l.bind('s', DIGEST, 'FIRST_PROMPT', 'DELIVERED'); const rev = (b: Bridge) => b.fromClient({ id: 9, method: '_dab/revert', params: { stepId: 'st1' } });
  const changed = setup('session/load', 's'); changed.params._meta.dab.profile.instruction = 'ROLE2';
  for (const load of [changed, { id: 1, method: 'session/load', params: { sessionId: 's' } }]) { const { b } = boot(l); b.fromClient(load as any); b.fromAgent({ id: 1, result: {} }); const r = rev(b); assert.match(r.reply[0]!.error!.message, /profile changed/); assert.equal(r.forward.length, 0); assert.equal(l.get('s')!.state, 'DELIVERED'); }
  const { b } = boot(l); b.fromClient(setup('session/load', 's')); b.fromAgent({ id: 1, result: {} }); b.fromClient(prompt(2)); assert.match(rev(b).reply[0]!.error!.message, /still running/);
  const two = boot(fresh()).b; for (const s of ['a', 'b']) { two.fromClient({ id: 1, method: 'session/new', params: {} }); two.fromAgent({ id: 1, result: { sessionId: s } }); } assert.match(rev(two).reply[0]!.error!.message, /not available/);
});

test('trace never contains step summaries or replayed text', () => {
  for (const m of [{ method: '_cognition.ai/revert/stepsUpdated', params: { steps: [{ summary: 'SECRET' }] } }, { method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: { text: 'SECRET' } } } }]) assert.ok(!/SECRET/.test(JSON.stringify(redactForTrace(m))));
});

test('provider wrapper: a refused prompt or a second message releases the hold', async () => {
  const { transformer, wrap } = createRevertSupport(); let fire: (e: any) => void = () => {}; const got: any[] = [];
  const c = await wrap({ id: 'p', label: 'P', connect: async () => ({ version: 1, capabilities: [], send: async () => {}, onEvent: (f: any) => { fire = f; return () => {}; }, close: async () => {} }) } as any).connect({ versions: [1], capabilities: [] }); c.onEvent((e) => got.push(e));
  const say = (method: string, params: any) => transformer.notification!({ method, params }, { sessionId: 'b' }); const msg = (id: string) => fire({ type: 'timeline.item', sessionId: 'b', item: { type: 'user_message', id, clientMessageId: id, text: id } });
  say('_dab/ready', {}); msg('c1'); say('_dab/prompt', {}); assert.equal(got.length, 1);
  msg('c2'); msg('c3'); say('_dab/prompt', { id: 'm3' }); assert.deepEqual(got.map((e) => [e.item.id, e.item.messageId]), [['c1', undefined], ['c2', undefined], ['c3', 'm3']]);
});

test('a rewind Devin reports as done is checked against the messages that are left', () => {
  const run = (left: string[]) => { const { b } = boot(fresh()); b.fromClient(setup('session/new')); b.fromAgent({ id: 1, result: { sessionId: 's' } }); ['a', 'b', 'c'].forEach((s, i) => turn(b, i + 2, s)); b.fromClient({ id: 9, method: '_dab/revert', params: { stepId: 'c' } }); return finish(b, 9, left); };
  assert.ok(run(['a', 'b']).result); assert.ok(run(['a', 'x', 'b']).result, 'ids we never linked are ignored');
  for (const bad of [['a', 'b', 'c'], ['a'], ['b', 'a'], []]) assert.match(run(bad).error!.message, /does not match/);
});

/** A fake adapter under the wrapper: records inputs, lets the test decide when the real close/open happen. */
async function rig(filled = true) {
  const { transformer, wrap } = createRevertSupport(); let fire: (e: any) => void = () => {}; const sent: any[] = [], got: any[] = [];
  const c = await wrap({ id: 'p', label: 'P', connect: async () => ({ version: 1, capabilities: [], send: async (i: any) => { sent.push(i); }, onEvent: (f: any) => { fire = f; return () => {}; }, close: async () => {} }) } as any).connect({ versions: [1], capabilities: ['session.revert.conversation'] });
  c.onEvent((e) => got.push(e)); const H = { version: 1, data: 'native' }; const say = (sid: string, m: string, params: any) => transformer.notification!({ method: m, params }, { sessionId: sid });
  const user = (sid: string, id: string) => { say(sid, '_dab/step', { id, stepId: 'st-' + id }); fire({ type: 'timeline.item', sessionId: sid, item: { type: 'user_message', id: 'i' + id, messageId: id, text: id } }); };
  const opened = (sid: string, requestId: string) => { fire({ type: 'session.opened', requestId, sessionId: sid, capabilities: ['x'], restoration: 'core', persistence: H, cwd: 'C:/x' }); fire({ type: 'session.config', sessionId: sid, config: { v: 1 } }); fire({ type: 'session.ready', requestId, sessionId: sid }); };
  say('one', '_dab/ready', {}); if (filled) { user('one', 'a'); user('one', 'b'); user('one', 'c'); opened('one', 'o1'); }
  const rewind = async (token = 'st-c') => { await c.send({ type: 'session.revert', requestId: 'r', sessionId: 'one', token, scope: 'conversation' }); fire({ type: 'request.completed', requestId: 'r' }); };
  const open = () => c.send({ type: 'session.open', requestId: 'o2', sessionId: 'two', config: { cwd: 'C:/x' }, persistence: H, history: 'replay' } as any);
  const tick = () => new Promise((r) => setTimeout(r, 0)); const since = () => got.splice(0);
  const closed = (error?: string) => { const requestId = sent.filter((i) => i.type === 'session.close').at(-1).requestId; fire(error ? { type: 'request.failed', requestId, error: { message: error } } : { type: 'request.completed', requestId }); };
  return { H, closed, c, fire, sent, got, say, user, opened, rewind, open, tick, since };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ask = (id: string) => ({ type: 'session.prompt', sessionId: 'two', prompt: { clientMessageId: id } }) as any;

test('reopen behind the scenes: close and open are answered at once; the real open waits for the real close; queued input keeps its order', async () => {
  const r = await rig(); await r.rewind(); r.since();
  await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); assert.deepEqual(r.since().map((e) => e.type), ['session.closed', 'request.completed']);
  await r.open(); const shown = r.since(); assert.deepEqual(shown.map((e) => e.type), ['session.opened', 'session.config', 'timeline.item', 'timeline.item', 'session.ready']);
  assert.deepEqual(shown.filter((e) => e.item).map((e) => [e.item.messageId, e.item.revertToken]), [['a', 'st-a'], ['b', 'st-b']]); assert.ok(shown.every((e) => e.sessionId === 'two')); assert.equal(shown[0].requestId, 'o2');
  await r.c.send(ask('p1')); await r.c.send(ask('p2')); await r.tick(); assert.ok(!r.sent.some((i) => i.type === 'session.open'), 'two processes must never hold one Devin session');
  r.fire({ type: 'session.closed', sessionId: 'one' }); r.closed(); await r.tick(); assert.equal(r.sent.at(-1).type, 'session.open'); assert.equal(r.since().length, 0);
  r.say('two', '_dab/ready', {}); r.user('two', 'a'); r.user('two', 'b'); r.opened('two', 'o2'); void r.c.send(ask('p3')); await r.tick();
  assert.deepEqual(r.sent.filter((i) => i.type === 'session.prompt').map((i) => i.prompt.clientMessageId), ['p1', 'p2', 'p3']); assert.ok(!r.since().some((e) => ['session.opened', 'session.ready', 'timeline.item'].includes(e.type)), 'nothing is shown twice');
});

test('reopen behind the scenes: a failure or a mismatch ends the session visibly, fails queued input, and the later close is answered', async () => {
  for (const how of ['failed', 'mismatch']) {
    const r = await rig(); await r.rewind(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); await r.open(); await r.c.send(ask('p1')); r.closed(); await r.tick(); r.since();
    if (how === 'failed') { const fail = () => r.fire({ type: 'request.failed', requestId: 'o2', error: { message: 'boom' } }); fail(); assert.equal(r.since().length, 0, 'one silent retry'); await wait(1100); assert.equal(r.sent.at(-1).type, 'session.open'); fail(); } else { r.user('two', 'a'); r.user('two', 'b'); r.user('two', 'c'); r.opened('two', 'o2'); }
    const e = r.since(); assert.equal(e[0].type, 'session.runtime_failed'); assert.match(e[0].error.message, /Reload the agent/); assert.equal(e[1].result.type, 'failed'); assert.ok(!r.sent.some((i) => i.type === 'session.prompt'));
    await r.c.send({ type: 'session.close', requestId: 'c2', sessionId: 'two' }); assert.deepEqual(r.since().map((x) => x.type), ['session.closed', 'request.completed']);
  }
});

test('ordinary path when anything is unknown: no rewind, unknown target, or a failed rewind', async () => {
  for (const prep of [async () => {}, async (r: any) => r.rewind('st-?'), async (r: any) => { await r.c.send({ type: 'session.revert', requestId: 'r', sessionId: 'one', token: 'st-c', scope: 'conversation' }); r.fire({ type: 'request.failed', requestId: 'r', error: { message: 'no' } }); }]) {
    const r = await rig(); await prep(r); r.since(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); assert.equal(r.since().length, 0); assert.equal(r.sent.at(-1).type, 'session.close'); await r.open(); assert.equal(r.since().length, 0); assert.equal(r.sent.at(-1).type, 'session.open');
  }
});

test('reopen behind the scenes: a close that fails is retried; the new process is never started while the old one may live', async () => {
  const r = await rig(); await r.rewind(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); await r.open(); r.since();
  const n = () => r.sent.filter((i) => i.type === 'session.close').length; assert.equal(n(), 1); r.closed('taskkill'); await wait(1100); assert.equal(n(), 2);
  r.closed('taskkill'); await wait(3100); assert.equal(n(), 3); r.closed('taskkill'); await r.tick();
  assert.ok(!r.sent.some((i) => i.type === 'session.open')); assert.match(r.since()[0].error.message, /did not end: taskkill/);
  // the reload that follows must end the old process first, too
  await r.c.send({ type: 'session.close', requestId: 'c2', sessionId: 'two' }); void r.c.send({ type: 'session.open', requestId: 'o3', sessionId: 'three', config: { cwd: 'C:/x' }, persistence: r.H, history: 'replay' } as any); await r.tick();
  assert.equal(n(), 4); assert.ok(!r.sent.some((i) => i.type === 'session.open')); r.closed(); await r.tick(); assert.equal(r.sent.at(-1).requestId, 'o3');
});

test('reopen behind the scenes: after a mismatch, a reload waits until the mismatching process has ended', async () => {
  const r = await rig(); await r.rewind(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); await r.open(); r.closed(); await r.tick();
  r.user('two', 'a'); r.opened('two', 'o2'); await r.tick(); await r.c.send({ type: 'session.close', requestId: 'c2', sessionId: 'two' });
  void r.c.send({ type: 'session.open', requestId: 'o3', sessionId: 'three', config: { cwd: 'C:/x' }, persistence: r.H, history: 'replay' } as any); await r.tick(); assert.equal(r.sent.at(-1).type, 'session.close'); assert.equal(r.sent.at(-1).sessionId, 'two');
  r.closed(); await r.tick(); assert.equal(r.sent.at(-1).requestId, 'o3');
});

test('reopen behind the scenes: closing while it is still opening is answered at once and the half-open process is ended before the next open', async () => {
  const r = await rig(); await r.rewind(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); await r.open(); r.closed(); await r.tick(); await r.c.send(ask('p1')); r.since();
  await r.c.send({ type: 'session.close', requestId: 'c2', sessionId: 'two' }); assert.deepEqual(r.since().map((e) => e.type), ['session.prompt_result', 'session.closed', 'request.completed']);
  void r.c.send({ type: 'session.open', requestId: 'o3', sessionId: 'three', config: { cwd: 'C:/x' }, persistence: r.H, history: 'replay' } as any); await r.tick(); assert.equal(r.sent.at(-1).requestId, 'o2', 'the adapter cannot close a session it is still loading');
  r.opened('two', 'o2'); await r.tick(); assert.equal(r.sent.at(-1).type, 'session.close'); r.closed(); await r.tick(); assert.equal(r.sent.at(-1).requestId, 'o3'); assert.equal(r.since().length, 0);
});

test('reopen behind the scenes: a kept message without text (image only) is not a mismatch', async () => {
  const r = await rig(); await r.rewind(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); await r.open(); r.closed(); await r.tick(); r.since();
  r.say('two', '_dab/step', { id: 'a', stepId: 'st-a' }); r.user('two', 'b'); r.opened('two', 'o2'); assert.ok(!r.since().some((e) => e.type === 'session.runtime_failed'));
});

test('reopen behind the scenes: an image-only message known only from the reloaded history is not a mismatch', async () => {
  const r = await rig(false); r.user('one', 'a'); r.say('one', '_dab/step', { id: 'img', stepId: 'st-img' }); r.user('one', 'c'); r.opened('one', 'o1');
  await r.rewind(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); await r.open(); r.closed(); await r.tick(); r.since();
  r.user('two', 'a'); r.say('two', '_dab/step', { id: 'img', stepId: 'st-img' }); r.opened('two', 'o2'); assert.ok(!r.since().some((e) => e.type === 'session.runtime_failed'));
});

test('reopen behind the scenes: after a crash while opening, the next open waits for the adapter to finish cleaning up', async () => {
  const r = await rig(); await r.rewind(); await r.c.send({ type: 'session.close', requestId: 'c1', sessionId: 'one' }); await r.open(); r.closed(); await r.tick();
  r.fire({ type: 'session.runtime_failed', sessionId: 'two', error: { message: 'crash' } }); await r.c.send({ type: 'session.close', requestId: 'c2', sessionId: 'two' });
  void r.c.send({ type: 'session.open', requestId: 'o3', sessionId: 'three', config: { cwd: 'C:/x' }, persistence: r.H, history: 'replay' } as any); await r.tick(); assert.equal(r.sent.at(-1).requestId, 'o2');
  r.fire({ type: 'request.failed', requestId: 'o2', error: { message: 'crash' } }); await r.tick(); r.closed('Unknown session: two'); await r.tick(); assert.notEqual(r.sent.at(-1).requestId, 'o2');
});
