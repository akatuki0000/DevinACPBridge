import type { Caps } from './types.ts';
// ACP v1 and v2 expose systemPrompt at different paths; never mix them.
export function detectSystemPrompt(init: any): Caps {
  const pv = init?.protocolVersion;
  const mk = (sp: any, methods: string[], wire: number): Caps => ({ wire, advertised: !!sp, modes: { append: !!sp, override: !!(sp && sp.mode && sp.mode.override) }, methods: sp ? methods : [] });
  if (pv === 1) return mk(init?.agentCapabilities?.sessionCapabilities?.systemPrompt, ['session/new', 'session/load', 'session/resume'], 1);
  if (pv === 2) return mk(init?.capabilities?.session?.systemPrompt, ['session/new', 'session/resume'], 2);
  return { wire: pv ?? null, advertised: false, modes: { append: false, override: false }, methods: [] };
}
export const nativePayload = (text: string) => ({ mode: 'append', content: [{ type: 'text', text }] });  // append only; override is never produced
