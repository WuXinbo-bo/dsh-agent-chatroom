import type { CollaborationTimelineEntry, GroupExcerpt, TaskCollaboration } from './collaborationTypes.js';
import type { Session } from '../workbench/types.js';
import { createMessageReceiptIndex } from './groupMessageReceipts.js';

/** Old releases only saved author/text. Do not invent timestamps or native IDs. */
export function inheritedGroupEntries(state: TaskCollaboration): CollaborationTimelineEntry[] {
  if (state.history) return state.history;
  return (state.branch?.messages || []).map((m, index) => m.entry || excerptEntry(m, index, state));
}

export function excerptEntry(m: GroupExcerpt, index: number, state: TaskCollaboration): CollaborationTimelineEntry {
  const sessionId = state.participants.find(p => p.label === m.author)?.sessionId;
  const createdAt = m.createdAt || new Date(index).toISOString();
  const common = { id: `inherited:${m.id}`, createdAt, historical: true, unknownTime: !m.createdAt, visibility: 'group' as const, recipients: state.participants.map(p => p.sessionId) };
  if (m.kind === 'user') return { ...common, kind: 'instruction', instruction: { id: `inherited:${m.id}`, text: m.text,
    references: m.references || [], mode: 'queue', createdAt, fingerprint: '', deliveries: common.recipients.map(sessionId => ({ sessionId, status: 'delivered', receipt: 'cancelled' })) } };
  if (m.kind === 'decision') return { ...common, kind: 'decision', decision: { id: `inherited:${m.id}`, kind: 'decision', text: m.text, references: m.references || [], createdAt } };
  return { ...common, kind: 'message', sessionId,
    message: { id: m.id, role: 'assistant', text: m.text, createdAt },
    presentation: { turnId: `inherited:${m.id}`, workGroupId: `inherited:${m.id}`, kind: 'reply', settled: true, authorLabel: m.author } };
}

/** Frozen display records never retain live recovery, scheduling or approval controls. */
export function freezeGroupEntry(source: CollaborationTimelineEntry): CollaborationTimelineEntry {
  const entry = structuredClone(source);
  entry.historical = true;
  if (entry.presentation) entry.presentation.settled = true;
  if (entry.instruction) {
    entry.instruction.historicalReceipts ||= entry.instruction.deliveries.map(d => ({sessionId:d.sessionId,state:'historical'}));
    delete entry.instruction.round;
    delete entry.instruction.activityId;
    delete entry.instruction.exchangeId;
    delete entry.instruction.providedTo;
    entry.instruction.deliveries = entry.instruction.deliveries.map(d => ({ sessionId: d.sessionId, status: 'delivered', receipt: 'recorded' }));
  }
  return entry;
}

/** Freeze the retained prefix, not the source room's later answers. Live and
 * historical views share receipt semantics; only retained public answer IDs
 * prove a historical reply. In-flight work is not copied or called cancelled. */
export function freezeGroupHistory(entries: CollaborationTimelineEntry[], state: TaskCollaboration, sessions: Pick<Session,'id'|'status'>[]) {
  const receipts=createMessageReceiptIndex({...state,sessions:sessions.map(s=>({...s,needsAttention:null}))});
  const replies=new Map<string,Set<string>>();
  for(const e of entries)if(e.sessionId&&e.message?.role==='assistant'&&e.presentation?.kind==='reply'&&e.presentation.settled) {
    const ids=replies.get(e.sessionId)||new Set<string>();ids.add(e.message.id);replies.set(e.sessionId,ids);
  }
  return entries.map(source=>{
    const entry=freezeGroupEntry(source),instruction=source.instruction;
    if(!instruction)return entry;
    entry.instruction!.historicalReceipts=receipts(instruction,source.historical).map(r=>{
      const visible=r.replyMessageId&&replies.get(r.sessionId)?.has(r.replyMessageId);
      return r.state==='not-requested'?{sessionId:r.sessionId,state:'not-requested'}
        :r.state==='replied'&&visible?{sessionId:r.sessionId,state:'replied',replyMessageId:r.replyMessageId}
        :{sessionId:r.sessionId,state:'historical'};
    });
    return entry;
  });
}

export function remapGroupHistory(entries: CollaborationTimelineEntry[], ids: Map<string, string>) {
  return entries.map(source => {
    const e = freezeGroupEntry(source), map = (id: string) => ids.get(id) || id;
    e.recipients = e.recipients.map(map);
    if (e.sessionId) e.sessionId = map(e.sessionId);
    if (e.instruction) {
      e.instruction.deliveries.forEach(d => { d.sessionId = map(d.sessionId); });
      e.instruction.historicalReceipts?.forEach(r=>{r.sessionId=map(r.sessionId);});
    }
    return e;
  });
}

/** A durable edited message remains visible even if transport admission fails. */
export function pendingGroupEditEntry(state: TaskCollaboration): CollaborationTimelineEntry | undefined {
  const edit=state.conversationEdit, draft=edit?.draft;
  if(!edit || !draft || state.instructions.some(i=>i.id===edit.inputId))return;
  const createdAt=edit.createdAt || state.history?.at(-1)?.createdAt || new Date(0).toISOString();
  return {id:`instruction:${edit.inputId}`,kind:'instruction',createdAt,visibility:draft.visibility || 'group',recipients:draft.recipients || [],
    instruction:{id:edit.inputId,text:draft.text,createdAt,mode:'queue',references:draft.references || [],fingerprint:'',effect:'消息已保存，等待重新发送',
      deliveries:(draft.recipients || []).map(sessionId=>({sessionId,status:'delivered',receipt:'cancelled'}))}};
}
