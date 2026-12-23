// ACP JSON-RPC message transformer. Touches only session/new|load|resume (setup) and the first non-command session/prompt;
// every other message is forwarded verbatim. Pure (no I/O) apart from the injected ledger.
import { intake, IntakeError } from '../core/profile.ts';
import { detectSystemPrompt, nativePayload } from '../core/capability.ts';
import { selectRoute } from '../core/route.ts';
import { Routes, type Caps, type Cert, type Msg, type Policy, type Profile, type Route } from '../core/types.ts';
import { Ledger, LedgerCorrupt } from '../state/ledger.ts';

const SETUP = new Set(['session/new', 'session/load', 'session/resume']);
const TAG = (t: string) => `<dab_role_contract>\n${t}\n</dab_role_contract>`;   // user-level text, NOT a system message

export type BridgeOpts = {
  policy?: Policy; allowFirstPrompt?: boolean; allowHook?: boolean; deliveryOwner?: 'dab' | 'external'; maxProfileBytes?: number;
  certNative?: Cert | null; hookCert?: Cert | null; promptCert?: Cert | null; clientSendsNative?: boolean;
  identity?: Record<string, string | null>; identityFrom?: (init: any) => Record<string, string | null>; now?: number | (() => number); allowMock?: boolean;
};
type Rec = { digest: string; route: Route; state: string; text?: string };
type Pending = { kind: 'init' } | { kind: 'setup'; method: string; sid?: string; rec: Rec | null } | { kind: 'prompt'; sid: string; text: string } | { kind: 'plain' };
type Out = { forward: Msg[]; reply: Msg[] };
const err = (id: Msg['id'], code: number, message: string): Msg => ({ jsonrpc: '2.0', id, error: { code, message } });

export class Bridge {
  caps: Caps | null = null;
  sessions = new Map<string, Rec>();
  pending = new Map<number | string, Pending>();
  events: Array<Record<string, unknown>> = [];          // in-memory diagnostics (digests only)
  hookRegistry = new Map<string, string>();
  opts: BridgeOpts; private ledger: Ledger | null;
  constructor(opts: BridgeOpts = {}, ledger: Ledger | null = null) { this.opts = opts; this.ledger = ledger; }

  private t() { const n = this.opts.now; return typeof n === 'function' ? n() : n ?? Date.now(); }
  private log(ev: string, data: Record<string, unknown> = {}) { this.events.push({ ev, ...data }); try { this.ledger?.event(ev, data); } catch { /* diagnostics must never break traffic */ } }
  /** Persist a state change. Returns false (and logs) if the ledger write failed; never throws on I/O errors. A corrupt ledger is still reported by throwing LedgerCorrupt only on reads. */
  private bind(sid: string, rec: Rec, state: Rec['state']): boolean {
    try { this.ledger?.bind(sid, rec.digest, rec.route, state as any); rec.state = state; return true; }
    catch (e) { this.events.push({ ev: 'ledger_write_failed', state, error: String((e as Error).message).slice(0, 120) }); return false; }
  }

  fromClient(msg: Msg): Out {
    if (msg.method === 'initialize' && msg.id !== undefined) { this.pending.set(msg.id, { kind: 'init' }); return { forward: [msg], reply: [] }; }
    if (msg.method && SETUP.has(msg.method)) return this.setup(msg);
    if (msg.method === 'session/prompt') return this.prompt(msg);
    const meta = msg.params?._meta;
    if (meta && typeof meta === 'object' && 'dab' in meta) {            // e.g. session/fork: the internal DTO must never reach the agent
      const params = structuredClone(msg.params); delete params._meta.dab; if (Object.keys(params._meta).length === 0) delete params._meta;
      return { forward: [{ ...msg, params }], reply: [] };
    }
    return { forward: [msg], reply: [] };
  }

