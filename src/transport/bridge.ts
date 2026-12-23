// ACP JSON-RPC message transformer. Touches only session/new|load|resume (setup) and the first non-command session/prompt;
// every other message is forwarded verbatim. Pure (no I/O) apart from the injected ledger.
import { randomUUID } from 'node:crypto';
import { intake, IntakeError } from '../core/profile.ts';
import { detectSystemPrompt, nativePayload } from '../core/capability.ts';
import { selectRoute } from '../core/route.ts';
import { Routes, type Caps, type Cert, type Msg, type Policy, type Profile, type Route } from '../core/types.ts';
import { Ledger, LedgerCorrupt } from '../state/ledger.ts';

const SETUP = new Set(['session/new', 'session/load', 'session/resume']);
const MARK = 'cognition.ai/clientMessageId';
const ROLE_OPEN = '<dab_role_contract>';
const TAG = (t: string) => `<dab_role_contract>\n${t}\n</dab_role_contract>`;   // user-level text, NOT a system message

export type BridgeOpts = {
  policy?: Policy; allowFirstPrompt?: boolean; allowHook?: boolean; deliveryOwner?: 'dab' | 'external'; maxProfileBytes?: number;
  certNative?: Cert | null; hookCert?: Cert | null; promptCert?: Cert | null; clientSendsNative?: boolean;
  identity?: Record<string, string | null>; identityFrom?: (init: any) => Record<string, string | null>; now?: number | (() => number); allowMock?: boolean;
  allowRevert?: boolean;   // use Devin's (undocumented) cognition.ai/revert extension
};
type Rec = { digest: string; route: Route; state: string; text?: string };
type Pending = { kind: 'init' } | { kind: 'setup'; method: string; sid?: string; rec: Rec | null } | { kind: 'prompt'; sid: string; text: string; mark?: string } | { kind: 'plain'; mark?: string } | { kind: 'revert'; rearm: boolean; stepId: string } | { kind: 'verify'; answer: Msg; stepId: string };
type Out = { forward: Msg[]; reply: Msg[] };
const err = (id: Msg['id'], code: number, message: string): Msg => ({ jsonrpc: '2.0', id, error: { code, message } });

export class Bridge {
  caps: Caps | null = null;
  sessions = new Map<string, Rec>();
  pending = new Map<number | string, Pending>();
  events: Array<Record<string, unknown>> = [];          // in-memory diagnostics (digests only)
  hookRegistry = new Map<string, string>();
  private revertOk = false; private sid = ''; private steps: string[] = []; private roleStep: string | null = null; private roleRemoved = false; private verifies = 0;
  private severalSessions = false; private loadedDigest: string | null = null;
  private marks = new Map<string, string>();              // our prompt mark -> Devin step id
  opts: BridgeOpts; private ledger: Ledger | null;
  constructor(opts: BridgeOpts = {}, ledger: Ledger | null = null) { this.opts = opts; this.ledger = ledger; }

  private t() { const n = this.opts.now; return typeof n === 'function' ? n() : n ?? Date.now(); }
  private log(ev: string, data: Record<string, unknown> = {}) { this.events.push({ ev, ...data }); try { this.ledger?.event(ev, data); } catch { /* diagnostics must never break traffic */ } }
  /** Persist a state change. Returns false (and logs) if the ledger write failed; never throws on I/O errors. A corrupt ledger is still reported by throwing LedgerCorrupt only on reads. */
  private bind(sid: string, rec: Rec, state: Rec['state']): boolean {
    try { this.ledger?.bind(sid, rec.digest, rec.route, state as any); rec.state = state; return true; }
    catch (e) { this.events.push({ ev: 'ledger_write_failed', state, error: String((e as Error).message).slice(0, 120) }); return false; }
  }

