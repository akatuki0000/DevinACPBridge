// Route selection per DAB_BYPASS_RETIREMENT s4 and retirement ladder per s1/s6.
import { Routes, type Cert, type RouteInput, type RouteResult } from './types.ts';
export { Routes };

export function certValid(cert: Cert | null | undefined, identity: Record<string, string | null> | undefined, now: number, { allowMock = false } = {}): boolean {
  if (!cert) return false;
  if (cert.kind === 'mock' && !allowMock) return false;          // mock never certifies production
  if (!cert.state.startsWith('VERIFIED_')) return false;           // REGRESSION / RETIRED / UNKNOWN never enable a route
  if (cert.expiresAt != null && now > cert.expiresAt) return false;
  if (!cert.key || Object.keys(cert.key).length === 0) return false;   // an identity-less cert would match everything
  return Object.keys(cert.key ?? {}).every((f) => cert.key[f] === (identity?.[f] ?? null));   // any identity change => revoked
}

export function selectRoute(i: RouteInput): RouteResult {
  const { policy = 'AUTO', profile, caps, now = Date.now(), identity, allowMock = false } = i;
  if (!profile) return { route: Routes.NONE, reason: 'no profile: passthrough' };
  if (policy === 'DISABLED') return { route: Routes.NONE, reason: 'policy disabled; profile not delivered by DAB', warn: true };
  if (i.deliveryOwner === 'external') return { route: Routes.EXTERNAL, reason: 'deliveryOwner=external: another component owns delivery; DAB injects 0', warn: true };
  if (i.existingSession && !i.bindingKnown) return { route: Routes.NONE, reason: 'existing session, binding unknown: no injection', unknown: true };
  const native = !!(caps?.advertised && caps.modes.append);
  const ok = (c?: Cert | null) => certValid(c, identity, now, { allowMock });
  const cn = i.certNative;
  if (i.clientSendsNative && native && ok(cn) && cn!.state === 'VERIFIED_DIRECT') return { route: Routes.BYPASS_NATIVE, reason: 'client native verified direct; DAB injects 0' };
  if (native && ok(cn) && cn!.state === 'VERIFIED_ROUTED') return { route: Routes.NATIVE, reason: 'verified routed native append; hook/first-prompt disabled' };
  if (native && !ok(cn) && !(i.allowFirstPrompt && ok(i.promptCert)) && !(i.allowHook && ok(i.hookCert)))
    return { route: Routes.NEEDS_CERT, reason: 'advertised but uncertified: plan verification, no silent use', blocked: true };
  if (policy === 'NATIVE_ONLY') return { route: Routes.UNAVAILABLE, reason: 'native unsupported/unknown', blocked: true };
  if (i.allowHook && policy !== 'PROMPT_FALLBACK_ALLOWED' && ok(i.hookCert) && i.hookCert!.state === 'VERIFIED_APPROX') return { route: Routes.HOOK_CONTEXT, reason: 'approximation, not system-level' };
  if (i.allowFirstPrompt && ok(i.promptCert) && i.promptCert!.state === 'VERIFIED_APPROX') return { route: Routes.FIRST_PROMPT, reason: 'approximation, not system-level' };
  return { route: Routes.UNAVAILABLE, reason: 'no certified+permitted route', blocked: true };
}

export type FeatureStatus = { native?: { state: string }; needed?: boolean };
export function retirementStatus({ features, directRouteProven = false, directReopenProven = true, userApprovedRetire = false }:
  { features: Record<string, FeatureStatus>; directRouteProven?: boolean; directReopenProven?: boolean; userApprovedRetire?: boolean }) {
  const out: Record<string, string> = {};
  for (const [id, f] of Object.entries(features)) {
    const n = f.native?.state;
    out[id] = n === 'VERIFIED_DIRECT' ? 'NOOP_DIRECT' : n === 'VERIFIED_ROUTED' ? 'NOOP_ROUTED' : f.needed === false ? 'NOT_NEEDED' : 'ACTIVE';
  }
  const allDirect = Object.values(out).every((v) => v === 'NOOP_DIRECT' || v === 'NOT_NEEDED');
  let overall = 'ACTIVE';
  if (allDirect && directRouteProven) overall = directReopenProven ? (userApprovedRetire ? 'RETIREABLE' : 'DIRECT_ROUTE_CANDIDATE') : 'RETIRE_PENDING';
  else if (Object.values(out).some((v) => v.startsWith('NOOP'))) overall = 'PARTIAL_NOOP';
  return { features: out, overall };
}