  fromAgent(msg: Msg): Out {
    if (msg.id !== undefined && (msg.result !== undefined || msg.error) && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!; this.pending.delete(msg.id);
      if (p.kind === 'init' && msg.result) {
        this.caps = detectSystemPrompt(msg.result);
        if (this.opts.identityFrom) this.opts.identity = this.opts.identityFrom(msg.result);
      } else if (p.kind === 'setup') {
        if (!msg.error && p.rec) {                                     // success = no error (a null result is still a success)
          const sid = (msg.result?.sessionId as string | undefined) ?? p.sid;
          if (sid) { this.sessions.set(sid, p.rec); this.bind(sid, p.rec, p.rec.route === Routes.NATIVE ? 'DELIVERED' : 'BOUND'); if (p.rec.route === Routes.HOOK_CONTEXT && p.rec.text) this.hookRegistry.set(sid, p.rec.text); }
          this.log('setup_ok', { method: p.method, route: p.rec.route, digest: p.rec.digest });
        } else if (msg.error) this.log('setup_rejected', { method: p.method, code: msg.error.code, route: p.rec?.route ?? 'NONE' });   // REJECTED is not AMBIGUOUS
      } else if (p.kind === 'prompt') {
        const s = this.sessions.get(p.sid);
        if (s) {
          if (msg.error) { s.text = p.text; this.bind(p.sid, s, 'BOUND'); this.log('first_prompt_rejected', { code: msg.error.code, digest: s.digest }); }   // explicit refusal: the model did not see it, keep it for the next ordinary prompt
          else if (msg.result?.stopReason === 'cancelled') { this.bind(p.sid, s, 'AMBIGUOUS'); this.log('first_prompt_cancelled', { digest: s.digest }); }              // may or may not have been seen: never resend
          else { this.bind(p.sid, s, 'DELIVERED'); this.log('first_prompt_result', { ok: true, digest: s.digest }); }
        }
      }
    }
    return { forward: [msg], reply: [] };
  }

  /** Transport lost with a first prompt outstanding => AMBIGUOUS. Never auto-resend (T12). */
  onDisconnect(): void {
    for (const p of this.pending.values()) if (p.kind === 'prompt') { const s = this.sessions.get(p.sid); if (s && s.state === 'SENDING') { this.bind(p.sid, s, 'AMBIGUOUS'); this.log('ambiguous', { digest: s.digest }); } }
  }

