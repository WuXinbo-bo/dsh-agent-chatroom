/** User input intent and native interruption share the existing durable turn.
 * Semantic routing still decides what the new message means. */
import type { TaskCollaboration } from './collaborationTypes.js';
import { collaborationExecutions } from './collaborationExecutions.js';

export function requestGroupSteering(state: TaskCollaboration, sourceId: string, recipients: string[]) {
  for (const activity of collaborationExecutions(state)) {
    if ((activity.work?.conversation?.participation?.schemaVersion || 0) < 5) continue;
    let changed = false;
    for (const turn of activity.turns) if (turn.submittedAt && ['sent','invited'].includes(turn.state) && recipients.includes(turn.sessionId) && !turn.interruption) {
      turn.interruption = { sourceId, kind: 'steer' }; changed = true;
    }
    if (changed) activity.version++;
  }
}

/** Retry the effect by exact identity until native reconciliation settles it.
 * Never expand an old cancellation to whatever happens to be running now. */
export function pendingGroupInterruptions(state: TaskCollaboration) {
  return collaborationExecutions(state).flatMap(a => a.turns.filter(t => t.interruption && t.submittedAt
    && (t.state === 'sent' || t.state === 'invited' || t.state === 'blocked' && (!t.nativeOutcome || t.nativeOutcome === 'unknown')))
    .map(t => ({ sessionId: t.sessionId, mutationId: t.mutationId, kind: t.interruption!.kind })));
}
