import type { Message } from '../workbench/types.js';
import type { TeamActivity } from './teamActivity.js';
import type { ResponseObligation } from './groupParticipationTypes.js';
import type { TeamWorkItem } from './teamWork.js';
import { assertGroupExecutionReplaySafe } from './groupExecutionContract.js';
import { contributionState, scheduleContributions, executionContribution } from './groupContributions.js';

const participation = (a: TeamActivity) => a.work!.conversation!.participation!;
const active = (a: TeamActivity, id: string) => a.turns.some(t => t.workItemId === id && (t.state === 'sent' || t.state === 'invited' && t.submittedAt));

/** User constraints are committed once, separately from replaceable observation generations. */
export function synchronizeObligations(a: TeamActivity) {
  const p = participation(a);
  const obligations = p.obligations ||= [];
  for (const sessionId of p.required) {
    if (!obligations.some(o => o.sessionId === sessionId)) {
      const requirement = p.admission?.responsibilities.find(r=>r.sessionId===sessionId);
      obligations.push({ id: `${a.id}:response:${sessionId}`, sessionId, state: 'pending',
        ...(requirement ? { requirements: [...requirement.requirements], independent: requirement.independent } : {}) });
    }
  }
  for (const obligation of obligations) {
    if (obligation.state === 'cancelled' || obligation.state === 'satisfied') continue;
    if (p.schemaVersion >= 5 && obligation.contributionIds?.length) {
      const items=obligation.contributionIds.map(id=>a.work!.items.find(i=>i.id===id));
      const states=items.map(i=>i ? contributionState(a,i) : 'failed');
      if(states.every(s=>s==='satisfied')) {
        const last=items.at(-1);
        obligation.state='satisfied';obligation.turnId=a.work!.items.findLast(i=>last?.participation?.executionItemIds?.includes(i.id)&&i.sessionId===obligation.sessionId)?.resultTurnId || last?.resultTurnId;delete obligation.reason;
      } else if(states.includes('failed')) {
        obligation.state='failed';
        const failed=items.find((_,index)=>states[index]==='failed');
        const incompleteJob=a.work!.items.find(i=>failed?.participation?.executionItemIds?.includes(i.id)&&i.executionResult?.status&&i.executionResult.status!=='passed');
        obligation.reason=failed?.participation?.blocked || failed?.participation?.handoffIssue || failed?.participation?.coordinationIssue || incompleteJob?.executionResult?.summary || '本人仍有未完成的贡献，已完成成果保留';
      } else {obligation.state=states.includes('running')?'running':'pending';delete obligation.reason;}
      continue;
    }
    const dialogueItem = a.work!.items.find(i => i.id === obligation.itemId);
    if (p.schemaVersion >= 3 && dialogueItem?.participation?.blocked) {
      obligation.state = 'failed'; obligation.reason = dialogueItem.participation.blocked; continue;
    }
    if (obligation.executionItemIds?.length) {
      const jobs = obligation.executionItemIds.map(id => a.work!.items.find(i => i.id === id));
      const accepted = jobs.every(i => i && !i.superseded && i.state === 'done' && i.executionResult
        && a.turns.some(t => t.id === i.resultTurnId && t.state === 'done' && t.reply?.text.trim()));
      const responseItem = a.work!.items.find(i=>i.id===obligation.itemId && i.sessionId===obligation.sessionId && !i.superseded && i.state==='done');
      const ownResearch = !obligation.requirements?.includes('research') || Boolean(responseItem?.researchEvidence?.length) || jobs.some(i=>i?.sessionId===obligation.sessionId && i.researchEvidence?.length);
      if (accepted && ownResearch) {
        obligation.state = 'satisfied';
        obligation.turnId = jobs.filter(i => i?.sessionId === obligation.sessionId).at(-1)?.resultTurnId;
        delete obligation.reason;
      } else if ((accepted && !ownResearch) || jobs.some(i => !i || i.superseded || i.state === 'cancelled')
        || a.turns.some(t => t.state === 'blocked' && obligation.executionItemIds!.includes(t.workItemId || ''))) {
        obligation.state = 'failed'; obligation.reason = '本人检查或其独立验收尚未完成，保留真实执行，不重放副作用';
      } else if (obligation.state !== 'failed') obligation.state = jobs.some(i => i && active(a,i.id)) ? 'running' : 'pending';
      continue;
    }
    const accepted = a.turns.find(t => t.sessionId === obligation.sessionId && t.state === 'done' && t.reply?.text.trim()
      && a.work!.items.some(i => i.id === t.workItemId && i.participation?.phase === 'speak' && !i.superseded && !i.roomMessage?.muted
        && (!p.admission || i.participation.obligationId === obligation.id)
        && !i.participation?.handoffIssue && !obligation.requirements?.includes('execution') && (!obligation.requirements?.includes('research') || Boolean(i.researchEvidence?.length))));
    if (accepted) { obligation.state = 'satisfied'; obligation.turnId = accepted.id; delete obligation.reason; continue; }
    const item = a.work!.items.find(i => i.id === obligation.itemId);
    if (item && active(a, item.id)) obligation.state = 'running';
    else if (item?.state === 'done' && p.admission) {
      obligation.state = 'failed'; obligation.reason = '本人责任尚无对应的真实完成证据，不能由他人的结果代替';
    }
  }
  return obligations;
}

