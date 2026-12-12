import type { TeamActivity } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import type { Session } from '../workbench/types.js';
import type { GroupCompletion } from './groupParticipationTypes.js';
import { cancelObligation, failObligation, pendingObligations, retryObligations, scheduleObligations, synchronizeObligations } from './groupResponseObligations.js';
import { groupExecutionCompletionIssue } from './groupExecutionContract.js';
import { requestAdmissionReady, retryRequestAdmission } from './groupRequestAdmission.js';

const pOf = (a: TeamActivity) => a.work!.conversation!.participation!;
const internal = (i: TeamWorkItem) => i.participation?.phase === 'observe';
const live = (a: TeamActivity, i: TeamWorkItem) => a.turns.some(t => t.workItemId === i.id && (t.state === 'sent' || t.state === 'invited' && t.submittedAt));
const publicReply = (a: TeamActivity, i: TeamWorkItem) => a.turns.find(t => t.id === i.resultTurnId && t.state === 'done' && t.reply);
const workPending = (a: TeamActivity) => a.work!.items.some(i => !i.participation && ['waiting','running'].includes(i.state));

export function retireOptionalParticipation(a: TeamActivity) {
  for (const i of a.work!.items) if (i.participation && !i.participation.admission && !i.participation.obligationId && !i.roomMessage && ['waiting','running'].includes(i.state)) {
    i.superseded = true; if (i.state === 'waiting') i.state = 'cancelled';
  }
}

function pause(a: TeamActivity, outcome: GroupCompletion['outcome'], reason: string) {
  const p = pOf(a);
  p.completion = { outcome, reason }; p.diagnostics.reason = reason;
  a.work!.dispatchState = 'paused'; a.work!.pauseReason = outcome === 'budget' ? 'budget' : 'decision';
  a.state = outcome === 'incomplete' ? 'blocked' : 'paused'; a.note = reason;
}

function finish(a: TeamActivity, outcome: GroupCompletion['outcome'], reason: string) {
  const p = pOf(a);
  if (outcome === 'answer_ready' && p.obligations?.some(o=>!['satisfied','cancelled'].includes(o.state))) {
    p.phase = 'required'; return; // Content sufficiency never overrides personal responsibility.
  }
  p.completion = { outcome, reason }; p.diagnostics.reason = reason;
  if (p.phase !== 'superseded') p.phase = 'quiet';
  retireOptionalParticipation(a);
  if (p.phase !== 'superseded' && workPending(a)) { p.phase = 'work'; return; }
  if (a.turns.some(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt)) return;
  a.state = 'completed'; a.finishedAt = new Date().toISOString(); a.note = reason;
}

function addObservers(a: TeamActivity, now: number) {
  const p = pOf(a);
  p.phase = 'observe'; p.observationStartedAt = new Date(now).toISOString(); delete p.firstProposalAt;
  for (const m of a.members) if (!p.unavailable.includes(m.sessionId) && (p.scope === 'open' || (p.scopeMembers || p.addressed).includes(m.sessionId))) {
    a.work!.items.push({ id: `${a.id}:observe:${p.generation}:${m.sessionId}`, key: `observe-${p.generation}-${m.sessionId}`,
      sessionId: m.sessionId, instructionId: a.id, purpose: '只针对尚未解决的用户目标判断本人有无必要的新贡献。',
      kind: 'work', access: 'reply', scope: [], after: [], state: 'waiting', participation: { phase: 'observe', generation: p.generation, eventId: p.eventId } });
  }
}

