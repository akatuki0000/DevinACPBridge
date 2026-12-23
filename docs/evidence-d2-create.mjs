import { createPaseoClient } from './dist/index.js';
const [cwd, sys, prompt] = process.argv.slice(2);
const c = createPaseoClient({ url: 'ws://127.0.0.1:6790/ws', clientId: 'dab-d2-create' });
try {
  await c.connect();
  const cfg = { provider: 'devin-dab/default', cwd, ...(sys ? { systemPrompt: sys } : {}) };
  const a = await c.agents.create({ config: cfg, cwd, ...(prompt ? { prompt } : {}) });
  console.log('created:', JSON.stringify({ keys: Object.keys(a).slice(0, 12), id: a.id ?? a.agentId }));
  await new Promise(r => setTimeout(r, 4000));
} catch (e) { console.log('ERR', String(e?.message ?? e).slice(0, 400)); }
finally { await c.close().catch(() => {}); process.exit(0); }
