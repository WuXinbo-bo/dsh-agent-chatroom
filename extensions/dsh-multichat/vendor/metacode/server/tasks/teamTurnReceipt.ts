import type { TeamActivity, TeamTurn } from './teamActivity.js';

export type TeamTurnReceiptKind = 'public' | 'observation' | 'retired' | 'participation-failed' | 'correcting';

/** Shared, read-only semantics. A rejected speculative input is not a failed
 * public reply. Do not classify by localized reason text or mutate execution. */
export function teamTurnReceiptKind(activity: TeamActivity, turn: TeamTurn): TeamTurnReceiptKind {
  const item = activity.work?.items.find(item => item.id === turn.workItemId);
  if (item?.superseded && !(item.replacedBy && item.state==='done')) return item.participation?.failure ? 'participation-failed' : 'retired';
  const participation = activity.work?.conversation?.participation;
  if (item?.participation?.phase === 'observe' && participation && item.participation.generation !== participation.generation)
    return item.participation.failure ? 'participation-failed' : 'retired';
  if (item?.participation?.phase === 'observe') return 'observation';
  if (item?.participation && turn.state === 'rejected') return item.participation.failure ? 'participation-failed' : 'correcting';
  return 'public';
}
