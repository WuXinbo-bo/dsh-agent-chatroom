import { collaborationExecutions } from './collaborationExecutions.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import { collaborationDeliveryId } from './collaborationIdentity.js';
import type { TeamPermission } from './teamActivity.js';
import type { SharedReplyTools } from '../engines/sharedReplyTools.js';
/** Evaluate every turn, including queued inputs and direct native-session sends. */
export function teamInputPermission(state: TaskCollaboration | undefined, sessionId: string, mutation: unknown): TeamPermission | undefined {
    if (!state)
        return;
    for (const activity of collaborationExecutions(state)) {
        const turn = activity.turns.find(t => t.sessionId === sessionId && t.mutationId === mutation);
        if (turn) return activity.work?.items.find(i => i.id === turn.workItemId)?.access === 'execute'
            ? state.participants.find(p => p.sessionId === sessionId)?.permission || 'approve' : 'reply';
    }
    const instruction = state.instructions.find(i => collaborationDeliveryId(state.taskContextId, i.id, sessionId) === mutation || i.deliveries.some(d=>d.sessionId===sessionId && typeof mutation==='string' && (d.turnId===mutation || d.admissionAttempts?.includes(mutation))));
    if (instruction && !instruction.round)
        return 'reply';
    return state.participants.find(p => p.sessionId === sessionId)?.permission;
}

/** Reply tools are independent of speaker selection and engineering execution.
 * Internal observations, confirmations and unknown inputs remain tool-free. */
export function teamReplyTools(state: TaskCollaboration | undefined, sessionId: string, mutation: unknown): SharedReplyTools {
    if (!state?.participants.some(p => p.sessionId === sessionId) || typeof mutation !== 'string') return 'none';
    for (const activity of collaborationExecutions(state)) {
        const turn=activity.turns.find(t => t.sessionId === sessionId && t.mutationId === mutation);
        if (!turn) continue;
        const item=activity.work?.items.find(i => i.id === turn.workItemId);
        return turn.kind === 'work' && !item || turn.kind === 'ack' || item?.access === 'execute' || item?.participation?.phase === 'observe' || item?.participation?.review || item?.participation?.reception || item?.participation?.feedback ? 'none' : 'web';
    }
    const instruction=state.instructions.find(i => !i.round && (collaborationDeliveryId(state.taskContextId,i.id,sessionId) === mutation || i.deliveries.some(d=>d.sessionId===sessionId && (d.turnId===mutation || d.admissionAttempts?.includes(mutation)))));
    return instruction ? 'web' : 'none';
}
