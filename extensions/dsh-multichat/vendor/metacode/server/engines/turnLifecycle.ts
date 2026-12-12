import { createHash } from 'node:crypto';
import type { Message, Session } from '../workbench/types.js';

export type NativeTurnOutcome = 'completed' | 'failed' | 'paused' | 'cancelled' | 'interrupted' | 'incomplete' | 'refused' | 'unknown';
export type NativeTurnIdentity = {
  sessionId: string; providerId: string; inputId: string; inputVersion: string;
  mutationId?: string; conversationEpoch: number; runId?: string;
};
export type NativeTurnReceipt = NativeTurnIdentity & {
  schemaVersion: 1; outcome: NativeTurnOutcome; terminalMessageId: string; rawType: string; stopReason?: string;
};
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const version = (text: string) => createHash('sha256').update(text).digest('hex');
const historical = (m: Message) => record(m.payload).conversationHistory === true;

/** Mechanical protocol metadata only. Assistant wording, tool success and session status are not terminal evidence. */
export function nativeTerminalOutcome(message: Message): NativeTurnOutcome | undefined {
  if (message.role === 'user' || message.role === 'assistant' || historical(message)) return;
  const type = message.normalizedType === 'turn.completed' ? 'turn.completed' : message.eventType || '';
  const payload = record(message.payload), detail = record(message.activityDetail ?? message.activity?.detail);
  const native = record(payload.turn);
  const stop = String(detail.stopReason ?? payload.stopReason ?? payload.stop_reason ?? record(payload.message).stop_reason ?? (message.eventType?.startsWith('acp.stop.') ? message.eventType.slice('acp.stop.'.length) : ''));
  const terminal = /^(?:turn\.(?:completed|failed|paused|stopped|steered|interrupted|timeout)|acp\.stop\.[\w]+)$/.test(type);
  if (terminal) {
    if (['max_tokens', 'max_turn_requests', 'model_context_window_exceeded'].includes(stop)) return 'incomplete';
    if (stop === 'refusal') return 'refused';
    if (stop === 'cancelled' || stop === 'canceled') return 'cancelled';
    if (payload.is_error === true || ['failed', 'error'].includes(String(native.status || '')) || String(payload.subtype || '').startsWith('error_')) return 'failed';
  }
  if (type === 'turn.completed') {
    if (stop && !['end_turn', 'stop_sequence'].includes(stop)) return 'unknown';
    return 'completed';
  }
  if (type === 'turn.failed' || type === 'turn.timeout' || type === 'claude.error') return 'failed';
  if (type === 'turn.paused') return 'paused';
  if (type === 'turn.stopped') return 'cancelled';
  if (type === 'turn.steered' || type === 'turn.interrupted') return 'interrupted';
  // Read old ACP records without rewriting history or inventing a successful receipt.
  if (type.startsWith('acp.stop.')) {
    const reason = type.slice('acp.stop.'.length);
    if (stop && stop !== reason) return 'unknown';
    return reason === 'end_turn' ? 'completed' : reason === 'refusal' ? 'refused'
      : ['max_tokens', 'max_turn_requests'].includes(reason) ? 'incomplete' : reason === 'cancelled' ? 'cancelled' : 'unknown';
  }
  if (type === 'acp.transport.error' || type === 'workbench.run.error') return 'unknown';
}

export function captureNativeTurnIdentity(session: Session, mutation?: unknown): NativeTurnIdentity | undefined {
  const inputs = session.messages.filter(m => m.role === 'user' && !historical(m)
    && (typeof mutation !== 'string' || record(m.payload).clientMutationId === mutation));
  if (!inputs.length || typeof mutation === 'string' && inputs.length !== 1) return;
  const input = inputs.at(-1)!;
  const key = record(input.payload).clientMutationId;
  return { sessionId: session.id, providerId: session.engine, inputId: input.id, inputVersion: version(input.text),
    ...(typeof key === 'string' ? { mutationId: key } : {}), conversationEpoch: session.conversationEpoch || 0 };
}

/** Host-owned receipt stays on its evidence message and survives JSON/SQLite saves and startup compaction. */
export function nativeTurnReceipt(session: Session, message: Message, identity = captureNativeTurnIdentity(session)): NativeTurnReceipt | undefined {
  const outcome = nativeTerminalOutcome(message);
  if (!outcome || !identity) return;
  const payload = record(message.payload), detail = record(message.activityDetail ?? message.activity?.detail);
  const stopReason = detail.stopReason ?? payload.stopReason ?? payload.stop_reason;
  return { ...identity, schemaVersion: 1, outcome, terminalMessageId: message.id,
    rawType: message.activity?.rawType || message.eventType || '', ...(typeof stopReason === 'string' ? { stopReason } : {}) };
}

