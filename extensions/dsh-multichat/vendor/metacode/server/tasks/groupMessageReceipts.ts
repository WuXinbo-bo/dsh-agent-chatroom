/** Shared read-only receipt projection, adapted from src/collaboration/messageReceiptModel.ts. */
import type { CollaborationInstruction, CollaborationSession, TaskCollaboration } from './collaborationTypes.js';
import type { TeamActivity, TeamTurn } from './teamActivity.js';
import {groupChatAudience} from './groupChatAudience.js';
import type { TeamWorkItem } from './teamWork.js';
import { teamTurnReceiptKind } from './teamTurnReceipt.js';
import { contributionReady, contributionWaitsForUser } from './groupContributions.js';

export type MessageReceiptState = 'queued' | 'running' | 'idle' | 'replied' | 'failed' | 'cancelled' | 'paused' | 'approval' | 'received' | 'updated' | 'not-requested' | 'historical';
type ReceiptPhase = 'observing' | 'reviewing' | 'considering' | 'replying' | 'executing';
type ReceiptReason = 'participation-updated' | 'pass' | 'defer' | 'waiting-turn' | 'source-changed' | 'waiting-resource' | 'waiting-user' | 'waiting-dependency' | 'later-contribution';
type ControlProgress = 'running' | 'waiting' | 'paused' | 'approval' | 'blocked' | 'verified' | 'settled' | 'cancelled';
export type MessageReceipt = { sessionId: string; state: MessageReceiptState; detail?: string; replyMessageId?: string; phase?: ReceiptPhase; reason?: ReceiptReason;
  controls?: Array<{action: import('./groupDialogueTypes.js').DialogueControl['action']; instructionId: string}>;
  linkedWork?: Array<{instructionId:string; progress:ControlProgress; targetGoal:string}> };
type Evidence = { turn: TeamTurn; activity: TeamActivity; item?: TeamWorkItem; kind: ReturnType<typeof teamTurnReceiptKind>; valid: boolean };
const key = (instruction: string, session: string) => JSON.stringify([instruction, session]);
const phaseOf = (item?: TeamWorkItem): ReceiptPhase | undefined => item?.participation?.phase === 'observe'
  ? item.participation.review ? 'reviewing' : 'observing' : item?.access === 'execute' ? 'executing'
  // Optional speaking combines reading, deciding and possibly publishing in
  // one native input. It is not an accepted promise to answer this message.
  : item?.participation?.optional && !item.participation.obligationId ? 'considering' : item ? 'replying' : undefined;

/** Read-only projection, scoped to the message, native invocation and source
 * epoch. Internal observations can show work, but never prove a public answer. */