  private setup(msg: Msg): Out {
    const m0 = msg.params?._meta;
    if (!(m0 && typeof m0 === 'object' && 'dab' in m0)) {      // nothing of ours present: forward the original object untouched
      if (msg.id !== undefined) this.pending.set(msg.id, { kind: 'setup', method: msg.method!, sid: msg.params?.sessionId, rec: null });
      return { forward: [msg], reply: [] };
    }
    const params = structuredClone(msg.params ?? {});
    const dto = params._meta?.dab?.profile;
    if (params._meta && 'dab' in params._meta) { delete params._meta.dab; if (Object.keys(params._meta).length === 0) delete params._meta; }   // internal DTO never reaches the agent
    const out: Msg = { ...msg, params };
    const passthrough = (): Out => { if (msg.id !== undefined) this.pending.set(msg.id, { kind: 'setup', method: msg.method!, sid: params.sessionId, rec: null }); return { forward: [out], reply: [] }; };
    if (dto === undefined) return passthrough();                                           // T22: no profile => untouched
    let prof: Profile | null;
    try { prof = intake(dto, this.opts.maxProfileBytes); } catch (e) { if (e instanceof IntakeError) return { forward: [], reply: [err(msg.id, -32602, `DAB intake: ${e.code}`)] }; throw e; }
    if (!prof) return passthrough();
    const isNew = msg.method === 'session/new';
    const sid: string | undefined = params.sessionId;
    let prior: ReturnType<Ledger['get']> | undefined;
    try { prior = !isNew && sid ? this.ledger?.get(sid) : undefined; if (isNew) this.ledger?.get('-'); }
    catch (e) { if (e instanceof LedgerCorrupt) return { forward: [], reply: [err(msg.id, -32000, `DAB: ledger corrupt (fail-closed): ${e.message}`)] }; throw e; }
    const mem = !isNew && sid ? this.sessions.get(sid) : undefined;
    const known = prior ?? (mem ? { digest: mem.digest, state: mem.state } : undefined);
    if (!isNew && known && known.digest !== prof.digest) { this.log('profile_changed_ignored', { digest: prof.digest }); return passthrough(); }   // T15: existing sessions stay fixed
    if (!isNew && known && known.state !== 'BOUND') { this.log('already_handled', { state: known.state, digest: prof.digest }); return passthrough(); }    // DELIVERED / AMBIGUOUS / FAILED: no re-injection
    if (!this.caps) return { forward: [], reply: [err(msg.id, -32000, 'DAB_NOT_INITIALIZED: initialize has not completed')] };
    const boundFp = !isNew && (prior?.route ?? mem?.route) === Routes.FIRST_PROMPT;      // B09: a session bound to first-prompt stays on it
    const caps = boundFp ? { ...this.caps, advertised: false, modes: { append: false, override: false }, methods: [] as string[] } : this.caps;
    const sel = selectRoute({ ...this.opts, ...(boundFp ? { certNative: null } : {}), profile: prof, caps, now: this.t(), existingSession: !isNew, bindingKnown: !!known });
    this.log('route', { method: msg.method, route: sel.route, digest: prof.digest, ...(sel.warn ? { warn: true } : {}) });
    if (sel.blocked) return { forward: [], reply: [err(msg.id, -32000, `DAB: ${sel.route}: ${sel.reason} (Paseo の「DAB の状態と更新」で確認してください)`)] };   // fail loud, never silently drop a role
    if (sel.route === Routes.NONE || sel.route === Routes.EXTERNAL || sel.route === Routes.BYPASS_NATIVE) return passthrough();
    const rec: Rec = { digest: prof.digest, route: sel.route, state: 'BOUND', text: prof.text };
    if (sel.route === Routes.NATIVE) {
      if (!this.caps.methods.includes(msg.method!)) return { forward: [], reply: [err(msg.id, -32000, `DAB: agent does not advertise systemPrompt for ${msg.method}`)] };   // no silent method fallback
      params.systemPrompt = nativePayload(prof.text); delete rec.text;
    }
    if (msg.id !== undefined) this.pending.set(msg.id, { kind: 'setup', method: msg.method!, sid, rec });
    return { forward: [out], reply: [] };
  }

  private prompt(msg: Msg): Out {
    const sid: string | undefined = msg.params?.sessionId;
    const s = sid ? this.sessions.get(sid) : undefined;
    const plain = (): Out => { if (msg.id !== undefined && sid) this.pending.set(msg.id, { kind: 'plain' }); return { forward: [msg], reply: [] }; };
    if (!s || s.route !== Routes.FIRST_PROMPT || s.state !== 'BOUND' || !s.text) return plain();
    const blocks: any[] = Array.isArray(msg.params.prompt) ? msg.params.prompt : [];
    const first = blocks[0];
    if (!blocks.length || (first?.type === 'text' && typeof first.text === 'string' && first.text.trimStart().startsWith('/'))) { this.log('deferred_slash_command'); return plain(); }   // never corrupt a /command; deliver on next ordinary prompt
    const params = structuredClone(msg.params); params.prompt = [{ type: 'text', text: TAG(s.text) }, ...blocks];   // original blocks, order and attachments preserved
    const text = s.text;
    if (!this.bind(sid!, s, 'SENDING')) return { forward: [], reply: [err(msg.id, -32000, 'DAB: cannot persist delivery state (ledger write failed); prompt not sent, retry')] };   // never send an unrecorded first prompt
    delete s.text;
    if (msg.id !== undefined) this.pending.set(msg.id, { kind: 'prompt', sid: sid!, text });
    return { forward: [{ ...msg, params }], reply: [] };
  }

  /** Hook adapter (kept for the future HOOK_CONTEXT option; disabled by config in Gate C). */
  hook(stdin: any): Json | null {
    const text = this.hookRegistry.get(stdin?.session_id);
    if (!text || !['UserPromptSubmit', 'SessionStart'].includes(stdin?.hook_event_name)) return null;
    this.hookRegistry.delete(stdin.session_id);
    return { hookSpecificOutput: { hookEventName: stdin.hook_event_name, additionalContext: text } };
  }
}
type Json = Record<string, unknown>;
