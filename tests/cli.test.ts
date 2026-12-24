// Moving DAB to the Devin CLI that the "Devin CLI" plugin manages (no Devin process, no model turn).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cliArgs, cliExe, cliToAdopt, channelFor, writeChoice } from '../plugin/server/cli.ts';
import { checkTarget, locateDevin, sha256, targets } from '../plugin/server/status.ts';
import { runUpdate } from '../plugin/server/update.ts';
import contribute from '../plugin/index.server.ts';

function setup() {
  const d = mkdtempSync(join(tmpdir(), 'dab-cli-')); const env: NodeJS.ProcessEnv = { ...process.env, PASEO_DEVIN_CLI_STATE_DIR: join(d, 'shared'), PASEO_DEVIN_CLI_BASE: d, LOCALAPPDATA: join(d, 'local'), PATH: '' };
  const put = (path: string, body = path) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); return path; };
  const cli = (dir: string, v: string) => put(join(d, 'devin', dir, '_versions', v, 'bin', 'devin.exe'));
  const desktop = put(join(d, 'local', 'Programs', 'Devin Next', 'resources', 'devin.exe'));
  const share = (s: object) => put(join(d, 'shared', 'state.json'), JSON.stringify(s));
  return { d, env, cli, desktop, share, put, done: () => rmSync(d, { recursive: true, force: true }) };
}
test('the CLI follows the shared state, then the official folder; Devin Desktop is never picked', () => {
  const x = setup(); try {
    assert.equal(locateDevin(x.d, x.env), null);
    x.cli('cli-next', '3000.9.0'); const v10 = x.cli('cli-next', '3000.10.0'); const st = x.cli('cli', '3000.1.0'); assert.equal(locateDevin(x.d, x.env), v10);
    const v9 = join(dirname(dirname(dirname(v10))), '3000.9.0', 'bin', 'devin.exe'); x.share({ channel: 'stable', channels: { next: { exe: v9 }, stable: { exe: join(x.d, 'gone.exe') } } });
    assert.equal(cliExe('next', x.env), v9); assert.equal(locateDevin(x.d, x.env), st);
    writeChoice(x.d, 'next'); assert.equal(channelFor(x.d, x.env), 'next'); assert.equal(locateDevin(x.d, x.env), v9); writeChoice(x.d, null); assert.equal(channelFor(x.d, x.env), 'stable');
  } finally { x.done(); }
});
test('a config moves only from another Devin, and a channel change is announced', () => {
  const x = setup(); try {
    assert.equal(cliToAdopt(x.desktop, x.d, x.env), null);                       // no CLI: the configured one stays
    const next = x.cli('cli-next', '3000.9.0'); assert.equal(cliToAdopt(x.desktop, x.d, x.env)!.exe, next); assert.doesNotMatch(cliToAdopt(x.desktop, x.d, x.env)!.detail, /再開できません/);
    assert.equal(cliToAdopt(next.toUpperCase().replace('.EXE', '.exe'), x.d, x.env), null); assert.equal(cliToAdopt(process.execPath, x.d, x.env), null);
    x.cli('cli', '3000.1.0'); writeChoice(x.d, 'stable'); assert.match(cliToAdopt(next, x.d, x.env)!.detail, /NEXT で作った会話は切り替え後に再開できません/);
    assert.deepEqual(cliArgs(['acp', '--agent-type', 'review']), ['acp', '--agent-type', 'review', '--process-model', 'in-process']); assert.deepEqual(cliArgs(cliArgs(null)), cliArgs(null));
  } finally { x.done(); }
});
test('the pinned Devin stays in use until the CLI passes; passing moves path, arguments and hash together', async () => {
  const x = setup(); try {
    const next = x.cli('cli-next', '3000.9.0'); const file = join(x.d, 'dab.json'); const old = await sha256(x.desktop);
    writeFileSync(file, JSON.stringify({ ledgerDir: x.d, agent: { exe: x.desktop, args: ['acp'], sha256: old } })); const before = readFileSync(file, 'utf8');
    writeFileSync(join(x.d, 'certs.real.json'), JSON.stringify({ profile_first_prompt: { kind: 'real', state: 'VERIFIED_APPROX', key: { sha: old }, expiresAt: 2e12 } }));
    const [t] = targets(x.d, x.env); const s = await checkTarget(t!, x.d, 1e12, x.env); assert.equal(s.state, 'update_required'); assert.match(s.detail, /NEXT 3000\.9\.0 に切り替え/);
    const script = (code: number) => x.put(join(x.d, `r${code}.mjs`), `import {readFileSync} from 'node:fs'; const c=JSON.parse(readFileSync(process.argv[3],'utf8')); process.exit(c.agent.exe===${JSON.stringify(next)}?${code}:9)`);
    const run = (code: number) => runUpdate({ stateDir: x.d, recertify: script(code), node: process.execPath, env: x.env, verifySignature: async () => {}, log: () => {} });
    assert.equal(await run(1), false); assert.equal(readFileSync(file, 'utf8'), before);
    assert.equal(await run(0), true); assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).agent, { exe: next, args: ['acp', '--process-model', 'in-process'], sha256: await sha256(next) });
  } finally { x.done(); }
});
test('the review provider refreshes its model list when the pinned Devin changes', async () => {
  const x = setup(); const prior = process.env.DAB_STATE_DIR; process.env.DAB_STATE_DIR = x.d; try {
    const pin = (sha256: string) => x.put(join(x.d, 'review', 'dab.json'), JSON.stringify({ agent: { args: ['acp', '--agent-type', 'review', '--model', 'swe-check'], sha256 } })); pin('a');
    const regs: any[] = []; contribute({ registerProvider: (p: any) => regs.push(p), handle: () => {}, notifications: {} } as any)?.();
    const key = () => regs[1].getCatalogCacheKey({ cwd: x.d }); const a = await key(); pin('b'); const b = await key(); if (a !== undefined) assert.notEqual(a, b);
  } finally { if (prior === undefined) delete process.env.DAB_STATE_DIR; else process.env.DAB_STATE_DIR = prior; x.done(); }
});
