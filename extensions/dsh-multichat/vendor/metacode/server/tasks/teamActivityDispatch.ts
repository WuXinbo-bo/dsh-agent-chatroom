import { nativeInputText } from '../engines/nativeInput.js';
import { participationOf } from './groupParticipation.js';
import { observeNativeTurn } from '../engines/turnLifecycle.js';
import { preflightFailure } from './memberPreflight.js';
import type { Session } from '../workbench/types.js';
import type { TaskCollaborationStore } from './collaboration.js';
import { collaborationVersion, renderCollaborationReferences } from './collaboration.js';
import { observeStep } from './teamRound.js';
import { applyPendingTeamChanges, consumeTeamReply, inviteTeamTurn, nextTeamSpeaker, recordTeamState, teamTurnPrompt } from './teamActivity.js';
import { redactTaskText } from './context.js';
import { advanceTeamWork } from './teamWorkDispatch.js';
import { refreshConversationContext, applyConversationDecision } from './conversationRouting.js';
import { pendingReceptionRepair } from './groupChatProtocol.js';

// Completed history stays readable but is no longer scheduler work. Keep late
// native receipts and unapplied controls eligible, including cancellation races.
function settledActivity(activity: import('./teamActivity.js').TeamActivity) {
    const conversation=activity.work?.conversation, dialogue=participationOf(activity)?.dialogue;
    return activity.state==='completed'
        && !activity.turns.some(t=>t.state==='sent'||t.state==='invited')
        && !activity.work?.items.some(i=>i.state==='running')
        && !(conversation?.decision&&!conversation.applied)
        && !(dialogue?.controls?.length&&!dialogue.controlsApplied);
}
/** Serialized by task with the delivery scheduler. Invitations are durable before native submission. */
export async function advanceTeamActivities(store: TaskCollaborationStore, task: string, root: string, sessions: Session[], running: (id: string) => boolean, submit: (s: Session, prompt: string, key: string) => Promise<void>) {
    let changed = false;
    let checkpointPending=false;
    // An accepted but not yet understood message is a checkpoint for every
    // older exchange, too. Reconcile their receipts without launching more
    // old business before the user adjustment has been interpreted.
    const receptionPending=(store.get(task,root).conversation?.exchanges || []).some(e => {
        const p=participationOf(e);
        return (p?.schemaVersion || 0)>=5 && p?.phase!=='superseded' && (p?.routing?.state==='pending' && e.state!=='blocked' && e.work?.dispatchState==='running'
          || p?.dialogue?.controls?.length && !p.dialogue.controlsApplied || pendingReceptionRepair(e));
    });
    for(const exchange of store.get(task,root).conversation?.exchanges||[]){
        if(settledActivity(exchange))continue;
        const rootItem=exchange.work!.items.find(i=>i.roomMessage)!;
        if(checkpointPending && rootItem.state!=='done' && participationOf(exchange)?.phase !== 'superseded')continue;
        refreshConversationContext(exchange,store.get(task,root));
        const p=participationOf(exchange);
        const receiving=(p?.schemaVersion || 0)>=5 && (p?.routing?.state==='pending' || Boolean(p?.dialogue?.controls?.length && !p.dialogue.controlsApplied) || pendingReceptionRepair(exchange));
        changed=await advanceTeamWork(store,task,root,exchange,sessions,running,submit,receptionPending&&!receiving)||changed;
        try{changed=applyConversationDecision(store,task,root,exchange.id)||changed;}
        catch(error){
            store.update(task,root,undefined,state=>{
                const e=state.conversation?.exchanges.find(e=>e.id===exchange.id);
                if (!e) return;
                e.work!.conversation!.applied=true;
                e.work!.question=redactTaskText(error instanceof Error?error.message:String(error));
                e.work!.dispatchState='paused';e.work!.pauseReason='decision';e.state='paused';
                const i=state.instructions.find(i=>i.exchangeId===e.id);if(i)i.effect=`活动未更改：${e.work!.question}`;
            });changed=true;
        }
        const fresh=store.get(task,root).conversation?.exchanges.find(e=>e.id===exchange.id);
        if (!fresh) continue;
        const message=fresh.work!.items.find(i=>i.roomMessage)!;
        checkpointPending ||= participationOf(fresh)?.phase !== 'superseded' && fresh.work!.dispatchState==='running'&&(message.state==='waiting'||message.state==='running')&&!fresh.turns.some(t=>t.workItemId===message.id&&t.state==='blocked');
    }
    for (const a of store.get(task, root).activities || []) {
        if(settledActivity(a))continue;
        if (a.kind === 'work') { changed = await advanceTeamWork(store, task, root, a, sessions, running, submit,checkpointPending||receptionPending) || changed; continue; }
        if(checkpointPending||receptionPending)continue;
        if (a.state === 'completed' && !a.turns.some(t => t.state === 'sent'))
            continue;
        let expectedVersion = a.version, retired = false;
        const epoch = store.get(task,root).conversationEpoch || 0;
        function save() {
            const state = store.get(task,root), current = state.activities?.find(v=>v.id===a.id);
            if (!current || current.version !== expectedVersion || (state.conversationEpoch || 0) !== epoch) { retired = true; return; }
            a.version++; recordTeamState(a);
            store.update(task, root, undefined, state => { const index = state.activities!.findIndex(v => v.id === a.id); state.activities![index] = a; });
            expectedVersion = a.version; changed = true;
        }
        for (const turn of a.turns.filter(t => t.state === 'sent' || t.state === 'invited' || a.state!=='completed' && t.state==='blocked' && t.inputVersion && !t.reply && (!t.nativeOutcome || t.nativeOutcome==='unknown'))) {
            const session = sessions.find(s => s.id === turn.sessionId);
            if (!session) {
                turn.state = 'blocked';
                turn.reason = '参与者或执行目录已变化';
                a.state = 'blocked';
                save();
                continue;
            }
            if (turn.state === 'invited' && !turn.submittedAt) {
                // This invitation never reached native submission. It is safe to abandon,
                // unlike a submitted invitation with an uncertain receipt.
                turn.state = 'rejected';
                turn.reason = '尚未提交的邀请已恢复';
                save();
                continue;
            }
            const recovering = turn.state === 'blocked';
            if (recovering && (turn.admissionBlocked || !turn.reason?.startsWith('原生'))) continue;
            const result = observeStep(session, turn.mutationId, running(session.id), { inputId: turn.nativeInputId, inputVersion: turn.inputVersion, conversationEpoch: turn.inputEpoch });
            if (recovering && result?.phase !== 'done') continue;
            if (result?.phase === 'done' && result.reply) {
                // observeStep's delivery preview is deliberately short; discussion handoffs use the complete actual message.
                const native = session.messages.find(m => m.id === result.reply!.id)!;
                const start = session.messages.findIndex(m => m.role === 'user' && (m.payload as {
                    clientMutationId?: string;
                })?.clientMutationId === turn.mutationId);
                const correctionCount = session.messages.slice(start + 1, session.messages.indexOf(native)).filter(m => m.eventType === 'shared.answer.rejected').length;
                a.metrics.calls += correctionCount;
                a.metrics.corrections += correctionCount;
                const previous = a.state;
                const previousNote = a.note;
                const previousRound = a.round;
                const consumed = consumeTeamReply(a, turn, native.text);
                // A user's queued handoff takes precedence over a late host decision.
                // Retain the actual speech, then invite the newly eligible speaker.
                if (!consumed.issue && (a.pendingModeratorId || a.pendingSpeakerId) && previous !== 'completed') {
                    a.state = previous;
                    a.note = previousNote;
                    a.round = previousRound;
                    delete a.finishedAt;
                    delete a.nextSessionId;
                    delete a.nextKind;
                }
                if (previous === 'completed' || previous === 'paused' && a.state !== 'completed') {
                    a.state = previous;
                    a.note = previousNote;
                }
                if (consumed.issue) {
                    turn.state = 'rejected';
                    turn.reason = consumed.issue;
                    a.metrics.corrections++;
                    if (turn.attempt >= 1) {
                        a.state = 'blocked';
                        a.note = `${consumed.issue}，已纠正一次，请检查原生记录`;
                        turn.state = 'blocked';
                    }
                    else {
                        a.nextSessionId = turn.sessionId;
                        a.nextKind = turn.kind;
                        a.correction = {sessionId:turn.sessionId,round:turn.round,kind:turn.kind,message:`${consumed.issue}。只能代表自己，原始公开发言保持不变。`};
                    }
                }
                else {
                    turn.nativeOutcome = 'completed';
                    turn.state = 'done';
                    delete turn.reason;
                    if(recovering && a.state==='blocked' && !a.turns.some(t=>t!==turn&&t.state==='blocked')) {a.state='running';delete a.note;}
                    turn.reply = { id: native.id, text: consumed.text, version: collaborationVersion(consumed.text) };
                    if(a.correction?.sessionId===turn.sessionId&&a.correction.round===turn.round&&a.correction.kind===turn.kind)delete a.correction;
                }
                save();
            }
            else if (result?.phase === 'blocked') {
                turn.state = 'blocked';
                const observed = observeNativeTurn(session,turn.mutationId,running(session.id),{inputId:turn.nativeInputId,inputVersion:turn.inputVersion,conversationEpoch:turn.inputEpoch});
                turn.nativeOutcome = observed.outcome === 'pending' ? 'unknown' : observed.outcome;
                const failure = preflightFailure(session,turn.mutationId);
                turn.admissionBlocked=Boolean(failure);
                turn.reason = failure ? `连接检查未通过：${redactTaskText(failure).slice(0,250)}` : '原生回合未完成，请检查日志后重试';
                a.state = 'blocked';
                a.note = turn.reason;
                save();
            }
            else if (!running(session.id) && !session.pendingInputs?.some(v => v.clientMutationId === turn.mutationId)) {
                const input = session.messages.some(m => m.role === 'user' && (m.payload as {
                    clientMutationId?: string;
                })?.clientMutationId === turn.mutationId);
                turn.state = 'blocked';
                turn.reason = input ? '原生结果待核对，请检查会话，不能自动重复调用' : '投递结果待核对，请检查会话，不能自动重复调用';
                a.state = 'blocked';
                a.note = turn.reason;
                save();
            }
        }
        if (retired) continue;
        if (a.turns.some(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt) || !['preparing', 'running'].includes(a.state))
            continue;
        // Retrying one failed member must never implicitly replay another uncertain call.
        if (a.turns.some(t => t.state === 'blocked')) {
            a.state = 'blocked';
            a.note = '仍有成员的发言待处理，请重试或更换成员';
            save();
            continue;
        }
        if (applyPendingTeamChanges(a))
            save();
        if (a.state === 'preparing' && a.members.every(m => a.turns.some(t => t.sessionId === m.sessionId && t.kind === 'ack' && t.state === 'done'))) {
            a.state = 'ready';
            a.note = '角色已确认，等待开始';
            save();
            continue;
        }
        // Persist all confirmation invitations first; they need no workspace lease and may run concurrently.
        const independent = a.state === 'running' && a.kind !== 'debate' && a.round === 1 && !a.nextSessionId;
        const remainingTurns = a.maxTurns - a.turns.filter(t => t.kind !== 'ack' && t.state !== 'rejected').length;
        if (a.state === 'running' && remainingTurns <= 0) {
            a.state = 'paused';
            a.note = '已达公开发言上限，请续轮或结束';
            save();
            continue;
        }
        const next = a.state === 'preparing' ? a.members.filter(m => !a.turns.some(t => t.sessionId === m.sessionId && t.kind === 'ack' && t.state === 'done')).map(m => ({ sessionId: m.sessionId, kind: 'ack' as const }))
            : independent ? a.members.filter(m => m.sessionId !== a.moderatorId && !a.turns.some(t => t.sessionId === m.sessionId && t.round === 1 && t.kind === 'position' && t.state === 'done')).map(m => ({ sessionId: m.sessionId, kind: 'position' as const }))
                : [nextTeamSpeaker(a)].filter((v): v is NonNullable<typeof v> => Boolean(v));
        if (independent && !next.length) {
            const speaker = nextTeamSpeaker(a);
            if (speaker)
                next.push(speaker);
        }
        if (a.state === 'running' && next.length > remainingTurns)
            next.splice(remainingTurns);
        if (!next.length) {
            save();
            continue;
        }
        for (const speaker of next) {
            if (speaker.sessionId === a.moderatorId && speaker.kind !== 'ack' && !a.members.filter(m => m.sessionId !== a.moderatorId).every(m => a.turns.some(t => t.state === 'done' && t.kind === 'position' && t.sessionId === m.sessionId && t.round === a.round))) {
                a.state = 'blocked';
                a.note = '主持人正在等待本轮成员的真实发言';
                save();
                break;
            }
            const session = sessions.find(s => s.id === speaker.sessionId);
            if (!session || running(session.id)) {
                a.state = 'paused';
                a.note = '成员正在其他会话回合工作或已离线，请处理后继续';
                save();
                break;
            }
            const instruction = store.get(task, root).instructions.slice().reverse().find(i => i.activityId === a.id);
            if (!instruction) {
                a.state = 'blocked';
                a.note = '缺少用户活动指令';
                save();
                break;
            }
            const attempt = a.turns.filter(t => t.sessionId === speaker.sessionId && t.round === a.round && t.kind === speaker.kind && t.state === 'rejected').length;
            const turn = inviteTeamTurn(task, a, instruction.id, speaker.sessionId, speaker.kind, attempt);
            delete a.nextSessionId;
            delete a.nextKind;
            save();
            if (retired) break;
            try {
                const refs = store.get(task, root).instructions.filter(i => i.activityId === a.id && i.visibility !== 'private').flatMap(i => i.references);
                const prompt = nativeInputText(teamTurnPrompt(a, turn, renderCollaborationReferences(refs)));
                turn.inputVersion = collaborationVersion(prompt);
                turn.inputEpoch = session.conversationEpoch || 0;
                turn.submittedAt = new Date().toISOString();
                a.metrics.calls++;
                save();
                if (retired) break;
                await submit(session, prompt, turn.mutationId);
                turn.state = 'sent';
                save();
                if (retired) break;
            }
            catch (error) {
                turn.state = 'blocked';
                turn.reason = redactTaskText(error instanceof Error ? error.message : String(error));
                a.state = 'blocked';
                a.note = turn.reason;
                save();
                break;
            }
        }
    }
    return changed;
}
