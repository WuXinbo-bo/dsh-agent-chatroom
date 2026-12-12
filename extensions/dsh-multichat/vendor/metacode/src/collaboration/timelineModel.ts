import type { CollaborationSnapshot, CollaborationTimelineEntry } from "../../server/tasks/collaborationTypes";
import { eventActivityLog } from "../components/messageActivityLog";
import { isRoutineActivityStatus, isEmptyAssistantMessage, normalizeActivityLogs } from "../components/activityModel";
import { memberAliases, normalizeMemberName } from "../../server/tasks/teamIdentity";

export const entryKey = (entry: Pick<CollaborationTimelineEntry, "createdAt" | "id">) => `${entry.createdAt}|${entry.id}`;
/** Viewing/navigation changes are independent of the text currently being submitted. */
export function composerContentKey(draft: { text: string; refs: unknown[]; intent: string; recipients: string[] | null; mode: string; visibility: string; teamMode?: string; responsePolicy?:string;editing?:{entryId:string} }) {
  return JSON.stringify([draft.text, draft.refs, draft.intent, draft.recipients, draft.mode, draft.visibility, draft.teamMode, draft.responsePolicy,draft.editing?.entryId]);
}
/** Refresh replaces its entire time window, including removals and in-place tool updates. Older pages remain intact. */
export function mergeTimeline(current: CollaborationTimelineEntry[], incoming: CollaborationTimelineEntry[], older = false) {
  if (!incoming.length) return older ? current : [];
  const oldest = entryKey(incoming[0]);
  const entries = new Map((older ? current : current.filter((item) => entryKey(item) < oldest)).map((item) => [item.id, item]));
  for (const item of incoming) entries.set(item.id, item);
  return [...entries.values()].sort((a, b) => entryKey(a) < entryKey(b) ? -1 : entryKey(a) > entryKey(b) ? 1 : 0);
}
/** Control records can change outside the newest message page (withdrawals, delivery retries). */
export function reconcileTimeline(entries: CollaborationTimelineEntry[], snapshot: CollaborationSnapshot) {
  return entries.filter((entry) => entry.historical || !entry.sessionId || snapshot.sessions.some((session) => session.id === entry.sessionId)).map((entry) => {
    if (entry.decision) return { ...entry, decision: snapshot.decisions.find((item) => item.id === entry.decision!.id) || entry.decision };
    if (entry.instruction) return { ...entry, instruction: snapshot.instructions.find((item) => item.id === entry.instruction!.id) || entry.instruction };
    return entry;
  });
}
export function entryMatchesView(entry: CollaborationTimelineEntry, selected: string[]) {
  // Visibility controls what other models receive, never what the local owner may read.
  return !selected.length || entry.kind === "decision" || entry.recipients.some((id) => selected.includes(id));
}
export type TimelineBlock = {
  id: string; entries: CollaborationTimelineEntry[]; activities: boolean; sessionId?: string; workGroupId?: string;
  /** Source events attached to a published answer; never copied into model history. */
  workEntries?: CollaborationTimelineEntry[];
};
export function timelineWorkKey(entry: CollaborationTimelineEntry) {
  const turn = entry.presentation?.turnId;
  return entry.sessionId && turn && !turn.startsWith('legacy:')
    ? JSON.stringify([entry.sessionId, turn, entry.visibility]) : undefined;
}

