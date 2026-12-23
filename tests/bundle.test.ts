// The plugin folder alone must be installable: the embedded sources are current, and the materialized proxy runs with no repo around it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { materialize } from '../plugin/server/materialize.ts';
import { render, OUT } from '../scripts/gen-bundle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mock = join(root, 'tests/mock-agent.mjs');
function proxy(runTs: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  const p = spawn(process.execPath, [runTs, ...args], { cwd, env: { ...process.env, MOCK_CAPS: 'v1none', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiters = new Map<number, (m: any) => void>(); let n = 0;
  createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); waiters.get(m.id)?.(m); waiters.delete(m.id); });
  const rpc = (method: string, params: unknown) => new Promise<any>((res, rej) => { const id = ++n; waiters.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); setTimeout(() => rej(new Error('timeout ' + method)), 20000).unref(); });
  const close = async () => { const done = new Promise((r) => p.once('close', r)); p.stdin.end(); await done; };
  return { rpc, close };
}

test('generated bundle is up to date (run: node scripts/gen-bundle.mjs)', () => {
  assert.equal(readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n'), render());
});

test('plugin sources avoid import.meta/__dirname (Paseo evaluates a CJS bundle)', () => {
  for (const f of ['index.server.ts', 'server/materialize.ts', 'server/status.ts', 'server/update.ts', 'server/controller.ts'])
    assert.ok(!/import\.meta|__dirname|__filename/.test(readFileSync(join(root, 'plugin', f), 'utf8').replace(/\/\/.*$/gm, '')), f);
});

test('materialized proxy delivers the role on the first prompt, repairs an altered copy, and keeps the ledger body-free', async () => {
  const d = mkdtempSync(join(tmpdir(), 'dab-bundle-'));
  try {
    const rt = materialize(d); writeFileSync(rt.runTs, 'tampered'); assert.equal(materialize(d).runTs, rt.runTs); assert.notEqual(readFileSync(rt.runTs, 'utf8'), 'tampered');
    const led = join(d, 'led'); mkdirSync(led);
    writeFileSync(join(d, 'dab.json'), JSON.stringify({ ledgerDir: led, allowFirstPrompt: true }));
    writeFileSync(join(led, 'certs.real.json'), JSON.stringify({ profile_first_prompt: { kind: 'real', state: 'VERIFIED_APPROX', key: { agent: 'mock@1', sha: null }, expiresAt: Date.now() + 36e5 } }));
    const log = join(d, 'agent.log');
    const x = proxy(rt.runTs, ['--config', join(d, 'dab.json'), '--', process.execPath, mock], d, { MOCK_LOG: log });
    await x.rpc('initialize', {});
    const s = await x.rpc('session/new', { cwd: d, mcpServers: [], _meta: { dab: { profile: { schemaVersion: 1, clientAgentId: 'x', instruction: 'BUNDLED-ROLE' } } } });
    await x.rpc('session/prompt', { sessionId: s.result.sessionId, prompt: [{ type: 'text', text: 'hello' }] }); await x.close();
    const seen = readFileSync(log, 'utf8');
    assert.ok(!/"dab"/.test(seen) && /BUNDLED-ROLE/.test(seen) && /dab_role_contract/.test(seen));
    assert.ok(!/BUNDLED-ROLE/.test(readFileSync(join(led, 'ledger.jsonl'), 'utf8')));
    assert.ok(existsSync(rt.recertify));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a pin mismatch is answered on initialize with the update hint (Paseo does not show proxy stderr)', async () => {
  const d = mkdtempSync(join(tmpdir(), 'dab-pin-'));
  try {
    writeFileSync(join(d, 'dab.json'), JSON.stringify({ ledgerDir: d, agent: { exe: process.execPath, args: [mock], sha256: 'a'.repeat(64) } }));
    const x = proxy(materialize(d).runTs, ['--config', join(d, 'dab.json')], d);
    const r = await x.rpc('initialize', {}); await x.close();
    assert.match(r.error.message, /sha256 mismatch.*DAB: 要更新/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('--config-if-exists: starts without a config (passthrough), and uses it once it exists', async () => {
  const d = mkdtempSync(join(tmpdir(), 'dab-opt-'));
  try {
    const rt = materialize(d); const cfg = join(d, 'dab.json');
    const start = () => proxy(rt.runTs, ['--config-if-exists', cfg, '--', process.execPath, mock], d, { DAB_STATE_DIR: d });
    const a = start(); assert.ok((await a.rpc('initialize', {})).result); await a.close();
    writeFileSync(cfg, JSON.stringify({ agent: { sha256: 'a'.repeat(64) }, ledgerDir: d }));
    const b = start(); assert.match((await b.rpc('initialize', {})).error.message, /sha256 mismatch/); await b.close();
  } finally { rmSync(d, { recursive: true, force: true }); }
});
