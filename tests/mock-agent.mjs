// Fake ACP agent for stdio E2E. MOCK_CAPS: v1 | v1none | v2. Logs every received line to MOCK_LOG; records its pid in MOCK_PID_FILE.
import { createInterface } from 'node:readline';
import { appendFileSync, writeFileSync } from 'node:fs';
const mode = process.env.MOCK_CAPS ?? 'v1', log = process.env.MOCK_LOG;
if (process.env.MOCK_PID_FILE) writeFileSync(process.env.MOCK_PID_FILE, String(process.pid));
import { spawn } from 'node:child_process';
if (process.env.MOCK_NOISE) process.stdout.write('this is not json-rpc\n');
if (process.env.MOCK_HANG) {                 // ignore stdin EOF: keep running and own a grandchild
  setInterval(() => {}, 1000);
  const g = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  if (process.env.MOCK_GRANDCHILD_PID_FILE) writeFileSync(process.env.MOCK_GRANDCHILD_PID_FILE, String(g.pid));
}
let n = 0, waitingPerm = null;
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
createInterface({ input: process.stdin }).on('line', (l) => {
  if (log) appendFileSync(log, l + '\n');
  let m; try { m = JSON.parse(l); } catch { return; } if (!m || typeof m !== 'object') return;
  if (m.id === 'perm-1' && m.result) { send({ id: waitingPerm, result: { stopReason: 'end_turn' } }); waitingPerm = null; return; }
  if (m.method === 'initialize') {
    const info = { name: 'mock', version: '1' };
    if (mode === 'v2') send({ id: m.id, result: { protocolVersion: 2, agentInfo: info, capabilities: { session: { systemPrompt: {} } } } });
    else send({ id: m.id, result: { protocolVersion: 1, agentInfo: info, agentCapabilities: { loadSession: true, sessionCapabilities: mode === 'v1' ? { systemPrompt: {} } : {} } } });
  } else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: (process.env.MOCK_UNIQUE ? `mock-${process.pid}-` : 'mock-') + (++n) } });
  else if (m.method === 'session/set_config_option') send({ id: m.id, result: { configOptions: [] } });
  else if (m.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: process.env.MOCK_ECHO ? m.params.prompt.map((b) => b.text).join(' ') : 'chunk-1' } } } });
    if (process.env.MOCK_PERM) { waitingPerm = m.id; send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId: m.params.sessionId } }); }
    else send({ id: m.id, result: { stopReason: 'end_turn' } });
  } else if (m.method === 'session/load' || m.method === 'session/resume') send({ id: m.id, result: {} });
});
