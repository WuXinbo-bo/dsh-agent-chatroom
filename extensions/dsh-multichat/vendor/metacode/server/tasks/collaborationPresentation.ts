import { nativeTerminalOutcome } from '../engines/turnLifecycle.js';
import type { Message } from "../workbench/types.js";
import type { CollaborationTimelineEntry } from "./collaborationTypes.js";

type Presentation = NonNullable<CollaborationTimelineEntry["presentation"]>;
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Read provider lifecycle metadata, never classify a message by its wording or length. */
function declaredStage(message: Message): "progress" | "reply" | undefined {
  const sources = [record(message.payload), record(message.activityDetail), record(message.activity?.detail)];
  for (const source of sources) {
    const item = record(source.item), native = record(source.message);
    const phase = source.phase || item.phase;
    if (phase === "commentary") return "progress";
    if (phase === "final_answer") return "reply";
    if (native.stop_reason === "tool_use" || Array.isArray(native.content) && native.content.some((block) => record(block).type === "tool_use")) return "progress";
    if (["end_turn", "stop_sequence"].includes(String(native.stop_reason || ""))) return "reply";
  }
  return undefined;
}

function isTrackedNarrative(message: Message) {
  // Old/untyped imported chat has no reliable native lifecycle: keep its full reply visible.
  return message.role === "assistant" && Boolean(message.activity?.scope?.sessionId || message.sourceId)
    && (message.normalizedType === "assistant" || ["assistant", "agent_message", "assistant.text", "stream.text_delta", "acp.agent_message_chunk"].includes(message.eventType || ""));
}

/** Project full per-session history BEFORE pagination, so page/filter boundaries cannot invent turns. */
export function collaborationPresentation(entries: CollaborationTimelineEntry[]) {
  const bySession = new Map<string, CollaborationTimelineEntry[]>();
  for (const entry of entries) if (!entry.historical && entry.presentation?.kind !== 'preview' && entry.sessionId && entry.message) {
    const list = bySession.get(entry.sessionId) || [];
    list.push(entry); bySession.set(entry.sessionId, list);
  }
  const projected = new Map<string, Presentation>();
  for (const [sessionId, history] of bySession) {
    let segment: CollaborationTimelineEntry[] = [];
    let turnId = "", workGroupId = "", sourceTurnId = "";
    function flush() {
      if (!segment.length) return;
      const reverse = [...segment].reverse();
      const terminal = reverse.find((entry) => nativeTerminalOutcome(entry.message!) !== undefined);
      const settled = Boolean(terminal);
      const lastNarrative = reverse.find((entry) => entry.message!.role === "assistant" && entry.message!.text.trim());
      for (const entry of segment) {
        const message = entry.message!;
        const explicit = message.role === "assistant" ? declaredStage(message) : undefined;
        const tracked = isTrackedNarrative(message);
        const kind = message.role !== "assistant" ? "activity" : explicit || (!tracked || settled && entry === lastNarrative ? "reply" : "progress");
        projected.set(entry.id, { turnId, workGroupId, kind, settled, authorLabel:entry.presentation?.authorLabel,
          ...(entry.presentation?.replyKey ? {replyKey:entry.presentation.replyKey,publishedAt:entry.presentation.publishedAt} :
            kind === "reply" && tracked && !explicit && terminal ? { publishedAt: terminal.createdAt } : {}) });
      }
      segment = [];
    }
    for (const entry of history) {
      const message = entry.message!;
      if (entry.presentation?.turnId && sourceTurnId !== entry.presentation.turnId) {
        flush(); sourceTurnId = entry.presentation.turnId;
        turnId = sourceTurnId; workGroupId = entry.presentation.workGroupId;
      } else if (message.role === "user") {
        flush(); turnId = entry.id; workGroupId = entry.id;
      } else if (!turnId) {
        turnId = `legacy:${sessionId}:${entry.id}`; workGroupId = turnId;
      }
      // A continuation without a new user message is still a separate native turn.
      if ((message.normalizedType === "turn.started" || message.eventType === "turn.started" || message.eventType === "acp.turn.started") && segment.some((item) => nativeTerminalOutcome(item.message!) !== undefined)) {
        flush(); turnId = entry.id; workGroupId = `${workGroupId}:${entry.id}`;
      }
      segment.push(entry);
    }
    flush();
  }
  return entries.map((entry) => projected.has(entry.id) ? { ...entry, presentation: projected.get(entry.id)! } : entry);
}