function beginReview(a: TeamActivity, eventId: string, sessions: Session[], now: number, occupied: (id: string) => boolean) {
  const p = pOf(a);
  retireOptionalParticipation(a);
  const author = a.turns.find(t => t.reply?.id === eventId)?.sessionId;
  const pool = a.members.filter(m => sessions.some(s => s.id === m.sessionId) && !p.unavailable.includes(m.sessionId)
    && (p.scope === 'open' || (p.scopeMembers || p.addressed).includes(m.sessionId)));
  const reviewCount = (id: string) => a.work!.items.filter(i => i.sessionId === id && i.participation?.review && !i.superseded).length;
  // Prefer an available peer, but do not wait forever on a busy peer while the
  // author is free. Rotate private checks rather than always burdening one CLI.
  pool.sort((x,y) => Number(occupied(x.sessionId))-Number(occupied(y.sessionId))
    || Number(x.sessionId === author)-Number(y.sessionId === author)
    || reviewCount(x.sessionId)-reviewCount(y.sessionId));
  const reviewer = pool[0];
  if (!reviewer) { pause(a,'incomplete','暂无成员可复核回答是否覆盖目标，结果已保留'); return; }
  p.generation++; p.eventId = eventId; p.phase = 'review'; p.observationStartedAt = new Date(now).toISOString();
  a.work!.items.push({ id: `${a.id}:review:${p.generation}`, key: `review-${p.generation}`, instructionId: a.id,
    sessionId: reviewer.sessionId, purpose: '私有目标复核：判断当前用户目标是否已满足，不选择未来发言人，不验收工程。',
    kind: 'work', access: 'reply', scope: [], after: [], state: 'waiting',
    participation: { phase: 'observe', generation: p.generation, eventId, review: true } });
}

/** Arrival of another message retires optional chatter, not accepted obligations or executions. */
export function closeOptionalForNewMessage(a: TeamActivity) {
  const p = pOf(a);
  // A user-required follow-up goal is accepted work, not an optional invitation.
  if (p.reviewAfterResponses) return;
  p.optionalClosed = true;
  if (p.admission && p.admission.state !== 'applied') return; // Do not erase an unreceived request.
  retireOptionalParticipation(a);
  const root = a.work!.items.find(i => i.roomMessage)!;
  if (pendingObligations(a).length || p.obligations?.some(o => o.state === 'failed') || workPending(a) || p.phase === 'work'
    || root && live(a, root) || a.work!.conversation!.decision && !a.work!.conversation!.applied) return;
  p.phase = 'superseded'; p.completion = { outcome: 'cancelled', reason: '新消息已到达，旧的可选续聊停止' };
  if (root?.state === 'waiting' && !root.resultTurnId) { root.superseded = true; root.state = 'cancelled'; }
}

export function lifecycleReady(a: TeamActivity, occupied: (id: string) => boolean) {
  const p = pOf(a);
  if (p.phase === 'superseded') return [];
  if (p.phase === 'admission') return requestAdmissionReady(a,occupied);
  if (p.phase === 'work') return undefined;
  const usable = (i: TeamWorkItem) => i.state === 'waiting' && !i.superseded && !occupied(i.sessionId) && !live(a,i)
    && !a.turns.some(t => t.workItemId === i.id && t.state === 'blocked');
  if (p.phase === 'quiet') return [];
  // Required responses may hand off real checks. Let the existing dependency and
  // per-member dispatcher run both; a slow responder must not starve execution.
  if (p.phase === 'required') return workPending(a) ? undefined : a.work!.items.filter(i => i.participation?.obligationId && usable(i));
  if (p.phase === 'review') return a.work!.items.filter(i => i.participation?.review && i.participation.generation === p.generation && usable(i));
  return a.work!.items.filter(i => i.participation?.phase === (p.phase === 'speak' ? 'speak' : 'observe') && !i.participation.review
    && i.participation.generation === p.generation && usable(i)).slice(0, p.phase === 'speak' ? 1 : undefined);
}

