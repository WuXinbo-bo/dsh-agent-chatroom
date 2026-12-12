import type { Message } from '../../vendor/metacode/server/workbench/types.js';
import { groupReplyText } from '../../vendor/metacode/server/tasks/groupReplyPreview.js';

/** Same public/control split as consumeTeamWorkReply, including live partial
 * envelopes. DSH keeps the original message for handoff validation and native
 * inspection; only the group presentation is transformed. */
export function presentGroupMessage(message: Message): Message {
  if (message.role !== 'assistant') return message;
  const text = groupReplyText(message.text);
  if (text === message.text) return message;
  return { ...message, text, ...(message.activity?.semanticType === 'message'
    ? { activity: { ...message.activity, summary: text } } : {}) };
}
