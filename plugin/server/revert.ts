// Message rewind for Devin sessions. Paseo's ACP adapter rejects `session.revert`, so this wraps the registration: it advertises the capability for
// sessions whose proxy reported support (`_dab/ready`), attaches revert tokens (= Devin step ids) to user messages, and turns `session.revert` into an
// extension request on the session's own ACP connection (through the documented AcpConfigureContext.request).
//
// After a rewind Paseo closes the session and opens it again to rebuild its history, which takes ~5 s. The rewind itself is done and verified by then,
// so the wrapper answers that close and open at once from what it already knows and lets the real ones run behind them; anything sent meanwhile waits.
// This happens only for the exact sequence rewind -> close -> open of the same conversation; anything else takes the ordinary path.
import type { ProviderConnection, ProviderEvent, ProviderInput, ProviderRegistration } from '@getpaseo/plugin/server/provider';
import type { AcpTransformer } from '@getpaseo/plugin/server/acp';

const SETTING = 'dab.revert';
const HOLD_MS = 3000;
const QUICK_MS = 30_000;
const OPEN_MS = 60_000;
const RETRY_MS = [1000, 3000];                                            // a busy Windows can fail to end or start a process in time
type Ev<T extends ProviderEvent['type']> = Extract<ProviderEvent, { type: T }>;
type ItemEvent = Ev<'timeline.item'>;
type OpenInput = Extract<ProviderInput, { type: 'session.open' }>;
type Message = { event: ItemEvent; stepId?: string };
type Session = {
  ready: boolean; held: ProviderEvent[] | null; timer?: ReturnType<typeof setTimeout>; items: Map<string, ItemEvent>; steps: Map<string, string>; emit: (e: ProviderEvent) => void;
  messages: Map<string, Message>; opened?: Ev<'session.opened'>; config?: Ev<'session.config'>; commands?: Ev<'session.commands'>;
};
/** What is left of a conversation right after a verified rewind. */
type Rewound = { kept: Message[]; ids: string[]; opened: Ev<'session.opened'>; config?: Ev<'session.config'>; commands?: Ev<'session.commands'>; timer: ReturnType<typeof setTimeout> };
/** A session Paseo already considers open while the real one is still loading. `settled` resolves when the adapter has answered the real open. */
type Opening = { requestId: string; kept: string[]; queue: ProviderInput[]; buffered: ProviderEvent[]; live: boolean; input: OpenInput; retries: number; sent: boolean; deadline?: ReturnType<typeof setTimeout>; settled: Promise<void>; settle: () => void };
/** A Devin process Paseo no longer tracks. Until `end` returns null it may be alive, so its conversation must not be opened again. */
type Leftover = { sessionId: string; after?: Promise<void>; running?: Promise<string | null> };

