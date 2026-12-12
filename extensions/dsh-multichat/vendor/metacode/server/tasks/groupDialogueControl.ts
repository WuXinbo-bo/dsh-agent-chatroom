/** DSH adaptation: apply model-interpreted, user-originated controls in one store transaction. */
import type { TaskCollaborationStore } from './collaboration.js';
import { applyTeamWorkCommand, consumeTeamWorkReply } from './teamWork.js';
import { DialogueReferenceError, dialogueContext, dialogueControlReference, dialogueFeedback, installDialoguePlan, resumeDialogue } from './groupDialogue.js';
import { queueChatRepair } from './groupChatProtocol.js';
import { syncTeamInstructionReceipts } from './teamWorkControl.js';
import { cancelObligation } from './groupResponseObligations.js';
import { amendContributions, controlledContributions, preserveContributionHolds, setContributionGate } from './groupContributionControl.js';
import type { DialogueControl, DialogueControlEffect } from './groupDialogueTypes.js';
import type { TeamActivity } from './teamActivity.js';

function controlMembers(target: TeamActivity, control: DialogueControl, selected?: ReadonlySet<string>) {
  const work=target.work!, obligations=work.conversation?.participation?.obligations || [];
  if(selected)return work.items.filter(i=>selected.has(i.id)&&!i.superseded&&['waiting','running'].includes(i.state)).map(i=>i.sessionId);
  if(control.action==='cancel-responses')return obligations.filter(o=>control.responses?.includes(o.id)).map(o=>o.sessionId);
  if(control.changes?.length)return control.changes.flatMap(change=>[
    ...work.items.filter(i=>i.id===change.item||i.key===change.item).map(i=>i.sessionId),...(change.member?[change.member]:[])]);
  return [...work.items.filter(i=>!i.superseded&&['waiting','running'].includes(i.state)
    &&!i.participation?.chatRouting&&!i.participation?.chatRepair).map(i=>i.sessionId),
    ...obligations.filter(o=>!['satisfied','cancelled'].includes(o.state)).map(o=>o.sessionId),
    ...(control.plan?.steps.map(step=>step.member) || [])];
}

