// One-touch update and status, against the mock agent (zero model turns; signature check injected).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAll, targets } from '../plugin/server/status.ts';
import { runUpdate, verifyDevinSignature } from '../plugin/server/update.ts';
import { createController } from '../plugin/server/controller.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const recertify = join(root, 'scripts/recertify.mjs');
function setup() {
  const d = mkdtempSync(join(tmpdir(), 'dab-up-'));
  writeFileSync(join(d, 'dab.json'), JSON.stringify({ ledgerDir: join(d, 'ledger'), allowFirstPrompt: true, agent: { exe: process.execPath, args: [join(root, 'tests/mock-agent.mjs')], sha256: 'a'.repeat(64) } }));
  return d;
}
const env = (echo: boolean) => ({ ...process.env, MOCK_CAPS: 'v1none', MOCK_UNIQUE: '1', MOCK_ECHO: echo ? '1' : '' });
const deps = (d: string, echo: boolean, log: string[] = [], verify = async () => {}) => ({ stateDir: d, recertify, node: process.execPath, env: env(echo), verifySignature: verify, log: (l: string) => { log.push(l); } });

test('status reports a changed executable as update_required', async () => {
  const d = setup();
  try { const [s] = await checkAll(d); assert.equal(s!.state, 'update_required'); assert.match(s!.detail, /更新されています/); }
  finally { rmSync(d, { recursive: true, force: true }); }
});

test('update: success moves the pin, records a cert and keeps a backup; status then reads ok', async () => {
  const d = setup(); const log: string[] = [];
  try {
    assert.equal(await runUpdate(deps(d, true, log)), true, log.join('\n'));
    const cfg = JSON.parse(readFileSync(join(d, 'dab.json'), 'utf8')); assert.notEqual(cfg.agent.sha256, 'a'.repeat(64));
    assert.ok(readdirSync(d).some((f) => f.startsWith('dab.json.bak-'))); assert.ok(!readdirSync(d).some((f) => f.includes('.candidate.') || f === 'update.lock'));
    assert.equal((await checkAll(d))[0]!.state, 'ok');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('update: a failed trial or a bad signature changes nothing', async () => {
  for (const [echo, verify] of [[false, async () => {}], [true, async () => { throw new Error('署名を確認できません'); }]] as const) {
    const d = setup(); const before = readFileSync(join(d, 'dab.json'), 'utf8');
    try {
      assert.equal(await runUpdate(deps(d, echo, [], verify)), false);
      assert.equal(readFileSync(join(d, 'dab.json'), 'utf8'), before);
      assert.ok(!existsSync(join(d, 'ledger', 'certs.real.json')) && !readdirSync(d).some((f) => f.includes('.candidate.') || f === 'update.lock'));
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test('controller notifies once per problem and retries when a send did not go out', async () => {
  const d = setup(); const sent: any[] = []; let status = 'rate_limited';
  try {
    const c = createController({ stateDir: d, recertify }, { send: async (i: any) => { sent.push(i); return { status } as any; } });
    await c.watch(); status = 'sent'; await c.watch(); await c.watch();
    assert.equal(sent.length, 2); assert.deepEqual(sent[1].open, { type: 'screen', screenId: 'dab' });
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('signature check accepts only a valid Exafunction signature', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(verifyDevinSignature(process.execPath), /署名を確認できません/);   // node.exe is signed by someone else
});

test('update: a certificate that cannot be recorded fails the run and leaves the pin', async () => {
  const d = setup(); const before = readFileSync(join(d, 'dab.json'), 'utf8');
  try {
    mkdirSync(join(d, 'ledger'), { recursive: true }); writeFileSync(join(d, 'ledger', 'certs.real.json'), '{ broken');
    assert.equal(await runUpdate(deps(d, true)), false);
    assert.equal(readFileSync(join(d, 'dab.json'), 'utf8'), before);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('update: refuses while another live process holds the lock; a lock of a dead process is replaced', async () => {
  const d = setup(); const log: string[] = [];
  try {
    writeFileSync(join(d, 'update.lock'), String(process.pid));
    assert.equal(await runUpdate(deps(d, true, log)), false); assert.match(log.join(), /別の更新が実行中/);
    writeFileSync(join(d, 'update.lock'), '999999999');
    assert.equal(await runUpdate(deps(d, false)), false); assert.ok(!existsSync(join(d, 'update.lock')));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('status follows DAB_CONFIG like the provider does', () => {
  assert.equal(targets('C:/s', { DAB_CONFIG: fileURLToPath(import.meta.url) })[0]!.config, fileURLToPath(import.meta.url));
});

test('first-time setup: status says not_configured; a failed trial writes no config; success creates it with the pin', async () => {
  const d = mkdtempSync(join(tmpdir(), 'dab-first-'));
  const locate = () => ({ exe: process.execPath, args: [join(root, 'tests/mock-agent.mjs')] });
  try {
    assert.equal((await checkAll(d))[0]!.state, 'not_configured');
    assert.equal(await runUpdate({ ...deps(d, false), locate }), false);
    assert.ok(!existsSync(join(d, 'dab.json')) && !existsSync(join(d, 'ledger', 'certs.real.json')));
    assert.equal(await runUpdate({ ...deps(d, true), locate }), true);
    const cfg = JSON.parse(readFileSync(join(d, 'dab.json'), 'utf8'));
    assert.equal(cfg.allowFirstPrompt, true); assert.match(cfg.agent.sha256, /^[0-9a-f]{64}$/);
    assert.equal((await checkAll(d))[0]!.state, 'ok');
    assert.ok(!readdirSync(d).some((f) => f.includes('.bak-') || f.includes('.candidate.')));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the notification says what to do before the detail', async () => {
  const d = mkdtempSync(join(tmpdir(), 'dab-note-')); const sent: any[] = [];
  try {
    await createController({ stateDir: d, recertify }, { send: async (i: any) => { sent.push(i); return { status: 'sent', notificationId: 'n' }; } }).watch();
    assert.match(sent[0].body, /^サイドバーの DAB の行からセットアップ/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
