// Model families, Speed, prices and usage (adapted from paseo-plugin-devin): what must not be wrong is what a model costs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atHigherSpeed, buildDevinCatalogIndex, shortPrice } from '../plugin/server/devin-models.ts';
import { aggregateSessionCostFromMessages, buildPricingIndex, buildSessionMetrics, createUsageReader, diffSessionCostSnapshots, preloadNodeSqlite, pricedAs } from '../plugin/server/devin-cost.ts';
import { createDevinTransformer, wrapConnectionWithCostTracking } from '../plugin/server/devin-features.ts';

const usd = (i: number, c: number, o: number) => `$${i} / 1M Input · $${c} / 1M Cached input · $${o} / 1M Output`;
const v = (model_uid: string, label: string, cost_tier: string, cost_summary?: string) => ({ model_uid, label, cost_tier, cost_summary, max_context_tokens: 262144 });
// Shapes and prices as `devin models list --format json` reported them on 2026-12-24
const cli = { families: [
  { family_uid: 'swe-2', family_label: 'SWE-2', variants: [v('swe-2-high', 'SWE-2 High', 'Free'), v('swe-2-medium', 'SWE-2 Medium', 'Free'), v('swe-2-max', 'SWE-2 Max', 'Free'),
    v('swe-2-medium-priority', 'SWE-2 Medium Priority', 'High cost', usd(0.5, 0.05, 2.5)), v('swe-2-high-priority', 'SWE-2 High Priority', 'High cost', usd(0.5, 0.05, 2.5)),
    v('swe-2-medium-lightning', 'SWE-2 Medium Ultrafast', 'High cost', usd(1, 0.1, 5)), v('swe-2-high-lightning', 'SWE-2 High Ultrafast', 'High cost', usd(1, 0.1, 5))] },
  { family_uid: 'claude-opus-5-6', family_label: 'Claude Opus 5.6', variants: [v('claude-opus-5-6-medium', 'Claude Opus 5.6 Medium', 'High cost', usd(4, 0.2, 20)), v('claude-opus-5-6-high', 'Claude Opus 5.6 High', 'High cost', usd(4, 0.2, 20)), v('claude-opus-5-6-medium-fast', 'Claude Opus 5.6 Medium Fast', 'High cost', usd(8, 0.4, 40))] },
  { family_uid: 'mixed', family_label: 'Mixed', variants: [v('mixed-low', 'Mixed Low', 'Free'), v('mixed-high', 'Mixed High', 'Low cost', usd(1, 0.1, 2))] },
  { family_uid: 'fusion', family_label: 'Fusion', variants: [v('fusion-claude-opus-5-6-medium-sidekick-swe-2-medium', 'F', 'High cost', usd(4, 0.2, 20) + ' · Sidekick: Free'), v('fusion-claude-opus-5-6-high-sidekick-swe-2-medium', 'F', 'High cost', usd(4, 0.2, 20) + ' · Sidekick: Free')] },
] };
const acpModels = [{ id: 'swe-2-high', label: 'SWE-2 High' }, { id: 'swe-2-medium-priority', label: 'SWE-2 Medium Priority' }, { id: 'claude-opus-5-6-medium', label: 'Claude Opus 5.6 Medium' }, { id: 'mixed-low', label: 'Mixed Low' },
  { id: 'fusion-claude-opus-5-6-medium-sidekick-swe-2-medium', label: 'Fusion (Claude Opus 5.6 Medium + SWE-2 Medium)' }];
const index = buildDevinCatalogIndex({ acpModels, cliModels: cli });
const single = (id: string) => index.singleById.get(id)!;
const shown = (id: string) => index.paseoModels.find((m) => m.id === id)!;

test('FREE is shown only for models that cost nothing at every effort', () => {
  assert.equal(shown('swe-2-high').label, 'SWE-2 · 🟢 FREE(標準速度)'); assert.match(shown('swe-2-high').description!, /^FREE/);
  assert.equal(shown('claude-opus-5-6-medium').label, 'Claude Opus 5.6'); assert.match(shown('claude-opus-5-6-medium').description!, /^\$4 \/ \$20 per 1M/);
  assert.equal(single('mixed-low').costTier, 'Low cost'); assert.doesNotMatch(shown('mixed-low').label, /FREE/);
});

