import type { TeamActivity, TeamTurn } from '../../../vendor/metacode/server/tasks/teamActivity.js';
import type { ModelSelection } from '../../shared/contracts.js';

/** A mixed batch, retry, steering action or unresolved prior commitment needs
 * the normal member setting. Never infer complexity from a keyword or length. */
export function privateReception(a: TeamActivity, t: TeamTurn) {
  const work=a.work, conversation=work?.conversation;
  if(!conversation || conversation.inputMode==='steer' || conversation.dialogues?.length || a.steering || a.correction || t.attempt) return false;
  const item=work?.items.find(i=>i.id===t.workItemId);
  return item?.participation?.chatRouting===true && item.access==='reply' && !item.participation.chatRepair;
}

/** Lower at most one known level on an inherited route. An adapter's custom
 * labels, single-tier models and explicit member preferences are authoritative. */
export function turnSelection(base: ModelSelection, supported: readonly string[], eligible: boolean, pinned: boolean): ModelSelection {
  if(!eligible || pinned || !base.reasoningEffort || !supported.includes(base.reasoningEffort))return base;
  const next=base.reasoningEffort==='xhigh'?'high':base.reasoningEffort==='high'?'medium':undefined;
  return next && supported.includes(next) ? {...base,reasoningEffort:next} : base;
}
