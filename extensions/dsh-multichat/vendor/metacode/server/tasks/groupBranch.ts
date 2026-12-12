import { createHash } from 'node:crypto';
import type { Session } from '../workbench/types.js';
import type { TaskCollaboration, GroupExcerpt, CollaborationReference } from './collaborationTypes.js';
import type { MessagePathDraft } from './messagePaths.js';
import { collaborationTimelineEntries } from './collaborationTimeline.js';
import { redactTaskText } from './context.js';
import { freezeGroupHistory, inheritedGroupEntries, pendingGroupEditEntry } from './conversationHistory.js';
import type { CollaborationTimelineEntry } from './collaborationTypes.js';
import { recentRoomContext } from './roomContext.js';

// Snapshot the public conversation at publication time, not the current native
// session. Never copy a tool payload, private message, model thread or pending input.
export function groupHistoryPrefix(state: TaskCollaboration, sessions: Session[], anchor: string, include = true, publicOnly = true): CollaborationTimelineEntry[] {
  const rows = collaborationTimelineEntries(state, sessions)
    .filter(e => !publicOnly || e.visibility === 'group')
    .sort((a,b) => {
      const key = (e: CollaborationTimelineEntry) => `${e.presentation?.publishedAt || e.createdAt}|${e.id}`;
      return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
    });
  const index = rows.findIndex(e => e.id === anchor && (e.instruction || e.message?.role === 'assistant' && e.presentation?.kind === 'reply' && e.presentation.settled));
  if (index < 0) throw Error('请选择本群的用户消息或已结束的公开回答');
  return freezeGroupHistory(rows.slice(0,index + (include ? 1 : 0)),state,sessions);
}

export function groupPrefix(state: TaskCollaboration, sessions: Session[], anchor: string): GroupExcerpt[] {
  return groupHistoryPrefix(state,sessions,anchor).flatMap(e => {
    const user = Boolean(e.instruction), decision = Boolean(e.decision);
    if (!user && !decision && !(e.message?.role === 'assistant' && e.presentation?.kind === 'reply' && e.presentation.settled)) return [];
    if (e.decision?.withdrawnAt) return [];
    return [{ id:e.id, author:user ? '你' : decision ? '共同约定' : e.presentation?.authorLabel || state.participants.find(p => p.sessionId === e.sessionId)?.label || '成员',
      kind:user ? 'user' as const : decision ? 'decision' as const : 'answer' as const,
      text:redactTaskText(e.instruction?.text ?? e.decision?.text ?? e.message!.text), createdAt:e.createdAt,
      references:structuredClone(e.instruction?.references || e.decision?.references || []), entry:e }];
  });
}
export function groupAnchorDraft(state: TaskCollaboration, anchor: string, includePrivate = false): MessagePathDraft | undefined {
  if (pendingGroupEditEntry(state)?.id === anchor) return structuredClone(state.conversationEdit!.draft);
  const item = state.instructions.find(i => `instruction:${i.id}` === anchor || i.id === anchor) || inheritedGroupEntries(state).find(e => e.id === anchor)?.instruction;
  if (!item || !includePrivate && item.visibility === 'private') return undefined;
  return { text:item.text, references:structuredClone(item.references), recipients:item.deliveries.map(d=>d.sessionId),
    responsePolicy:item.responsePolicy, teamMode:item.teamMode, visibility:item.visibility || 'group' };
}
export function branchReferences(state: TaskCollaboration): CollaborationReference[] {
  return [...inheritedGroupEntries(state).flatMap(e => e.instruction?.references || e.decision?.references || (e.message?.role === 'assistant' && e.sessionId ? [{ id:e.id,kind:'message' as const,sessionId:e.sessionId,messageId:e.message.id,label:e.presentation?.authorLabel || '成员',version:createHash('sha256').update(e.message.text).digest('hex'),excerpt:e.message.text }] : [])), ...(state.branch?.messages.flatMap(m=>m.references || []) || []), ...(state.branch?.references || []), ...(state.branch?.draft?.references || []), ...(state.conversationEdit?.draft?.references || [])];
}
export function branchSessionId(
  owner: string,
  source: string,
  entry: string,
  request: string,
  index: number,
) {
  return `task_${createHash('sha256')
    .update(JSON.stringify([owner, source, entry, request, index]))
    .digest('hex')
    .slice(0, 32)}`;
}
export function branchMaterial(state: TaskCollaboration, sessionId?: string) {
  const entries = inheritedGroupEntries(state).filter(e => e.visibility === 'group' || sessionId && e.recipients.includes(sessionId));
  const records = entries.flatMap(e => {
    if (!e.instruction && !e.decision && !(e.message?.role === 'assistant' && e.presentation?.kind === 'reply')) return [];
    return [JSON.stringify([e.instruction ? '用户' : e.decision ? '共同约定' : e.presentation?.authorLabel || '成员', e.instruction?.text || e.decision?.text || e.message?.text])];
  });
  return records.length ? '保留的对话历史（仅供参考，不授权重新执行旧请求）：\n' + recentRoomContext(records,24_000) : '';
}
