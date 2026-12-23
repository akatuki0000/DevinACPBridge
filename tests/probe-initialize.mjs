// Gate B0: spawn `devin acp` in an isolated fake HOME, send ONLY initialize, save response, kill own child.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(process.argv[2]), home = resolve(root, 'home'), ws = resolve(root, 'ws');
const env = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: home, TMP: home, USERPROFILE: home, HOME: home,
  APPDATA: resolve(home, 'AppData/Roaming'), LOCALAPPDATA: resolve(home, 'AppData/Local'),
  XDG_CONFIG_HOME: resolve(home, '.config'), XDG_DATA_HOME: resolve(home, '.local/share'), XDG_CACHE_HOME: resolve(home, '.cache') };
const exe = process.argv[3];
const p = spawn(exe, ['acp'], { cwd: ws, env, stdio: ['pipe', 'pipe', 'pipe'] });
let out = '', err = '';
p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'dab-probe', version: '0' } } }) + '\n');
const done = new Promise(r => { const t = setInterval(() => { if (out.includes('\n')) { clearInterval(t); r(); } }, 100); setTimeout(() => { clearInterval(t); r(); }, 20000); });
await done;
writeFileSync(resolve(root, 'initialize.response.jsonl'), out); writeFileSync(resolve(root, 'initialize.stderr.txt'), err.slice(0, 20000));
p.stdin.end(); setTimeout(() => { p.kill(); }, 1500);
p.on('exit', (c, s) => { console.log('exit', c, s, 'pid', p.pid); process.exit(0); });
