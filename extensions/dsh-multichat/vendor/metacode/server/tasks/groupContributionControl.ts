/** User-authorized amendments share the contribution ledger; no second scheduler. */
import type {TeamActivity} from './teamActivity.js';
import type {DialogueControl} from './groupDialogueTypes.js';
import type {TeamWorkItem} from './teamWork.js';
import {synchronizeObligations} from './groupResponseObligations.js';
import {contributionWaitsForUser} from './groupContributions.js';

/** Resolve actual identities, never ID prefixes or an implicit whole-group grant. */
export function controlledContributions(target:TeamActivity,reference:string) {
  const p=target.work!.conversation!.participation!;
  if(p.schemaVersion<5)throw Error('旧协作保留原控制范围');
  const responsibility=p.obligations?.find(o=>o.id===reference);
  const item=target.work!.items.find(i=>i.id===reference&&!i.superseded);
  if(!responsibility&&!item)throw Error('所指责任或贡献已更新，请核对当前记录');
  const selected=new Set(responsibility ? responsibility.contributionIds || (responsibility.itemId?[responsibility.itemId]:[]) : [item!.id]);
  // Actual execution jobs remain part of the accepted contribution. Its
  // prerequisites are not included: continuing B never authorizes waiting A.
  for(const id of selected)for(const execution of target.work!.items.find(i=>i.id===id)?.participation?.executionItemIds || [])selected.add(execution);
  return selected;
}

/** Capture the old global hold before opening dispatch for a smaller scope. */
export function preserveContributionHolds(target:TeamActivity) {
  const work=target.work!,d=work.conversation!.participation!.dialogue!;
  for(const item of work.items)if(!item.superseded&&['waiting','running'].includes(item.state)) {
    const held=work.dispatchState==='paused'||contributionWaitsForUser(target,item)
      ||work.dispatchState==='ready'&&d.holdPlans&&(item.access==='execute'||d.cycleItems.includes(item.id));
    if(held) {
      item.participation ||= {phase:'speak',generation:work.conversation!.participation!.generation,eventId:work.conversation!.participation!.eventId};
      item.participation.userGate='held';
    }
  }
}

export function setContributionGate(target:TeamActivity,selected:ReadonlySet<string>,gate:'held'|'released') {
  const p=target.work!.conversation!.participation!;
  for(const item of target.work!.items)if(selected.has(item.id)&&!item.superseded&&['waiting','running'].includes(item.state)) {
    item.participation ||= {phase:'speak',generation:p.generation,eventId:p.eventId};
    item.participation.userGate=gate;
  }
}

export function amendContributions(target:TeamActivity, origin:TeamActivity, changes:NonNullable<DialogueControl['changes']>) {
  const p=target.work!.conversation!.participation!;
  if(p.schemaVersion<5)throw Error('旧协作保留原责任语义，请建立新的协作');
  const revision=(target.controlRevision || 0)+1;
  // Resolve the whole batch before changing anything. Caller commits its copy atomically.
  const edits=changes.map(change=>{
    const item=target.work!.items.find(i=>i.id===change.item || i.key===change.item);
    if(!item || item.superseded || item.state!=='waiting' || !item.participation?.contributionKey || item.participation.executionItemIds?.length)
      throw Error('只能调整尚未开始的具体贡献；已完成、实际执行和未知结果须保留并另行接续');
    if(target.turns.some(t=>t.workItemId===item.id&&t.submittedAt))throw Error('贡献已经提交，先收集原生结果，不能通过改派重复执行');
    const member=change.member || item.sessionId;
    if(!origin.members.some(m=>m.sessionId===member))throw Error('改派对象必须是当前用户消息范围内的真实成员');
    return {change,item,member};
  });
  if(new Set(edits.map(e=>e.item.id)).size!==edits.length)throw Error('同一贡献不能重复调整');
  const replacements=new Map<string,TeamWorkItem>();
  for(const [index,{change,item,member}] of edits.entries()) {
    const obligation=p.obligations?.find(o=>o.contributionIds?.includes(item.id));
    if(!obligation)throw Error('该贡献没有可调整的本人责任');
    item.state='cancelled';item.superseded=true;
    for(const t of target.turns.filter(t=>t.workItemId===item.id&&t.state==='invited'&&!t.submittedAt))t.state='rejected';
    let next:TeamWorkItem|undefined;
    if(!change.cancel) {
      const id=`${target.id}:change:${revision}:${index}`,key=`change-${revision}-${index}`;
      next={...structuredClone(item),id,key,sessionId:member,purpose:change.task || item.purpose,state:'waiting',
        superseded:undefined,replacedBy:undefined,resultTurnId:undefined,replaces:item.id,
        participation:{...item.participation!,contributionKey:key}};
      item.replacedBy=id;replacements.set(item.id,next);
    }
    if(next && member===obligation.sessionId) {
      obligation.contributionIds=obligation.contributionIds!.map(id=>id===item.id?next!.id:id);
      if(obligation.itemId===item.id)obligation.itemId=next.id;
    } else {
      obligation.contributionIds=obligation.contributionIds!.filter(id=>id!==item.id);
      (obligation.withdrawnContributionIds ||= []).push(item.id);
      if(obligation.itemId===item.id)obligation.itemId=obligation.contributionIds[0];
      if(next) {
        let recipient=p.obligations!.find(o=>o.sessionId===member&&o.state!=='cancelled');
        if(!recipient){recipient={id:`${target.id}:response:${member}:change:${revision}`,sessionId:member,state:'pending',contributionIds:[],requirements:[],independent:obligation.independent};p.obligations!.push(recipient);}
        recipient.contributionIds=[...new Set([...(recipient.contributionIds || []),next.id])];
        recipient.itemId ||= next.id;recipient.state='pending';delete recipient.reason;
        recipient.requirements=[...new Set([...(recipient.requirements || []),...(next.participation!.requirements || ['response'])])];
        next.participation!.obligationId=recipient.id;
        if(!p.required.includes(member))p.required.push(member);
        if(!p.addressed.includes(member))p.addressed.push(member);
        if(p.scopeMembers&&!p.scopeMembers.includes(member))p.scopeMembers.push(member);
        if(!target.members.some(m=>m.sessionId===member))target.members.push(structuredClone(origin.members.find(m=>m.sessionId===member)!));
      }
    }
    if(!obligation.contributionIds.length){obligation.state='cancelled';obligation.reason='用户已撤回或改派尚未开始的贡献';}
    else {obligation.state='pending';delete obligation.reason;}
  }
  for(const item of [...target.work!.items,...replacements.values()])if(item.state==='waiting') {
    item.after=[...new Set(item.after.map(id=>replacements.get(id)?.id || id))];
    if(item.requestDependencies)item.requestDependencies=[...new Set(item.requestDependencies.map(id=>replacements.get(id)?.id || id))];
    if(item.participation?.verificationTargets)item.participation.verificationTargets=[...new Set(item.participation.verificationTargets.map(id=>replacements.get(id)?.id || id))];
  }
  target.work!.items.push(...replacements.values());
  synchronizeObligations(target);
  return replacements;
}
