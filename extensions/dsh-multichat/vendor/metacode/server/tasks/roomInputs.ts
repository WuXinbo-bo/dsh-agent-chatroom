import { recentRoomContext } from './roomContext.js';
import type { CollaborationInstruction, TaskCollaboration } from './collaborationTypes.js';

export type RoomInputSource = { id: string; extent: 'full' | 'excerpt' };

export function roomInputRecords(messages: CollaborationInstruction[], budget: number) {
  const sources: RoomInputSource[] = [];
  const records = messages.map(i => `${i.teamMode === 'note' ? '群内背景资料' : '用户公开消息'} [${i.id}]：${i.text}`);
  const text = recentRoomContext(records, budget, (index, extent) => sources.push({id: messages[index].id, extent}));
  return { text, sources };
}

/** Call only after matching the saved prompt hash and native submission ID. */
export function recordRoomInputs(state: TaskCollaboration, sources: RoomInputSource[], sessionId: string, inputId: string) {
  for (const source of sources) {
    const message = state.instructions.find(i => i.id === source.id && i.visibility !== 'private');
    if (!message) continue;
    const receipts = message.providedTo ||= [];
    const previous = receipts.find(r => r.sessionId === sessionId);
    if (previous?.extent === 'full' || previous?.extent === source.extent) continue;
    if (previous) Object.assign(previous, { inputId, extent: source.extent });
    else receipts.push({sessionId, inputId, extent: source.extent});
  }
}