export type NativeTurnExpectation = { inputId?: string; inputVersion?: string; conversationEpoch?: number };
export type ObservedNativeTurn = {
  outcome: NativeTurnOutcome | 'pending'; input?: Message; terminal?: Message; reply?: Message; messages: Message[]; reason?: string;
  /** Exact input ended normally, but produced no formal delivery. Not a missing terminal receipt. */
  deliveryMissing?: true;
};

/** Inspect one exact native input, never the latest unrelated reply, a private turn or frozen history. No I/O or retries. */
export function observeNativeTurn(session: Session, mutation: string, running: boolean, expected: NativeTurnExpectation = {}): ObservedNativeTurn {
  const matches = session.messages.filter(m => m.role === 'user' && !historical(m) && record(m.payload).clientMutationId === mutation);
  if (matches.length !== 1) return { outcome: 'unknown', messages: [], reason: matches.length ? '原生请求身份不唯一' : '尚未找到原生请求' };
  const input = matches[0], start = session.messages.indexOf(input), tail = session.messages.slice(start + 1);
  const end = tail.findIndex(m => m.role === 'user'), nextInput = end < 0 ? undefined : tail[end];
  // DSH opens a turn before admitting its user input. That start belongs to
  // the following input only when both durable run identities prove it; an
  // unclaimed continuation must still invalidate an older completed receipt.
  const nextRun = input.turnRunId && nextInput?.turnRunId && nextInput.turnRunId !== input.turnRunId ? nextInput.turnRunId : undefined;
  const messages = (end < 0 ? tail : tail.slice(0, end)).filter(m => !historical(m) && (!nextRun || m.turnRunId !== nextRun));
  const invalid = expected.inputId && expected.inputId !== input.id || expected.inputVersion && expected.inputVersion !== version(input.text)
    || expected.conversationEpoch !== undefined && expected.conversationEpoch !== (session.conversationEpoch || 0);
  if (invalid) return { outcome: 'unknown', input, messages, reason: '原生输入版本或对话代次已变化' };
  if (running && end < 0) return { outcome: 'pending', input, messages };
  const terminal = messages.filter(m => nativeTerminalOutcome(m) !== undefined).at(-1);
  if (!terminal) return { outcome: 'unknown', input, messages, reason: '缺少可信的原生结束回执' };
  const lastStart = messages.map(m => m.normalizedType === 'turn.started' || m.eventType === 'turn.started').lastIndexOf(true);
  if (lastStart > messages.indexOf(terminal)) return { outcome: 'unknown', input, messages, reason: '后续原生接续尚无结束回执' };
  const receipt = terminal.turnReceipt;
  if (receipt && (receipt.schemaVersion !== 1 || receipt.sessionId !== session.id || receipt.providerId !== session.engine
    || receipt.inputId !== input.id || receipt.mutationId !== mutation || receipt.inputVersion !== version(input.text)
    || receipt.conversationEpoch !== (session.conversationEpoch || 0) || receipt.terminalMessageId !== terminal.id
    || receipt.outcome !== nativeTerminalOutcome(terminal))) return { outcome: 'unknown', input, messages, terminal, reason: '结束回执不属于当前原生请求' };
  const outcome = nativeTerminalOutcome(terminal)!;
  const reply = messages.slice(0, messages.indexOf(terminal)).filter(m => m.role === 'assistant' && m.text.trim()
    && (!receipt?.runId || m.turnRunId === receipt.runId)).at(-1);
  if (outcome === 'completed' && (end < 0 && session.status !== 'completed' || !reply))
    return { outcome: 'unknown', input, messages, terminal, ...(!reply?{deliveryMissing:true as const}:{}), reason: !reply ? '正常结束但缺少正式交付' : '原生会话尚未完成收尾' };
  return { outcome, input, messages, terminal, reply };
}

export function nativeOutcomeReason(outcome: NativeTurnOutcome) {
  return ({ completed: '原生回合已完成', failed: '原生执行失败', paused: '原生回合已暂停', cancelled: '原生回合已取消',
    interrupted: '原生回合已中断', incomplete: '原生输出不完整，已保留部分内容', refused: '原生模型拒绝本轮请求', unknown: '原生结果待核对，不会自动重复执行' })[outcome];
}
