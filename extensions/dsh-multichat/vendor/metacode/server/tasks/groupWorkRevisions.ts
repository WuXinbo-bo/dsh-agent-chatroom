/** Explicit replacement links preserve prior results while new work closes the remaining gap. */
import type { TeamActivity } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';

export function prepareWorkRevisions(a:TeamActivity,source:TeamWorkItem,additions:TeamWorkItem[],sourceSettled:boolean) {
  const replacements=new Map<string,TeamWorkItem>();
  for(const job of additions) {
    if(!job.replaces)continue;
    if((a.work?.conversation?.participation?.schemaVersion || 0)<5)throw Error('旧协作保留原恢复语义，请建立新的协作');
    const target=a.work!.items.find(i=>i.id===job.replaces || i.key===job.replaces);
    if(!target || target.superseded || target.state==='cancelled' || target.id===job.id || replacements.has(target.id))throw Error('replaces 须引用一个未被替代的原工作，新工作必须使用新的key');
    const active=a.turns.some(t=>t.workItemId===target.id&&(t.state==='sent'||t.state==='invited'&&t.submittedAt || t.state==='blocked'&&t.submittedAt&&(!t.nativeOutcome||t.nativeOutcome==='unknown')));
    if(active && !(target.id===source.id&&sourceSettled))throw Error('原工作尚未终结，先核对真实结果，再安排替代工作');
    const required=a.work!.conversation!.participation!.obligations?.some(o=>o.contributionIds?.includes(target.id)||o.executionItemIds?.includes(target.id));
    if(required&&target.sessionId!==job.sessionId)throw Error('替代工作不能把本人责任移交其他成员；请按用户要求明确改派成员');
    job.replaces=target.id;replacements.set(target.id,job);
  }
  return replacements;
}

export function applyWorkRevisions(a:TeamActivity,replacements:Map<string,TeamWorkItem>) {
  if(!replacements.size)return;
  const p=a.work!.conversation!.participation!;
  const remap=(ids:string[])=>[...new Set(ids.map(id=>replacements.get(id)?.id || id))];
  for(const item of a.work!.items) {
    const replacement=replacements.get(item.id);
    if(replacement) {
      item.superseded=true;item.replacedBy=replacement.id;
      if(item.state==='waiting')item.state='cancelled';
      if(item.participation?.obligationId)replacement.participation={...item.participation,contributionKey:replacement.key,executionItemIds:undefined,blocked:undefined,handoffIssue:undefined,coordinationIssue:undefined,failure:undefined};
    } else if(item.state==='waiting') {
      item.after=remap(item.after);
      if(item.requestDependencies)item.requestDependencies=remap(item.requestDependencies);
      if(item.participation?.verificationTargets)item.participation.verificationTargets=remap(item.participation.verificationTargets);
    }
    if(item.participation?.executionItemIds)item.participation.executionItemIds=remap(item.participation.executionItemIds);
  }
  for(const obligation of p.obligations || []) {
    const touched=[...(obligation.contributionIds || []),...(obligation.executionItemIds || [])].some(id=>replacements.has(id));
    if(obligation.contributionIds)obligation.contributionIds=remap(obligation.contributionIds);
    if(obligation.executionItemIds)obligation.executionItemIds=remap(obligation.executionItemIds);
    if(obligation.itemId)obligation.itemId=replacements.get(obligation.itemId)?.id || obligation.itemId;
    if(touched&&obligation.state!=='cancelled'){obligation.state='pending';delete obligation.reason;}
  }
  p.dialogue!.blockedItems=p.dialogue!.blockedItems.filter(i=>!replacements.has(i.id));
  p.dialogue!.cycleItems=remap(p.dialogue!.cycleItems);
}
