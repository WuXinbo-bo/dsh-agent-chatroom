import type { Session } from '../workbench/types.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import { collaborationTimelineEntries } from './collaborationTimeline.js';
import { redactTaskText } from './context.js';

/** A planner receives public team evidence, never the host member's private native history. */
export function renderTeamPlanningContext(state: TaskCollaboration, sessions: Pick<Session, 'id' | 'messages'>[]) {
  return teamPlanningMaterial(state, sessions).text;
}

/** Evidence IDs are selected with the same budget as the text, not from unseen history. */
export function teamPlanningMaterial(state: TaskCollaboration, sessions: Pick<Session, 'id' | 'messages'>[], represented: ReadonlySet<string> = new Set(),
  window?: {before:string; characters:number}) {
  // The current user inputs/results may already have their own projection.
  // Exclude by real identity before budgeting, never by matching prose: two
  // different messages can legitimately contain the same words.
  const entries = collaborationTimelineEntries(state, sessions).filter(e => e.visibility === 'group' && (!window || e.createdAt < window.before)
    && !represented.has(e.id) && !represented.has(e.instruction?.id || e.message?.id || e.id) && (
    e.kind === 'instruction' || e.kind === 'message' && e.message?.role === 'assistant' && e.presentation?.kind === 'reply'
  ));
  const records: string[] = [];
  const evidence: string[] = [];
  let budget = window?.characters ?? 18_000;
  for (const entry of [...entries].reverse()) {
    const author = entry.kind === 'instruction' ? '用户' : entry.presentation?.authorLabel || state.participants.find(p => p.sessionId === entry.sessionId)?.label || '成员';
    const body = redactTaskText(entry.instruction?.text || entry.message?.text || '');
    const record = `[${entry.id}; ${author}; ${entry.createdAt}]\n${body}`;
    if (record.length > budget) {
      if (!records.length) {
        records.unshift(record.slice(0, budget - 60) + '\n[本条原文过长，余文请在群聊核对]');
        evidence.push(entry.id, entry.instruction?.id || entry.message!.id);
      }
      break;
    }
    records.unshift(record); budget -= record.length;
    evidence.push(entry.id, entry.instruction?.id || entry.message!.id);
  }
  const decisions = state.decisions.filter(d => !d.withdrawnAt && (!window || d.createdAt < window.before)).slice(-10).map(d => `[${d.id}] ${d.text}`).join('\n').slice(window ? -1200 : -6000);
  if(!records.length&&!decisions)return {text:'',evidence:[]};
  const text = redactTaskText(`<team_planning_material revision="${state.revision}">\n已公开的团队资料，不代表模型结论已经获得用户批准。仅用户确认决定属于共同约定；实施前仍需审批计划。只使用下列共享内容，成员私聊和工具日志未交接。\n用户确认：\n${decisions || '暂无，以下成员观点仅供参考。'}\n公开发言：\n${records.join('\n\n')}\n${records.length < entries.length ? '[较早记录未展开，请勿推断未呈现的决定。]' : ''}\n</team_planning_material>`);
  return { text, evidence: [...new Set(evidence)] };
}
