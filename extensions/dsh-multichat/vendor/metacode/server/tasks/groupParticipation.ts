import type { Session } from '../workbench/types.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import type { TeamActivity } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import type { GroupParticipation, ParticipationProposal } from './groupParticipationTypes.js';
import { closeOptionalForNewMessage, lifecycleReady, reconcileLifecycle, resumeLifecycle } from './groupConversationLifecycle.js';
import { initializeRequestAdmission } from './groupRequestAdmission.js';
import { closeDialogueOptional, dialogueReady, reconcileDialogue, resumeDialogue } from './groupDialogue.js';
import { consumeTeamWorkReply } from './teamWork.js';
import { reconcileGroupChat } from './groupChat.js';

export const participationOf = (a: TeamActivity) => a.work?.conversation?.participation;
const internal = (i: TeamWorkItem) => i.participation?.phase === 'observe';
const inflight = (a: TeamActivity, item: TeamWorkItem) => a.turns.some(t => t.workItemId === item.id && (t.state === 'sent' || t.state === 'invited' && Boolean(t.submittedAt)));
const normalized = (text: string) => text.trim().replace(/\s+/gu, ' ');

/** No member is selected up front. The start item is an inert slot until arbitration. */
export function initializeParticipation(a: TeamActivity, addressed: string[], epoch = 0, admitRequest = false) {
  const c = a.work!.conversation!;
  c.participation = {
    schemaVersion: 2, generation: 0, eventId: a.id, phase: 'observe', addressed: [...addressed],
    scope: 'open', required: [], nominees: [], unavailable: [], processed: [], replies: 0,
    observationStartedAt: new Date().toISOString(), epoch,
    limits: { calls: Math.max(64, a.members.length * (a.members.length + 2)), replies: 12, observationMs: 120_000, selectionGraceMs: 1_000 },
    diagnostics: { observations: 0, failures: 0, fallbacks: 0 },
    obligations: [], responseIdleMs: 600_000,
  };
  a.work!.safetyBudget = c.participation.limits.calls;
  a.work!.coordinatorId = '';
  const start = a.work!.items[0];
  start.sessionId = ''; start.instructionId = a.id;
  start.purpose = '依据真实群消息，只代表自己回应；不替其他成员安排普通发言。';
  start.participation = { phase: 'speak', generation: 0, eventId: a.id };
  if (admitRequest) initializeRequestAdmission(a,addressed);
  else addObservers(a); // Persisted pre-admission exchanges retain their original protocol.
}

function addObservers(a: TeamActivity) {
  const p = participationOf(a)!;
  const ids = a.members.filter(m => !p.unavailable.includes(m.sessionId) && (p.scope === 'open' || (p.scopeMembers || p.addressed).includes(m.sessionId))).map(m => m.sessionId);
  for (const id of ids) a.work!.items.push({
    id: `${a.id}:observe:${p.generation}:${id}`, key: `observe-${p.generation}-${id}`,
    instructionId: a.id, sessionId: id, purpose: '独立判断自己是否有必要参与，不生成公开答案。',
    kind: 'work', access: 'reply', scope: [], after: [], state: 'waiting',
    participation: { phase: 'observe', generation: p.generation, eventId: p.eventId },
  });
}

/** Public user intervention invalidates future participation, never accepted history. */
export function supersedeParticipation(state: TaskCollaboration, reason = '用户已发送新消息，旧参与意向失效') {
  for (const a of state.conversation?.exchanges || []) {
    const p = participationOf(a);
    if (!p || a.state === 'completed' || p.phase === 'superseded') continue;
    if (p.schemaVersion >= 3) { closeDialogueOptional(a); a.version++; continue; }
    if (p.schemaVersion === 2) { closeOptionalForNewMessage(a); a.version++; continue; }
    p.phase = 'superseded'; p.diagnostics.reason = reason;
    // Executing work has its own state machine. Only speculative conversation is retired.
    for (const item of a.work!.items) if (item.participation && ['waiting', 'running'].includes(item.state)) {
      item.superseded = true;
      if (item.state === 'waiting') item.state = 'cancelled';
    }
    a.work!.conversation!.applied = true;
    a.version++;
  }
}

