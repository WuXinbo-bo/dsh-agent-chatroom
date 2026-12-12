import type { Message, Session } from '../workbench/types.js';
import type { MessagePathDraft } from '../tasks/messagePaths.js';
import { pathFingerprint } from '../tasks/messagePaths.js';
import { assertConversationEpoch, prepareConversationEdit } from '../tasks/conversationRewrite.js';

type Host = {
  lock: <T>(session: Session, action: () => Promise<T>) => Promise<T>;
  stop: (session: Session) => Promise<void>;
  save: () => Promise<unknown>;
  narrative: (message: Message) => boolean;
  committed?: (session: Session) => Promise<void>;
  submit: (session: Session, draft: MessagePathDraft, inputId: string, editKey: string, epoch: number) => Promise<Session>;
};

export async function editConversationInPlace(host: Host, session: Session, entryId: string, draft: MessagePathDraft, requestId: string, epoch?: unknown, expectedText?: unknown) {
  const fingerprint = pathFingerprint([entryId, draft]);
  const prepared = await host.lock(session, async () => {
    const previousEdit = session.conversationEdit;
    if (previousEdit?.requestId === requestId) {
      if (previousEdit.fingerprint !== fingerprint) throw Error('重复请求的内容不一致');
      if (previousEdit.cleanupPending) {
        await host.committed?.(session);
        delete previousEdit.cleanupPending;
        session.revision++;
        try { await host.save(); } catch(error) { previousEdit.cleanupPending=true; throw error; }
      }
      return {receipt:structuredClone(previousEdit), epoch:session.conversationEpoch || 0};
    }
    assertConversationEpoch(session.conversationEpoch, epoch);
    const target = session.messages.find(m => m.id === entryId && m.role === 'user');
    if (!target || expectedText !== undefined && expectedText !== target.text) throw Error('原消息已变化，请刷新后重新编辑');
    await host.stop(session);
    assertConversationEpoch(session.conversationEpoch, epoch);
    const stopped = structuredClone(session);
    try {
      prepareConversationEdit(session, entryId, draft, {requestId,fingerprint,entryId,inputId:`edit-send:${pathFingerprint(requestId).slice(0,40)}`}, host.narrative);
      await host.save();
    } catch (error) {
      for (const key of Object.keys(session)) delete (session as unknown as Record<string, unknown>)[key];
      Object.assign(session, stopped);
      throw error;
    }
    await host.committed?.(session);
    delete session.conversationEdit!.cleanupPending;
    session.revision++;
    try { await host.save(); } catch(error) { session.conversationEdit!.cleanupPending=true; throw error; }
    return {receipt:structuredClone(session.conversationEdit!), epoch:session.conversationEpoch || 0};
  });
  const {receipt,epoch:preparedEpoch} = prepared;
  if (!receipt.draft) return session;
  return host.submit(session, receipt.draft, receipt.inputId, receipt.requestId, preparedEpoch);
}
