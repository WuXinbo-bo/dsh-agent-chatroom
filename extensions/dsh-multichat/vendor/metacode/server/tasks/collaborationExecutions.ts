import type { TaskCollaboration } from './collaborationTypes.js';

/** Conversation exchanges reuse the execution primitive, but have no activity lifecycle. */
export function collaborationExecutions(state: TaskCollaboration) {
  return [...(state.conversation?.exchanges || []), ...(state.activities || [])];
}

/** A scheduled public reply is allowed alongside an activity; an arbitrary
 * personal input still cannot take over a member's activity session. */
export function hasCollaborationInvitation(state: TaskCollaboration, sessionId: string, mutation: string) {
  return collaborationExecutions(state).some(execution => execution.state !== 'completed' && execution.turns.some(turn =>
    turn.sessionId === sessionId && turn.mutationId === mutation && Boolean(turn.submittedAt)
    && (turn.state === 'invited' || turn.state === 'sent')));
}
