import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-session';

export const STEERING_CANCEL_REASON = 'dsh-multichat:steer';

/** Interrupt only the durable input named by the group ledger. A stale effect
 * must never cancel a later turn or clear another queued contribution. */
export function interruptGroupInput(agent: Pick<Agent,'status'|'cancel'|'inbox'>, requestId:string, activeRequests:ReadonlySet<string>, kind:'steer'|'finish') {
  let removed=false;
  for(const input of [...agent.inbox.nextStep,...agent.inbox.nextTurn]) {
    const source=input.source as {kind?:string;requestId?:string};
    if(source.kind==='dsh-multichat'&&source.requestId===requestId) {agent.inbox.remove(input.id);removed=true;}
  }
  if(agent.status==='running'&&activeRequests.has(requestId)) {
    agent.cancel(kind==='steer'?{kind:'hook',reason:STEERING_CANCEL_REASON}:{kind:'user'},{keepInbox:true});
    return 'active' as const;
  }
  return removed?'queued' as const:'absent' as const;
}

/** Meta-Code's steer ends the active turn; DSH's native steer only adds a step. */
export function deliverGroupInput(agent: Pick<Agent,'status'|'cancel'|'followup'|'inbox'>, message: UserMessage, mode: 'queue'|'steer') {
  if (mode !== 'steer' || agent.status !== 'running') {
    agent.followup(message);
    return;
  }
  // Keep the host's pending work and abort through its public cancellation path.
  // No await may split cancel/send/promotion: the aborted driver retires on a
  // later microtask, after the replacement input has been durably promoted.
  agent.cancel({kind:'hook',reason:STEERING_CANCEL_REASON},{keepInbox:true});
  agent.followup(message);
  const pending = [...agent.inbox.nextTurn];
  const index = pending.findIndex(input => input.id === message.id);
  if (index > 0) agent.inbox.splice('next-turn',0,pending.length,[pending[index],...pending.slice(0,index),...pending.slice(index+1)]);
}