test('a Priority entry is a paid model without a speed switch', () => {
  const p = single('swe-2-medium-priority'); assert.equal(p.costTier, 'High cost'); assert.equal(shortPrice(p.standardCostSummary), '$0.5 / $2.5 per 1M'); assert.deepEqual(p.speeds, []);
  assert.doesNotMatch(shown('swe-2-medium-priority').label, /FREE/);
});

test('the price of a speed belongs to the speed that is offered', () => {
  const s = single('swe-2-high'); assert.deepEqual(s.speeds.map((x) => x.id), ['standard', 'ultrafast']); assert.equal(shortPrice(s.fastCostSummary), '$1 / $5 per 1M');
  const o = single('claude-opus-5-6-medium'); assert.deepEqual(o.speeds.map((x) => x.id), ['standard', 'fast']); assert.equal(shortPrice(o.fastCostSummary), '$8 / $40 per 1M');
});

test('without the CLI list no price or FREE mark is invented', () => {
  const bare = buildDevinCatalogIndex({ acpModels, cliModels: null });
  for (const m of bare.paseoModels) { assert.doesNotMatch(m.label, /FREE/); assert.doesNotMatch(m.description ?? '', /FREE|\$/); }
});

const transformer = () => createDevinTransformer({ cliLoader: { load: async () => cli, getCached: () => cli }, getIndex: () => index, setIndex: () => {}, getEnv: () => undefined });
const state = (model: string, speed: string) => ({ model, models: acpModels, modes: [], settings: [{ type: 'select', id: 'speed', label: 'Speed', value: speed, options: [] }] }) as never;

test('the FREE mark disappears while a free model runs at a paid speed', () => {
  const label = (speed: string) => transformer().config!(state('swe-2-high', speed), { sessionId: 's' } as never).models.find((m) => m.id === 'swe-2-high')!.label;
  assert.equal(label('standard'), 'SWE-2 · 🟢 FREE(標準速度)'); assert.equal(label('ultrafast'), 'SWE-2 · 有料の速度');
});

test('a paid model shows the price of the selected speed', () => {
  const m = transformer().config!(state('claude-opus-5-6-medium', 'fast'), { sessionId: 's' } as never).models.find((x) => x.id === 'claude-opus-5-6-medium')!; assert.match(m.description!, /^\$8 \/ \$40 per 1M/);
});

test('a missing price is never read as free', () => {
  const build = (variants: ReturnType<typeof v>[]) => buildDevinCatalogIndex({ acpModels: [{ id: 'm-low', label: 'M Low' }], cliModels: { families: [{ family_uid: 'm', family_label: 'M', variants }] } }).singleById.get('m-low')!;
  const none = undefined as never;
  for (const order of [[v('m-low', 'M Low', 'Free'), v('m-high', 'M High', none, usd(1, 0.1, 2))], [v('m-high', 'M High', none, usd(1, 0.1, 2)), v('m-low', 'M Low', 'Free')]]) assert.notEqual(build(order).costTier, 'Free');
  const fast = build([v('m-low', 'M Low', 'Free'), v('m-high', 'M High', 'Free'), v('m-low-lightning', 'M Low Ultrafast', none, usd(1, 0.1, 5))]);
  assert.equal(fast.costTier, 'Free'); assert.equal(fast.fastCostTier, undefined); assert.match(atHigherSpeed(fast).label, /有料の速度/); assert.match(atHigherSpeed(fast).description, /\$1 \/ \$5/);
});

