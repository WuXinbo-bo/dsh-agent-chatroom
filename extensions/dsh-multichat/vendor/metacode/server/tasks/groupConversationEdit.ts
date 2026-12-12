import { createHash } from 'node:crypto';
import type { Session, Message } from '../workbench/types.js';
import type { CollaborationTimelineEntry, TaskCollaboration } from './collaborationTypes.js';
import { resetConversationExecution, type ConversationEdit } from './conversationRewrite.js';

/** One retained prefix, no old scheduler state and no new group/member identities. */
export function rewriteGroupConversation(state: TaskCollaboration, sessions: Session[], history: CollaborationTimelineEntry[], receipt: ConversationEdit) {
  state.history = history;
  state.instructions = [];
  state.activities = [];
  delete state.conversation;
  state.reviewed = {};
  state.decisions = history.flatMap(e => e.decision ? [structuredClone(e.decision)] : []);
  state.conversationEpoch = state.conversationEdit?.requestId === receipt.requestId ? state.conversationEpoch || 1 : (state.conversationEpoch || 0) + 1;
  state.conversationEdit = {...receipt,createdAt:receipt.createdAt || new Date().toISOString(),cleanupPending:true};
  if (state.branch) { state.branch.messages = []; delete state.branch.draft; delete state.branch.references; }
  for (const session of sessions) {
    const entries = history.filter(e => e.visibility === 'group' || e.recipients.includes(session.id));
    const messages: Message[] = entries.flatMap<Message>(e => {
      if (e.instruction) return [{ id:`history_${createHash('sha256').update(e.id).digest('hex').slice(0,24)}`, role:'user' as const, text:e.instruction.text, createdAt:e.createdAt, payload:{conversationHistory:true,historyArchiveSkip:true} }];
      if (e.sessionId !== session.id || !e.message) return [];
      return [{ ...structuredClone(e.message), sourceId:undefined, payload:{conversationHistory:true,historyArchiveSkip:true} }];
    });
    resetConversationExecution(session, messages);
    session.conversationEpoch = state.conversationEpoch;
    // Every adapter gets only the retained, member-visible narrative on a fresh thread.
    session.conversationContext = entries.flatMap<{role:'user'|'assistant';text:string}>(e => {
      if (e.instruction) return [{role:'user' as const,text:e.instruction.text}];
      if (e.message?.role === 'assistant' && e.presentation?.kind === 'reply') return [{role:'assistant' as const,text:`${e.presentation.authorLabel || state.participants.find(p=>p.sessionId===e.sessionId)?.label || '成员'}：${e.message.text}`}];
      return [];
    });
    if (session.conversationPath) { delete session.conversationPath.context; delete session.conversationPath.draft; }
    delete session.conversationEdit;
  }
}