/** Feedback retains its exact cause; legacy records are never guessed by member name. */
export function responseExecutionSource(a:TeamActivity,source:TeamWorkItem,all:TeamWorkItem[]) {
  if(source.participation?.feedbackFor) {
    const original=all.find(i=>i.id===source.participation!.feedbackFor);
    // An explanation can correct its exact reply-only handoff. It cannot
    // relabel a peer's duty, replace actual execution or replay an unknown turn.
    if(!original||original.superseded||original.sessionId!==source.sessionId||original.access!=='reply'
      ||original.participation?.executionItemIds?.length
      ||a.turns.some(t=>t.workItemId===original.id&&(t.state==='sent'||t.state==='blocked'||t.state==='invited'&&t.submittedAt)))
      throw Error('原交接已变化或已有实际执行，请保留其真实结果并按原贡献继续，不另建重复执行');
    return original;
  }
  return source;
}

/** Prepare a transaction, commit only after the shared dependency/permission validators pass. */
export function prepareResponseExecution(a: TeamActivity, source: TeamWorkItem, all: TeamWorkItem[], additions: TeamWorkItem[]) {
  if(!additions.length)return;
  const feedback=source.participation?.feedbackFor ? {itemId:source.participation.feedbackFor,reason:source.participation.feedback} : undefined;
  source=responseExecutionSource(a,source,all);
  const obligation = a.work?.conversation?.participation?.obligations?.find(o => o.id === source.participation?.obligationId || o.executionItemIds?.includes(source.id));
  if (!obligation) return;
  if (['satisfied','cancelled'].includes(obligation.state)) throw Error('本人回应已结束，不能从旧回应追加执行');
  if (additions.some(i => i.access !== 'execute')) throw Error('本人回应只交接完成本次目标所需的实际检查，不邀请额外闲聊');
  if (source.participation?.obligationId && !additions.some(i => i.sessionId === obligation.sessionId)) throw Error('用户要求本人检查，不能把本人的回应交给别人');
  for (const job of additions) if (job.sessionId !== obligation.sessionId
    && !(participation(a).schemaVersion>=5&&source.access==='execute'&&job.requestDependencies?.includes(source.id))
    && !job.executionContract?.verifies.some(id => all.some(i => i.id === id && i.sessionId === obligation.sessionId)))
    throw Error('本人检查仅允许为自己的写入交接必要独立验收，不能转交本人的观点');
  if ((participation(a).schemaVersion || 0) >= 5) {
    const contribution=a.work!.items.find(i=>obligation.contributionIds?.includes(i.id)
      && (i.id===source.id || i.participation?.executionItemIds?.includes(source.id))) || source;
    // Link the actual work to this contribution. A verifier's result never
    // turns the implementer's own successful contribution into a failure.
    return {obligation,feedback,ids:[...new Set([...(obligation.executionItemIds || []),...additions.filter(i=>i.sessionId===obligation.sessionId).map(i=>i.id)])],
      contribution, contributionIds:[...new Set([...(contribution.participation?.executionItemIds || []),...additions.filter(i=>i.sessionId===obligation.sessionId).map(i=>i.id)])],
      peers:additions.filter(i=>i.sessionId!==obligation.sessionId).flatMap(job=>{
        const contribution=executionContribution(a,source,job);
        return contribution?.state==='waiting'&&!contribution.participation?.executionItemIds?.length ? [{contribution,job}] : [];
      })};
  }
  return { obligation, ids: [...new Set([...(obligation.executionItemIds || []), ...additions.map(i => i.id)])] };
}

