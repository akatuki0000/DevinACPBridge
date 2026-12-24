// Holds the update run, answers the UI, and raises one notification per newly detected problem.
import type { PluginNotifications } from '@getpaseo/plugin/server';
import { checkAll } from './status.ts';
import { channelFor, cliExe, readChoice, writeChoice } from './cli.ts';
import { runUpdate, type UpdateDeps } from './update.ts';
import type { Channel, DabStatus } from '../shared/dab.ts';

export function createController(deps: Omit<UpdateDeps, 'log'>, notifications?: PluginNotifications) {
  let running = false; let lastResult: DabStatus['lastResult'] = null; const log: string[] = []; let notified = '';
  const note = (line: string) => { log.push(`${new Date().toLocaleTimeString()} ${line}`); if (log.length > 50) log.shift(); console.log(line); };
  async function status(): Promise<DabStatus> { const channel = channelFor(deps.stateDir);
    return { targets: await checkAll(deps.stateDir), running, lastResult, log: [...log], cli: { choice: readChoice(deps.stateDir), channel, exe: cliExe(channel) } };
  }
  function setChannel(channel: Channel | null) { if (running) throw new Error('更新が終わってから変更してください'); writeChoice(deps.stateDir, channel); }
  async function watch(): Promise<void> {
    if (running) return;
    const bad = (await checkAll(deps.stateDir)).filter((t) => t.state !== 'ok');
    const key = bad.map((t) => `${t.id}:${t.state}:${t.detail}`).join('|');
    if (!key) { notified = ''; return; }
    if (key === notified || !notifications) return;
    const setup = bad.some((t) => t.state === 'not_configured');
    // What to do comes first: the OS cuts long bodies off.
    const r = await notifications.send({ title: setup ? 'DAB: 初回セットアップが必要です' : 'DAB: 更新が必要です', body: `サイドバーの DAB の行から${setup ? 'セットアップ' : '更新'}。${bad[0]!.detail}`, key: 'dab-update', open: { type: 'screen', screenId: 'dab' } });
    if (r.status === 'sent') notified = key;                             // otherwise retry at the next check
  }
  function start(): { started: boolean } {
    if (running) return { started: false };
    running = true; lastResult = null; log.length = 0; note('更新を開始しました');
    void runUpdate({ ...deps, log: note })
      .then((ok) => { lastResult = ok ? 'ok' : 'failed'; }, (e) => { lastResult = 'failed'; note(String((e as Error).message)); })
      .finally(() => { running = false; note(lastResult === 'ok' ? '更新が完了しました' : '更新は完了しませんでした'); });
    return { started: true };
  }
  return { status, watch, start, setChannel };
}
