import { createPaseoClient } from './dist/index.js';
import { readFileSync, writeFileSync, existsSync, rmSync, copyFileSync } from 'node:fs';
const G = 'C:/Users/<user>/projects/DevinACPBridge/.artifacts/gated', CWD = G + '/ws-d2', LOG = G + '/dab/agent-wire.log', CFG = G + '/dab/dab.json';
const c = createPaseoClient({ url: 'ws://127.0.0.1:6790/ws', clientId: 'dab-d2-scen' });
const wire = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8') : '').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const real = (w) => { const i = w.findIndex((m) => m.method === 'session/new' && m.params.mcpServers?.length); return i < 0 ? [] : w.slice(i); };   // skip the provider catalog probe
const sum = (name) => { const r = real(wire()); const out = { scenario: name, methods: r.map((m) => m.method),
  newMeta: r.find((m) => m.method === 'session/new')?.params?._meta ?? null, newHasDab: JSON.stringify(r.find((m) => m.method === 'session/new')?.params ?? {}).includes('"dab"'),
  prompts: r.filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt.map((b) => b.text.replace(/\n/g, '\\n').slice(0, 70))) }; console.log(JSON.stringify(out)); return out; };
const reset = () => rmSync(LOG, { force: true });
async function run(name, sys, prompts) {
  reset(); const cfg = { provider: 'devin-dab/default', cwd: CWD, ...(sys ? { systemPrompt: sys } : {}) };
  const a = await c.agents.create({ config: cfg, cwd: CWD, prompt: prompts[0] }); await a.waitForFinish(30000).catch((e) => console.log('wait1', String(e.message).slice(0, 100)));
  for (const p of prompts.slice(1)) { await a.send(p); await a.waitForFinish(30000).catch((e) => console.log('wait', String(e.message).slice(0, 100))); }
  await new Promise((r) => setTimeout(r, 1500)); return sum(name);
}
try {
  await c.connect();
  await run('S1 profile, two prompts', 'ROLE-S1-BODY', ['p1', 'p2']);
  await run('S2 no profile', null, ['plain-only']);
  copyFileSync(CFG, CFG + '.bak'); const j = JSON.parse(readFileSync(CFG, 'utf8')); j.deliveryOwner = 'external'; writeFileSync(CFG, JSON.stringify(j));
  try { await run('S3 deliveryOwner=external', 'ROLE-S3-BODY', ['ext1']); } finally { copyFileSync(CFG + '.bak', CFG); }
} catch (e) { console.log('ERR', String(e?.message ?? e).slice(0, 400)); }
finally { await c.close().catch(() => {}); process.exit(0); }