/** Both plan and direct handoffs attach real jobs to the existing duty. */
export function applyResponseExecution(a:TeamActivity,link:NonNullable<ReturnType<typeof prepareResponseExecution>>) {
  link.obligation.executionItemIds=link.ids;
  if(link.contribution?.participation)link.contribution.participation.executionItemIds=link.contributionIds;
  const corrected=link.contribution?.participation;
  if(link.feedback&&corrected&&typeof link.feedback.reason==='string'&&corrected.coordinationIssue===link.feedback.reason) {
    delete corrected.coordinationIssue;
    const d=participation(a).dialogue!;
    d.coordinationIssues=d.coordinationIssues?.filter(i=>i.itemId!==link.feedback!.itemId||i.reason!==link.feedback!.reason);
    d.blockedItems=d.blockedItems.filter(i=>i.id!==link.feedback!.itemId||i.reason!==link.feedback!.reason);
  }
  const attach=(contribution:TeamWorkItem,ids:string[])=>{
    const duty=participation(a).obligations?.find(o=>o.id===contribution.participation?.obligationId);
    if(duty?.contributionIds) duty.contributionIds=duty.contributionIds.filter(id=>id===contribution.id||!ids.includes(id));
  };
  if(link.contribution)attach(link.contribution,link.contributionIds || []);
  for(const {contribution,job} of link.peers || []) {
    contribution.participation!.executionItemIds=[job.id];
    const peer=participation(a).obligations?.find(o=>o.id===contribution.participation?.obligationId);
    if(peer)peer.executionItemIds=[...new Set([...(peer.executionItemIds || []),job.id])];
    contribution.state='done';attach(contribution,[job.id]);
  }
}

export const pendingObligations = (a: TeamActivity) => synchronizeObligations(a).filter(o => o.state === 'pending' || o.state === 'running');

/** An item-scoped feedback expires only when that exact contribution has real
 * completion evidence. This also reconciles persisted V5 feedback; neither a
 * peer's success nor a new prose handoff clears a failed/unknown operation. */
export function reconcileResponseFeedback(a:TeamActivity) {
  const p=participation(a),d=p.dialogue;
  const resolved=new Set<string>();
  if(p.schemaVersion<5 || !d)return resolved;
  d.blockedItems=d.blockedItems.filter(blocker=>{
    const source=a.work!.items.find(i=>i.id===blocker.id);
    if(!source?.participation?.contributionKey || contributionState(a,source)!=='satisfied'
      ||a.turns.some(t=>t.workItemId===source.id&&t.state==='blocked')
      ||d.coordinationIssues?.some(i=>i.itemId===source.id))return true;
    resolved.add(blocker.reason);
    // Keep completed explanations as history, but do not dispatch an obsolete
    // unstarted request to explain work which has since actually completed.
    for(const item of a.work!.items)if(item.state==='waiting'&&item.participation?.feedbackFor===source.id
      &&item.participation.feedback===blocker.reason&&!active(a,item.id))item.state='cancelled';
    return false;
  });
  if(d.problem&&resolved.has(d.problem)&&!d.blockedItems.some(b=>b.reason===d.problem)
    &&!d.coordinationIssues?.some(i=>i.reason===d.problem))delete d.problem;
  return resolved;
}

export function scheduleObligations(a: TeamActivity) {
  const p = participation(a);
  if (p.schemaVersion >= 5) {synchronizeObligations(a);scheduleContributions(a);return;}
  for (const obligation of pendingObligations(a)) {
    if (obligation.itemId) continue;
    obligation.itemId = obligation.id;
    const assigned=p.admission?.responsibilities.find(r=>r.sessionId===obligation.sessionId);
    a.work!.items.push({
      id: obligation.id, key: `response-${obligation.sessionId}`, instructionId: a.id, sessionId: obligation.sessionId,
      purpose: assigned?.task || `用户要求本人${obligation.requirements?.includes('research') ? '实际调查' : obligation.requirements?.includes('execution') ? '实际检查或执行' : '回应'}；其他成员的充分结果不能免除本人的责任。`,
      kind: 'work', access: 'reply', scope: [], after: (assigned?.after||[]).map(id=>p.obligations!.find(o=>o.sessionId===id)!.itemId || `${a.id}:response:${id}`), state: 'waiting',
      participation: { phase: 'speak', generation: p.generation, eventId: a.id, obligationId: obligation.id },
    });
  }
}

