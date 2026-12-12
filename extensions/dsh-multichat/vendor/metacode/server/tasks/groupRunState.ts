/** Shared, read-only projection for the composer. Stable IDs bound a stop to
 * the work the user saw; retries cannot accidentally stop a later message. */
import type { CollaborationSnapshot } from './collaborationTypes.js';

export function groupRunState(snapshot: CollaborationSnapshot) {
  const activities = [...(snapshot.activities || []), ...(snapshot.conversation?.exchanges || [])];
  const activityIds = activities.filter(a => a.state !== 'completed'
    || a.turns.some(t => t.submittedAt && ['sent', 'invited'].includes(t.state))).map(a => a.id);
  const deliveries = snapshot.instructions.filter(i => i.responsePolicy && i.deliveries.some(d =>
    ['queued', 'running'].includes(d.receipt || '') || d.receipt === 'failed' && d.nativeOutcome === 'unknown'));
  const recovering = activities.some(a=>!['completed','paused'].includes(a.state)&&a.work?.dispatchState!=='paused'&&a.turns.some(t=>t.state==='blocked'&&!t.interruption&&!a.work?.items.find(i=>i.id===t.workItemId)?.superseded&&(!t.workItemId||a.turns.findLast(v=>v.workItemId===t.workItemId)?.id===t.id)&&['scheduled','waiting','checking'].includes(t.recovery?.status || '')));
  const running = recovering || snapshot.sessions.some(s => s.status === 'running')
    || activities.some(a => a.state !== 'completed' && (['preparing', 'running'].includes(a.state)
      || a.work?.dispatchState === 'running' && a.work.items.some(i => !i.superseded && i.state === 'waiting')))
    || deliveries.some(i => i.deliveries.some(d => ['queued', 'running'].includes(d.receipt || '')));
  return { running, activityIds, instructionIds: deliveries.map(i => i.id) };
}