/** Messages keep their publication order; a turn's process has one owning answer. */
function attachWorkToReplies(blocks: TimelineBlock[]) {
  const groups = new Map<string, { work: TimelineBlock[]; replies: TimelineBlock[] }>();
  for (const block of blocks) {
    const entry = block.entries[0], key = timelineWorkKey(entry);
    if (!key || !block.activities && (entry.message?.role !== 'assistant' || !['reply','preview'].includes(entry.presentation?.kind || ''))) continue;
    const group = groups.get(key) || { work: [], replies: [] };
    (block.activities ? group.work : group.replies).push(block);
    groups.set(key, group);
  }
  const removed = new Set<TimelineBlock>(), pending: TimelineBlock[] = [];
  for (const { work, replies } of groups.values()) {
    if (!work.length) continue;
    if (replies.length) {
      for (const block of work) {
        removed.add(block);
        for (const event of block.entries) {
          // Explicit native replies can occur more than once in a turn. Keep
          // each answer, attaching work to the next answer or the final one.
          const owner = replies.find(reply => reply.entries[0].createdAt >= event.createdAt) || replies.at(-1)!;
          (owner.workEntries ||= []).push(event);
        }
      }
    } else {
      const owner = work[0];
      owner.entries = work.flatMap(block => block.entries);
      work.slice(1).forEach(block => removed.add(block));
      // Unpublished work is a temporary presence, below the conversation.
      // Publishing an answer never moves another member's existing answer.
      if (owner.entries.every(entry => !entry.presentation?.settled)) {
        removed.add(owner); pending.push(owner);
      }
    }
  }
  return [...blocks.filter(block => !removed.has(block)), ...pending];
}
export function timelineBlocks(entries: CollaborationTimelineEntry[], selected: string[]) {
  const blocks: TimelineBlock[] = [];
  const replied = new Set<string>();
  const work = new Map<string, TimelineBlock>();
  const replyTurns = new Set(entries.filter((entry) => entry.message?.role === "assistant" && entry.presentation?.kind === "reply").map((entry) => `${entry.sessionId}:${entry.presentation!.turnId}`));
      // A native untyped reply is published at its terminal receipt; it never moves
  // an already visible formal reply while its streaming text is still arriving.
  const displayTime = (entry: CollaborationTimelineEntry) => entry.presentation?.publishedAt || entry.createdAt;
  const ordered = [...entries].sort((a, b) => displayTime(a) < displayTime(b) ? -1 : displayTime(a) > displayTime(b) ? 1 : entryKey(a) < entryKey(b) ? -1 : entryKey(a) > entryKey(b) ? 1 : 0);
  for (const entry of ordered) {
    // Routine running/completed markers repeat what the conversation already
    // shows. Keep their ledger entries, but surface only actionable transitions.
    if (entry.phase && (['running', 'completed'].includes(entry.phase.state) || /^第\s*\d+\s*轮(?:讨论开始)?$/.test(entry.phase.text.trim()))) continue;
    if (entry.kind === "instruction") entry.recipients.forEach((id) => replied.delete(id));
    const message = entry.message;
    if (entry.sessionId && (message?.role === "user" || message?.eventType === "turn.started")) replied.delete(entry.sessionId);
    if (message && (isEmptyAssistantMessage(message) || message.eventType?.startsWith("task."))) continue;
    // Native final receipts often repeat the full reply. Keep them only when no reply survived.
    if (entry.sessionId && message?.eventType === "turn.completed" && (entry.presentation ? replyTurns.has(`${entry.sessionId}:${entry.presentation.turnId}`) : replied.has(entry.sessionId))) continue;
    if (entry.sessionId && message?.role === "assistant" && entry.presentation?.kind !== "progress" && entry.presentation?.kind !== 'preview') replied.add(entry.sessionId);
    const activities = Boolean(message && (message.role === "event" || message.role === "error" || entry.presentation?.kind === "progress"));
    if (activities && message?.role !== "assistant" && isRoutineActivityStatus(normalizeActivityLogs([eventActivityLog(message!)])[0])) continue;
    if (!activities) work.clear(); // Later activity must not jump back across a published message.
    if (!entryMatchesView(entry, selected)) continue;
    if (activities && entry.presentation && !entry.presentation.turnId.startsWith("legacy:")) {
      // Transport work groups can split every thought/tool into a new group.
      // Keep one speaker segment per real turn until a published message.
      const key = timelineWorkKey(entry)!;
      const previous = work.get(key);
      if (previous) previous.entries.push(entry);
      else {
        const block = { id: `work:${entry.id}`, sessionId: entry.sessionId, entries: [entry], activities: true, workGroupId: entry.presentation.workGroupId };
        blocks.push(block); work.set(key, block);
      }
      continue;
    }
    const previous = blocks.at(-1);
    if (activities && previous?.activities && previous.sessionId === entry.sessionId && previous.entries[0].visibility === entry.visibility) previous.entries.push(entry);
    else blocks.push({ id: entry.presentation?.replyKey || entry.id, entries: [entry], activities, sessionId: entry.sessionId });
  }
  return attachWorkToReplies(blocks);
}

export const EVERYONE_MENTION = "所有人";

export function resolveParticipantMentions(text: string, participants: Array<{ id: string; label: string; provider: string }>) {
  const aliases = new Map<string, string[]>();
  for (const participant of participants) for (const alias of new Set([...memberAliases(participant.label), normalizeMemberName(participant.provider)])) {
    aliases.set(alias, [...(aliases.get(alias) || []), participant.id]);
  }
  aliases.set(EVERYONE_MENTION, participants.map(p => p.id));
  const ids = new Set<string>(), ambiguous: string[] = [];
  // Mask literal code and matched names in place to keep adjacent punctuation intact.
  let remaining = text.replace(/```[\s\S]*?```|`[^`\n]*`/gu, match => ' '.repeat(match.length));
  for (const [alias, matches] of [...aliases].sort((a, b) => b[0].length - a[0].length)) {
    const escaped = [...alias].map(c=>c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join('\\s*');
    const expression = new RegExp(`(^|[\\s，,、；;：:（）()。.!！?？])@${escaped}(?=$|[\\s，,、；;：:（）()。!！?？]|\\.(?=$|\\s))`, "giu");
    if (!expression.test(remaining)) continue;
    if (alias === EVERYONE_MENTION) {
      for (const id of matches) ids.add(id);
    } else if (new Set(matches).size > 1) ambiguous.push(alias);
    else ids.add(matches[0]);
    // A label such as "Claude UI" must not also resolve the shorter provider alias.
    remaining = remaining.replace(expression, (_match, prefix) => prefix + ' ');
  }
  const unknown = [...remaining.matchAll(/(?:^|[\s，,、；;：:（）()。.!！?？])(@[^\s，,、；;：:（）()。!！?？]*)/gu)].map(match => match[1]);
  return { recipients: [...ids], ambiguous, unknown };
}
