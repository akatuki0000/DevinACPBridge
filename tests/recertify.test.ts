// The re-certification driver, exercised against the mock agent (zero model turns).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCerts } from '../src/state/config.ts';
import { sha256File } from '../src/transport/run.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
async function setup(extraAgentArgs: string[] = []) {
  const d = mkdtempSync(join(tmpdir(), 'dab-rc-')); const led = join(d, 'ledger'); mkdirSync(led);
  writeFileSync(join(d, 'dab.json'), JSON.stringify({ ledgerDir: led, allowFirstPrompt: true, agent: { exe: process.execPath, args: [join(root, 'tests/mock-agent.mjs'), ...extraAgentArgs] } }));
  return { d, led, cfg: join(d, 'dab.json') };
}
const rc = (cfg: string, extra: string[], env: Record<string, string>) => spawnSync(process.execPath, [join(root, 'scripts/recertify.mjs'), '--config', cfg, '--model', 'default', ...extra], { encoding: 'utf8', env: { ...process.env, MOCK_CAPS: 'v1none', ...env }, timeout: 120000 });

test('recertify: passing agent + --write creates a 30-day VERIFIED_APPROX cert bound to name@version and the exe sha256 (zero model turns)', async () => {
  const { led, cfg } = await setup(); const r = rc(cfg, ['--turns', '2', '--write'], { MOCK_ECHO: '1' });
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /WROTE /);
  const c = loadCerts(led)['profile_first_prompt']!; assert.equal(c.state, 'VERIFIED_APPROX'); assert.equal(c.kind, 'real');
  assert.deepEqual(c.key, { agent: 'mock@1', sha: await sha256File(process.execPath) });
  const days = (c.expiresAt! - Date.now()) / 864e5; assert.ok(days > 29.9 && days <= 30.01, String(days));
  assert.match(c.evidence ?? '', /turns=2\/2/);
});

test('recertify: dry run never writes; a failing agent (marker not returned) is NOT certified and leaves an existing cert untouched', async () => {
  const { led, cfg } = await setup();
  const dry = rc(cfg, ['--turns', '1'], { MOCK_ECHO: '1' }); assert.equal(dry.status, 0); assert.match(dry.stdout, /dry run/); assert.ok(!existsSync(join(led, 'certs.real.json')));
  const prior = { profile_first_prompt: { kind: 'real', state: 'VERIFIED_APPROX', key: { agent: 'old@0', sha: 'x' }, expiresAt: Date.now() + 1e9 } }; writeFileSync(join(led, 'certs.real.json'), JSON.stringify(prior));
  const bad = rc(cfg, ['--turns', '2', '--write'], {});                         // no echo: the role marker never comes back
  assert.equal(bad.status, 1, bad.stdout); assert.match(bad.stdout, /NOT CERTIFIED/);
  assert.deepEqual(JSON.parse(readFileSync(join(led, 'certs.real.json'), 'utf8')), prior);
});

test('recertify: refuses when the executable differs from the pinned sha256 (pin must be updated deliberately)', async () => {
  const { d, cfg } = await setup(); const j = JSON.parse(readFileSync(cfg, 'utf8')); j.agent.sha256 = 'a'.repeat(64); writeFileSync(cfg, JSON.stringify(j));
  const r = rc(cfg, ['--write'], { MOCK_ECHO: '1' }); assert.equal(r.status, 3); assert.match(r.stderr, /differs from the pin/); void d;
});
