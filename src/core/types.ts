export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Msg = { jsonrpc?: '2.0'; id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string } };

export const Routes = {
  NONE: 'NONE', BYPASS_NATIVE: 'BYPASS_NATIVE', NATIVE: 'NATIVE', HOOK_CONTEXT: 'HOOK_CONTEXT', FIRST_PROMPT: 'FIRST_PROMPT',
  UNAVAILABLE: 'FEATURE_UNAVAILABLE', NEEDS_CERT: 'NATIVE_UNCERTIFIED_PLAN', EXTERNAL: 'EXTERNAL_OWNER',
} as const;
export type Route = (typeof Routes)[keyof typeof Routes];

export type DeliveryState = 'BOUND' | 'SENDING' | 'DELIVERED' | 'AMBIGUOUS' | 'FAILED';
export type CertState = 'UNKNOWN' | 'UNSUPPORTED' | 'ADVERTISED' | 'VERIFIED_ROUTED' | 'VERIFIED_DIRECT' | 'VERIFIED_APPROX' | 'REGRESSION' | 'RETIRED';
export type Cert = { kind: 'mock' | 'real' | 'trial'; state: CertState; key: Record<string, string | null>; expiresAt: number | null; evidence?: string };
export type Policy = 'AUTO' | 'NATIVE_ONLY' | 'CONTEXT_ALLOWED' | 'PROMPT_FALLBACK_ALLOWED' | 'DISABLED';

export type Profile = { clientAgentId: string; profileId: string | null; revision: string | null; text: string; digest: string; bytes: number; deliveryPolicy: string };
export type Caps = { wire: number | null; advertised: boolean; modes: { append: boolean; override: boolean }; methods: string[] };

export type RouteInput = {
  policy?: Policy; profile: Profile | null; caps: Caps | null; clientSendsNative?: boolean;
  certNative?: Cert | null; hookCert?: Cert | null; promptCert?: Cert | null;
  allowHook?: boolean; allowFirstPrompt?: boolean; identity?: Record<string, string | null>; now?: number; allowMock?: boolean;
  existingSession?: boolean; bindingKnown?: boolean; deliveryOwner?: 'dab' | 'external';
};
export type RouteResult = { route: Route; reason: string; blocked?: boolean; warn?: boolean; unknown?: boolean };
