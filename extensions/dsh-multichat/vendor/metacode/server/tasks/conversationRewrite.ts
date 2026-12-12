import type { Message, Session } from '../workbench/types.js';
import type { MessagePathDraft } from './messagePaths.js';

/** A concurrency fence / retry receipt, not a user-visible conversation version. */
export type ConversationEdit = { requestId: string; fingerprint: string; entryId: string; inputId: string; draft?: MessagePathDraft; cleanupPending?: boolean; createdAt?:string };

export function assertConversationEpoch(actual: number | undefined, expected: unknown) {
  if (expected !== undefined && expected !== (actual || 0)) throw Error('对话已被编辑，请刷新后重试');
}

/** Called only after all old runs (including delegated work) have released. */
export function resetConversationExecution(session: Session, messages: Message[]) {
  session.messages = messages;
  session.pendingInputs = [];
  session.engineSessionId = null;
  session.codexThreadId = null;
  delete session.nativeForkSourceId;
  delete session.runtimeBinding;
  delete session.conversationContext;
  session.claudeInstructionsInjected = false;
  session.status = 'idle';
  delete session.runStartedAt;
  delete session.runFinishedAt;
  delete session.deadlineAt;
  delete session.stopReason;
  delete session.lastError;
  session.conversationEpoch = (session.conversationEpoch || 0) + 1;
  session.updatedAt = new Date().toISOString();
  session.revision++;
  // Usage is money already spent, not something a chat edit can undo.
}

export function prepareConversationEdit(session: Session, entryId: string, draft: MessagePathDraft, receipt: ConversationEdit, narrative: (m: Message) => boolean) {
  const index = session.messages.findIndex(m => m.id === entryId && m.role === 'user');
  if (index < 0) throw Error('要编辑的用户消息不存在，请刷新后重试');
  const target = session.messages[index];
  const prior = session.messages.slice(0, index);
  const replacement: Message = { ...target, text: draft.text, attachments: draft.attachments,
    payload: { skillNames: draft.skillNames || [], conversationEdit: receipt.requestId } };
  resetConversationExecution(session, [...prior, replacement]);
  session.conversationContext = prior.filter(narrative).map(m => ({ role: m.role as 'user' | 'assistant', text: m.text, attachments: m.attachments }));
  session.conversationEdit = { ...receipt, draft, createdAt:new Date().toISOString(), cleanupPending: true };
  // A legacy branch may still carry an obsolete frozen context/draft.
  if (session.conversationPath) { delete session.conversationPath.context; delete session.conversationPath.draft; }
}