  private note(method: string, params: Record<string, unknown> = {}): Msg { return { jsonrpc: '2.0', method, params }; }
  /** Tell the plugin which Devin step a user message is. Only called with evidence (the prompt's own response, or a replayed chunk): a wrong link would rewind too far. */
  private step(mark: string, stepId: string): Msg[] {
    if (!this.steps.includes(stepId)) this.steps.push(stepId);
    if (this.marks.get(mark) === stepId) return [];
    this.marks.set(mark, stepId); return [this.note('_dab/step', { id: mark, stepId })];
  }
  /** Devin assigns its own message ids but replays block _meta unchanged, so a mark on every block links the two across restarts. */
  private mark(params: any): { params: any; id?: string; notes: Msg[] } {
    if (!this.revertOk || !Array.isArray(params?.prompt)) return { params, notes: [] };
    const id = randomUUID();
    return { id, notes: [this.note('_dab/prompt', { id })], params: { ...params, prompt: params.prompt.map((b: any) => ({ ...b, _meta: { ...b?._meta, [MARK]: id } })) } };
  }
  /** True if exactly the known messages before `stepId` are left, in order (ids we never linked are ignored). */
  private rewoundTo(stepId: string, list: unknown): boolean {
    if (!Array.isArray(list)) return false;
    const left: unknown[] = list.filter((s: any) => s?.kind === 'prompt').map((s: any) => s.stepId); const at = this.steps.indexOf(stepId);
    if (left.includes(stepId)) return false;
    if (at < 0) return true;
    const keep = this.steps.slice(0, at), known = left.filter((s) => this.steps.includes(s as string));
    if (known.length !== keep.length || known.some((s, i) => s !== keep[i])) return false;
    this.steps = keep; return true;
  }
  private revert(msg: Msg): Out {
    const fail = (m: string): Out => ({ forward: [], reply: [err(msg.id, -32000, `DAB: ${m}`)] });
    const { stepId, scope } = msg.params ?? {}; const sid = this.sid;
    if (!this.revertOk || !sid || this.severalSessions || typeof stepId !== 'string') return fail('rewind is not available for this session');
    if ([...this.pending.values()].some((p) => p.kind === 'prompt' || p.kind === 'plain' || p.kind === 'revert' || p.kind === 'verify')) return fail('a turn is still running; stop it before rewinding');
    let rearm = false;
    try {
      const b = this.ledger?.get(sid);
      const at = this.steps.indexOf(stepId), role = this.roleStep ? this.steps.indexOf(this.roleStep) : -1;
      rearm = !!b && b.route === Routes.FIRST_PROMPT && !(role >= 0 && at > role);   // the role message goes away (or we cannot tell): deliver it again on the next prompt
      if (rearm && this.loadedDigest !== b!.digest) return fail('the profile changed since this conversation started, so its role could not be restored; choose a later message or start a new agent');
      // Recorded BEFORE the rewind and kept even if Devin reports an error (it may have rewound already): the worst case is a duplicate role, never a lost one.
      if (rearm && b!.state !== 'BOUND') this.ledger!.bind(sid, b!.digest, b!.route, 'BOUND');
    } catch (e) { return fail(`cannot record the rewind (${(e as Error).message}); nothing was changed`); }
    this.pending.set(msg.id!, { kind: 'revert', rearm, stepId });
    return { forward: [{ jsonrpc: '2.0', id: msg.id, method: '_cognition.ai/revert/execute', params: { sessionId: sid, stepId, skipFileUndo: scope !== 'both' } }], reply: [] };
  }

  fromClient(msg: Msg): Out {
    if (msg.method === '_dab/revert' && msg.id !== undefined) return this.revert(msg);
    if (msg.method === 'initialize' && msg.id !== undefined && this.opts.allowRevert) {
      this.pending.set(msg.id, { kind: 'init' }); const c = msg.params?.clientCapabilities;
      return { forward: [{ ...msg, params: { ...msg.params, clientCapabilities: { ...c, _meta: { ...c?._meta, 'cognition.ai/revert': true } } } }], reply: [] };
    }
    if (msg.method === 'initialize' && msg.id !== undefined) { this.pending.set(msg.id, { kind: 'init' }); return { forward: [msg], reply: [] }; }
    if (msg.method && SETUP.has(msg.method)) {
      const o = this.setup(msg);
      return this.revertOk && o.forward.length ? { ...o, reply: [this.note('_dab/ready'), ...o.reply] } : o;   // before the agent replays history, so replayed messages get their tokens
    }
    if (msg.method === 'session/prompt') { const o = this.prompt(msg); return this.revertOk && !o.forward.length ? { ...o, reply: [this.note('_dab/prompt'), ...o.reply] } : o; }   // refused: release the message the plugin is holding
    const meta = msg.params?._meta;
    if (meta && typeof meta === 'object' && 'dab' in meta) {            // e.g. session/fork: the internal DTO must never reach the agent
      const params = structuredClone(msg.params); delete params._meta.dab; if (Object.keys(params._meta).length === 0) delete params._meta;
      return { forward: [{ ...msg, params }], reply: [] };
    }
    return { forward: [msg], reply: [] };
  }