export function applyDialogueControls(store: TaskCollaborationStore, task: string, root: string, id: string) {
  const current = store.get(task,root).conversation?.exchanges.find(a => a.id === id);
  const dialogue = current?.work?.conversation?.participation?.dialogue;
  if (!current || !dialogue?.controls?.length || dialogue.controlsApplied) return false;
  store.update(task,root,undefined,state => {
    const source = state.instructions.find(i => i.exchangeId === id && i.visibility !== 'private');
    const origin = state.conversation!.exchanges.find(a => a.id === id)!;
    const p = origin.work!.conversation!.participation!, d = p.dialogue!;
    if (d.controlsApplied || p.phase === 'superseded') return;
    if (!source || p.epoch !== (state.conversationEpoch || 0) || p.sourceFingerprint && source.fingerprint !== p.sourceFingerprint) return;
    const copy = structuredClone(state);
    try {
      const effects: DialogueControlEffect[]=[];
      const amendedInBatch = new Map<string, string>();
      for (const [index,c] of d.controls!.entries()) {
        const reference=p.schemaVersion>=5?dialogueControlReference(origin.work!.conversation!.dialogues || [],c.target):undefined;
        const targetId=reference?.dialogue.id || c.target;
        const target = copy.conversation?.exchanges.find(a => a.id === targetId) || copy.activities?.find(a => a.id === targetId);
        const observed = origin.work!.conversation!.dialogues?.find(a => a.id === targetId);
        if (!target || target.id === id) throw new DialogueReferenceError('控制引用没有对应的历史协作；引用未解析不表示原工作已结束，请核对实际协作ID');
        if (target.state === 'completed') throw new DialogueReferenceError('所引用的协作现已结束，请依据最新快照核对本次安排');
        const before=state.conversation?.exchanges.find(a=>a.id===targetId) || state.activities?.find(a=>a.id===targetId);
        if (!observed || observed.revision !== (before?.controlRevision || 0)) throw new DialogueReferenceError('这项协作已被更新，请按最新用户约定调整');
        const targetDialogue = target.work?.conversation?.participation?.dialogue;
        let localTarget = c.target;
        if (reference?.kind === 'contribution') {
          // The model sees the pre-transaction IDs. A later control in this
          // batch can follow an amendment as long as the author is unchanged.
          while (amendedInBatch.has(localTarget)) localTarget = amendedInBatch.get(localTarget)!;
        }
        const selected=reference&&reference.kind!=='exchange'?controlledContributions(target,localTarget):undefined;
        const members=controlMembers(target,c,selected);
        if(reference&&reference.kind!=='exchange') {
          if(c.action!=='pause'&&c.action!=='resume')throw new DialogueReferenceError('局部控制仅接受pause或resume，不扩大控制范围');
          if(c.action==='pause')setContributionGate(target,selected!,'held');
          else { preserveContributionHolds(target);resumeDialogue(target,false,selected); }
        } else if (c.action === 'cancel-responses') {
          const obligations = target.work?.conversation?.participation?.obligations || [];
          if (!c.responses?.length || c.responses.some(id=>!obligations.some(o=>o.id===id))) throw Error('所指本人责任不存在，请按当前责任记录调整');
          const cancelled = obligations.filter(o=>c.responses!.includes(o.id));
          if (cancelled.some(o=>o.executionItemIds?.length)) throw Error('这项责任已有真实执行，请保留执行结果，通过暂停或结束协作处理');
          for (const obligation of cancelled) cancelObligation(target,obligation,'用户在后续消息中明确撤回本人回应',source.id);
          if (targetDialogue && target.work!.pauseReason === 'decision' && target.work!.conversation!.participation!.schemaVersion < 5) resumeDialogue(target,false);
        } else if (!targetDialogue) {
          if (c.action === 'revise') throw Error('旧协作保留原执行记录；请结束旧协作后建立新的通用安排');
          applyTeamWorkCommand(target,c.action,source.text,`${source.id}:dialogue:${index}`);
        } else if (c.action === 'revise') {
          if (!c.plan && !c.constraints && !c.changes?.length) throw Error('调整协作需要明确新的约定或步骤');
          if (c.changes?.length) {
            const replacements = amendContributions(target, origin, c.changes);
            for (const [previousId, replacement] of replacements) {
              const previous = target.work!.items.find(item => item.id === previousId);
              if (previous?.sessionId === replacement.sessionId) amendedInBatch.set(previousId, replacement.id);
            }
          }
          if (c.plan) {
            // Only waiting steps are replaced. In-flight native work is collected,
            // and new steps depend on it before consuming its actual results.
            const running = target.work!.items.filter(i => i.state === 'running' && !i.superseded);
            for (const item of target.work!.items) if (item.state === 'waiting' && !item.participation?.obligationId
              && !c.plan.steps.some(step=>step.replaces===item.id||step.replaces===item.key)) item.state = 'cancelled';
            const anchor = target.work!.items.find(i => i.roomMessage)!;
            const turn = target.turns.find(t => t.id === (targetDialogue.planTurnId || anchor.resultTurnId))!;
            installDialoguePlan(target,turn,c.plan,(a,t,raw,plan)=>consumeTeamWorkReply(a,t,raw,root,copy.participants,true,plan),1,running.map(i=>i.id));
          }
          if (c.constraints) targetDialogue.constraints = c.constraints;
          // Amending a contract does not grant permission to start it. New
          // exchanges use an explicit resume, in the same transaction if asked.
          if (target.work!.conversation!.participation!.schemaVersion < 5) resumeDialogue(target,false);
        } else if (c.action === 'resume' || c.action === 'retry') {
          // Use existing replay guards and exact native identities for retries.
          if (c.action === 'retry') applyTeamWorkCommand(target,'retry',source.text,`${source.id}:dialogue:${index}`);
          else { if (target.work!.pauseReason === 'budget') { target.work!.safetyBudget=(target.work!.safetyBudget || 64)+24;target.work!.conversation!.participation!.limits.calls=target.work!.safetyBudget; } resumeDialogue(target,false); }
        } else applyTeamWorkCommand(target,c.action,source.text,`${source.id}:dialogue:${index}`);
        // The next original contribution must see the user's current wording,
        // including format and scope changes, not only its initial request.
        target.steering = source.text;
        target.controlRevision = (target.controlRevision || 0)+1;
        target.version++;
        const instruction=copy.instructions.find(i=>(i.exchangeId===targetId||i.activityId===targetId)&&i.visibility!=='private');
        effects.push({target:targetId,reference:c.target,instructionId:instruction?.id,action:c.action,
          sessionIds:[...new Set([...members,...controlMembers(target,c,selected)])]});
      }
      copy.conversation!.exchanges.find(a=>a.id===id)!.work!.conversation!.participation!.dialogue!.controlEffects=effects;
      Object.assign(state,copy);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const item=origin.work!.items.find(item=>item.participation?.chatRouting);
      const turn=item&&origin.turns.find(turn=>turn.id===item.resultTurnId);
      if(error instanceof DialogueReferenceError && item && turn) {
        // Reconcile current references privately using the existing single
        // correction budget. Never ask a member to narrate a parser failure.
        origin.work!.conversation!.dialogues=dialogueContext(state,id);
        queueChatRepair(origin,turn,item,JSON.stringify({controls:d.controls}),reason);
      } else dialogueFeedback(origin,origin.work!.coordinatorId,reason);
    }
    const fresh = state.conversation!.exchanges.find(a => a.id === id)!;
    fresh.work!.conversation!.participation!.dialogue!.controlsApplied = true;
    fresh.version++;
    syncTeamInstructionReceipts(state,fresh);
  });
  return true;
}