export function resumeLifecycle(a: TeamActivity, retry: boolean) {
  const p = pOf(a);
  if (p.phase === 'superseded') return false;
  if (retry && p.admission && p.admission.state !== 'applied') { retryRequestAdmission(a); return true; }
  const reopen = () => { a.work!.dispatchState = 'running'; delete a.work!.pauseReason; a.state = 'running'; delete a.note; };
  if (retry && retryObligations(a)) {
    p.phase = 'required'; delete p.completion; delete a.work!.question; scheduleObligations(a); reopen(); return true;
  }
  if (p.pausedEvent) { // Budget recovery is explicit; the next tick rechecks the last real answer.
    p.phase = 'review'; delete p.completion; reopen(); return true;
  }
  if (retry && !workPending(a) && !pendingObligations(a).length) {
    p.unavailable = []; p.generation++; delete p.completion; delete a.work!.question;
    if (p.replies) { // Recheck existing public content, never replay a completed public answer.
      const last = a.turns.filter(t => t.reply && a.work!.items.some(i => i.id === t.workItemId && i.participation?.phase === 'speak' && !i.superseded)).at(-1);
      if (last) p.pausedEvent=last.reply!.id;
      p.phase = 'review';
    } else addObservers(a,Date.now());
    reopen(); return true;
  }
  return false;
}

