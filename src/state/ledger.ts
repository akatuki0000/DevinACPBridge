// Append-only JSONL ledger. State = replay (last event per session). Never stores profile bodies (S05/S06).
// Corruption fails closed: profile routes are refused; profile-less traffic is unaffected.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, renameSync, writeFileSync, truncateSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import type { DeliveryState } from '../core/types.ts';

export type Binding = { sid: string; digest: string; route: string; state: DeliveryState; t: number };
export class LedgerCorrupt extends Error { constructor(msg: string) { super(msg); } }
const MAX_BYTES = 10 * 1024 * 1024;

export class Ledger {
  readonly file: string; readonly dir: string;
  private cache: Map<string, Binding> | null = null;
  private now: () => number;
  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir; this.now = now;
    this.file = join(dir, 'ledger.jsonl');
  }
  private replay(): Map<string, Binding> {
    const m = new Map<string, Binding>();
    if (!existsSync(this.file)) return m;
    const text = readFileSync(this.file, 'utf8');
    const lines = text.split('\n');
    const unterminated = text.length > 0 && !text.endsWith('\n');          // a torn final write (power loss / kill) is tolerated; it is repaired on the next append
    lines.forEach((l, idx) => {
      if (!l) return;
      let e: any;
      try { e = JSON.parse(l); } catch { if (unterminated && idx === lines.length - 1) return; throw new LedgerCorrupt(`ledger line ${idx + 1} unreadable`); }
      if (e.type !== 'binding') return;
      if (typeof e.sid !== 'string' || typeof e.digest !== 'string' || typeof e.state !== 'string') throw new LedgerCorrupt(`ledger line ${idx + 1} malformed`);
      const prev = m.get(e.sid);
      if (prev && prev.digest !== e.digest) throw new LedgerCorrupt(`ledger line ${idx + 1}: digest changed for bound session`);   // stale/foreign binding is never revived
      m.set(e.sid, { sid: e.sid, digest: e.digest, route: e.route, state: e.state, t: e.t });
    });
    return m;
  }
  /** Throws LedgerCorrupt. A previous process that died in SENDING is read as AMBIGUOUS (no automatic resend). */
  load(): Map<string, Binding> {
    const m = this.replay();
    for (const b of m.values()) if (b.state === 'SENDING') b.state = 'AMBIGUOUS';
    this.cache = m; return m;
  }
  /** Always re-reads the file: several proxy processes share one ledger, so a cached view could be stale (double injection). */
  get(sid: string): Binding | undefined { return this.load().get(sid); }
  private repairTail(): void {                // drop an unterminated trailing fragment so the next append starts on a clean line
    if (!existsSync(this.file)) return;
    const size = statSync(this.file).size; if (size === 0) return;
    const fd = openSync(this.file, 'r'); const b = Buffer.alloc(1); readSync(fd, b, 0, 1, size - 1); closeSync(fd);
    if (b[0] === 0x0a) return;
    const buf = readFileSync(this.file); const cut = buf.lastIndexOf(0x0a);
    truncateSync(this.file, cut + 1);
  }
  bind(sid: string, digest: string, route: string, state: DeliveryState): void {
    this.rotateIfNeeded();
    mkdirSync(this.dir, { recursive: true }); this.repairTail();
    const b: Binding = { sid, digest, route, state, t: this.now() };
    appendFileSync(this.file, JSON.stringify({ type: 'binding', ...b }) + '\n');
    if (this.cache) this.cache.set(sid, b);
  }
  event(ev: string, data: Record<string, unknown> = {}): void {   // diagnostics only; callers must not pass bodies
    mkdirSync(this.dir, { recursive: true }); this.repairTail();
    appendFileSync(this.file, JSON.stringify({ type: 'event', ev, t: this.now(), ...data }) + '\n');
  }
  private rotateIfNeeded() {
    try { if (statSync(this.file).size > MAX_BYTES) { const keep = [...this.load().values()];
      const tmp = `${this.file}.${process.pid}.tmp`; writeFileSync(tmp, keep.map((b) => JSON.stringify({ type: 'binding', ...b })).join('\n') + '\n'); renameSync(tmp, this.file); } } catch (e) { if (e instanceof LedgerCorrupt) throw e; }
  }
}
