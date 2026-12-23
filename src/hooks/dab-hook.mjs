// Gate B hook adapter. stdin: Devin hook JSON. Registry file: <cwd>/.dab-registry.json {sessionId:{text,delivered}}.
// Unregistered session => no output (no-op). Logs event+session only (never body).
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
let raw = ''; for await (const c of process.stdin) raw += c;
let ev = {}; try { ev = JSON.parse(raw); } catch {}
const dir = process.env.DEVIN_PROJECT_DIR || process.cwd();
const t0 = Date.now();
appendFileSync(join(dir, 'hook.log'), JSON.stringify({ t: t0, ev: ev.hook_event_name, sid: ev.session_id, pid: ev.prompt_id ?? null, keys: Object.keys(ev) }) + '\n');
const regPath = join(dir, '.dab-registry.json');
if (existsSync(regPath)) {
  const reg = JSON.parse(readFileSync(regPath, 'utf8')); const r = reg[ev.session_id];
  if (r && !r.delivered && ['UserPromptSubmit', 'SessionStart'].includes(ev.hook_event_name)) {
    r.delivered = ev.hook_event_name; writeFileSync(regPath, JSON.stringify(reg));
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: ev.hook_event_name, additionalContext: r.text } }));
  }
}