test('prices that arrive or change later replace the old ones', () => {
  let current: typeof cli | null = null; let idx: ReturnType<typeof buildDevinCatalogIndex> | null = null;
  const t = createDevinTransformer({ cliLoader: { load: async () => current, getCached: () => current }, getIndex: () => idx, setIndex: (i) => { idx = i; }, getEnv: () => undefined });
  const label = () => t.config!(state('swe-2-high', 'standard'), { sessionId: 's' } as never).models.find((m) => m.id === 'swe-2-high')!.label;
  assert.doesNotMatch(label(), /FREE/); current = cli; assert.match(label(), /FREE/);
  current = { families: [{ family_uid: 'swe-2', family_label: 'SWE-2', variants: [v('swe-2-high', 'SWE-2 High', 'Low cost', usd(1, 0.1, 2))] }] }; assert.doesNotMatch(label(), /FREE/);
});

test('Fusion is one model whose lead and sidekick are settings', async () => {
  const t = transformer(); const sets: string[] = []; const context = { sessionId: 's', catalog: () => ({ models: acpModels, modes: [] }), config: { read: async () => ({ model: 'swe-2-high' }), set: async (k: string, x: unknown) => { sets.push(`${k}=${x}`); } } } as never;
  assert.equal(await t.configure!({ target: 'model', value: 'fusion' } as never, context), 'handled'); assert.deepEqual(sets, ['model=fusion-claude-opus-5-6-medium-sidekick-swe-2-medium']);
  const c = t.config!(state('fusion-claude-opus-5-6-medium-sidekick-swe-2-medium', 'standard'), { sessionId: 's' } as never);
  assert.equal(c.model, 'fusion'); assert.deepEqual(c.settings!.slice(0, 2).map((s) => [s.id, s.value]), [['fusion_lead', 'claude-opus-5-6'], ['fusion_sidekick', 'swe-2-medium']]);
  assert.equal(await t.configure!({ target: 'setting', id: 'dab.revert', value: {} } as never, context), 'pass');   // rewind stays with its own transformer
});

const message = (model: string, input: number, cached: number, output: number, rid: string) => JSON.stringify({ role: 'assistant', content: 'SECRET', metadata: { request_id: rid, generation_model: model, metrics: { input_tokens: input, cache_read_tokens: cached, output_tokens: output, cache_creation_tokens: null } } });
async function withDb(fn: (path: string, add: (node: number, json: string) => void, db: DatabaseSync) => void | Promise<void>) {
  await preloadNodeSqlite(); const dir = mkdtempSync(join(tmpdir(), 'dab-usage-')); const path = join(dir, 'sessions.db'); const db = new DatabaseSync(path);
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT); CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, chat_message TEXT); INSERT INTO sessions VALUES ('s','swe-2-high')");
  try { await fn(path, (node, json) => db.prepare("INSERT INTO message_nodes VALUES ('s',?,?)").run(node, json), db); } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('usage: finds the right database, counts a request once, reads only what is new, never returns text', () => withDb((path, add, db) => {
  const reader = createUsageReader({ dbPaths: () => [path + '.missing', path] });
  add(0, '{"role":"user"}'); add(1, message('swe-2-high', 100, 0, 10, 'a')); add(2, message('swe-2-high', 100, 0, 10, 'a')); add(3, 'not json');
  assert.equal(reader.read('s')!.length, 1); assert.doesNotMatch(JSON.stringify(reader.read('s')), /SECRET/); assert.equal(reader.read('unknown'), null);
  db.exec("UPDATE message_nodes SET chat_message = 'gone' WHERE node_id = 1");      // an already counted message is not read again
  add(4, message('claude-opus-5-6-medium', 1_000_000, 0, 100_000, 'b')); const rows = reader.read('s') as never[]; assert.equal(rows.length, 2);
  const cost = aggregateSessionCostFromMessages(rows, buildPricingIndex(cli)); assert.equal(cost.totalCostUsd, 6); assert.equal(cost.allFree, false);
  db.exec('DELETE FROM message_nodes WHERE node_id > 2'); assert.equal(reader.read('s')!.length, 1);   // history shrank: counted from the start
}));

