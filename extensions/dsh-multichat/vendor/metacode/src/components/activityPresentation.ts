import { normalizeActivityLogs, type ActivityViewLog } from "./activityModel";

export type ActivityPresentationKind = "work" | "message" | "thought" | "metadata" | "lifecycle" | "attention" | "unknown";
const WORK = new Set(["command", "file", "read", "search", "tool", "mcp", "todo"]);
const LIVE = new Set(["active", "integrating", "planning", "running", "validating"]);
const METADATA = /^(?:acp\.(?:usage_update|session_info_update|available_commands_update|config_option_update|current_mode_update|compaction_update|compaction_summary_chunk)|thread\/tokenusage\/updated|token_count|token_usage|(?:session|thread)[._/]usage(?:[._/]updated)?|system[._/]init|system\.(?:status|thinking_tokens)|thinking_tokens)$/i;
const LIFECYCLE = /^(?:(?:acp|codex|claude)[._/])?(?:turn|thread|session)[._/](?:started|created|completed|ended)$|^acp\.stop\.(?:end_turn|max_tokens|max_turn_requests|refusal)$|^task\.workspace\.(?:acquired|released)$/i;
const START = /(?:^|[._/])turn[._/]started$/i;
const END = /(?:^|[._/])turn[._/](?:completed|ended)$|^acp\.stop\./i;
const ATTENTION = /失败|错误|报错|阻塞|中断|暂停|审批|等待用户|需要(?:确认|登录|验证|授权)|重试|重连|已恢复|恢复成功|未授权|拒绝|限流|额度|failed|error|blocked|interrupted|paused|approval|permission|retry|reconnect|unauthorized|rate.?limit|quota/i;
const LEGACY_LIFECYCLE = /^(?:(?:Codex|Claude|Agent|智能体|子 Agent)\s*)?(?:任务完成|工作已完成|已完成(?:本轮任务)?|会话已创建|开始运行|正在运行|正在工作)[。.!！]?$/i;
const LEGACY_METADATA = /^(?:上下文\s*\d+\s*\/\s*\d+|可用命令\s*\d+\s*个|会话配置已更新|会话信息已更新|运行模式[:：].*|上下文整理[:：].*)$/;

/** A view policy, never an execution/acceptance decision or a mutation of evidence. */
export function activityPresentationKind(log: ActivityViewLog): ActivityPresentationKind {
  const raw = log.rawType || "";
  if (log.kind === "error" || log.category === "error" || log.phase === "failed"
    || log.diagnostics?.some(item => item.level === "warning" || item.level === "error")
    || /(?:^|[._/])(?:user_question|permission|approval|auth_required|rate_limit|quota_exceeded)(?:[._/]|$)/i.test(raw)
    || /^acp\.stop\.(?!end_turn$)/i.test(raw)
    || (raw === "acp.compaction_update" && /^(?:failed|error)$/.test(String((log.detail as { status?: unknown } | undefined)?.status || "")))) return "attention";
  if (METADATA.test(raw)) return "metadata";
  if ((log.category === "status" || log.category === "unknown") && ATTENTION.test(`${log.title} ${log.text}`)) return "attention";
  if (LIFECYCLE.test(raw) || (raw === "result" && log.category === "status")) return "lifecycle";
  // Only old generic records need text fallback. Never discard unknown future
  // typed events, actual results, assistant prose or tool output by keywords.
  const legacy = !raw || raw === "engine_status";
  if (legacy && (log.kind === "status" || log.kind === "result")) {
    if (LEGACY_LIFECYCLE.test(log.text.trim()) || (!log.text.trim() && LEGACY_LIFECYCLE.test(log.title.trim()))) return "lifecycle";
    if (LEGACY_METADATA.test(log.text.trim())) return "metadata";
  }
  if (log.category === "reasoning" || log.kind === "reasoning") return "thought";
  if (log.category === "message" || log.category === "result" || log.kind === "message") return "message";
  if (WORK.has(log.category)) return "work";
  return "unknown";
}

export function isLiveActivityStatus(status: string) {
  return LIVE.has(status.trim().toLowerCase().replace(/[ -]/g, "_"));
}

function sameActor(left: ActivityViewLog, right: ActivityViewLog) {
  if (left.provider && right.provider && left.provider !== right.provider) return false;
  if (left.actor?.id && right.actor?.id && left.actor.id !== right.actor.id) return false;
  for (const key of ["sessionId", "threadId", "workflowId", "nodeId", "attempt"] as const) {
    if (left.scope?.[key] !== undefined && right.scope?.[key] !== undefined && left.scope[key] !== right.scope[key]) return false;
  }
  return true;
}
/** Scope receipts fence late chunks, but cannot mark an unfinished tool successful. */
function endReceipt(log: ActivityViewLog, kind: ActivityPresentationKind) {
  return END.test(log.rawType || "")
    || ((!log.rawType || log.rawType === "engine_status") && kind === "lifecycle" && log.phase === "completed" && /完成|completed|ended/.test(`${log.title} ${log.text}`))
    || (log.rawType === "result" && log.category === "status" && log.phase === "completed");
}

