// Finds the installed Devin CLI. The "Devin CLI" plugin keeps the selected channel (NEXT or stable) and the version in use in one file for all plugins;
// without that plugin, the newest version in the official install folder is used. The copy inside Devin Desktop is never looked for.
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Channel } from '../shared/dab.ts';

type Env = NodeJS.ProcessEnv;
const DIR = { next: 'cli-next', stable: 'cli' } as const;
export const CHANNEL_LABEL: Record<Channel, string> = { next: 'NEXT', stable: '無印' };
const isChannel = (v: unknown): v is Channel => v === 'next' || v === 'stable';
const read = (file: string): any => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

const shared = (env: Env) => read(join(env['PASEO_DEVIN_CLI_STATE_DIR'] || join(homedir(), '.paseo-devin-cli'), 'state.json'));
/** DAB's own choice; null follows the "Devin CLI" plugin. */
export function readChoice(stateDir: string): Channel | null { const c = read(join(stateDir, 'settings.json'))?.channel; return isChannel(c) ? c : null; }
export function writeChoice(stateDir: string, channel: Channel | null): void {
  mkdirSync(stateDir, { recursive: true }); const file = join(stateDir, 'settings.json'); const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...read(file), channel }, null, 2)); renameSync(tmp, file);
}
export function channelFor(stateDir: string, env: Env = process.env): Channel { const c = readChoice(stateDir) ?? shared(env)?.channel; return isChannel(c) ? c : 'next'; }

const versionOf = (exe: string) => /[\\/]_versions[\\/]([\d.]+)[\\/]/.exec(exe)?.[1] ?? null;
function newer(a: string, b: string) { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 4; i++) { const d = (y[i] ?? 0) - (x[i] ?? 0); if (d) return d; } return 0; }
export function cliExe(channel: Channel, env: Env = process.env): string | null {
  const exe = shared(env)?.channels?.[channel]?.exe; if (typeof exe === 'string' && isFile(exe)) return exe;
  const base = env['PASEO_DEVIN_CLI_BASE'] || env['LOCALAPPDATA']; if (!base) return null;
  const versions = join(base, 'devin', DIR[channel], '_versions');
  try { return readdirSync(versions).filter((v) => /^\d+(\.\d+){1,3}$/.test(v)).sort(newer).map((v) => join(versions, v, 'bin', 'devin.exe')).find(isFile) ?? null; } catch { return null; }
}

const same = (a: string, b: string) => a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();
/** Each channel has its own conversations. Null: not told by the path. */
const channelOf = (exe: string): Channel | null => (/[\\/](cli-next|Devin Next)[\\/]/i.test(exe) ? 'next' : /[\\/]devin[\\/]cli[\\/]|[\\/]Programs[\\/]Devin[\\/]/i.test(exe) ? 'stable' : null);
/** The CLI a config should move to, or null when it already uses it, names a program that is not Devin, or no CLI is installed. */
export function cliToAdopt(configured: string, stateDir: string, env: Env = process.env): { exe: string; detail: string } | null {
  if (!/(^|[\\/])devin(-next)?(\.exe)?$/i.test(configured)) return null;
  const channel = channelFor(stateDir, env); const exe = cliExe(channel, env); if (!exe || same(exe, configured)) return null;
  const from = channelOf(configured);
  return { exe, detail: `Devin CLI ${CHANNEL_LABEL[channel]} ${versionOf(exe) ?? ''} に切り替えられます。更新に合格するまで今の Devin を使い続けます${from && from !== channel ? `。${CHANNEL_LABEL[from]} で作った会話は切り替え後に再開できません` : ''}` };
}
/** Without it, a background process of the previous version could keep answering after an update. */
export const cliArgs = (args: unknown): string[] => {
  const a = Array.isArray(args) && args.every((x) => typeof x === 'string') && args.length ? args as string[] : ['acp'];
  return a.includes('--process-model') ? a : [...a, '--process-model', 'in-process'];
};