test('usage: a long history is read in slices and is never shown half-read', () => withDb(async (path, add) => {
  for (let i = 0; i < 1000; i++) add(i, message('swe-2-high', 10, 0, 1, 'r' + i));
  const reader = createUsageReader({ dbPaths: () => [path] }); let calls = 0;
  const got = await new Promise((done) => { const next = () => { calls++; done(reader.read('s')); }; assert.equal(reader.read('s', next), 'pending'); assert.equal(reader.read('s'), 'pending'); });
  assert.equal((got as unknown[]).length, 1000); assert.equal(calls, 1);
}));

test('usage is priced as what was selected: speed and Adaptive are not lost', () => withDb((path, add, db) => {
  assert.equal(pricedAs('swe-2-medium', 'adaptive'), 'adaptive'); assert.equal(pricedAs('compactor', 'adaptive'), 'compactor'); assert.equal(pricedAs('swe-2-high', 'swe-2-high-lightning'), 'swe-2-high-lightning');
  assert.equal(pricedAs('claude-opus-5-6-medium', 'swe-2-high-lightning'), 'claude-opus-5-6-medium'); assert.equal(pricedAs('', 'swe-2-high'), 'swe-2-high');
  const reader = createUsageReader({ dbPaths: () => [path] }); const cost = () => aggregateSessionCostFromMessages(reader.read('s') as never[], buildPricingIndex(cli));
  add(0, message('swe-2-high', 1_000_000, 0, 0, 'a')); assert.equal(cost().allFree, true);
  db.exec("UPDATE sessions SET model = 'swe-2-high-lightning'"); add(1, message('swe-2-high', 1_000_000, 0, 0, 'b')); assert.equal(cost().totalCostUsd, 1); assert.equal(cost().allFree, false);
  db.exec("UPDATE sessions SET model = 'swe-2-high'"); add(2, message('swe-2-high', 1_000_000, 0, 0, 'c')); assert.equal(cost().totalCostUsd, 1);
}));

test('a model of unknown price takes the total away instead of counting as free', () => {
  const row = (modelUid: string, id: string) => ({ id, modelUid, inputTokens: 1_000_000, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }); const prices = buildPricingIndex(cli);
  const free = aggregateSessionCostFromMessages([row('swe-2-high', 'a')], prices), mixed = aggregateSessionCostFromMessages([row('swe-2-high', 'a'), row('mystery-1', 'b')], prices);
  assert.equal(mixed.allFree, false); assert.equal(mixed.hasKnownPricing, false); assert.equal(diffSessionCostSnapshots(free, mixed)!.hasKnownPricing, false);
  assert.equal(aggregateSessionCostFromMessages([row('swe-2-high', 'a'), row('summarizer', 'b')], prices).allFree, true);
});

test('a paid speed of a free model is billed, a free session is shown as FREE', () => {
  const row = (modelUid: string) => [{ id: 'x', modelUid, inputTokens: 1_000_000, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }]; const prices = buildPricingIndex(cli);
  assert.equal(aggregateSessionCostFromMessages(row('swe-2-high-lightning'), prices).totalCostUsd, 1);
  assert.equal(buildSessionMetrics(aggregateSessionCostFromMessages(row('swe-2-high'), prices))[0]!.value, 'FREE ($0.00)');
  assert.equal(buildSessionMetrics(aggregateSessionCostFromMessages(row('no-such-model'), prices)).some((m) => m.label === 'Cost'), false);   // unknown price: nothing is claimed
});

test('cost tracking passes every other event through unchanged', () => {
  let send: (e: never) => void = () => {}; const got: unknown[] = [];
  const c = wrapConnectionWithCostTracking({ version: 1, capabilities: [], send: async () => {}, close: async () => {}, onEvent: (l: never) => { send = l; return () => {}; } } as never, { supportsSessionMetrics: false, getPricingIndex: () => buildPricingIndex(cli), readSessionSnapshot: () => null });
  c.onEvent((e) => got.push(e)); const e = { type: 'timeline.item', sessionId: 's', item: { type: 'user_message', id: '1', text: 'x', revertToken: 't' } } as never; send(e); assert.equal(got[0], e);
});

test('the upstream license travels with the plugin', () => assert.match(readFileSync(new URL('../plugin/THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8'), /MIT License[\s\S]*edynasty/));
