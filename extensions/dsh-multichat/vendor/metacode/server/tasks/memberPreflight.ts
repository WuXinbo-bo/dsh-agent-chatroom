import { collaborationExecutions } from './collaborationExecutions.js';
import type { Session } from '../workbench/types.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import { stepMutation } from './teamRound.js';
import { teamInputPermission } from './teamPermissions.js';

/** Scope failure evidence to a single native input. Never replay a turn that started execution. */
export function preflightFailure(session: Pick<Session,'messages'>, mutation: string) {
  const input = session.messages.findIndex(m => m.role === 'user' && (m.payload as {clientMutationId?: string})?.clientMutationId === mutation);
  if (input < 0) return;
  const tail = session.messages.slice(input+1);
  const next = tail.findIndex(m => m.role === 'user');
  const events = next < 0 ? tail : tail.slice(0,next);
  if (events.some(m=>m.role==='assistant' || m.eventType==='turn.started' || ['command','tool','mcp','file'].includes(m.activityCategory || ''))) return;
  const final = events.filter(m => m.eventType?.startsWith('turn.') && /\.(failed|completed|stopped|interrupted|timeout|paused)$/.test(m.eventType)).at(-1);
  const proof = final?.payload as {executionStarted?:boolean; stage?:string; clientMutationId?:string} | undefined;
  if (final?.eventType === 'turn.failed' && proof?.stage === 'member-admission' && proof.executionStarted === false && (!proof.clientMutationId || proof.clientMutationId === mutation)) return final.text || '连接检查失败';
}

/** A user can change the gate while an isolated check is in flight. */
export function preflightGuard(state: TaskCollaboration | undefined, id: string, mutation: unknown) {
  const member = state?.participants.find(p=>p.sessionId===id);
  const activity = (state?collaborationExecutions(state):[]).find(a=>a.turns.some(t=>t.sessionId===id && t.mutationId===mutation));
  const round = state?.instructions.find(i=>i.round?.steps.some(s=>s.sessionId===id && stepMutation(state.taskContextId,i.id,s)===mutation))?.round;
  const turn = activity?.turns.find(t=>t.mutationId===mutation);
  const item = activity?.work?.items.find(i=>i.id===turn?.workItemId);
  const instruction=state?.instructions.find(i=>i.deliveries.some(d=>d.sessionId===id&&d.turnId===mutation));
  return JSON.stringify([state?.conversationEpoch || 0, Boolean(member),member?.permission,member?.writeScope,teamInputPermission(state,id,mutation),activity?.id,turn?.inputVersion,turn?.inputEpoch,
    item?.workspaceAccess, instruction?.fingerprint, instruction?.deliveries.find(d=>d.sessionId===id)?.receipt==='cancelled',
    activity?.state==='completed', activity?.work?.dispatchState==='paused' || activity?.state==='paused',
    round?.state==='cancelled',round?.revisionNote,item?.superseded, item?.state==='cancelled', activity?.work?.room?.epoch]);
}