type ReceiptSnapshot = TaskCollaboration & { sessions: Array<Pick<CollaborationSession, 'id' | 'status' | 'needsAttention' | 'waitingForWrite'>> };
export function createMessageReceiptIndex(snapshot: ReceiptSnapshot) {
  const historical = new Set([...(snapshot.history || []), ...(snapshot.branch?.messages.flatMap(m => m.entry ? [m.entry] : []) || [])].flatMap(e => e.instruction ? [e.instruction.id] : []));
  const turns = new Map<string, Evidence[]>(), byId = new Map<string, Evidence>();
  const activities = [...(snapshot.activities || []), ...(snapshot.conversation?.exchanges || [])];
  const exchanges = new Map(activities.map(activity => [activity.id, activity]));
  const sources = new Map(snapshot.instructions.filter(i => i.exchangeId).map(i => [i.exchangeId!, i]));
  const current = new Map<string, TeamTurn>();
  for (const activity of activities) {
    const participation = activity.work?.conversation?.participation, source = sources.get(activity.id);
    const valid = !participation || (participation.epoch || 0) === (snapshot.conversationEpoch || 0) && Boolean(source)
      && (!participation.sourceFingerprint || participation.sourceFingerprint === source!.fingerprint);
    for (const turn of activity.turns) {
      const evidence = { turn, activity, item: activity.work?.items.find(i => i.id === turn.workItemId), kind: teamTurnReceiptKind(activity, turn), valid };
      byId.set(turn.id, evidence);
      // Native participation inputs use the exchange ID; the visible message
      // owns that exchange, not every other instruction in the same activity.
      const ids = new Set([turn.instructionId]);
      if (source && turn.instructionId === activity.id) ids.add(source.id);
      for (const instruction of ids) {
        const id = key(instruction, turn.sessionId), list = turns.get(id) || [];
        list.push(evidence); turns.set(id, list);
      }
      const latest = current.get(turn.sessionId);
      if (turn.submittedAt && (!latest || (latest.submittedAt || '') <= turn.submittedAt)) current.set(turn.sessionId, turn);
    }
  }
  for (const list of turns.values()) list.sort((a, b) => a.turn.createdAt.localeCompare(b.turn.createdAt));
  const sessions = new Map(snapshot.sessions.map(session => [session.id, session]));
  return (instruction: CollaborationInstruction, frozen = historical.has(instruction.id)): MessageReceipt[] => instruction.deliveries.map(delivery => {
    // Frozen history is a display record, never an active delivery or recovery input.
    if (frozen || instruction.historicalReceipts) return instruction.historicalReceipts?.find(r => r.sessionId === delivery.sessionId)
      || {sessionId:delivery.sessionId,state:'historical'};
    // A published background note requests no answer; only native provenance proves receipt.
    if (instruction.teamMode === 'note') return {sessionId:delivery.sessionId,
      state:instruction.providedTo?.some(item => item.sessionId === delivery.sessionId) ? 'received' : 'not-requested'};
    const sessionId = delivery.sessionId, session = sessions.get(sessionId);
    const result = (state: MessageReceiptState, detail?: string): MessageReceipt => ({ sessionId, state, detail });
    const idle = (reason: ReceiptReason): MessageReceipt => ({ sessionId, state: 'idle', reason });
    const all = turns.get(key(instruction.id, sessionId)) || [];
    const candidates = all.filter(e => e.valid);
    const referenced = delivery.turnId ? byId.get(delivery.turnId) : undefined;
    const exact = referenced && candidates.includes(referenced) ? referenced : undefined;
    const publicTurns = candidates.filter(e => e.kind === 'public');
    let evidence = exact?.kind === 'public' ? exact : publicTurns.at(-1);
    // A stale receipt may lag an actual retry, but only the same durable work
    // item can replace that exact attempt. Never borrow another item's result.
    if (evidence?.turn.workItemId) evidence = publicTurns.filter(e => e.turn.workItemId === evidence!.turn.workItemId).at(-1) || evidence;
    const exchange = exchanges.get(instruction.exchangeId || instruction.activityId || '');
    const participation = exchange?.work?.conversation?.participation;
    const obligation = participation?.obligations?.find(o => o.sessionId === sessionId);
    if((participation?.schemaVersion || 0)>=5&&obligation?.state==='satisfied'&&obligation.turnId) {
      const actual=byId.get(obligation.turnId);if(actual?.valid&&actual.kind==='public')evidence=actual;
    }
    const replaced = exchange?.state === 'completed' && exchange.work?.items.some(i => i.instructionId === instruction.id && i.roomMessage && i.state === 'cancelled');
    // Retiring a start placeholder cannot cancel an accepted public answer.
    // Reuse the exact projection so failed/paused/cancelled attempts never count as success.
    const acceptedAnswer = evidence && (!evidence.turn.nativeOutcome || evidence.turn.nativeOutcome === 'completed') && project(evidence).state === 'replied';
    if ((participation?.schemaVersion || 0) >= 3 && obligation?.state === 'failed') return result('failed',obligation.reason);
    if (obligation?.state === 'cancelled' || replaced && !acceptedAnswer) return result('cancelled');
    if (all.length && !candidates.length) return idle('source-changed');
    if (delivery.receipt === 'cancelled' && (!exact || exact.kind === 'public')) return result('cancelled');

    function project(e: Evidence): MessageReceipt {
      const { turn, activity, item } = e;
      const active = Boolean(turn.submittedAt) && ['sent', 'invited'].includes(turn.state) && current.get(sessionId)?.id === turn.id;
      const phase = phaseOf(item);
      const withPhase = (state: MessageReceiptState, detail?: string) => ({ ...result(state, detail), ...(phase ? { phase } : {}) });
      if (e.kind === 'participation-failed') return withPhase('failed', item?.participation?.failure || turn.reason);
      if (item?.state === 'cancelled' || turn.nativeOutcome === 'cancelled') return result('cancelled');
      if (turn.nativeOutcome === 'paused') return result('paused');
      if (turn.state === 'rejected' && item?.state === 'waiting' && (!turn.submittedAt || activity.correction?.sessionId === sessionId)) return result('queued');
      if (turn.nativeOutcome && ['failed', 'interrupted', 'incomplete', 'refused'].includes(turn.nativeOutcome)) return withPhase('failed', turn.reason || '本次原生工作未完成');
      if (e.kind === 'public' && turn.state === 'done' && turn.reply) {
        if(item?.participation?.handoffIssue)return result('failed',item.participation.handoffIssue);
        if(item?.executionResult?.status&&item.executionResult.status!=='passed')return result('failed',item.executionResult.summary);
        return activity.work?.conversation?.applied && item?.roomMessage?.muted ? result('received')
          : {...result('replied'),replyMessageId:turn.reply.id};
      }
      if (turn.state === 'blocked' || e.kind === 'public' && turn.state === 'rejected' || item?.participation?.failure) return withPhase('failed', turn.reason || item?.participation?.failure || delivery.error);
      if (activity.state === 'paused' || active && session?.status === 'paused') return result(participation?.completion?.outcome === 'needs_input' ? 'approval' : 'paused');
      if (activity.state === 'completed') return result(e.kind === 'public' ? 'cancelled' : 'idle');
      if (active && session?.needsAttention === 'input') return withPhase('approval');
      if (active && session?.waitingForWrite) return { ...result('queued'), reason: 'waiting-resource' };
      if (active && session?.status === 'running' && ['running', 'preparing', 'blocked'].includes(activity.state)) return withPhase('running');
      if (e.kind === 'observation' && turn.state === 'done') {
        const decision = item?.participation?.proposal?.decision;
        return idle(decision === 'pass' ? 'pass' : decision === 'defer' ? 'defer' : 'waiting-turn');
      }
      return result('queued');
    }

    // Durable public answers survive optional observation retirement. Conversely,
    // exact newer work/recovery evidence overrides a stale failed delivery.
    if ((participation?.schemaVersion || 0)>=5 && obligation && ['pending','running'].includes(obligation.state)) {
      const ids=new Set(obligation.contributionIds || []);
      const contributions=exchange!.work!.items.filter(i=>ids.has(i.id)&&!i.superseded);
      for(const item of contributions)for(const id of item.participation?.executionItemIds || [])ids.add(id);
      const active=candidates.findLast(e=>ids.has(e.turn.workItemId || '')&&['sent','invited'].includes(e.turn.state)&&e.turn.submittedAt);
      if(active)return project(active);
      if(exchange?.state==='blocked')return result('failed',participation?.completion?.reason || exchange.note);
      if(exchange?.state==='paused')return result('paused',exchange.note);
      const waiting=contributions.find(i=>i.state==='waiting');
      const after=waiting?.after.some(id=>!exchange!.work!.items.some(item=>item.id===id&&item.state==='done'));
      return {...result('queued'),reason:waiting&&contributionWaitsForUser(exchange!,waiting) ? 'waiting-user' : after ? 'waiting-dependency' : 'later-contribution'};
    }
    if (evidence) return project(evidence);
    // A confirmation controls an existing task rather than requesting a new
    // answer. Only committed host effects prove this, never controlsApplied
    // (which also marks a failed attempt as processed) or model proposals.
    // The target instruction may be outside this bootstrap/history page. The
    // committed relation remains a display fact, not borrowed answer evidence.
    const effects = participation?.dialogue?.controlEffects?.filter(effect => effect.sessionIds.includes(sessionId) && effect.instructionId);
    if (effects?.length && sources.get(exchange!.id)?.id === instruction.id
      && participation!.epoch === (snapshot.conversationEpoch || 0)
      && (!participation!.sourceFingerprint || participation!.sourceFingerprint === instruction.fingerprint)) {
      const controls = effects.map(effect => ({action:effect.action,instructionId:effect.instructionId!}));
      const linkedWork = effects.flatMap(effect => {
        const target = exchanges.get(effect.target);
        if (!target || (effect.action !== 'resume' && effect.action !== 'retry')) return [];
        const targetParticipation = target.work?.conversation?.participation;
        if (targetParticipation && targetParticipation.epoch !== (snapshot.conversationEpoch || 0)) return [];
        const completion = targetParticipation?.completion?.outcome;
        const heldContribution = target.state === 'ready' && target.work?.items.some(item =>
          item.state === 'waiting' && !item.superseded && contributionWaitsForUser(target,item));
        const progress: ControlProgress = target.state === 'completed'
          ? completion === 'execution_verified' ? 'verified' : completion === 'cancelled' ? 'cancelled' : 'settled'
          : completion === 'needs_input' || heldContribution ? 'approval'
          : target.state === 'running' || target.state === 'preparing' ? 'running'
          : target.state === 'paused' ? 'paused' : target.state === 'blocked' ? 'blocked' : 'waiting';
        return [{instructionId:effect.instructionId!, progress, targetGoal:target.goal}];
      });
      return {...result('updated'), controls, ...(linkedWork.length ? {linkedWork} : {})};
    }
    // Finish retires optional inputs before their late native receipts arrive.
    // That is a cancelled exchange, not a successful decision to stay silent.
    // Actual public results above remain readable, and excluded peers keep
    // their original scope. Before reception, only the addressed set is known.
    if (exchange?.state === 'completed' && participation?.completion?.outcome === 'cancelled'
      && (obligation || (participation.routing?.state === 'applied' ? groupChatAudience(participation) : participation.addressed).includes(sessionId)))
      return result('cancelled');
    if ((participation?.schemaVersion || 0) >= 4 && participation?.routing?.state === 'applied' && !groupChatAudience(participation).includes(sessionId) && !obligation) return result('not-requested');
    // A shared failure applies to the selected work, not everyone allowed to
    // join later. Optional attempts retain their own outcome; an uninvited peer
    // has neither a personal duty nor a failed invocation to report.
    if ((participation?.schemaVersion || 0)>=5 && exchange?.state==='blocked' && participation?.completion?.outcome==='incomplete') {
      const own=candidates.findLast(e=>e.item?.participation&&!e.item.participation.chatRouting
        &&!e.item.participation.chatRepair&&e.kind!=='retired');
      if(own)return project(own);
      const invitation=exchange.work?.items.find(i=>i.sessionId===sessionId&&!i.superseded&&i.state==='waiting'&&i.participation?.optional);
      if(invitation)return idle(invitation.after.some(id=>!contributionReady(exchange,id))?'waiting-dependency':'waiting-turn');
      if(!obligation&&participation.routing?.state==='applied'&&!participation.routing.members.includes(sessionId))return result('not-requested');
      return result('failed',participation.completion.reason || exchange.note);
    }
    const internalReference = (exact && exact.kind !== 'public') || candidates.some(e => e.kind !== 'public' && e.turn.reply?.id === delivery.replyMessageId && Boolean(delivery.replyMessageId));
    if (!internalReference) {
      if (delivery.nativeOutcome === 'cancelled' || delivery.receipt === 'cancelled') return result('cancelled');
      if (delivery.nativeOutcome === 'paused') return result('paused');
      if (delivery.nativeOutcome && ['failed', 'interrupted', 'incomplete', 'refused'].includes(delivery.nativeOutcome)) return result('failed', delivery.error || '本次原生工作未完成');
      if (delivery.receipt === 'replied') return {...result('replied'),replyMessageId:delivery.replyMessageId};
    }
    // Successful private reception does not leave its receiver waiting for a public reply.
    if (exchange?.state === 'completed' && (participation?.admission?.state === 'applied'||(participation?.schemaVersion || 0)>=3) && !obligation) return result('not-requested');
    const latest = candidates.at(-1);
    const currentParticipation = candidates.filter(e => e.item?.participation && e.kind !== 'retired'
      && (e.item.participation.obligationId || !participation || e.item.participation.generation === participation.generation)).at(-1);
    if (currentParticipation) return currentParticipation.kind === 'correcting' ? result('queued') : project(currentParticipation);
    // A correction is a real queued replacement, not an invented successful
    // answer or automatic recovery animation.
    if (latest?.kind === 'correcting') return result('queued');
    if (latest?.kind === 'participation-failed') return { ...result('failed', latest.item?.participation?.failure || latest.turn.reason), phase: phaseOf(latest.item) };
    if (latest?.kind === 'retired' || latest?.item?.participation) return idle('participation-updated');
    if (obligation?.state === 'failed') return result('failed', obligation.reason);
    if ((participation?.schemaVersion || 0) >= 4 && participation?.routing?.state === 'pending') {
      const failed = exchange?.state === 'blocked' || exchange?.state === 'paused';
      return result(failed ? 'failed' : 'received',failed ? exchange?.note : '消息已保存，正在确认相关成员');
    }
    if (delivery.receipt === 'failed' || delivery.status === 'failed') return result('failed', delivery.error);
    if (exchange?.state === 'paused') return result(participation?.completion?.outcome === 'needs_input' ? 'approval' : 'paused');
    if (exchange?.state === 'completed') return result('not-requested');
    if (delivery.receipt === 'running' && delivery.inputId && session?.status === 'running' && !current.has(sessionId)) {
      if (session.needsAttention === 'input') return result('approval');
      return session.waitingForWrite ? { ...result('queued'), reason: 'waiting-resource' } : result('running');
    }
    if (instruction.providedTo?.some(i => i.sessionId === sessionId) || delivery.status === 'delivered' && !instruction.responsePolicy && !instruction.exchangeId && !instruction.activityId) return result('received');
    return result('queued');
  });
}

