import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const channel = z.enum(['next', 'stable']);
export type Channel = z.infer<typeof channel>;
export const targetStatus = z.object({ id: z.string(), state: z.enum(['ok', 'expiring', 'update_required', 'not_configured', 'broken']), detail: z.string(), expiresAt: z.number().nullable() });
export const dabStatus = z.object({ targets: z.array(targetStatus), running: z.boolean(), lastResult: z.enum(['ok', 'failed']).nullable(), log: z.array(z.string()),
  /** `choice` is DAB's own; null follows the "Devin CLI" plugin. `exe` is the CLI installed for `channel`. */
  cli: z.object({ choice: channel.nullable(), channel, exe: z.string().nullable() }) });
export type TargetStatus = z.infer<typeof targetStatus>;
export type DabStatus = z.infer<typeof dabStatus>;
export const statusRpc = defineRpc({ name: 'dab.status', input: z.object({}), output: dabStatus });
export const updateRpc = defineRpc({ name: 'dab.update', input: z.object({}), output: z.object({ started: z.boolean() }) });
export const setChannelRpc = defineRpc({ name: 'dab.set-channel', input: z.object({ channel: channel.nullable() }), output: z.object({}) });
