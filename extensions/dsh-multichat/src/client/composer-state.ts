import type { GroupDraft } from '../../vendor/metacode/src/collaboration/TaskGroupComposer';
import { resolveParticipantMentions } from '../../vendor/metacode/src/collaboration/timelineModel';

export type Participant = {id:string; label:string; provider:string};

/** One decision for the preview, submit button and shortcut. Reading filters never route a message. */
export function deliveryPlan(draft: GroupDraft, members: Participant[]) {
  const mentions = resolveParticipantMentions(draft.text, members);
  const instruction = draft.intent === 'instruction';
  const explicit = mentions.recipients.length ? mentions.recipients : draft.recipients;
  const recipients = instruction ? explicit ?? (draft.visibility === 'private' ? [] : members.map(m => m.id)) : [];
  let error = '';
  if (instruction && mentions.ambiguous.length) error = `称呼不唯一，请重新选择 @${mentions.ambiguous.join('、@')}`;
  else if (instruction && mentions.unknown.length) error = `未识别 ${mentions.unknown.join('、')}，请选择成员。普通文本请用反引号包裹。`;
  else if (instruction && recipients.some(id => !members.some(m => m.id === id))) error = '原收件人已移除，请重新选择 @ 对象';
  else if (instruction && !recipients.length) error = '请先 @ 指定收件人';
  else if (draft.intent === 'accepted' && !draft.refs.length) error = '请先引用要采纳的内容';
  else if (draft.text.length > (instruction ? 8000 : 2000)) error = '文字超出长度限制，请缩短后再发送';
  else if (draft.refs.some(ref => !ref.excerpt.trim())) error = '引用选段不能为空';
  return { mentions, recipients, error };
}

/** Explicitly clear optional properties too: panel updates merge patches into the current draft. */
export function resetComposer(draft:GroupDraft): GroupDraft {
  return {text:'', refs:[], editing:undefined, previous:undefined, recipients:null, intent:'instruction',
    mode:'queue', teamMode:'auto', responsePolicy:undefined, visibility:draft.visibility,
    native:false, selected:draft.selected};
}
export function finishComposer(draft:GroupDraft): GroupDraft {
  const previous = draft.editing?.previous ?? draft.previous;
  return {...resetComposer(draft), ...previous, selected:draft.selected};
}
export function temporaryComposer(draft:GroupDraft):GroupDraft {
  return {...resetComposer(draft), previous:draft};
}

export function mentionQuery(text:string, caret:number) {
  const token = text.slice(0,caret).match(/(?:^|[\s，,、；;：:（）()。.!！?？])@([^\s@，,、；;：:（）()。!！?？]*)$/u);
  return token ? {start:caret-token[1].length-1, query:token[1].toLowerCase()} : null;
}
