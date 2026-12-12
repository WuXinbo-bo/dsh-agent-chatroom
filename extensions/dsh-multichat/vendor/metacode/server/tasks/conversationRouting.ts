import { initializeParticipation, participationOf } from './groupParticipation.js';
import type { TaskCollaboration, CollaborationReference } from './collaborationTypes.js';
import type { Session } from '../workbench/types.js';
import { activeTeamActivity, applyTeamCommand, teamPermissionSupport, type TeamActivity, type TeamCommand } from './teamActivity.js';
import { applyTeamWorkCommand, planTeamWork } from './teamWork.js';
import { parseAgreement, agreementItems, reviseAgreement } from './teamAgreement.js';
import { renderTeamPlanningContext } from './teamHandoff.js';
import { syncTeamInstructionReceipts } from './teamWorkControl.js';
import type { TaskCollaborationStore } from './collaboration.js';
import { cancelObligation, synchronizeObligations } from './groupResponseObligations.js';
import { initializeDialogue, dialogueContext } from './groupDialogue.js';
import { initializeGroupChat } from './groupChat.js';
import { applyDialogueControls } from './groupDialogueControl.js';
export function createConversationExchange(state: TaskCollaboration, sessions: Session[], text: string, recipients: string[], key: string, busy: (id: string) => boolean, references: CollaborationReference[] = [], autonomous = false, dialogue = false, groupChat = false) {
    const available = state.participants.filter(p => sessions.some(s => s.id === p.sessionId && (!autonomous || teamPermissionSupport(s.engine).includes('reply'))));
    const candidateIds = recipients.filter(id => available.some(p => p.sessionId === id));
    if (!candidateIds.length)
        throw Error('没有可用的收件成员');
    const quoted = references.find(r => r.sessionId && candidateIds.includes(r.sessionId))?.sessionId;
    const idle = candidateIds.filter(id => !busy(id));
    const pool = idle.length ? idle : candidateIds;
    const coordinator = autonomous ? '' : quoted && pool.includes(quoted) ? quoted : pool[(state.conversation?.exchanges.length || 0) % pool.length];
    const exchange = planTeamWork(text, available.map(m => m.sessionId), available, key, renderTeamPlanningContext(state, sessions), true, true, dialogue)!;
    exchange.work!.coordinatorId = coordinator;
    exchange.work!.items[0].sessionId = coordinator;
    exchange.work!.conversation = { schemaVersion: 1, recipients };
    exchange.work!.dispatchState = 'running';
    exchange.work!.requireConfirmation = false;
    exchange.work!.openBudget = true;
    exchange.state = 'running';
    exchange.maxTurns = 0;
    if (autonomous) initializeParticipation(exchange, candidateIds, (state as TaskCollaboration & {conversationEpoch?:number}).conversationEpoch || 0, true);
    if (autonomous && dialogue) {
      if (groupChat) initializeGroupChat(exchange,candidateIds,state.conversationEpoch || 0,busy,state.conversation?.exchanges.length || 0);
      else initializeDialogue(exchange,candidateIds,state.conversationEpoch || 0,busy);
    }
    refreshConversationContext(exchange, state);
    return exchange;
}
export function refreshConversationContext(exchange: TeamActivity, state: TaskCollaboration) {
    if (exchange.turns.some(t => t.submittedAt))
        return;
    const c = exchange.work!.conversation!, a = activeTeamActivity(state);
    if ((participationOf(exchange)?.schemaVersion || 0) >= 3) c.dialogues = dialogueContext(state,exchange.id);
    c.pendingResponses = (state.conversation?.exchanges || []).filter(e => e.id !== exchange.id).flatMap(e => (participationOf(e)?.obligations || [])
      .filter(o => ['pending','running','failed'].includes(o.state)).map(o => ({ id: o.id, exchangeId: e.id, member: e.members.find(m => m.sessionId === o.sessionId)?.label || o.sessionId, state: o.state })));
    c.pendingGoals = (state.conversation?.exchanges || []).filter(e => e.id !== exchange.id && e.state !== 'completed' && participationOf(e)?.phase !== 'superseded'
      && (participationOf(e)?.reviewAfterResponses || e.work?.items.some(i => i.access === 'execute' && !i.superseded)))
      .map(e => ({id:e.id,goal:e.goal,state:e.state}));
    c.activityId = a?.id;
    c.ruleVersion = a?.controlRevision || 0;
    c.activity = a ? { id: a.id, goal: a.goal, state: a.state, round: a.round, ruleVersion: a.controlRevision || 0,
        agreement: a.work?.agreement, members: a.members, question: a.work?.question } : undefined;
}
/** One store mutation commits the activity decision and its applied receipt together. */
export function applyConversationDecision(store: TaskCollaborationStore, task: string, root: string, exchangeId: string) {
    const observed = store.get(task, root).conversation?.exchanges.find(e => e.id === exchangeId);
    if (observed && (participationOf(observed)?.schemaVersion || 0) >= 3) return applyDialogueControls(store,task,root,exchangeId);
    if (!observed?.work?.conversation?.decision || observed.work.conversation.applied
        || participationOf(observed)?.admission && observed.work.pauseReason === 'user')
        return false;
    store.update(task, root, undefined, state => {
        const exchange = state.conversation!.exchanges.find(e => e.id === exchangeId)!, c = exchange.work!.conversation!, d = c.decision!;
        if (c.applied || participationOf(exchange)?.admission && exchange.work!.pauseReason === 'user')
            return;
        const source = state.instructions.find(i => i.exchangeId === exchange.id)!;
        if (participationOf(exchange)?.phase === 'superseded') { c.applied = true; return; }
        if (!source || source.visibility === 'private')
            throw Error('活动决策缺少公开用户消息');
        const admission = participationOf(exchange)?.admission;
        const item = exchange.work!.items.find(i => admission ? i.id === admission.itemId : Boolean(i.roomMessage))!, turn = exchange.turns.find(t => t.id === item.resultTurnId);
        if (!turn?.reply || turn.state !== 'done')
            throw Error('尚无真实解释回执');
        for (const previous of state.conversation?.exchanges || []) {
            if (d.cancelGoals?.includes(previous.id) && previous.state !== 'completed') {
                applyTeamWorkCommand(previous,'finish',source.text,`${source.id}:cancel-goal`);continue;
            }
            const obligations = participationOf(previous)?.obligations?.filter(o => d.cancelResponses?.includes(o.id)) || [];
            for (const o of obligations) cancelObligation(previous,o,'用户在后续消息中明确撤回本人回应');
            if (obligations.length) previous.version++;
        }
        let a = state.activities?.find(a => a.id === c.activityId);
        let effect = '已回应本条消息';
        if (['answer', 'note', 'ask', 'discuss'].includes(d.action)) {
            const participation = participationOf(exchange);
            if (participation) {
                participation.nominees = d.members || [];
                participation.scope = d.responseScope || 'open';
                participation.scopeMembers = d.responseMembers;
                participation.required = d.required || [];
                participation.reviewAfterResponses = d.reviewAfterResponses;
                if (participation.schemaVersion === 2) synchronizeObligations(exchange);
            }
            for (const [index, id] of (participation ? [] : d.members || []).entries())
                exchange.work!.items.push({
                    id: `${exchange.id}:respond:${index}`, key: `respond-${index}`, sessionId: id,
                    instructionId: source.id, purpose: `只代表自己回应这条群消息，依据相关真实发言：${source.text}`,
                    kind: 'work', access: 'reply', scope: [], after: [item.id], state: 'waiting', readOnly: d.action === 'ask'
                });
            effect = d.action === 'note' ? '已记录为群内背景' : d.members?.length ? '已邀请相关成员回应' : '已回应本条消息';
            const message = exchange.work!.items.find(i=>i.roomMessage)!;
            message.roomMessage!.muted = d.action === 'note' || !participation && (d.action === 'ask' || d.action === 'discuss');
            if (d.members?.length) {
                exchange.state = 'running';
                delete exchange.finishedAt;
            }
        }
        else if (activeTeamActivity(state)?.id !== c.activityId || (a?.controlRevision || 0) !== (c.ruleVersion || 0) || a?.state === 'completed') {
            effect = '活动规则已更新，此条未改变活动；请按当前状态继续';
        }
        else {
            if (!a) {
                if (!['hold', 'start'].includes(d.action) || d.action === 'start' && !d.plan) {
                    effect = '当前没有待控制的活动，请说明要开始的内容';
                }
                else {
                    a = planTeamWork(d.plan?.goal || source.text, exchange.members.map(m => m.sessionId), state.participants, `${exchange.id}:activity`, exchange.work!.priorContext || '', true, true)!;
                    // The message was already interpreted by the conversation. Business gets its own lifecycle.
                    a.work!.items[0].roomMessage = undefined;
                    a.work!.items[0].instructionId = source.id;
                    a.work!.requireConfirmation = false;
                    a.work!.confirmations = [];
                    a.work!.coordinatorId = admission ? turn.sessionId : exchange.work!.coordinatorId;
                    a.work!.items[0].sessionId = a.work!.coordinatorId;
                    a.work!.contractVersion = 2;
                    a.work!.dispatchState = 'ready';
                    a.state = 'ready';
                    a.controlRevision = 0;
                    (state.activities ||= []).push(a);
                }
            }
            if (a) {
                const work = a.work;
                if ([...(d.confirm || []), ...(d.afterConfirm || [])].some(id => !a!.members.some(m => m.sessionId === id)))
                    throw Error('确认对象不属于当前活动');
                const referenceKey = `${source.id}:activity`;
                if (d.plan) {
                    if (!work)
                        throw Error('旧活动暂不支持直接改分工，请结束后重新建立');
                    const next = parseAgreement(a, { ...d.plan, schemaVersion: 2 });
                    const parent = work.items.filter(i => i.state === 'done' && i.resultTurnId).at(-1) || { id: '' };
                    if (work.agreement) {
                        const revised = reviseAgreement(a, next, parent, source.text);
                        work.items.filter(i => i.agreementStep && i.state === 'waiting').forEach(i => i.state = 'cancelled');
                        work.items.push(...revised);
                    }
                    else {
                        work.items.filter(i => i.state === 'waiting').forEach(i => i.state = 'cancelled');
                        work.items.push(...agreementItems(a, next, ''));
                    }
                    work.agreement = next;
                    work.contractVersion = 2;
                    a.round = next.cycle;
                    if (d.plan.goal)
                        a.goal = d.plan.goal;
                    a.members.forEach(m => { m.role = next.roles[m.sessionId] || ''; });
                    if (work.pauseReason === 'decision') {
                        delete work.question;
                        delete work.pauseReason;
                        work.dispatchState = 'running';
                    }
                }
                if (d.confirm?.length && work)
                    (work.confirmations ||= []).push({ instructionId: source.id, members: d.confirm });
                if (d.afterConfirm?.length && work) {
                    const waiting = d.afterConfirm.filter(id => !work.confirmations?.some(r => r.members.includes(id)) && !a!.turns.some(t => t.kind === 'ack' && t.state === 'done' && t.sessionId === id));
                    if (waiting.length)
                        (work.confirmations ||= []).push({ instructionId: source.id, members: waiting });
                    work.room ||= { epoch: 0 };
                    work.room.startGate = d.afterConfirm.map(sessionId => ({ sessionId, instructionId: work.confirmations?.filter(r => r.members.includes(sessionId)).at(-1)?.instructionId || source.id }));
                }
                if (d.action === 'hold') {
                    if (work) {
                        work.dispatchState = 'ready';
                        work.startRequested = false;
                        delete work.pauseReason;
                    }
                    a.state = d.confirm?.length ? 'preparing' : 'ready';
                    effect = '活动已准备，等待发令';
                }
                else if (d.action === 'revise') {
                    a.state = work?.dispatchState === 'paused' ? 'paused' : work?.dispatchState === 'ready' ? 'ready' : 'running';
                    effect = '活动规则已更新，已完成的真实发言保留';
                }
                else {
                    applyTeamCommand(a, d.action as TeamCommand, source.text, referenceKey);
                    effect = ({ start: '已开始活动', resume: '已继续活动', pause: '已暂停活动，群聊仍可交流', finish: '活动已结束，群聊仍可交流', retry: '已重试未完成部分' } as Record<string, string>)[d.action] || '已更新活动';
                }
                a.controlRevision = (a.controlRevision || 0) + 1;
                a.version++;
                source.activityId = a.id;
            }
        }
        // Control acknowledgements belong to the user's action receipt. Only
        // the activity's own invitations can publish formal contributions.
        if (!['answer', 'ask', 'discuss'].includes(d.action)) exchange.work!.items.find(i=>i.roomMessage)!.roomMessage!.muted = true;
        c.applied = true;
        if (admission) admission.state = 'applied';
        exchange.work!.items.find(i=>i.roomMessage)!.roomMessage!.effect = effect;
        source.effect = effect;
        syncTeamInstructionReceipts(state, exchange);
    });
    return true;
}
