import { z } from 'zod';
import { pluginRecordOf, type SessionEvent } from '@deepseek-ai/dsh-session';

/** Durable list presentation for sessions whose work happens in an extension. */
export const PRESENCE_RECORD = 'plugin:dsh-session-presence/state';
export const presenceSchema = z.object({
  owner: z.string(), kind: z.enum(['room','member','history','check']),
  roomId: z.string().optional(), memberId: z.string().optional(), generation: z.number().int().optional(),
  active: z.boolean(), updatedAt: z.number(),
});
export type SessionPresence = z.infer<typeof presenceSchema>;
declare module '@deepseek-ai/dsh-session/types' { interface PluginRecordMap { 'plugin:dsh-session-presence/state': SessionPresence } }
declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap { sessionListPresence: SessionPresence | null }
  interface SessionProjectionStateMap { sessionListPresence: SessionPresence | null }
}
export const presenceProjection = {
  key:'sessionListPresence' as const, stateVersion:1, stateSchema:presenceSchema.nullable(),
  init:()=>null,
  apply:(state:SessionPresence|null,event:SessionEvent):SessionPresence|null=>{
    const value=pluginRecordOf(event);
    return value?.type===PRESENCE_RECORD ? presenceSchema.parse(value.data) : state;
  },
  wire:{viewSchema:presenceSchema.nullable(),view:(state:SessionPresence|null)=>state},
};
export function presentSession<T extends {blank:boolean;updatedAt:number;projections?:{values:unknown}}>(row:T):T {
  const presence=(row.projections?.values as {sessionListPresence?:SessionPresence|null}|undefined)?.sessionListPresence;
  return presence?.active ? {...row,blank:false,updatedAt:Math.max(row.updatedAt,presence.updatedAt)} : row;
}
