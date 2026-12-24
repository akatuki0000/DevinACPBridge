import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import contribute, { dabTransformer, DAB_PROVIDER_ID, DAB_REVIEW_PROVIDER_ID } from '../plugin/index.server.ts';
import { Bridge } from '../src/transport/bridge.ts';
import { Ledger } from '../src/state/ledger.ts';

const state = mkdtempSync(join(tmpdir(), 'dab-plugin-'));
after(() => rmSync(state, { recursive: true, force: true }));

test('plugin: sessionOpen adds nothing without a profile', () => {
  assert.deepEqual(dabTransformer.sessionOpen!({ agentMetadata: null }), {});
  assert.deepEqual(dabTransformer.sessionOpen!({ systemPrompt: '   ', agentMetadata: null }), {});
});

test('plugin->bridge contract: metadata from sessionOpen is consumed by the proxy and stripped before the agent', () => {
  const meta = dabTransformer.sessionOpen!({ systemPrompt: 'ROLE-X', agentMetadata: null }).metadata!;
  const b = new Bridge({ allowFirstPrompt: true, promptCert: { kind: 'real', state: 'VERIFIED_APPROX', key: { a: '1' }, expiresAt: 2e12 }, identity: { a: '1' }, now: 1e12 }, new Ledger(mkdtempSync(join(tmpdir(), 'dab-'))));
  b.fromClient({ id: 0, method: 'initialize' }); b.fromAgent({ id: 0, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: {} } } });
  const r = b.fromClient({ id: 1, method: 'session/new', params: { cwd: 'C:/x', mcpServers: [], _meta: { ...meta } } });
  assert.equal(r.forward.length, 1); assert.equal(r.forward[0]!.params._meta, undefined);
});

test('plugin registers the provider(s) on a proxy materialized from the embedded bundle, plus the status/update RPCs', () => {
  const prior = process.env.DAB_STATE_DIR; process.env.DAB_STATE_DIR = state;
  const load = () => { const regs: any[] = [], rpcs: string[] = []; const cleanup = contribute({ registerProvider: (p: any) => regs.push(p), handle: (c: any) => rpcs.push(c.name), notifications: { send: async () => ({ status: 'sent', notificationId: 'n' }) } } as any); cleanup(); return { regs, rpcs }; };
  try {
    const a = load(); assert.deepEqual(a.regs.map((r) => r.id), [DAB_PROVIDER_ID]); assert.deepEqual(a.rpcs, ['dab.status', 'dab.set-channel', 'dab.update']);
    mkdirSync(join(state, 'review'), { recursive: true }); writeFileSync(join(state, 'review', 'dab.json'), '{}');
    assert.deepEqual(load().regs.map((r) => r.id), [DAB_PROVIDER_ID, DAB_REVIEW_PROVIDER_ID]);
    assert.ok(existsSync(join(state, 'runtime')));
  } finally { if (prior === undefined) delete process.env.DAB_STATE_DIR; else process.env.DAB_STATE_DIR = prior; }
});
