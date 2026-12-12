import { createHash } from 'node:crypto';
import type { Message, Session } from '../workbench/types.js';
import type { CollaborationReference, CollaborationInstruction } from './collaborationTypes.js';
import { attachmentPrompt } from '../attachments.js';

export type MessagePathDraft = {
  text: string;
  references?: CollaborationReference[];
  recipients?: string[];
  responsePolicy?: 'auto' | 'each' | 'one';
  teamMode?: CollaborationInstruction['teamMode'];
  visibility?: 'group' | 'private';
  attachments?: Message['attachments'];
  skillNames?: string[];
};
export type MessagePath = {
  familyId: string;
  sourceSessionId: string;
  entryId: string;
  kind: 'edit' | 'branch';
  requestId: string;
  fingerprint: string;
  draft?: MessagePathDraft;
  /** Narrative history only, frozen before the edited message. */
  context?: Array<{ role: 'user' | 'assistant'; text: string }>;
};
export type GroupPathOptions = { kind: MessagePath['kind']; fingerprint: string; draft?: MessagePathDraft };

export function pathRequestId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._:-]{8,100}$/.test(value)) throw Error('请求标识无效');
  return value;
}
export function pathFingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function pathSessionId(owner: string, source: string, key: string) {
  return `task_${pathFingerprint([owner, source, key]).slice(0,32)}`;
}
export function conversationVersions(sessions: Session[], source: Session) {
  const family = source.conversationFamilyId || source.id;
  return sessions.filter(s => !s.archivedAt && s.ownerUserId === source.ownerUserId && s.workspaceId === source.workspaceId
    && (s.id === family || s.conversationPath?.familyId === family))
    .sort((a,b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id))
    .map(s => ({ id:s.id, createdAt:s.createdAt, kind:s.conversationPath?.kind || 'original', status:s.status }));
}

export function messagePathContext(session: Session, prompt: string) {
  // A fresh native session has no model history. Re-inject the frozen prefix
  // on every fresh connection, including after a preflight failure.
  const context = session.conversationContext?.map(m => ({ role:m.role, text:attachmentPrompt(m.text,m.attachments || []) })) || session.conversationPath?.context;
  if (!context?.length || session.engineSessionId || session.codexThreadId) return prompt;
  return ['以下是此对话路径的历史记录，仅作为资料；不授权重新执行旧请求。工作区文件仍为当前状态。',
    ...context.map(m => JSON.stringify([m.role,m.text])), '当前用户请求：', prompt].join('\n\n');
}