/** Isolation is a user-requested property, not a synonym for responsibility. */
export function responseIsIndependent(a: TeamActivity, item: TeamWorkItem | undefined) {
  const p = a.work?.conversation?.participation;
  const obligation = p?.obligations?.find(o=>o.id===item?.participation?.obligationId || o.executionItemIds?.includes(item?.id || ''));
  // Later stages must consume the actual peer result they explicitly depend on.
  return Boolean(obligation && (obligation.independent ?? !p?.admission) && !(p!.schemaVersion>=5 && item?.after.length));
}

/** Host-collected successful public-web events from this exact native input. */
export function responseResearchEvidence(messages: Message[]) {
  return messages.filter(m => {
    const detail = (m.activity?.detail || m.activityDetail || {}) as Record<string, unknown>;
    return m.role === 'event' && (m.activity?.semanticType || m.activityCategory) === 'search'
      && (m.activity?.phase || m.activityPhase) === 'completed' && !detail.error;
  }).map(m => m.id);
}

export function failObligation(a: TeamActivity, id: string, reason: string) {
  const obligation = participation(a).obligations?.find(o => o.id === id);
  if (obligation && obligation.state !== 'satisfied' && obligation.state !== 'cancelled') { obligation.state = 'failed'; obligation.reason = reason; }
}

/** Reply-only, explicit retry: satisfied peers are not re-run; uncertain executions are untouched. */
export function retryObligations(a: TeamActivity, target?: string, selected?: ReadonlySet<string>) {
  const p = participation(a);
  let changed = false;
  const retried=new Set<string>();
  for (const o of p.obligations || []) {
    if (o.state !== 'failed' || target && o.sessionId !== target) continue;
    if(p.schemaVersion>=5 && o.contributionIds?.length) {
      const failed=o.contributionIds.map(id=>a.work!.items.find(i=>i.id===id)).filter((i):i is TeamWorkItem=>Boolean(i&&(!selected||selected.has(i.id))&&contributionState(a,i)==='failed'));
      for(const item of failed) {
        if(item.participation?.executionItemIds?.length || item.access==='execute')throw Error('实际执行结果已保留，请追加修复或复验贡献，不重放已发生的操作');
        if(a.turns.filter(t=>t.workItemId===item.id&&t.state==='rejected').length>=2)throw Error('本项贡献重试已达上限，请检查连接或调整这项工作');
        for(const t of a.turns.filter(t=>t.workItemId===item.id&&t.state==='blocked')) {
          if(t.submittedAt&&(!t.nativeOutcome||t.nativeOutcome==='unknown'))throw Error('原生结果仍待核对，不能重复提交');
          t.state='rejected';
        }
        item.state='waiting';delete item.resultTurnId;
        retried.add(item.id);
        if(item.participation){delete item.participation.blocked;delete item.participation.handoffIssue;delete item.participation.coordinationIssue;delete item.participation.failure;}
      }
      if(failed.length){o.state='pending';delete o.reason;changed=true;}
      continue;
    }
    if (o.executionItemIds?.length) {
      const failed = a.turns.filter(t => t.state === 'blocked' && o.executionItemIds!.includes(t.workItemId || ''));
      if (!failed.length) throw Error('本人检查已有实际执行，请通过执行恢复处理，不能重发已完成的交接');
      for (const turn of failed) assertGroupExecutionReplaySafe(a,turn);
      for (const turn of failed) {
        turn.state = 'rejected';
        const job = a.work!.items.find(i => i.id === turn.workItemId);
        if (job && job.state !== 'cancelled' && !job.superseded) { job.state = 'waiting'; delete job.resultTurnId; }
      }
      o.state = 'pending'; delete o.reason; changed = true; continue;
    }
    const item = a.work!.items.find(i => i.id === o.itemId);
    if (item && active(a, item.id)) continue;
    if (a.turns.some(t => t.workItemId === item?.id && t.state === 'blocked' && t.submittedAt && (!t.nativeOutcome || t.nativeOutcome === 'unknown'))) throw Error('原生回应结果仍待核对，不能重复提交尚未终结的输入');
    if (a.turns.filter(t => t.workItemId === item?.id && t.state === 'rejected').length >= 2) throw Error('本人回应重试已达上限，请检查连接或撤回本项');
    for (const turn of a.turns.filter(t => t.workItemId === item?.id && t.state === 'blocked')) turn.state = 'rejected';
    if (item) { item.state = 'waiting'; delete item.superseded; delete item.resultTurnId; delete item.participation!.failure; }
    if (item?.participation) { delete item.participation.blocked; delete item.participation.handoffIssue; }
    o.state = 'pending'; delete o.reason; delete o.turnId; changed = true;
  }
  if(retried.size && p.dialogue) {
    const members=new Set(a.work!.items.filter(i=>retried.has(i.id)).map(i=>i.sessionId));
    // Failed explanatory handoffs belong to the previous attempt. Keep their
    // text and repair records, but don't let them poison a new valid handoff.
    const retired=new Set(retried);
    for(const item of a.work!.items)if(members.has(item.sessionId)&&item.access==='reply'&&item.state==='done'
      &&item.participation?.feedback&&item.participation.coordinationIssue&&!item.participation.executionItemIds?.length)
      retired.add(item.id);
    const obsolete=(id:string)=>retired.has(id)||a.work!.items.some(i=>i.id===id&&i.superseded);
    for(const item of a.work!.items)if(item.participation?.chatRepair&&obsolete(item.participation.chatRepair.itemId)
      && !a.turns.some(t=>t.workItemId===item.id&&(t.state==='sent'||t.state==='invited'&&t.submittedAt
        ||t.state==='blocked'&&(!t.nativeOutcome||t.nativeOutcome==='unknown')))) {
      item.superseded=true;if(item.state!=='done')item.state='cancelled';
    }
    p.dialogue.coordinationIssues=p.dialogue.coordinationIssues?.filter(i=>!obsolete(i.itemId));
    p.dialogue.blockedItems=p.dialogue.blockedItems.filter(i=>!obsolete(i.id));
  }
  return changed;
}

