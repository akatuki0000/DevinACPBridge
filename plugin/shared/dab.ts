import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const targetStatus = z.object({ id: z.string(), state: z.enum(['ok', 'expiring', 'update_required', 'not_configured', 'broken']), detail: z.string(), expiresAt: z.number().nullable() });
export const dabStatus = z.object({ targets: z.array(targetStatus), running: z.boolean(), lastResult: z.enum(['ok', 'failed']).nullable(), log: z.array(z.string()) });
export type TargetStatus = z.infer<typeof targetStatus>;
export type DabStatus = z.infer<typeof dabStatus>;
export const statusRpc = defineRpc({ name: 'dab.status', input: z.object({}), output: dabStatus });
export const updateRpc = defineRpc({ name: 'dab.update', input: z.object({}), output: z.object({ started: z.boolean() }) });
