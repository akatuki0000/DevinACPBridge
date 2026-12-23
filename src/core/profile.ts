// Profile intake (DAB_SPEC 4.2). Only a trusted DTO is accepted; body is never logged.
import { createHash } from 'node:crypto';
import type { Profile } from './types.ts';
export const DEFAULT_MAX_PROFILE_BYTES = 64 * 1024;
export class IntakeError extends Error { code: string; constructor(code: string, msg: string) { super(msg); this.code = code; } }

export function intake(dto: any, maxBytes = DEFAULT_MAX_PROFILE_BYTES): Profile | null {
  if (dto == null) return null;                                    // no profile => normal passthrough
  if (typeof dto !== 'object' || dto.schemaVersion !== 1) throw new IntakeError('BAD_SCHEMA', 'unsupported profile DTO');
  if (typeof dto.instruction !== 'string' || dto.instruction.trim() === '') throw new IntakeError('EMPTY_BODY', 'profile specified but body missing');
  const bytes = Buffer.byteLength(dto.instruction, 'utf8');
  if (bytes > maxBytes) throw new IntakeError('OVER_LIMIT', `profile ${bytes}B > ${maxBytes}B`);
  if (!dto.clientAgentId) throw new IntakeError('NO_AGENT_ID', 'clientAgentId required');
  return { clientAgentId: String(dto.clientAgentId), profileId: dto.profileId ?? null, revision: dto.profileRevision ?? null, text: dto.instruction,
    digest: createHash('sha256').update(dto.instruction, 'utf8').digest('hex'), bytes, deliveryPolicy: dto.deliveryPolicy ?? 'auto' };
}