/** Cancels only explicitly identified response obligations, never execution items. */
export function cancelObligation(a: TeamActivity, obligation: ResponseObligation, reason: string, sourceId=obligation.id) {
  if (obligation.state === 'satisfied' || obligation.state === 'cancelled') return;
  obligation.state = 'cancelled'; obligation.reason = reason;
  for(const item of a.work!.items.filter(i=>(obligation.contributionIds || [obligation.itemId]).includes(i.id)))
    if(contributionState(a,item)!=='satisfied') {
      item.superseded=true;
      const turns=a.turns.filter(t=>t.workItemId===item.id);
      if(participation(a).schemaVersion>=5)for(const turn of turns)
        if(turn.submittedAt&&['sent','invited'].includes(turn.state))turn.interruption ||= {sourceId,kind:'finish'};
      if(item.state==='waiting'||!turns.some(t=>t.state==='sent'||t.state==='invited'&&t.submittedAt
        ||t.state==='blocked'&&t.submittedAt&&(!t.nativeOutcome||t.nativeOutcome==='unknown')))item.state='cancelled';
    }
}

/** Explicit member substitution preserves the obligation ID, never invents a peer's answer. */
export function replaceResponseMember(a: TeamActivity, target: string, replacement: string) {
  const p = participation(a);
  const unresolved = (p.obligations || []).filter(o => o.sessionId === target && !['satisfied','cancelled'].includes(o.state));
  for (const o of unresolved) {
    if (o.executionItemIds?.length) throw Error('本人回应已接入实际执行，不能通过替换成员重放工作；请保留结果并追加明确的修复或复验');
    if (a.turns.some(t => t.workItemId === o.itemId && t.submittedAt && t.state === 'blocked' && (!t.nativeOutcome || t.nativeOutcome === 'unknown')))
      throw Error('原成员的本人回应仍待核对；请先核对或明确撤回，不能将未知结果转为替代回应');
  }
  const remap = (ids: string[]) => [...new Set(ids.map(id => id === target ? replacement : id))];
  p.addressed = remap(p.addressed);
  if (p.scopeMembers) p.scopeMembers = remap(p.scopeMembers);
  if (p.routing) {
    if (p.routing.listeners) p.routing.listeners=remap(p.routing.listeners);
    if (p.routing.followupMembers) p.routing.followupMembers = remap(p.routing.followupMembers);
    else p.routing.members = remap(p.routing.members); // Legacy combined scope.
  }
  p.nominees = remap(p.nominees); p.unavailable = p.unavailable.filter(id => id !== target);
  if(p.quietMembers)p.quietMembers=p.quietMembers.filter(id=>id!==target);
  if (!unresolved.length) return false; // A historical satisfied answer remains its real author's.
  p.required = remap(p.required);
  for (const o of unresolved) {
    o.sessionId = replacement; o.state = 'pending'; delete o.reason; delete o.turnId;
  }
  p.phase = 'required';
  if (p.completion?.outcome === 'incomplete') {
    delete p.completion; delete a.work!.question;
    if (a.work!.pauseReason === 'decision') { a.work!.dispatchState = 'running'; delete a.work!.pauseReason; }
  }
  return true;
}