function actorKey(log: ActivityViewLog) {
  const scope = log.scope;
  return JSON.stringify([log.provider, log.actor?.id, scope?.sessionId, scope?.threadId, scope?.workflowId, scope?.nodeId, scope?.attempt]);
}

// One scan per actor scope, not one transcript scan per log. A long streaming
// history must stay cheap even when upstream never settled old tool phases.
function executionProjection(logs: ActivityViewLog[], kinds: ActivityPresentationKind[]) {
  const representatives = new Map<string, ActivityViewLog>();
  for (const log of logs) representatives.set(actorKey(log), log);
  const states = new Map<string, { lastStart: number; lastEnd: number; lastUnscopedEnd: number;
    closedTurns: Set<string>; activeTurn?: string; lastMeaningful: number;
    lastByTurn: Map<string, number>; priorClosed: Map<number, boolean> }>();
  for (const [key, actor] of representatives) {
    const state = { lastStart: -1, lastEnd: -1, lastUnscopedEnd: -1, closedTurns: new Set<string>(),
      activeTurn: undefined as string | undefined, lastMeaningful: -1, lastByTurn: new Map<string, number>(), priorClosed: new Map<number, boolean>() };
    let closed = false;
    const observedTurns = new Map<string, number>();
    for (const [index, other] of logs.entries()) {
      if (!sameActor(actor, other)) continue;
      state.priorClosed.set(index, closed);
      if (START.test(other.rawType || "") || other.role === "user") {
        state.lastStart = index;
        state.activeTurn = other.scope?.turnId;
        closed = false;
      }
      if (endReceipt(other, kinds[index])) {
        state.lastEnd = index;
        if (other.scope?.turnId) state.closedTurns.add(other.scope.turnId);
        else state.lastUnscopedEnd = index;
        closed = true;
      }
      if (other.scope?.turnId && kinds[index] !== "metadata" && !endReceipt(other, kinds[index])) observedTurns.set(other.scope.turnId, index);
      if (kinds[index] !== "metadata" && kinds[index] !== "lifecycle") {
        state.lastMeaningful = index;
        state.lastByTurn.set(other.scope?.turnId || "", index);
      }
    }
    state.activeTurn ||= [...observedTurns].filter(([turn]) => !state.closedTurns.has(turn)).sort((a, b) => b[1] - a[1])[0]?.[0];
    states.set(key, state);
  }
  return (log: ActivityViewLog, index: number) => {
    const state = states.get(actorKey(log))!;
    const turn = log.scope?.turnId;
    const current = state.lastStart <= index && (turn
      ? !state.closedTurns.has(turn) && state.lastUnscopedEnd < index && (!state.activeTurn || state.activeTurn === turn)
      : state.lastEnd < index && !state.priorClosed.get(index));
    const superseded = turn ? Math.max(state.lastByTurn.get(turn) ?? -1, state.lastByTurn.get("") ?? -1) > index : state.lastMeaningful > index;
    return { current, superseded };
  };
}

export function projectActivityLogs(logs: readonly unknown[], status: string): ActivityViewLog[] {
  const normalized = normalizeActivityLogs(logs);
  const live = isLiveActivityStatus(status);
  const kinds = normalized.map(activityPresentationKind);
  const execution = live ? executionProjection(normalized, kinds) : null;
  return normalized.flatMap<ActivityViewLog>((log, index) => {
    const kind = kinds[index];
    if (kind === "metadata" || kind === "lifecycle") return [];
    const { current, superseded } = execution?.(log, index) || { current: false, superseded: false };
    if (kind === "attention" && (log.category === "reasoning" || log.kind === "reasoning")) {
      return [{ ...log, kind: log.phase === "failed" ? "error" : "status", category: log.phase === "failed" ? "error" : "unknown",
        title: "推理过程需要注意", text: log.diagnostics?.filter(item => item.level !== "info").map(item => item.message).join(" · ") || "推理过程出现异常，可展开查看记录", transient: false, presentationInactive: !current }];
    }
    if (kind === "thought") {
      if (!current || superseded || (log.phase !== "running" && log.phase !== "started")) return [];
      return [{ ...log, title: "思考", text: "", detail: undefined, transient: true }];
    }
    return [{ ...log, transient: false, presentationInactive: !current }];
  });
}

export function hasPresentableActivity(logs: readonly unknown[], status: string) {
  return projectActivityLogs(logs, status).length > 0;
}
