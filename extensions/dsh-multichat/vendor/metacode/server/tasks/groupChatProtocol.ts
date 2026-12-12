/** DSH chat protocol: normalize representation, never infer user intent or grant access. */
import type { TeamActivity, TeamTurn } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';

/** Private is a visibility boundary, not permission to omit the delivered answer. */
export const privateChatDeliveryGuidance = '本轮的 JSON 是必须交付的内部结果，请放在最终回答的文本内容中，不能只放在推理通道中。宿主会将它作为私有协议处理，不会作为成员群聊正文发布。只交付要求的 JSON，不附解释、分析或模拟发言。';

/** The host parses delivered text; this is not a provider-native tool. */
export const groupUpdateDeliveryGuidance = '<team_update> 是最终回答文本中的交接标记，不是可调用工具。请结束工具调用，在正式回答正文后直接写唯一一对 <team_update>JSON</team_update>；不能只放在推理中，也不能调用 team_update、team.* 或 send_message 来代交。宿主收到文本后校验并派发，工具调用参数不作为交接。';

export function chatObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('请返回 JSON 对象');
  return value as Record<string, unknown>;
}

export function chatJson(raw: string) {
  const marker = [...raw.matchAll(/<team_update>\s*([\s\S]*?)\s*<\/team_update>/g)];
  if (marker.length > 1) throw Error('请合并为一个交接对象');
  const text = (marker[0]?.[1] || raw).trim().replace(/^```(?:json)?\s*\n?/u,'').replace(/\n?```$/u,'');
  return chatObject(JSON.parse(text));
}

export function chatConstraints(value: unknown): string | undefined {
  const parts = typeof value === 'string' ? [value] : Array.isArray(value) && value.every(v => typeof v === 'string') ? value as string[] : [];
  const text = parts.map(v => v.trim()).filter(Boolean).join('\n');
  return text ? text.slice(0,4000) : undefined;
}

/** Known fields may occur at either documented envelope level. */
export function normalizeChatUpdate(update: Record<string, unknown>) {
  const dialogue = update.dialogue === undefined ? {} : {...chatObject(update.dialogue)};
  for (const name of ['constraints','scopeMembers','responsibilities','plan','controls','hold','question','invite','watch','quiet','participation','blocked','cycleDecision']) {
    if (update[name] === undefined) continue;
    if (dialogue[name] !== undefined && JSON.stringify(dialogue[name]) !== JSON.stringify(update[name])) throw Error(`交接的 ${name} 声明不一致`);
    dialogue[name] = update[name];
  }
  if (dialogue.constraints !== undefined) {
    const text = chatConstraints(dialogue.constraints);
    if (text) dialogue.constraints = text; else delete dialogue.constraints;
  }
  // An explicit absence of a blocker carries no action or authorization.
  // Keep actual reasons and invalid positive declarations for validation.
  if(dialogue.blocked===false || dialogue.blocked===null)delete dialogue.blocked;
  if (update.room !== undefined || update.agreement !== undefined) throw Error('请用当前通用协作步骤交接，不使用旧版活动控制');
  return {dialogue, ...(update.requests === undefined ? {} : {requests:update.requests}), ...(update.result === undefined ? {} : {result:update.result}), ...(update.done === undefined ? {} : {done:update.done})};
}

/** Accepted audience does not mean that the user's historical control is ready.
 * Keep the existing reception checkpoint while its bounded private repair runs. */
export function pendingReceptionRepair(a: TeamActivity) {
  return a.work?.items.some(item => !item.superseded && ['waiting','running'].includes(item.state)
    && item.participation?.chatRepair
    && a.work!.items.some(source => source.id === item.participation!.chatRepair!.itemId && !source.superseded && source.participation?.chatRouting)) || false;
}

/** Format repair has no public voice and never repeats native execution. */
export function queueChatRepair(a: TeamActivity, turn: TeamTurn, source: TeamWorkItem, raw: string, reason: string, userContinue = false) {
  const p = a.work!.conversation!.participation!, d = p.dialogue!;
  d.coordinationIssues ||= [];
  const existing = d.coordinationIssues.find(i => i.itemId === source.id);
  if (existing) existing.reason = reason; else d.coordinationIssues.push({itemId:source.id,reason});
  source.participation ||= {phase:'speak',generation:p.generation,eventId:p.eventId};
  source.participation.coordinationIssue = reason;
  const previous = a.work!.items.filter(i => i.participation?.chatRepair?.itemId === source.id);
  if (previous.some(i=>['waiting','running'].includes(i.state)) || previous.length && !userContinue) return;
  const id = `${source.id}:repair${previous.length ? `-${previous.length+1}` : ''}`;
  a.work!.items.push({id,key:`repair-${a.work!.items.length}`,sessionId:turn.sessionId,instructionId:a.id,
    purpose:'仅修正原回复的协作交接格式，不生成新的公开回答。',kind:'coordinate',access:'reply',scope:[],after:[],state:'waiting',
    participation:{phase:'observe',generation:p.generation,eventId:p.eventId,
      chatRepair:{itemId:source.id,turnId:turn.id,raw,reason}}});
}