export function participationReady(a: TeamActivity, occupied: (id: string) => boolean) {
  const p = participationOf(a)!;
  if (p.schemaVersion >= 3) return dialogueReady(a,occupied);
  if (p.schemaVersion === 2) return lifecycleReady(a, occupied);
  const usable = (i: TeamWorkItem) => i.state === 'waiting' && !i.superseded && !occupied(i.sessionId)
    && !inflight(a, i) && !a.turns.some(t => t.workItemId === i.id && t.state === 'blocked');
  if (p.phase === 'observe') return a.work!.items.filter(i => internal(i) && i.participation!.generation === p.generation && usable(i));
  if (p.phase === 'speak') return a.work!.items.filter(i => i.participation?.phase === 'speak' && i.participation.generation === p.generation && usable(i)).slice(0, 1);
  // Explicit execute/review work retains existing dependency and permission gates.
  if (p.phase === 'work' || p.phase === 'superseded') return undefined;
  return [];
}

/** Strict, short proposals. Confidence is deliberately not used as a universal score. */
export function parseParticipationProposal(raw: string, allowedEvidence: Set<string>): ParticipationProposal {
  let body = raw.trim();
  if (body.startsWith('```json\n') && body.endsWith('\n```')) body = body.slice(8, -4).trim();
  const value: unknown = JSON.parse(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参与判断需要 JSON 对象');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !['decision', 'kind', 'summary', 'evidence'].includes(k))) throw Error('参与判断包含未允许字段');
  if (!['speak', 'pass', 'defer'].includes(String(v.decision))) throw Error('参与判断须为 speak/pass/defer');
  if (v.kind !== undefined && !['answer', 'supplement', 'challenge', 'question', 'control'].includes(String(v.kind))) throw Error('参与贡献类型无效');
  if (v.summary !== undefined && (typeof v.summary !== 'string' || v.summary.length > 600)) throw Error('参与摘要最多 600 字');
  if (v.decision === 'speak' && (!v.kind || typeof v.summary !== 'string' || !v.summary.trim())) throw Error('希望发言时须说明具体贡献');
  if (v.evidence !== undefined && (!Array.isArray(v.evidence) || v.evidence.length > 8 || v.evidence.some(id => typeof id !== 'string' || !allowedEvidence.has(id)))) throw Error('参与依据必须引用实际可见消息');
  if (v.kind === 'challenge' && (!Array.isArray(v.evidence) || !v.evidence.length)) throw Error('纠错/质疑须指出实际被质疑的消息');
  return { decision: v.decision as ParticipationProposal['decision'], kind: v.kind as ParticipationProposal['kind'], summary: typeof v.summary === 'string' ? v.summary.trim() : undefined, evidence: v.evidence as string[] | undefined };
}

function end(a: TeamActivity, reason: string) {
  const p = participationOf(a)!;
  p.phase = p.phase === 'superseded' ? 'superseded' : 'quiet'; p.diagnostics.reason = reason;
  for (const item of a.work!.items) if (item.participation && item.state === 'waiting') item.state = 'cancelled';
  if (a.work!.items.some(i => !i.participation && ['waiting', 'running'].includes(i.state))) { if (p.phase !== 'superseded') p.phase = 'work'; return; }
  // Drain already submitted, read-only calls without reopening the room or publishing stale text.
  if (a.turns.some(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt)) return;
  a.state = 'completed'; a.finishedAt = new Date().toISOString(); a.note = reason;
}

export function participationEvidence(a: TeamActivity, item?: TeamWorkItem) {
  const publicTurns = a.turns.filter(t => {
    const item = a.work!.items.find(i=>i.id===t.workItemId);
    return t.state === 'done' && t.reply && !item?.superseded && item?.participation?.phase !== 'observe' && !item?.roomMessage?.muted;
  });
  return new Set([a.id, ...(item?.participation?.contextEvidence || publicTurns.map(t=>t.reply!.id))]);
}

/** Fence stale source messages before consuming receipts or applying semantic control. */
export function retireStaleParticipation(a: TeamActivity, state: TaskCollaboration) {
  const p = participationOf(a);
  if (!p) return;
  const source = state.instructions.find(i => i.exchangeId === a.id && i.visibility !== 'private');
  const epoch = (state as TaskCollaboration & { conversationEpoch?: number }).conversationEpoch || 0;
  if (!source || p.epoch !== epoch || p.sourceFingerprint && source.fingerprint !== p.sourceFingerprint) {
    p.phase = 'superseded'; p.diagnostics.reason = '源消息已变化，旧参与意向失效';
    for (const item of a.work!.items) if (item.participation && item.state !== 'done') {
      item.superseded = true;
      if (item.state === 'waiting') item.state = 'cancelled';
    }
    if (p.schemaVersion >= 2) {
      // Editing/removing the source is different from an ordinary side question:
      // no waiting execution may acquire authority from the obsolete message.
      for (const item of a.work!.items) if (item.state === 'waiting') {
        item.superseded = true; item.state = 'cancelled';
      }
      // Collect a running execution's native receipt for audit, but do not accept
      // another handoff from the invalidated source or forcibly interrupt tools.
      for (const item of a.work!.items) if (item.state === 'running') item.superseded = true;
      for (const obligation of p.obligations || []) if (['pending','running','failed'].includes(obligation.state)) {
        obligation.state = 'cancelled'; obligation.reason = p.diagnostics.reason;
      }
    }
    a.work!.conversation!.applied = true;
  }
  if (source && !p.sourceFingerprint) p.sourceFingerprint = source.fingerprint;
}

/** Called after collecting real receipts, before dispatch/completion. No native calls here. */
export function reconcileParticipation(a: TeamActivity, state: TaskCollaboration, sessions: Session[], now = Date.now(), occupied: (id: string) => boolean = () => false) {
  const p = participationOf(a);
  if (!p) return;
  retireStaleParticipation(a, state);
  if (p.schemaVersion >= 3) {
    const accept = (copy:TeamActivity,turn:import('./teamActivity.js').TeamTurn,raw:string,plan?:boolean)=>consumeTeamWorkReply(copy,turn,raw,state.executionRoot,state.participants,true,plan);
    if (p.schemaVersion>=4) reconcileGroupChat(a,sessions,state.executionRoot,accept);
    else reconcileDialogue(a,sessions,state.executionRoot,accept);
    return;
  }
  if (p.schemaVersion === 2) { reconcileLifecycle(a, sessions, now, state.executionRoot, occupied); return; }
  // Abandoned optional probes have no side effects. Never count a timeout as a pass,
  // and never resubmit an uncertain native input.
  for (const turn of a.turns.filter(t => ['sent','invited'].includes(t.state))) {
    const item = a.work!.items.find(i => i.id === turn.workItemId);
    if (!item || !internal(item) || !turn.submittedAt || now - Date.parse(turn.submittedAt) < p.limits.observationMs) continue;
    item.superseded = true; item.state = 'done'; item.participation!.failure = '观察调用超时，未作为沉默或成功';
    turn.state = 'rejected'; turn.reason = item.participation!.failure;
    if (!p.unavailable.includes(turn.sessionId)) p.unavailable.push(turn.sessionId);
    p.diagnostics.failures++;
  }
  // Failures are not votes. Optional observers cannot deadlock the public conversation.
  for (const turn of a.turns.filter(t => t.state === 'blocked')) {
    const item = a.work!.items.find(i => i.id === turn.workItemId);
    if (!item?.participation || item.superseded) continue;
    item.participation.failure = turn.reason || '成员未完成本次参与判断';
    item.state = 'done'; turn.state = 'rejected';
    p.diagnostics.failures++;
    if (!p.unavailable.includes(turn.sessionId)) p.unavailable.push(turn.sessionId);
    if (item.participation.phase === 'speak') {
      // Reply-only failures can be replaced by another member, never replay execute side effects.
      p.phase = 'observe';
      if (item.roomMessage) { item.state = 'waiting'; item.sessionId = ''; delete item.resultTurnId; }
    }
  }
  if (p.phase === 'superseded') { end(a, p.diagnostics.reason || '旧参与意向已失效'); return; }
  if (a.work!.dispatchState === 'paused' || a.state === 'completed') return;
  const speech = a.work!.items.find(i => i.participation?.phase === 'speak' && i.participation.generation === p.generation && i.state === 'done' && i.resultTurnId && !p.processed.includes(i.resultTurnId));
  if (speech) {
    const turn = a.turns.find(t => t.id === speech.resultTurnId && t.state === 'done' && t.reply);
    if (!turn) return;
    if (speech.roomMessage && a.work!.conversation!.decision && !a.work!.conversation!.applied) return;
    p.processed.push(turn.id);
    if (!speech.roomMessage?.muted) p.replies++;
    if (speech.roomMessage && a.work!.conversation!.decision && !['answer', 'ask', 'discuss'].includes(a.work!.conversation!.decision.action)) {
      end(a, '本条控制已处理，群聊保持开放'); return;
    }
    if (a.work!.items.some(i => !i.participation && ['waiting', 'running'].includes(i.state))) { p.phase = 'work'; return; }
    beginNext(a, turn.reply!.id, now);
  } else if (p.phase === 'work') {
    if (a.work!.items.some(i => !i.participation && ['waiting', 'running'].includes(i.state))) return;
    const result = a.turns.filter(t => t.state === 'done' && t.reply && !a.work!.items.find(i => i.id === t.workItemId)?.participation).at(-1);
    if (result) beginNext(a, result.reply!.id, now); else end(a, '已无待处理工作');
  }
  if (p.phase === 'quiet') { end(a, p.diagnostics.reason || '暂无新的必要补充，等待用户'); return; }
  if (p.phase !== 'observe') return;
  const probes = a.work!.items.filter(i => internal(i) && i.participation!.generation === p.generation && !i.superseded);
  const ready = probes.filter(i => i.state === 'done' && i.participation!.proposal && !p.unavailable.includes(i.sessionId));
  if (ready.length && !p.firstProposalAt) p.firstProposalAt = new Date(now).toISOString();
  const expired = now - Date.parse(p.observationStartedAt) >= p.limits.observationMs;
  const settled = probes.every(i => i.state === 'done' || i.state === 'cancelled');
  const grace = p.firstProposalAt && now - Date.parse(p.firstProposalAt) >= p.limits.selectionGraceMs;
  const obligation = p.required.filter(id => !a.turns.some(t => t.state === 'done' && t.sessionId === id && t.reply && a.work!.items.find(i => i.id === t.workItemId)?.participation?.phase === 'speak'));
  const initial = !a.work!.items.find(i => i.roomMessage)?.resultTurnId;
  const mentioned = initial && p.addressed.length < a.members.length ? p.addressed : [];
  const preferred = obligation.length ? obligation : mentioned;
  let candidates = ready.filter(i => i.participation!.proposal!.decision === 'speak' && (!preferred.length || preferred.includes(i.sessionId)));
  const onlyExternalBusy = !initial && !preferred.length && ready.length > 0 && probes.filter(i => i.state !== 'done' && i.state !== 'cancelled').every(i => i.state === 'waiting' && !inflight(a,i));
  if (!settled && !expired && !(grace && (candidates.length || onlyExternalBusy))) return;
  if (!candidates.length && preferred.every(id => p.unavailable.includes(id))) candidates = ready.filter(i => i.participation!.proposal!.decision === 'speak');
  // A deferred optional member doesn't force another model call without a new event.
  let chosen: TeamWorkItem | undefined;
  const rank = (item: TeamWorkItem) => {
    const proposal = item.participation!.proposal!;
    if (preferred.includes(item.sessionId)) return 0;
    if (proposal.kind === 'challenge' && proposal.evidence?.includes(p.eventId)) return 1;
    if (p.nominees.includes(item.sessionId)) return 2;
    return 3;
  };
  candidates.sort((x, y) => rank(x) - rank(y) || countSpeeches(a, x.sessionId) - countSpeeches(a, y.sessionId) || a.members.findIndex(m => m.sessionId === x.sessionId) - a.members.findIndex(m => m.sessionId === y.sessionId));
  chosen = candidates[0];
  if (!chosen && (initial || obligation.length)) {
    chosen = ready.find(i => (!preferred.length || preferred.includes(i.sessionId)));
    if (chosen) p.diagnostics.fallbacks++;
  }
  for (const item of probes) if (item.state === 'waiting' || item.state === 'running') {
    item.superseded = true;
    if (item.state === 'waiting') item.state = 'cancelled';
    else if (expired) { item.participation!.failure = '观察超时，未将其视为主动沉默'; if (!p.unavailable.includes(item.sessionId)) p.unavailable.push(item.sessionId); }
  }
  if (!chosen) {
    if (!p.replies && (p.unavailable.length || probes.some(i => i.participation!.failure) || !ready.length)) {
      a.state = 'blocked'; a.note = '成员暂未完成回应；记录已保留，可继续发送消息或重试'; p.diagnostics.reason = a.note;
      const root = a.work!.items.find(i => i.roomMessage); if (root?.roomMessage) root.roomMessage.effect = a.note;
      // No repeated automatic wakeup after a settled failure.
      a.work!.dispatchState = 'paused'; a.work!.pauseReason = 'decision'; return;
    }
    end(a, obligation.length ? '部分指定成员暂不能回应，已保留记录' : '暂无新的必要补充，等待用户'); return;
  }
  const root = a.work!.items.find(i => i.roomMessage)!;
  const first = !root.resultTurnId;
  const item: TeamWorkItem = first ? root : {
    id: `${a.id}:speak:${p.generation}:${p.diagnostics.failures}`, key: `speak-${p.generation}-${p.diagnostics.failures}`, sessionId: chosen.sessionId,
    instructionId: a.id, purpose: chosen.participation!.proposal!.summary || '回应当前群聊中的未决问题',
    kind: 'work', access: 'reply', scope: [], after: [], state: 'waiting',
  };
  item.sessionId = chosen.sessionId; item.state = 'waiting';
  item.participation = { phase: 'speak', generation: p.generation, eventId: p.eventId, proposal: chosen.participation!.proposal, fallback: chosen.participation!.proposal!.decision !== 'speak' };
  if (!first) a.work!.items.push(item);
  a.work!.coordinatorId = first ? chosen.sessionId : a.work!.coordinatorId;
  p.phase = 'speak'; p.nominees = []; a.state = 'running'; delete a.note;
  if (first && root.roomMessage) delete root.roomMessage.effect;
  // Eligibility is checked again by dispatch; disconnected sessions never become fake votes.
  if (!sessions.some(s => s.id === item.sessionId)) { item.state = 'cancelled'; p.unavailable.push(item.sessionId); p.phase = 'observe'; }
}

function countSpeeches(a: TeamActivity, id: string) {
  return a.turns.filter(t => t.sessionId === id && t.state === 'done' && t.reply && a.work!.items.find(i => i.id === t.workItemId)?.participation?.phase === 'speak').length;
}
function beginNext(a: TeamActivity, event: string, now: number) {
  const p = participationOf(a)!;
  if (p.replies >= p.limits.replies) {
    p.pausedEvent = event;
    a.work!.dispatchState = 'paused'; a.work!.pauseReason = 'budget'; a.state = 'paused'; a.note = '已达本次自动发言上限，成果保留；不是预设讨论轮数'; return;
  }
  p.generation++; p.eventId = event; p.phase = 'observe'; p.observationStartedAt = new Date(now).toISOString(); delete p.firstProposalAt;
  // Old proposals can never be used against new published content.
  for (const item of a.work!.items) if (internal(item) && ['waiting', 'running'].includes(item.state)) { item.superseded = true; if (item.state === 'waiting') item.state = 'cancelled'; }
  addObservers(a);
}

/** Suppress exact duplicate contribution intents, not approximate textual similarity. */
export function duplicateParticipation(a: TeamActivity, item: TeamWorkItem, proposal: ParticipationProposal) {
  const key = normalized(proposal.summary || '');
  return !item.participation?.obligationId && proposal.decision === 'speak' && key.length > 0 && a.work!.items.some(i => i.id !== item.id && !i.participation?.obligationId && i.participation?.phase === 'speak' && i.state === 'done' && normalized(i.participation.proposal?.summary || '') === key);
}

/** Only explicit user recovery reopens a settled failure; background ticks never poll it. */
export function resumeParticipation(a: TeamActivity, retry = false) {
  const p = participationOf(a);
  if (!p || p.phase === 'superseded') return false;
  if (p.schemaVersion >= 3) return resumeDialogue(a,retry);
  if (p.schemaVersion === 2) return resumeLifecycle(a, retry);
  if (p.pausedEvent) { const event = p.pausedEvent; delete p.pausedEvent; beginNext(a, event, Date.now()); return true; }
  if (!retry || a.work!.items.some(i => !i.participation && ['waiting','running'].includes(i.state))) return false;
  p.unavailable = []; p.generation++; p.phase = 'observe';
  p.observationStartedAt = new Date().toISOString(); delete p.firstProposalAt;
  for (const item of a.work!.items) if (internal(item)) { item.superseded = true; if(item.state==='waiting')item.state='cancelled'; }
  a.work!.dispatchState = 'running'; delete a.work!.pauseReason; delete a.work!.question;
  a.state = 'running'; delete a.note; addObservers(a); return true;
}

/** The host must compare the exact active mutation before aborting; never stop a whole session. */
export function abandonedParticipationInputs(state: TaskCollaboration) {
  return (state.conversation?.exchanges || []).flatMap(a => a.turns.flatMap(t => {
    const item = a.work!.items.find(i => i.id === t.workItemId);
    return item?.participation && item.superseded && item.access === 'reply' && t.submittedAt && !t.reply
      ? [{ sessionId: t.sessionId, mutationId: t.mutationId }] : [];
  }));
}
