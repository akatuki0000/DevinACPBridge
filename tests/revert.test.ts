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
  const a = rev(4, 'st2'); assert.deepEqual(a.forward[0]!.params, { sessionId: 's', stepId: 'st2', skipFileUndo: true }); assert.equal(l.get('s')!.state, 'DELIVERED'); b.fromAgent({ id: 4, result: {} });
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
  b.fromClient({ id: 2, method: '_dab/revert', params: { stepId: 'st2' } }); assert.equal(l.get('s')!.state, 'DELIVERED'); b.fromAgent({ id: 2, result: {} });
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