  fromAgent(msg: Msg): Out {
    const before: Msg[] = [];                                            // notifications for the plugin, delivered ahead of the message
    if (this.revertOk && msg.method === 'session/update' && msg.params?.update?.sessionUpdate === 'user_message_chunk' && (!this.sid || msg.params.sessionId === this.sid)) {
      const u = msg.params.update; const stepId = u._meta?.[MARK];
      if (typeof stepId === 'string') {
        const id = typeof u.content?._meta?.[MARK] === 'string' ? u.content._meta[MARK] : stepId;
        if (typeof u.content?.text === 'string' && u.content.text.startsWith(ROLE_OPEN)) this.roleStep = stepId;
        return { forward: [...this.step(id, stepId), { ...msg, params: { ...msg.params, update: { ...u, messageId: id } } }], reply: [] };
      }
    }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error) && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!; this.pending.delete(msg.id);
      if (p.kind === 'init' && msg.result) {
        this.caps = detectSystemPrompt(msg.result);
        this.revertOk = !!this.opts.allowRevert && msg.result?.agentCapabilities?._meta?.['cognition.ai/revert'] === true;
        if (this.opts.identityFrom) this.opts.identity = this.opts.identityFrom(msg.result);
      } else if (p.kind === 'revert') {
        if (p.rearm) this.roleRemoved = true;
        this.log(msg.error ? 'revert_failed' : 'reverted', { redeliver: p.rearm });
        if (!msg.error) {                                                // do not take "success" on trust: ask which messages are left (no model call)
          const id = `dab-verify-${++this.verifies}`; this.pending.set(id, { kind: 'verify', answer: msg, stepId: p.stepId });
          return { forward: [], reply: [{ jsonrpc: '2.0', id, method: '_cognition.ai/revert/listSteps', params: { sessionId: this.sid } }] };
        }
      } else if (p.kind === 'verify') {
        const ok = !msg.error && this.rewoundTo(p.stepId, msg.result?.steps);
        this.log('revert_verified', { ok });
        return { forward: [ok ? p.answer : err(p.answer.id, -32000, 'DAB: Devin reported the rewind as done, but its message list does not match; reload the agent')], reply: [] };
      } else if (p.kind === 'setup') {
        if (!msg.error) { const sid = (msg.result?.sessionId as string | undefined) ?? p.sid ?? this.sid; if (this.sid && sid !== this.sid) this.severalSessions = true; this.sid = sid; }
        if (!msg.error && p.rec) {                                     // success = no error (a null result is still a success)
          const sid = (msg.result?.sessionId as string | undefined) ?? p.sid;
          if (sid) { this.sessions.set(sid, p.rec); this.bind(sid, p.rec, p.rec.route === Routes.NATIVE ? 'DELIVERED' : 'BOUND'); if (p.rec.route === Routes.HOOK_CONTEXT && p.rec.text) this.hookRegistry.set(sid, p.rec.text); }
          this.log('setup_ok', { method: p.method, route: p.rec.route, digest: p.rec.digest });
        } else if (msg.error) this.log('setup_rejected', { method: p.method, code: msg.error.code, route: p.rec?.route ?? 'NONE' });   // REJECTED is not AMBIGUOUS
      }
      const done = msg.result?._meta?.['cognition.ai/userMessageId'];
      if ((p.kind === 'prompt' || p.kind === 'plain') && p.mark && typeof done === 'string') { if (p.kind === 'prompt') this.roleStep = done; before.push(...this.step(p.mark, done)); }
      if (p.kind === 'prompt') {
        const s = this.sessions.get(p.sid);
        if (s) {
          if (msg.error) { s.text = p.text; this.bind(p.sid, s, 'BOUND'); this.log('first_prompt_rejected', { code: msg.error.code, digest: s.digest }); }   // explicit refusal: the model did not see it, keep it for the next ordinary prompt
          else if (msg.result?.stopReason === 'cancelled') { this.bind(p.sid, s, 'AMBIGUOUS'); this.log('first_prompt_cancelled', { digest: s.digest }); }              // may or may not have been seen: never resend
          else { this.bind(p.sid, s, 'DELIVERED'); this.log('first_prompt_result', { ok: true, digest: s.digest }); }
        }
      }
    }
    return { forward: [...before, msg], reply: [] };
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
    this.loadedDigest = prof.digest;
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
    if (this.roleRemoved) return { forward: [], reply: [err(msg.id, -32000, 'DAB: the conversation was rewound; reload the agent before continuing')] };   // Paseo reopens the session after a rewind, which re-arms the role
    const plain = (): Out => { const m = this.mark(msg.params); if (msg.id !== undefined && sid) this.pending.set(msg.id, { kind: 'plain', mark: m.id }); return { forward: [m.id ? { ...msg, params: m.params } : msg], reply: m.notes }; };
    if (!s || s.route !== Routes.FIRST_PROMPT || s.state !== 'BOUND' || !s.text) return plain();
    const blocks: any[] = Array.isArray(msg.params.prompt) ? msg.params.prompt : [];
    const first = blocks[0];
    if (!blocks.length || (first?.type === 'text' && typeof first.text === 'string' && first.text.trimStart().startsWith('/'))) { this.log('deferred_slash_command'); return plain(); }   // never corrupt a /command; deliver on next ordinary prompt
    const params = structuredClone(msg.params); params.prompt = [{ type: 'text', text: TAG(s.text) }, ...blocks];   // original blocks, order and attachments preserved
    const text = s.text;
    if (!this.bind(sid!, s, 'SENDING')) return { forward: [], reply: [err(msg.id, -32000, 'DAB: cannot persist delivery state (ledger write failed); prompt not sent, retry')] };   // never send an unrecorded first prompt
    delete s.text;
    const m = this.mark(params);
    if (msg.id !== undefined) this.pending.set(msg.id, { kind: 'prompt', sid: sid!, text, mark: m.id });
    return { forward: [{ ...msg, params: m.params }], reply: m.notes };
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