export function createRevertSupport() {
  const sessions = new Map<string, Session>();
  const leftovers = new Map<string, { end: () => Promise<string | null> }>();   // by persistence handle, shared by all connections
  const rewound = new Map<string, Rewound>();                              // by persistence handle (the Devin session)
  const session = (id: string): Session => { let s = sessions.get(id); if (!s) { if (sessions.size >= 500) for (const [k, v] of sessions) if (!v.opened) { sessions.delete(k); break; } s = { ready: false, held: null, items: new Map(), steps: new Map(), messages: new Map(), emit: () => {} }; sessions.set(id, s); } return s; };
  const flush = (s: Session) => { clearTimeout(s.timer); const held = s.held ?? []; s.held = null; for (const e of held) s.emit(e); };
  const withToken = (e: ItemEvent, stepId: string): ItemEvent => ({ ...e, item: { ...e.item, revertToken: stepId } });
  const key = (p: unknown) => JSON.stringify(p);

  const transformer: AcpTransformer = {
    notification({ method, params }, { sessionId }) {
      if (!method.startsWith('_dab/')) return null;
      const p = params as { id?: string; stepId?: string }; const s = session(sessionId);
      if (method === '_dab/ready') s.ready = true;
      else if (method === '_dab/prompt' && !p.id) flush(s);
      else if (method === '_dab/prompt' && p.id && s.held) {              // the id Paseo stores for this prompt is the one Devin replays later
        const first = s.held[0] as ItemEvent; const e = { ...first, item: { ...first.item, messageId: p.id } } as ItemEvent;
        s.held[0] = e; s.items.set(p.id, e); flush(s);
      } else if (method === '_dab/step' && p.id && p.stepId) {
        s.steps.set(p.id, p.stepId);
        const e = s.items.get(p.id); if (e) { s.items.delete(p.id); s.emit(withToken(e, p.stepId)); }   // same id and text: Paseo only takes the token
      }
      return null;
    },
    async configure(change, context) {
      if (change.target !== 'setting' || change.id !== SETTING) return 'pass';
      await context.request('_dab/revert', change.value); return 'handled';
    },
  };

  function wrap(registration: ProviderRegistration): ProviderRegistration {
    return { ...registration, async connect(request) {
      const inner = await registration.connect(request);
      const extra = ['session.revert.conversation', 'session.revert.both'].filter((c) => request.capabilities.includes(c));
      const listeners = new Set<(e: ProviderEvent) => void>(); const mine = new Set<string>();
      const reverting = new Map<string, { sessionId: string; stepId: unknown }>();   // by request id
      const closing = new Map<string, { sessionId: string; done: (error: string | null) => void }>();      // real closes Paseo no longer waits for, by request id
      const opening = new Map<string, Opening>();                                      // by session id
      const leaving = new Map<string, Opening>();                                       // abandoned while the adapter was still opening them
      const owned = new Map<string, string>();                                          // leftovers of this connection: closing it ends them
      const quiet = new Set<string>();                                                 // Paseo was told these are closed
      const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref?.(); });
      const dead = new Set<string>();                                                  // failed behind Paseo's back: the adapter does not know them (any more)
      let closed = false; let serial = 0;
      const toHost = (e: ProviderEvent) => { for (const l of listeners) l(e); };
      const failInput = (i: ProviderInput, message: string) => {
        if (i.type === 'session.prompt') toHost({ type: 'session.prompt_result', sessionId: i.sessionId, clientMessageId: i.prompt.clientMessageId, result: { type: 'failed', error: { message } } });
        else if (i.type === 'session.close') { toHost({ type: 'session.closed', sessionId: i.sessionId }); toHost({ type: 'request.completed', requestId: i.requestId }); }   // nothing is left to close
        else if ('requestId' in i) toHost({ type: 'request.failed', requestId: i.requestId, error: { message } });
      };

      /** Remember what a later rewind needs, then pass the event on. */
      const emit = (e: ProviderEvent) => {
        if ('sessionId' in e && typeof e.sessionId === 'string') {
          const s = sessions.get(e.sessionId);
          if (s && e.type === 'session.opened') s.opened = e;
          else if (s && e.type === 'session.config') s.config = e;
          else if (s && e.type === 'session.commands') s.commands = e;
          else if (s?.ready && e.type === 'timeline.item' && e.item.type === 'user_message') { const id = e.item.messageId ?? e.item.id; s.messages.set(id, { event: e, stepId: typeof e.item.revertToken === 'string' ? e.item.revertToken : s.messages.get(id)?.stepId }); }
        }
        toHost(e);
      };

      const afterRevert = ({ sessionId, stepId }: { sessionId: string; stepId: unknown }) => {
        const s = sessions.get(sessionId); const persistence = s?.opened?.persistence; if (!s?.opened || !persistence) return;
        const all = [...s.messages.values()]; const at = all.findIndex((m) => m.stepId === stepId); const kept = all.slice(0, at);
        const ids = [...s.steps.keys()].slice(0, [...s.steps.values()].indexOf(stepId as string));   // what a reload must report; includes messages the adapter shows no row for (image only)
        if (at < 0 || kept.some((m) => !m.stepId)) return;                 // not fully known: ordinary reopen
        const k = key(persistence); clearTimeout(rewound.get(k)?.timer);
        const timer = setTimeout(() => rewound.delete(k), QUICK_MS); timer.unref?.();
        rewound.set(k, { kept, ids, opened: s.opened, config: s.config, commands: s.commands, timer });
      };

      /** End a process Paseo is done with; its conversation stays blocked until that is confirmed. */
      const endBehind = (k: string, sessionId: string, after?: Promise<void>): Promise<string | null> => {
        const left: Leftover = { sessionId, after }; quiet.add(sessionId);
        const attempt = () => new Promise<string | null>((done) => {
          const requestId = `dab-close-${++serial}`; closing.set(requestId, { sessionId, done });
          inner.send({ type: 'session.close', requestId, sessionId }).catch((err) => { closing.delete(requestId); const m = String((err as Error).message); done(/^Unknown (ACP )?session|does not exist|not found/i.test(m) ? null : m); });
        });
        const run = async (): Promise<string | null> => {
          if (left.after) { const late = await Promise.race([left.after.then(() => false), pause(OPEN_MS).then(() => true)]); if (late) { void left.after.then(() => entry.end()); return 'Devin is still loading the conversation; if this persists, restart the Paseo daemon'; } left.after = undefined; }
          let error = await attempt();
          for (const ms of RETRY_MS) { if (error === null || closed) break; await pause(ms); error = await attempt(); }
          if (error === null) { quiet.delete(sessionId); if (leftovers.get(k) === entry) { leftovers.delete(k); owned.delete(k); } }
          return error;
        };
        const entry = { end: () => left.running ??= run().finally(() => { left.running = undefined; }) };
        leftovers.set(k, entry); owned.set(k, sessionId); return entry.end();
      };
      const forget = (sessionId: string) => { const s = sessions.get(sessionId); clearTimeout(s?.timer); sessions.delete(sessionId); mine.delete(sessionId); };
      /** Stop presenting a session that is still opening. Whatever the adapter has started for it is ended in the background. */
      const leave = (sessionId: string, o: Opening, alive: boolean) => {
        opening.delete(sessionId); clearTimeout(o.deadline); forget(sessionId);
        if (alive && o.sent) { leaving.set(sessionId, o); void endBehind(key(o.input.persistence), sessionId, o.settled); }
      };
      const giveUp = (sessionId: string, o: Opening, message: string, alive: boolean) => {
        leave(sessionId, o, alive); dead.add(sessionId);
        toHost({ type: 'session.runtime_failed', sessionId, error: { message: `DAB: the conversation was rewound, but reopening it failed (${message}). Reload the agent before continuing.` } });
        for (const i of o.queue) failInput(i, 'DAB: the session could not be reopened after the rewind; reload the agent');
      };
      const startReal = (sessionId: string, o: Opening) => {
        if (closed || opening.get(sessionId) !== o) return;
        session(sessionId).steps.clear(); o.buffered = []; o.sent = true; o.settled = new Promise((r) => { o.settle = r; });
        o.deadline ??= setTimeout(() => { if (opening.get(sessionId) === o && !o.live) giveUp(sessionId, o, 'Devin did not finish loading it in time', true); }, OPEN_MS);
        inner.send(o.input).catch((err) => { o.settle(); if (opening.get(sessionId) === o) giveUp(sessionId, o, String((err as Error).message), false); });
      };

      /** Events of a session whose open Paseo has already been told about. */
      const whileOpening = (sessionId: string, o: Opening, e: ProviderEvent) => {
        if (e.type === 'request.failed') {                                // the adapter has cleaned up after a failed open
          o.settle(); if (o.retries >= 1) return giveUp(sessionId, o, e.error.message, false);
          o.retries++; o.sent = false; return void pause(RETRY_MS[0]!).then(() => startReal(sessionId, o));
        }
        if (e.type === 'session.runtime_failed') return giveUp(sessionId, o, e.error.message, true);   // the adapter answers the open once it has cleaned up; only then is the process gone
        if (e.type === 'session.closed') { o.settle(); return giveUp(sessionId, o, e.error?.message ?? 'the session ended', false); }
        const s = session(sessionId);
        if (e.type === 'session.opened') { s.opened = { ...e, capabilities: [...e.capabilities, ...extra] }; return; }
        if (e.type === 'timeline.item') return;                            // Paseo already has the replayed history
        if (e.type !== 'session.ready') { o.buffered.push(e); return; }
        o.settle(); const seen = [...s.steps.keys()];                      // from the proxy, so messages without text count too
        if (seen.length !== o.kept.length || seen.some((id, i) => id !== o.kept[i])) return giveUp(sessionId, o, 'the reloaded history does not match', true);
        clearTimeout(o.deadline); o.live = true;                                                     // events flow normally from here; inputs keep queueing until the queue is drained, so none overtakes
        for (const b of o.buffered) route(b);
        void (async () => { for (let i = o.queue.shift(); i; i = o.queue.shift()) { try { await forward(i); } catch (err) { failInput(i, String((err as Error).message)); } } opening.delete(sessionId); })();
      };

      const route = (event: ProviderEvent) => {
        const requestId = 'requestId' in event ? event.requestId : undefined;
        if (requestId !== undefined && closing.has(requestId) && (event.type === 'request.completed' || event.type === 'request.failed')) { const c = closing.get(requestId)!; closing.delete(requestId); c.done(event.type === 'request.failed' ? event.error.message : null); return; }
        if (requestId !== undefined && reverting.has(requestId)) { const r = reverting.get(requestId)!; reverting.delete(requestId); if (event.type === 'request.completed') afterRevert(r); }
        for (const [id, o] of leaving) if ((requestId !== undefined && requestId === o.requestId) || (event.type === 'session.closed' && event.sessionId === id)) { if (event.type === 'session.ready' || event.type === 'request.failed' || event.type === 'session.closed') { leaving.delete(id); o.settle(); } return; }
        if (event.type === 'request.failed') for (const [id, o] of opening) if (!o.live && o.requestId === event.requestId) return whileOpening(id, o, event);
        if (!('sessionId' in event) || typeof event.sessionId !== 'string') return emit(event);
        const o = opening.get(event.sessionId); if (o && !o.live) return whileOpening(event.sessionId, o, event);
        if (quiet.has(event.sessionId)) return;       // Paseo was told this session is closed
        const s = session(event.sessionId); s.emit = emit; mine.add(event.sessionId);
        if (event.type === 'session.closed') { flush(s); sessions.delete(event.sessionId); mine.delete(event.sessionId); return emit(event); }
        if (s.held && event.type === 'timeline.item' && event.item.type === 'user_message') flush(s);   // never attach a later prompt's id to an earlier message
        if (s.held) { s.held.push(event); return; }
        if (event.type === 'session.opened' && s.ready) return emit({ ...event, capabilities: [...event.capabilities, ...extra] });
        if (event.type === 'timeline.item' && event.item.type === 'user_message' && s.ready) {
          if (event.item.clientMessageId) { s.held = [event]; s.timer = setTimeout(() => flush(s), HOLD_MS); return; }   // until the proxy names the prompt (local round trip)
          const step = event.item.messageId ? s.steps.get(event.item.messageId) : undefined;
          return emit(step ? withToken(event, step) : event);
        }
        emit(event);
      };

      const quickClose = (input: Extract<ProviderInput, { type: 'session.close' }>, k: string) => {
        const s = session(input.sessionId); flush(s); forget(input.sessionId);
        toHost({ type: 'session.closed', sessionId: input.sessionId }); toHost({ type: 'request.completed', requestId: input.requestId });
        void endBehind(k, input.sessionId);
      };
      const ended = (k: string): Promise<string | null> => leftovers.get(k)?.end() ?? Promise.resolve(null);
      const quickOpen = (input: OpenInput, r: Rewound) => {
        const id = input.sessionId; const s = session(id); s.emit = emit; mine.add(id); s.ready = true;
        const o: Opening = { requestId: input.requestId, kept: r.ids, queue: [], buffered: [], live: false, input, retries: 0, sent: false, settled: Promise.resolve(), settle: () => {} };
        opening.set(id, o);
        emit({ ...r.opened, requestId: input.requestId, sessionId: id, title: input.config.title, cwd: input.config.cwd });
        if (r.config) emit({ ...r.config, sessionId: id });
        for (const m of r.kept) { const { clientMessageId: _, ...item } = m.event.item as typeof m.event.item & { clientMessageId?: string }; emit(withToken({ ...m.event, sessionId: id, item } as ItemEvent, m.stepId!)); }
        if (r.commands) emit({ ...r.commands, sessionId: id });
        emit({ type: 'session.ready', requestId: input.requestId, sessionId: id });
        void ended(key(input.persistence)).then((error) => { if (opening.get(id) !== o) return; if (error !== null) giveUp(id, o, `the previous process did not end: ${error}`, false); else startReal(id, o); });
      };

      const forward = async (input: ProviderInput): Promise<void> => {
        if (input.type === 'session.close') {
          if (dead.delete(input.sessionId)) return failInput(input, '');
          const p = sessions.get(input.sessionId)?.opened?.persistence;
          if (p && rewound.has(key(p))) return quickClose(input, key(p));
        }
        if (input.type === 'session.open' && input.persistence) {
          const k = key(input.persistence); const r = rewound.get(k);
          if (r) { rewound.delete(k); clearTimeout(r.timer); if (input.history === 'replay') return quickOpen(input, r); }
          if (leftovers.has(k)) return void ended(k).then((error) => { if (error !== null) return failInput(input, `DAB: the previous Devin process of this conversation did not end (${error}). Try again; if this persists, restart the Paseo daemon`); return inner.send(input); }).catch((err) => failInput(input, String((err as Error).message)));
        }
        if (input.type === 'session.prompt') { const p = sessions.get(input.sessionId)?.opened?.persistence; if (p) rewound.delete(key(p)); }   // the conversation moved on
        if (input.type !== 'session.revert') return inner.send(input);
        if (input.scope === 'files') return toHost({ type: 'request.failed', requestId: input.requestId, error: { message: 'Devin cannot rewind files without the conversation' } });
        reverting.set(input.requestId, { sessionId: input.sessionId, stepId: input.token });
        try { return await inner.send({ type: 'session.configure', requestId: input.requestId, sessionId: input.sessionId, changes: { settings: { [SETTING]: { stepId: input.token, scope: input.scope } } } }); }
        catch (err) { reverting.delete(input.requestId); throw err; }
      };

      const off = inner.onEvent(route);
      const connection: ProviderConnection = {
        version: inner.version, capabilities: [...inner.capabilities, ...extra],
        async send(input: ProviderInput) {
          const o = 'sessionId' in input && input.type !== 'session.open' ? opening.get(input.sessionId) : undefined;
          if (o && !o.live && input.type === 'session.close') {            // Paseo waits only 3 s for a close when it reloads
            leave(o.input.sessionId, o, true); for (const i of o.queue) failInput(i, 'The session was closed');
            return failInput(input, '');
          }
          if (o) { o.queue.push(input); return; }
          return forward(input);
        },
        onEvent(l) { listeners.add(l); return () => { listeners.delete(l); }; },
        async close() {
          closed = true; for (const o of [...opening.values(), ...leaving.values()]) { clearTimeout(o.deadline); o.settle(); }
          opening.clear(); leaving.clear(); for (const c of closing.values()) c.done('closing');
          try { await inner.close(); } finally { off(); for (const k of owned.keys()) leftovers.delete(k); owned.clear(); for (const id of [...mine]) forget(id); listeners.clear(); }
        },
      };
      return connection;
    } };
  }
  return { transformer, wrap };
}