/** Pure state transition: receipts are collected by the existing dispatcher; no native calls here. */
export function reconcileLifecycle(a: TeamActivity, sessions: Session[], now: number, executionRoot: string, occupied: (id: string) => boolean) {
  const p = pOf(a), work = a.work!;
  for (const t of a.turns) {
    const item = work.items.find(i => i.id === t.workItemId);
    if (!item?.participation || item.superseded) continue;
    if ((t.state === 'sent' || t.state === 'invited') && t.submittedAt) {
      const s = sessions.find(s => s.id === t.sessionId);
      const inputIndex=s?.messages.findIndex(m => m.role === 'user' && (m.payload as {clientMutationId?:string})?.clientMutationId === t.mutationId) ?? -1;
      const tail=inputIndex<0?[]:s!.messages.slice(inputIndex);
      const boundary=tail.findIndex((m,index)=>index>0 && m.role==='user');
      const activity=(boundary<0?tail:tail.slice(0,boundary)).reduce((latest,m)=>Math.max(latest,Date.parse(m.createdAt)||0),Date.parse(t.submittedAt));
      const queued=s?.pendingInputs?.some(input=>input.clientMutationId===t.mutationId);
      const timedOut = now - (activity || Date.parse(t.submittedAt)) >= (item.participation.obligationId ? p.responseIdleMs || 600_000 : p.limits.observationMs);
      if (!s || !queued && timedOut && (internal(item) || item.participation.obligationId)) {
        item.participation.failure = !s ? '成员已离线，尚未完成本人回应' : '原生本人回应持续无进展，结果未完成；不是主动沉默';
        t.reason = !s ? item.participation.failure : item.participation.obligationId ? item.participation.failure : '观察调用超时，未作为主动沉默或成功';
        if (item.participation.admission) {
          t.state = 'blocked'; t.nativeOutcome = 'unknown';
          t.reason = '原生消息接收持续无进展，结果待核对，不能重复投递';
          pause(a,'incomplete',t.reason); return;
        }
        if (item.participation.obligationId) { t.state = 'blocked'; failObligation(a,item.participation.obligationId,t.reason); }
        else { t.state = 'rejected'; item.state = 'done'; item.superseded = true; if (!p.unavailable.includes(t.sessionId)) p.unavailable.push(t.sessionId); }
        p.diagnostics.failures++;
        if (item.participation.review) { pause(a,'incomplete','目标复核未完成，已保留正式回答，不无限续聊'); return; }
      }
    }
    if (t.state !== 'blocked') continue;
    item.participation.failure = t.reason || '本次回应尚未完成';
    if (item.participation.obligationId) { failObligation(a,item.participation.obligationId,item.participation.failure); continue; }
    if (item.participation.admission && (!t.nativeOutcome || t.nativeOutcome === 'unknown')) {
      pause(a,'incomplete','用户消息责任接收结果待核对，未重复投递或派发工作'); return;
    }
    t.state = 'rejected'; item.state = 'done'; p.diagnostics.failures++;
    if(a.correction?.sessionId===t.sessionId)delete a.correction;
    if (!p.unavailable.includes(t.sessionId)) p.unavailable.push(t.sessionId);
    if (item.participation.admission) { pause(a,'incomplete','用户消息责任接收失败，未派发公开回答或执行工作'); return; }
    if (item.participation.review) { pause(a,'incomplete','目标复核失败，正式回答已保留，请检查或重试'); return; }
    if (item.participation.phase === 'speak') {
      p.phase = 'observe';
      if (item.roomMessage) { item.state = 'waiting'; item.sessionId = ''; delete item.resultTurnId; }
    }
  }
  if (p.phase === 'superseded') { finish(a,'cancelled',p.diagnostics.reason || p.completion?.reason || '旧消息已失效'); return; }
  const previouslyFailed = (p.obligations || []).some(o => o.state === 'failed');
  synchronizeObligations(a);
  const receivedLate = p.phase === 'admission' && p.admission && p.admission.state !== 'pending';
  if ((previouslyFailed && !(p.obligations || []).some(o => o.state === 'failed') || receivedLate) && p.completion?.outcome === 'incomplete' && work.pauseReason === 'decision') {
    work.dispatchState = 'running'; delete work.pauseReason; a.state = 'running'; delete p.completion;
  }
  if (a.state === 'completed' || work.dispatchState === 'paused') return;
  if (p.phase === 'admission') {
    if (p.admission?.state !== 'applied') return;
    const root = work.items.find(i=>i.roomMessage)!;
    if (p.obligations?.length) {
      // Reception consumed this internal start slot; the user's work now lives in the obligations.
      root.state='done'; root.superseded=true; root.roomMessage!.muted=true;
      scheduleObligations(a); p.phase='required';
    } else if (!['answer','ask','discuss'].includes(work.conversation!.decision!.action)) {
      root.state='done'; root.superseded=true; root.roomMessage!.muted=true;
      finish(a,'answer_ready','消息控制已接收，活动按自己的状态机运行，背景不强制成员回应');
    } else if (p.optionalClosed) {
      p.phase='superseded'; root.state='cancelled'; root.superseded=true;
      finish(a,'cancelled','新消息已到达，未受理本人责任的旧可选接话停止');
    } else addObservers(a,now);
    return;
  }
  if (p.pausedEvent && p.phase === 'review') { const event=p.pausedEvent;delete p.pausedEvent;beginReview(a,event,sessions,now,occupied);return; }
  const speeches = work.items.filter(i => i.participation?.phase === 'speak' && !i.superseded && i.state === 'done' && i.resultTurnId && !p.processed.includes(i.resultTurnId));
  let lastEvent: string | undefined;
  for (const speech of speeches) {
    const turn = publicReply(a,speech);
    if (!turn) continue;
    if (speech.roomMessage && work.conversation!.decision && !work.conversation!.applied) return;
    p.processed.push(turn.id); if (!speech.roomMessage?.muted) p.replies++;
    lastEvent = turn.reply!.id;
    if (speech.roomMessage && work.conversation!.decision && !['answer','ask','discuss'].includes(work.conversation!.decision.action)) {
      finish(a,'answer_ready','本条控制已处理，活动按自己的规则运行'); return;
    }
  }
  const obligations = synchronizeObligations(a);
  if (pendingObligations(a).length) {
    retireOptionalParticipation(a); scheduleObligations(a); p.phase = 'required';
    for (const o of pendingObligations(a)) if (!sessions.some(s => s.id === o.sessionId)) failObligation(a,o.id,'成员已离线，尚未完成本人回应');
    if (pendingObligations(a).length) return;
  }
  if (obligations.some(o => o.state === 'failed')) { pause(a,'incomplete','部分指定成员尚未完成本人回应；已完成的回答保留，只重试未完成项'); return; }
  if (workPending(a)) {
    p.phase = 'work';
    const failed = a.turns.some(t => t.state === 'blocked' && work.items.some(i => i.id === t.workItemId && !i.participation));
    if (failed) p.completion = {outcome:'incomplete',reason:'部分执行或验收结果未完成；保留实际成果，不重放副作用，只阻塞依赖它们的工作'};
    else if (p.completion?.outcome === 'incomplete') delete p.completion;
    return;
  }
  if (obligations.some(o => o.executionItemIds?.length)) {
    const issue = groupExecutionCompletionIssue(a,executionRoot);
    if (issue) { pause(a,'incomplete',issue); return; }
  }
  if (p.phase === 'work') {
    if (a.turns.some(t => t.state === 'blocked' && work.items.some(i => i.id === t.workItemId && !i.participation))) {
      pause(a,'incomplete','仍有执行或验收结果未完成，不把聊天安静当作工程完成'); return;
    }
    const issue=groupExecutionCompletionIssue(a,executionRoot);
    if(issue){pause(a,'incomplete',issue);return;}
    const executed = work.items.some(i => i.access === 'execute' && !i.superseded && i.state !== 'cancelled');
    const cancelled = work.items.some(i => i.access === 'execute' && i.state === 'cancelled');
    finish(a,cancelled ? 'cancelled' : executed ? 'execution_verified' : 'answer_ready',cancelled ? '部分工程项已明确撤回，其余结果保留；不视为原目标全部交付' : executed ? '本次执行与验收项已完成；不自动开启无目标的后续讨论' : '本次交流事项已回应，等待用户下一步'); return;
  }
  if (obligations.length && !pendingObligations(a).length && !p.responsesCollected) {
    p.responsesCollected = true;
    const cancelled = obligations.some(o => o.state === 'cancelled');
    if (p.reviewAfterResponses && !cancelled) {
      const last = a.turns.filter(t => obligations.some(o => o.turnId === t.id) && t.reply).at(-1);
      if (last) { beginReview(a,last.reply!.id,sessions,now,occupied); return; }
    }
    const executed = obligations.some(o => o.executionItemIds?.length);
    finish(a,cancelled ? 'cancelled' : executed ? 'execution_verified' : 'responses_collected',cancelled ? '已按用户要求撤回部分回应，其余结果保留' : executed ? '指定成员均已本人回应，所需实际检查已通过结果门禁，等待用户下一步' : '指定成员均已本人回应，等待用户下一步'); return;
  }
  if (p.phase === 'quiet') { finish(a,p.completion?.outcome || 'answer_ready',p.completion?.reason || '本条交流已收束'); return; }
  if (lastEvent) {
    if (p.optionalClosed) { finish(a,'cancelled','新消息已到达，已保留本次正式回答，不再自动续聊'); return; }
    beginReview(a,lastEvent,sessions,now,occupied); return;
  }
  if (p.phase === 'required') return;
  if (p.phase === 'review') {
    const item = work.items.find(i => i.participation?.review && i.participation.generation === p.generation);
    const assessment = item?.participation?.assessment;
    if (!assessment) return;
    p.issues = assessment.issues;
    if (assessment.status === 'satisfied') { finish(a,'answer_ready',assessment.summary); return; }
    if (assessment.status === 'needs_input') { work.question = assessment.issues.map(i => i.question).join('\n'); pause(a,'needs_input',assessment.summary); return; }
    const signature = assessment.issues.map(i => i.id).sort().join('|');
    p.stalls = p.previousIssues === signature ? (p.stalls || 0) + 1 : 0; p.previousIssues = signature;
    if (p.stalls >= 2) { work.question = assessment.issues.map(i => i.question).join('\n'); pause(a,'needs_input','连续发言没有解决同一目标缺口，已停止自动续聊，请补充材料或调整目标'); return; }
    if (p.replies >= p.limits.replies) { p.pausedEvent = p.eventId; pause(a,'budget','目标仍有必要缺口，但已达自动发言安全上限，结果保留；并非目标已完成'); return; }
    p.generation++; addObservers(a,now); return;
  }
  if (p.phase !== 'observe') return;
  const probes = work.items.filter(i => internal(i) && !i.participation!.review && i.participation!.generation === p.generation && !i.superseded);
  const ready = probes.filter(i => i.state === 'done' && i.participation!.proposal && !p.unavailable.includes(i.sessionId));
  if (ready.length && !p.firstProposalAt) p.firstProposalAt = new Date(now).toISOString();
  const settled = probes.every(i => i.state === 'done' || i.state === 'cancelled');
  const expired = now - Date.parse(p.observationStartedAt) >= p.limits.observationMs;
  const rootMessage = work.items.find(i => i.roomMessage)!;
  const initial = !p.replies && !rootMessage.superseded && !rootMessage.resultTurnId;
  const mentioned = initial && p.addressed.length < a.members.length ? p.addressed : [];
  const candidates = ready.filter(i => i.participation!.proposal!.decision === 'speak' && (!mentioned.length || mentioned.includes(i.sessionId)));
  const grace = p.firstProposalAt && now - Date.parse(p.firstProposalAt) >= p.limits.selectionGraceMs;
  // A prepared/running activity may have a control interpretation still in
  // flight. A quicker ordinary answer must not retire it and strand the activity.
  const activityInterpretation = !p.admission && initial && Boolean(work.conversation?.activity)
    && probes.some(i => (!mentioned.length || mentioned.includes(i.sessionId))
      && i.state !== 'done' && i.state !== 'cancelled' && (live(a,i) || !occupied(i.sessionId)));
  if (!settled && !expired && (activityInterpretation || !(grace && candidates.length))) return;
  const speechesBy = (id: string) => work.items.filter(i => i.sessionId === id && i.participation?.phase === 'speak' && publicReply(a,i)).length;
  const priority = (item: TeamWorkItem) => !p.admission && initial && item.participation!.proposal!.kind === 'control' && item.participation!.proposal!.evidence?.includes(a.id) ? -1 : item.participation!.proposal!.kind === 'challenge' ? 0 : 1;
  candidates.sort((x,y) => priority(x) - priority(y)
    || speechesBy(x.sessionId)-speechesBy(y.sessionId) || a.members.findIndex(m => m.sessionId === x.sessionId)-a.members.findIndex(m => m.sessionId === y.sessionId));
  const chosen = candidates[0] || (initial ? ready.find(i => !mentioned.length || mentioned.includes(i.sessionId)) : undefined);
  retireOptionalParticipation(a);
  if (!chosen) {
    if (initial) pause(a,'incomplete','成员尚未完成首答，记录已保留，可重试未完成部分');
    else { work.question = p.issues?.map(i => i.question).join('\n'); pause(a,'needs_input','目标尚有缺口，但当前没有成员能提供必要增量，请补充材料或调整目标'); }
    return;
  }
  const root = work.items.find(i => i.roomMessage)!;
  const item: TeamWorkItem = initial ? root : { id: `${a.id}:speak:${p.generation}:${p.diagnostics.failures}`, key: `speak-${p.generation}-${p.diagnostics.failures}`,
    sessionId: chosen.sessionId, instructionId: a.id, purpose: chosen.participation!.proposal!.summary || '回应尚未解决的用户问题',
    kind: 'work', access: 'reply', scope: [], after: [], state: 'waiting' };
  item.sessionId = chosen.sessionId; item.state = 'waiting';
  item.participation = { phase: 'speak', generation: p.generation, eventId: p.eventId, proposal: chosen.participation!.proposal,
    fallback: chosen.participation!.proposal!.decision !== 'speak' };
  if (item.participation.fallback) p.diagnostics.fallbacks++;
  if (!initial) work.items.push(item); else work.coordinatorId = chosen.sessionId;
  p.phase = 'speak'; p.nominees = []; a.state = 'running'; delete a.note;
}

export function cancelAllObligations(a: TeamActivity, reason: string) {
  for (const obligation of synchronizeObligations(a)) cancelObligation(a,obligation,reason);
}
