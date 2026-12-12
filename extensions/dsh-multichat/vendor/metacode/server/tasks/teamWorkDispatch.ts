import { nativeInputText } from '../engines/nativeInput.js';
import { nativeTerminalOutcome, observeNativeTurn } from '../engines/turnLifecycle.js';
import { participationOf, reconcileParticipation, retireStaleParticipation } from './groupParticipation.js';
import { teamPlanningMaterial } from './teamHandoff.js';
import { preflightFailure } from './memberPreflight.js';
import type { Session } from '../workbench/types.js';
import type { TaskCollaborationStore } from './collaboration.js';
import { collaborationVersion, renderCollaborationReferences } from './collaboration.js';
import type { TeamActivity, TeamTurn } from './teamActivity.js';
import { inviteTeamTurn, recordTeamState, teamPermissionSupport } from './teamActivity.js';
import { consumeTeamWorkReply, readyTeamWork, teamWorkPrompt, teamWorkPublicMaterial } from './teamWork.js';
import { observeStep } from './teamRound.js';
import { redactTaskText } from './context.js';
import { roomInputRecords, recordRoomInputs } from './roomInputs.js';
import {nextRoundItems} from './workRounds.js';
import { initializeTeamWorkControl, pendingTeamConfirmations, syncTeamInstructionReceipts } from './teamWorkControl.js';
import { groupExecutionEvidence } from './groupExecutionContract.js';
import { responseIsIndependent, responseResearchEvidence } from './groupResponseObligations.js';
import { dialogueFeedback, publicDialogueText } from './groupDialogue.js';
import { queueChatRepair, privateChatDeliveryGuidance } from './groupChatProtocol.js';
import { contributionWaitsOnUser } from './groupContributions.js';

/** Durable dispatch with actual receipt dependencies. No discussion scene or
 * round-robin policy is involved; independent ready items can overlap. */
