// Message rewind for Devin sessions. Paseo's ACP adapter rejects `session.revert`, so this wraps the registration: it advertises the capability for
// sessions whose proxy reported support (`_dab/ready`), attaches revert tokens (= Devin step ids) to user messages, and turns `session.revert` into an
// extension request on the session's own ACP connection (through the documented AcpConfigureContext.request).
import type { ProviderConnection, ProviderEvent, ProviderInput, ProviderRegistration } from '@getpaseo/plugin/server/provider';
import type { AcpTransformer } from '@getpaseo/plugin/server/acp';

const SETTING = 'dab.revert';
const HOLD_MS = 3000;
type ItemEvent = Extract<ProviderEvent, { type: 'timeline.item' }>;
type Session = { ready: boolean; held: ProviderEvent[] | null; timer?: ReturnType<typeof setTimeout>; items: Map<string, ItemEvent>; steps: Map<string, string>; emit: (e: ProviderEvent) => void };

export function createRevertSupport() {
  const sessions = new Map<string, Session>();
  const session = (id: string): Session => { let s = sessions.get(id); if (!s) { if (sessions.size >= 500) sessions.delete(sessions.keys().next().value!); s = { ready: false, held: null, items: new Map(), steps: new Map(), emit: () => {} }; sessions.set(id, s); } return s; };
  const flush = (s: Session) => { clearTimeout(s.timer); const held = s.held ?? []; s.held = null; for (const e of held) s.emit(e); };
  const withToken = (e: ItemEvent, stepId: string): ItemEvent => ({ ...e, item: { ...e.item, revertToken: stepId } });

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
      const emit = (e: ProviderEvent) => { for (const l of listeners) l(e); };
      const route = (event: ProviderEvent) => {
        if (!('sessionId' in event) || typeof event.sessionId !== 'string') return emit(event);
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
      const off = inner.onEvent(route);
      const connection: ProviderConnection = {
        version: inner.version, capabilities: [...inner.capabilities, ...extra],
        async send(input: ProviderInput) {
          if (input.type !== 'session.revert') return inner.send(input);
          if (input.scope === 'files') return emit({ type: 'request.failed', requestId: input.requestId, error: { message: 'Devin cannot rewind files without the conversation' } });
          return inner.send({ type: 'session.configure', requestId: input.requestId, sessionId: input.sessionId, changes: { settings: { [SETTING]: { stepId: input.token, scope: input.scope } } } });
        },
        onEvent(l) { listeners.add(l); return () => { listeners.delete(l); }; },
        async close() { await inner.close(); off(); for (const id of mine) { clearTimeout(sessions.get(id)?.timer); sessions.delete(id); } listeners.clear(); },
      };
      return connection;
    } };
  }
  return { transformer, wrap };
}