export async function advanceTeamWork(store: TaskCollaborationStore, task: string, root: string, activity: TeamActivity, sessions: Session[], running: (id: string) => boolean, submit: (s: Session, prompt: string, key: string) => Promise<void>, holdBusiness = false) {
  const a = activity, beforeControl = JSON.stringify(a.work), work = initializeTeamWorkControl(a, store.get(task, root));
  let changed = false, retired = false, expectedVersion = a.version;
  const originalEpoch = (store.get(task,root) as {conversationEpoch?:number}).conversationEpoch || 0;
  function save() {
    const persistedState=store.get(task,root);
    const persisted = (work.conversation?persistedState.conversation?.exchanges:persistedState.activities)?.find(v => v.id === a.id);
    const source = persistedState.instructions.find(i=>i.exchangeId===a.id);
    const participation = participationOf(a);
    if (!persisted || persisted.version !== expectedVersion || ((persistedState as {conversationEpoch?:number}).conversationEpoch || 0) !== originalEpoch || participation && (participation.phase !== 'superseded' && (!source || participation.sourceFingerprint && source.fingerprint !== participation.sourceFingerprint))) { retired = true; return; }
    if (JSON.stringify(persisted) === JSON.stringify(a)) return;
    a.version++; recordTeamState(a);
    store.update(task, root, undefined, state => { const collection=work.conversation?state.conversation!.exchanges:state.activities!;const index = collection.findIndex(v => v.id === a.id); if(index < 0) return; collection[index] = a; syncTeamInstructionReceipts(state, a); });
    expectedVersion = a.version; changed = true;
  }
  function block(reason: string) { if(a.state==='completed')return;if (work.dispatchState !== 'paused') a.state = 'blocked'; a.note = reason; }
  function settleNativeEnd(turn:TeamTurn) {
    if((participationOf(a)?.schemaVersion || 0)<5 || !turn.nativeOutcome || turn.nativeOutcome==='unknown')return false;
    let settled=false;
    const item=work.items.find(i=>i.id===turn.workItemId);
    // Include persisted V5 terminal records, but never settle a later retry of
    // the same work item from an earlier turn's receipt.
    if(item?.state==='running'&&a.turns.findLast(t=>t.workItemId===item.id)===turn) {
      item.state=item.superseded||turn.interruption?.kind==='finish'?'cancelled':'done';item.resultTurnId=turn.id;
      settled=true;
    }
    const completion=participationOf(a)?.completion;
    if(a.state==='completed'&&completion?.outcome==='cancelled'&&a.note===turn.reason&&a.note!==completion.reason){a.note=completion.reason;settled=true;}
    return settled;
  }
  // Source edits can precede this tick. Retire them before recording native input
  // IDs; otherwise save() rejects every tick before reconciliation can persist it.
  retireStaleParticipation(a, store.get(task, root));
  if (beforeControl !== JSON.stringify(work)) save();
  let settled=false;
  for(const turn of a.turns.filter(t=>t.state==='blocked'))settled=settleNativeEnd(turn)||settled;
  if(settled)save();
  for (const turn of a.turns.filter(t => t.state === 'sent' || t.state === 'invited' || a.state!=='completed' && t.state==='blocked' && t.inputVersion && t.accessAtSubmit && !t.reply)) {
    const abandoned = work.items.find(i => i.id === turn.workItemId);
    // The host may cancel an optional reply-only probe after arbitration has
    // moved on. Drain that exact input without turning cancellation into a
    // business dependency failure (and without accepting its late text).
    if (abandoned?.superseded && abandoned.participation && abandoned.access === 'reply' && !turn.interruption) {
      turn.state = 'rejected'; turn.reason = abandoned.participation.failure || '旧参与意向已失效';
      abandoned.state = 'done'; save(); continue;
    }
    const session = sessions.find(s => s.id === turn.sessionId);
    if (!session) { turn.state = 'blocked'; turn.reason = '成员或执行目录已变化'; block(turn.reason); save(); continue; }
    if (turn.state === 'invited' && !turn.submittedAt && !turn.submissionStartedAt) {
      turn.state = 'rejected';
      const item = work.items.find(i => i.id === turn.workItemId); if (item) item.state = 'waiting';
      save(); continue;
    }
    if (turn.inputs && !turn.nativeInputId && turn.inputVersion) {
      const native = session.messages.find(m => m.role==='user' && (m.payload as {clientMutationId?:string})?.clientMutationId===turn.mutationId);
      if (native && collaborationVersion(native.text)===turn.inputVersion) {
        turn.nativeInputId=native.id;
        if (!work.items.find(i => i.id === turn.workItemId)?.superseded)
          store.update(task,root,undefined,state=>recordRoomInputs(state,turn.inputs!,session.id,native.id));
        save();
      }
    }
    const preflight = preflightFailure(session, turn.mutationId);
    if (turn.state === 'blocked' && preflight && !turn.admissionBlocked) {
      turn.admissionBlocked=true; save();
    }
    const recovering=turn.state==='blocked';
    if(recovering){
      const input=session.messages.find(m=>m.role==='user' && (m.payload as {clientMutationId?:string})?.clientMutationId===turn.mutationId);
      const grant=store.get(task,root).participants.find(p=>p.sessionId===session.id)?.permission || 'approve';
      const item=work.items.find(i=>i.id===turn.workItemId);
      if(turn.workspaceAccessAtSubmit && turn.workspaceAccessAtSubmit !== (item?.access==='execute' ? item.workspaceAccess || 'write' : 'none')) continue;
      // Earlier V5 records also kept native `completed` when no formal
      // delivery arrived. Reconcile that exact receipt instead of treating
      // this transport fact as an accepted answer (or replaying the input).
      if(item?.superseded || item?.state==='cancelled' || turn.nativeOutcome && !['unknown','completed'].includes(turn.nativeOutcome)) continue;
      if(!input || collaborationVersion(input.text)!==turn.inputVersion || (item?.access==='execute'?grant:'reply')!==turn.accessAtSubmit || !turn.nativeDelivery && !turn.reason?.startsWith('原生')) continue;
    }
    const result = observeStep(session, turn.mutationId, running(session.id), { inputId: turn.nativeInputId, inputVersion: turn.inputVersion, conversationEpoch: turn.inputEpoch });
    const nativeFailure=result?.phase==='blocked'&&(participationOf(a)?.schemaVersion || 0)>=5
      ? observeNativeTurn(session,turn.mutationId,running(session.id),{inputId:turn.nativeInputId,inputVersion:turn.inputVersion,conversationEpoch:turn.inputEpoch}) : undefined;
    // Delayed negative receipts also settle an earlier unknown. A model ending
    // without a formal delivery is incomplete; it is not an unknown side effect
    // and reasoning text is never promoted into a public answer or control.
    if(recovering && result?.phase!=='done' && (!nativeFailure || !nativeFailure.deliveryMissing&&['unknown','pending'].includes(nativeFailure.outcome))) continue;
    if (result?.phase === 'done' && result.reply) {
      // Native completion is distinct from protocol/result acceptance. Preserve
      // this fact even when a reply-only format correction is rejected.
      if ((participationOf(a)?.schemaVersion || 0) >= 2) turn.nativeOutcome = 'completed';
      const native = session.messages.find(m => m.id === result.reply!.id)!;
      const retainPublicProse = () => {
        if ((participationOf(a)?.schemaVersion || 0) < 3) return;
        const text=publicDialogueText(native.text);
        if(text)turn.reply={id:native.id,text,version:collaborationVersion(text)};
      };
      const start = session.messages.findIndex(m => m.role === 'user' && (m.payload as {clientMutationId?: string})?.clientMutationId === turn.mutationId);
      const corrections = session.messages.slice(start + 1, session.messages.indexOf(native)).filter(m => m.eventType === 'shared.answer.rejected').length;
      a.metrics.calls += corrections; a.metrics.corrections += corrections;
      const before = a.state, previousNote = a.note, previousGate = work.dispatchState, previousPauseReason = work.pauseReason;
      const userCheckpoint = work.items.some(i=>!i.roomMessage && i.kind==='coordinate'&&i.state==='waiting'&&i.id!==turn.workItemId);
      const execution=work.items.find(i=>i.id===turn.workItemId);
      const trace=session.messages.slice(start+1,session.messages.indexOf(native)+1);
      if (execution) execution.researchEvidence = responseResearchEvidence(trace);
      const evidence=trace.filter(m=>['command','file','read','search','tool','mcp'].includes(m.activityCategory||'') && (m.activityPhase==='completed'||m.activityPhase==='failed'));
      const verifiedEvidence=(participationOf(a)?.schemaVersion || 0)>=2 && execution?.access==='execute' ? groupExecutionEvidence(trace) : undefined;
      if(work.natural && execution?.access==='execute' && (participationOf(a)?.schemaVersion || 0)<5 && (verifiedEvidence ? !verifiedEvidence.length : !evidence.some(m=>m.activityPhase==='completed'))){
        if (verifiedEvidence) turn.nativeOutcome = 'completed';
        retainPublicProse();
        turn.state='blocked';turn.reason='执行结果待核对：没有成功工具回执，不会自动重复写入';block(turn.reason);save();continue;
      }
      if(work.natural && execution?.access==='execute')execution.evidence=verifiedEvidence?.map(e=>e.id) || evidence.map(m=>m.id);
      if(verifiedEvidence && execution)execution.executionEvidence=verifiedEvidence;
      if(execution?.access==='execute' && (participationOf(a)?.schemaVersion || 0)>=5)execution.executionFailureEvidence=groupExecutionEvidence(trace,'failure');
      const consumed = consumeTeamWorkReply(a, turn, native.text, root, store.get(task, root).participants);
      if (!execution?.roomMessage && !consumed.issue && userCheckpoint && before==='running') { delete work.question; work.dispatchState=previousGate; work.pauseReason=previousPauseReason; a.state=before; a.note=previousNote; }
      if (before === 'completed') { a.state = before; a.note = previousNote; }
      else if (!execution?.roomMessage && previousGate === 'paused') { work.dispatchState = previousGate; work.pauseReason = previousPauseReason; a.state = 'paused'; a.note = work.question || previousNote; }
      if (consumed.issue) {
        if (execution?.access === 'execute') {
          // A completed native execution may already have external effects.
          // A malformed handoff is not permission to run those tools again.
          turn.nativeOutcome = 'completed'; turn.state = 'blocked';
          retainPublicProse();
          turn.reason = `执行结果已保留，交接校验未通过：${consumed.issue}；不会自动重复执行`;
          if((participationOf(a)?.schemaVersion || 0)>=5)queueChatRepair(a,turn,execution,native.text,consumed.issue);
          block(turn.reason); save(); continue;
        }
        turn.state = 'rejected'; turn.reason = consumed.issue; a.metrics.corrections++;
        const item = work.items.find(i => i.id === turn.workItemId); if (item) item.state = 'waiting';
        if (turn.attempt >= 1) { turn.state = 'blocked'; block(`${consumed.issue}，已校正一次，请检查原生记录`); }
        else a.correction = { sessionId: turn.sessionId, round: turn.round, kind: turn.kind, message: consumed.issue };
      } else {
        turn.nativeOutcome = 'completed'; turn.state = 'done'; turn.reply = { id: native.id, text: consumed.text, version: collaborationVersion(consumed.text) };
        delete turn.reason;
        if(recovering && a.state==='blocked' && !a.turns.some(t=>t.state==='blocked')) { a.state=work.question?'paused':turn.kind==='ack'?'preparing':'running'; a.note=work.question; }
        if (a.correction?.sessionId === turn.sessionId) delete a.correction;
      }
      save();
    } else if (result?.phase === 'blocked') {
      const start = session.messages.findIndex(m=>m.role==='user'&&(m.payload as {clientMutationId?:string})?.clientMutationId===turn.mutationId);
      const tail = session.messages.slice(start+1), boundary=tail.findIndex(m=>m.role==='user');
      const messages=boundary<0?tail:tail.slice(0,boundary);
      const privateItem=work.items.find(i=>i.id===turn.workItemId);
      const resultRepair=privateItem?.participation?.chatRepair
        && work.items.find(i=>i.id===privateItem.participation!.chatRepair!.itemId)?.access==='execute';
      // A confirmed native end without text is the same delivery gap as a
      // malformed result. Retain only this input's actual tool receipts and
      // use the existing bounded, tool-free result repair. Reasoning is never
      // an answer, and a repair cannot replay the operation or release a
      // dependent verifier before its result passes the original contract.
      if(nativeFailure?.deliveryMissing && privateItem?.access==='execute' && privateItem.executionContract
        && !privateItem.superseded && privateItem.state!=='cancelled' && !turn.interruption && a.state!=='completed') {
        privateItem.executionEvidence=groupExecutionEvidence(messages);
        privateItem.executionFailureEvidence=groupExecutionEvidence(messages,'failure');
        privateItem.evidence=privateItem.executionEvidence.map(e=>e.id);
        privateItem.researchEvidence=responseResearchEvidence(messages);
        turn.nativeOutcome='completed';turn.state='blocked';
        turn.reason='原生执行已结束但未交付正式结果，保留实际工具记录，仅整理原结果；不会重复执行';
        privateItem.state='done';privateItem.resultTurnId=turn.id;
        queueChatRepair(a,turn,privateItem,'',turn.reason);
        block(turn.reason);save();continue;
      }
      // This exact no-tool internal input has ended, but its JSON was never
      // delivered. Reuse the existing one-correction budget with a new input;
      // never consume reasoning or retry public/execute work here.
      if(nativeFailure?.deliveryMissing && privateItem?.access==='reply'
        && (privateItem.participation?.chatRouting || privateItem.participation?.chatRepair)
        && !resultRepair && !privateItem.superseded && !turn.interruption && a.state!=='completed' && turn.attempt<1) {
        turn.nativeOutcome='incomplete';turn.state='rejected';turn.reason='内部结果未交付，进行一次格式校正';
        privateItem.state='waiting';delete privateItem.resultTurnId;
        a.metrics.corrections++;
        a.correction={sessionId:turn.sessionId,round:turn.round,kind:turn.kind,message:privateChatDeliveryGuidance};
        save();continue;
      }
      if (work.items.find(i => i.id === turn.workItemId)?.access !== 'execute' && messages.some(m => m.eventType === 'shared.answer.invalid')) {
        const reason = '本回合没有工具执行回执，请只基于共享内容回答；需要执行时交接 access=execute';
        a.metrics.corrections++;
        turn.state = turn.attempt >= 1 ? 'blocked' : 'rejected'; turn.reason = reason;
        const item = work.items.find(i => i.id === turn.workItemId); if (item) item.state = 'waiting';
        if (turn.state === 'blocked') block('回复校正后仍无执行回执，请检查原生记录');
        else a.correction = {sessionId:turn.sessionId,round:turn.round,kind:turn.kind,message:reason};
        save(); continue;
      }
      const settled=messages.some(m=>{const o=nativeTerminalOutcome(m);return o && o!=='completed' && o!=='unknown';});
      turn.admissionBlocked = Boolean(preflight);
      turn.nativeOutcome = nativeFailure ? nativeFailure.deliveryMissing?'incomplete':nativeFailure.outcome==='pending'?'unknown':nativeFailure.outcome
        : messages.filter(m=>nativeTerminalOutcome(m)!==undefined).map(m=>nativeTerminalOutcome(m)).at(-1) || 'unknown';
      settleNativeEnd(turn);
      turn.state = 'blocked'; turn.reason = preflight ? `连接检查未通过：${redactTaskText(preflight).slice(0,250)}` : settled||nativeFailure?.deliveryMissing?`原生工作未完成：${result.reason || '请查看记录'}`:'原生调用结果待核对，请检查会话，不能自动重复执行'; block(turn.reason); save();
    } else if (!running(session.id) && !session.pendingInputs?.some(v => v.clientMutationId === turn.mutationId)) {
      turn.state = 'blocked'; turn.reason = '原生调用结果待核对，请检查会话，不能自动重复执行'; block(turn.reason); save();
    }
  }
  if (retired) return changed;
  if (participationOf(a)) { reconcileParticipation(a, store.get(task,root), sessions, Date.now(), running); save(); if (retired) return changed; }
  if (a.state === 'completed' || participationOf(a) && a.state === 'blocked' && work.dispatchState === 'paused') return changed;
  // Collect in-flight receipts first; new business waits for the user's message checkpoint.
  if(holdBusiness)return changed;
  const previousState = a.state, previousNote = a.note;
  const pending = a.turns.filter(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt);
  const confirmations = pendingTeamConfirmations(a);
  const blocked = a.turns.filter(t => t.state === 'blocked');
  const hasEligible = confirmations.length ? confirmations.some(r => !a.turns.some(t => t.sessionId === r.sessionId && t.instructionId === r.instructionId && ['sent','invited','blocked'].includes(t.state)))
    : readyTeamWork(a, running).some(item => (participationOf(a)?.schemaVersion || 0) >= 3 || work.dispatchState === 'running' || item.kind === 'coordinate' && item.instructionId);
  const waiting=work.items.filter(i=>!i.superseded&&i.state==='waiting');
  const waitingForUser=(participationOf(a)?.schemaVersion || 0)>=5&&!pending.length&&!hasEligible&&waiting.length>0&&waiting.every(i=>contributionWaitsOnUser(a,i));
  if (!confirmations.length && work.startRequested && work.dispatchState === 'ready' && !work.items.some(i => i.roomMessage && (i.state === 'waiting' || i.state === 'running'))) {
    work.dispatchState = 'running'; work.startRequested = false;
    const release = work.room?.waitingInstruction && work.items.find(i => i.instructionId === work.room!.waitingInstruction && i.roomMessage);
    if (release && release.roomMessage) release.roomMessage.effect = '成员已确认，已开始派发';
    if (work.room) { delete work.room.waitingInstruction; }
  }
  if (work.dispatchState === 'paused') a.state = 'paused';
  else if (blocked.length && !pending.length && !hasEligible) a.state = 'blocked';
  else if (confirmations.length) a.state = 'preparing';
  else a.state = work.dispatchState === 'ready' || waitingForUser ? 'ready' : 'running';
  if (a.state === 'ready') a.note = waitingForUser ? '剩余贡献等待你继续' : '成员已确认，等待开始';
  if (previousState !== a.state || previousNote !== a.note) save();
  if (!participationOf(a) && a.state === 'running' && !pending.length && !blocked.length && !pendingTeamConfirmations(a,false).length && !work.items.some(i => i.state === 'waiting' || i.state === 'running')) {
    if(work.rounds&&a.round<work.rounds.target){const previous=work.items.filter(i=>i.key.startsWith(`round-${a.round}-`)&&i.state==='done').at(-1);a.round++;work.items.push(...nextRoundItems(a,previous?[previous.id]:[]));a.note=`第 ${a.round} 轮`;save();return changed;}
    if(work.natural && work.agreement && !work.agreement.ended){work.question='协作约定仍有未核实的回应或结论，请补充下一步。';work.dispatchState='paused';work.pauseReason='decision';a.state='paused';a.note=work.question;save();return changed;}
    a.state = 'completed'; a.finishedAt = new Date().toISOString(); a.note = '本次工作已完成，可继续追加要求'; save(); return changed;
  }
  const remaining = work.openBudget && !a.maxTurns ? (work.natural ? (work.safetyBudget || 24) - a.metrics.calls : Number.MAX_SAFE_INTEGER) : a.maxTurns - a.metrics.calls;
  const ready = readyTeamWork(a, running);
  const interpreting = ready.some(i => i.roomMessage && !i.roomMessage.first);
  if (remaining <= 0 && !interpreting) {
    if (!pending.length) { work.dispatchState = 'paused'; work.pauseReason = 'budget'; a.state = 'paused'; a.note = '已达本次自动调用上限，结果已保留，可继续或结束'; const p=participationOf(a);if(p && p.schemaVersion>=2)p.completion={outcome:'budget',reason:a.note};save(); }
    return changed;
  }
  const busy = new Set(pending.map(t => t.sessionId));
  const next: Array<{sessionId: string; instructionId?: string; item?: typeof work.items[number]}> = confirmations.length && !ready.some(i=>i.roomMessage)
    ? confirmations.filter(request => {
        if (busy.has(request.sessionId) || a.turns.some(t => t.kind === 'ack' && t.instructionId === request.instructionId && t.sessionId === request.sessionId && t.state === 'blocked')) return false;
        busy.add(request.sessionId); return true;
      })
    // Dialogue readiness is the single gate for preparation replies and private
    // repairs as well as running work; do not reapply the legacy scene gate.
    : ready.filter(item => (participationOf(a)?.schemaVersion || 0) >= 3 || item.roomMessage || work.dispatchState === 'running' || item.participation?.feedback || item.kind === 'coordinate' && Boolean(item.instructionId) && (!work.natural || item.readOnly))
        .map(item => ({ sessionId: item.sessionId, instructionId: item.instructionId, item }));
  // A scoped launch changes the barrier, not the other members' outstanding invitations.
  if (work.room?.startGate && !confirmations.length && work.dispatchState === 'running') {
    const reserved = new Set([...busy, ...next.map(v => v.sessionId)]);
    for (const request of pendingTeamConfirmations(a, false)) {
      if (reserved.has(request.sessionId) || blocked.some(t => t.sessionId === request.sessionId)) continue;
      next.push(request); reserved.add(request.sessionId);
    }
  }
  if (!interpreting) next.splice(remaining);
  if (participationOf(a) && !next.length) return changed;
  if (!next.length && !pending.length && blocked.length) {
    const admission = blocked.find(t => t.admissionBlocked);
    block(admission ? `${a.members.find(m => m.sessionId === admission.sessionId)?.label || '成员'} · ${admission.reason}` : '部分成员的真实运行结果待处理；仅阻塞依赖它们的工作'); save(); return changed;
  }
  if (a.state === 'running' && !next.length && !pending.length && work.items.some(i => i.state === 'waiting')) {
    block('后续工作缺少已完成的真实依赖，请检查交接记录'); save(); return changed;
  }
  // Claim and persist each ready input before handing it to the native host.
  // Connection checks and native opening are independent across members; one
  // slow admission must not hold the next member behind it. Receipt processing
  // stays in the next tick, so this batch cannot release its own dependencies.
  const submissions: Promise<void>[] = [];
  try {
    for (const { sessionId, instructionId, item } of next) {
      if (retired) break;
      const session = sessions.find(s => s.id === sessionId);
      if (session && running(sessionId)) { a.note = '成员正在其他回合工作，已保留待办'; save(); continue; }
      if (!session) {
        if ((participationOf(a)?.schemaVersion || 0)>=3 && item) {
          const reason='该成员已离线，尚未开始的工作已保留，请调整成员或安排。';
          const available=a.members.find(m=>sessions.some(s=>s.id===m.sessionId));
          if(available)dialogueFeedback(a,available.sessionId,reason,item.id);
          else { work.dispatchState='paused';work.pauseReason='decision';a.state='blocked';a.note=reason; }
        } else block('成员已离线，已保留待办');
        save(); continue;
      }
      const ledger = store.get(task, root);
      const permission = item?.access === 'execute' ? ledger.participants.find(p => p.sessionId === sessionId)?.permission || 'approve' : 'reply';
      if (item?.access === 'execute' && permission === 'reply') {
        if ((participationOf(a)?.schemaVersion || 0)>=3) { dialogueFeedback(a,sessionId,'该成员当前只有回答权限，不能执行这项项目操作；请按真实权限调整安排或说明限制。',item.id);save();continue; }
        work.dispatchState = 'paused'; work.pauseReason = 'permission'; a.state = 'paused'; a.note = `${a.members.find(m => m.sessionId === sessionId)?.label || '成员'} 需要实际执行，但当前为只回答。请调整权限后继续，或在群聊改派其他成员。`; save(); break;
      }
      if (!teamPermissionSupport(session.engine).includes(permission)) {
        if ((participationOf(a)?.schemaVersion || 0)>=3 && item) {dialogueFeedback(a,sessionId,'当前运行器不能满足这项工作的权限要求，请选择有能力的成员或向用户说明。',item.id);save();continue;}
        work.dispatchState = 'paused'; work.pauseReason = 'permission'; a.state = 'paused'; a.note = '此 Harness 尚不支持所需的可验证权限，请更换成员'; save(); break; }
      const publicInstructions = ledger.instructions.filter(i => (work.conversation?i.exchangeId===a.id:i.activityId === a.id) && i.visibility !== 'private');
      const instruction = instructionId ? publicInstructions.find(i => i.id === instructionId) || (item ? publicInstructions.at(-1) : undefined) : publicInstructions.at(-1);
      if (!instruction) { block('缺少公开用户指令'); save(); break; }
      const attempt = a.turns.filter(t => t.workItemId === item?.id && t.sessionId === sessionId && (item || t.instructionId === instruction.id) && t.state === 'rejected').length;
      const turn = inviteTeamTurn(task, a, instruction.id, sessionId, item ? 'work' : 'ack', attempt);
      if (item) {
        const claimed=work.items.find(i=>i.id===item.id)!;claimed.sessionId=sessionId;claimed.state='running';turn.workItemId=item.id;
        const obligation=participationOf(a)?.obligations?.find(o=>o.id===claimed.participation?.obligationId || o.executionItemIds?.includes(claimed.id));
        if(obligation){obligation.state='running';obligation.turnId=turn.id;}
      }
      save();
      if (retired) break;
      try {
        const instructions = ledger.instructions.filter(i => i.activityId === a.id && i.visibility !== 'private');
        const dependency = item?.after.map(id => work.items.find(i => i.id === id)?.resultTurnId).filter(Boolean).at(-1);
        if (work.room && dependency) turn.replyTo = dependency;
        const quoted = instruction.references.find(r => r.kind === 'message');
        if (quoted && item?.instructionId) {
          turn.replyTo = a.turns.find(t => t.sessionId === quoted.sessionId && t.reply?.id === quoted.messageId)?.id;
          turn.quotedMessageId = quoted.messageId;
        }
        const selected = work.room ? instruction.references : instructions.flatMap(i => i.references);
        const sources = (work.room ? ledger.instructions.filter(i => i.visibility !== 'private' && ((work.conversation?i.exchangeId===a.id:i.activityId === a.id) || i.teamMode === 'note')) : instructions);
        const input = work.room ? roomInputRecords(sources,16000) : undefined;
        turn.inputs = input?.sources;
        const records = sources.map(i => `${i.teamMode === 'note' ? '群内背景资料' : '用户公开消息'} [${i.id}]：${i.text}`);
        if (participationOf(a)) {
          const p = participationOf(a)!;
          const independent = responseIsIndependent(a,item);
          const represented = p.schemaVersion >= 5 ? new Set([
            ...(input?.sources || []).map(source=>source.id), ...teamWorkPublicMaterial(a,turn).represented,
          ]) : undefined;
          const material = independent && p.responseSnapshot
            ? { text: p.responseSnapshot.context, evidence: p.responseSnapshot.evidence } : teamPlanningMaterial(ledger, sessions, represented);
          work.priorContext = material.text;
          if (item?.participation) item.participation.contextEvidence = material.evidence;
          if (p.schemaVersion >= 2 && (item?.roomMessage || item?.participation?.admission) && !p.responseSnapshot) p.responseSnapshot = { context: material.text, evidence: [...material.evidence] };
        }
        const prompt = nativeInputText(teamWorkPrompt(a, turn, renderCollaborationReferences(selected), ledger.participants,
          input?.text ?? records.join('\n')));
        turn.inputVersion=collaborationVersion(prompt);turn.inputEpoch=session.conversationEpoch || 0;turn.accessAtSubmit=permission;turn.workspaceAccessAtSubmit=item?.access==='execute'?item.workspaceAccess || 'write':'none';
        turn.submissionStartedAt = new Date().toISOString();
        // Keep the legacy in-flight fence for stop/edit and upstream history.
        // Only the host outbox/nativeDelivery proves acceptance.
        turn.submittedAt = turn.submissionStartedAt; save();
        if (retired) break;
        submissions.push(submit(session, prompt, turn.mutationId).then(() => {
          a.metrics.calls++;turn.state = 'sent'; save();
        }, error => {
          if(error?.nativeDelivery)turn.nativeDelivery=error.nativeDelivery;
          turn.state = 'blocked'; turn.reason = redactTaskText(error instanceof Error ? error.message : String(error)); block(turn.reason); save();
        }));
      } catch (error) {
        turn.state = 'blocked'; turn.reason = redactTaskText(error instanceof Error ? error.message : String(error)); block(turn.reason); save(); continue;
      }
    }
  } finally {
    // Drain every started admission even if a synchronous host callback edits,
    // stops or replaces this exchange. save() fences late acknowledgements.
    await Promise.all(submissions);
  }
  return changed;
}
