/** DSH V5: associate user-required contributions with the existing work ledger. */
import type { TeamActivity } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import type { MemberResponsibility } from './groupParticipationTypes.js';

type Stage = NonNullable<MemberResponsibility['stages']>[number];
type Contribution = Stage & {member: string};

/** The original awaitUser request is retained; current controls override its gate. */
export function contributionWaitsForUser(a:TeamActivity,item:TeamWorkItem) {
  const p=item.participation;
  return p?.userGate ? p.userGate==='held' : Boolean(p?.awaitUser&&a.work?.conversation?.participation?.dialogue?.holdPlans);
}

/** A dependent contribution cannot turn a user-held prerequisite into running work. */
export function contributionWaitsOnUser(a:TeamActivity,item:TeamWorkItem,seen=new Set<string>()):boolean {
  if(contributionWaitsForUser(a,item))return true;
  if(seen.has(item.id))return false;
  seen.add(item.id);
  return item.after.some(id=>{
    const dependency=a.work!.items.find(i=>i.id===id);
    return dependency&&!contributionReady(a,id)&&contributionWaitsOnUser(a,dependency,seen);
  });
}

export function parseContributionStages(raw: unknown): Stage[] | undefined {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || !raw.length || raw.length > 16) throw Error('阶段需要1至16项真实贡献，普通回应无需 stages');
  return raw.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('贡献阶段需要对象');
    const s = value as Record<string, unknown>;
    if (typeof s.key !== 'string' || !/^[\w.-]{1,60}$/.test(s.key) || typeof s.task !== 'string' || !s.task.trim() || s.task.length > 4000)
      throw Error('贡献需要唯一短标识与明确任务');
    if (s.after !== undefined && (!Array.isArray(s.after) || s.after.length > 16 || s.after.some(v=>typeof v!=='string'))) throw Error('贡献依赖需引用实际贡献key');
    if (s.verifies !== undefined && (!Array.isArray(s.verifies) || s.verifies.length > 16 || s.verifies.some(v=>typeof v!=='string'))) throw Error('验收目标需引用实际执行贡献key');
    if (s.requirements !== undefined && (!Array.isArray(s.requirements) || !s.requirements.length || s.requirements.some(v=>!['response','research','execution'].includes(v)))) throw Error('贡献要求无效');
    if (s.awaitUser !== undefined && typeof s.awaitUser !== 'boolean') throw Error('等待用户的阶段状态无效');
    return {key:s.key,task:s.task.trim(),...(s.after ? {after:[...new Set(s.after as string[])]} : {}),
      ...(s.verifies ? {verifies:[...new Set(s.verifies as string[])]} : {}),
      ...(s.requirements ? {requirements:[...new Set(s.requirements)] as Stage['requirements']} : {}),...(s.awaitUser ? {awaitUser:true} : {})};
  });
}

/** Dependencies address actual contributions, including multiple stages by one member. */
export function contributionGraph(responsibilities: MemberResponsibility[]) {
  const nodes: Contribution[] = responsibilities.flatMap(r => (r.stages || [{key:`response-${r.sessionId}`,task:r.task || '完成用户交给本人的回应'}])
    .map(s=>({...s,member:r.sessionId,requirements:s.requirements || r.requirements,awaitUser:s.awaitUser ?? r.awaitUser})));
  if (nodes.length > 48 || new Set(nodes.map(s=>s.key)).size !== nodes.length) throw Error('贡献key须全局唯一，同时待办不超过48项');
  const byKey = new Map(nodes.map(n=>[n.key,n]));
  for(const responsibility of responsibilities) {
    if(responsibility.requirements.some(requirement=>!nodes.some(n=>n.member===responsibility.sessionId&&n.requirements?.includes(requirement))))
      throw Error('贡献阶段须覆盖本人已登记的全部工作要求，不能遗漏实际调查或执行');
  }
  // Old single-step member dependencies remain accepted, but expand to real work.
  const expand = (ref:string) => byKey.has(ref) ? [ref] : responsibilities.some(r=>r.sessionId===ref) ? nodes.filter(n=>n.member===ref).map(n=>n.key) : [];
  for (const node of nodes) {
    const assigned = responsibilities.find(r=>r.sessionId===node.member)!;
    for(const ref of node.verifies || []) {
      const target=byKey.get(ref);
      if(!target||!node.requirements?.includes('execution')||!target.requirements?.includes('execution')||target.member===node.member)
        throw Error('独立验收须由另一成员检查本次实际执行贡献');
    }
    node.after = [...new Set([...(node.after || []),...(node.verifies || []),...(assigned.after || [])].flatMap(ref=>{
      const keys=expand(ref); if(!keys.length)throw Error(`贡献依赖 ${ref} 不存在`); return keys;
    }))];
  }
  const visiting=new Set<string>(),visited=new Set<string>();
  const visit=(key:string) => {
    if(visiting.has(key))throw Error('贡献依赖不能循环；请依赖对方的具体前置成果，而非互等整项责任');
    if(visited.has(key))return;
    visiting.add(key);for(const ref of byKey.get(key)!.after || [])visit(ref);visiting.delete(key);visited.add(key);
  };
  for(const node of nodes)visit(node.key);
  return nodes;
}

export function scheduleContributions(a:TeamActivity) {
  const p=a.work!.conversation!.participation!;
  const graph=contributionGraph(p.admission?.responsibilities || []);
  const ids=new Map(graph.map(s=>[s.key,`${a.id}:response:${s.member}:contribution:${s.key}`]));
  for(const o of p.obligations || []) {
    if(o.contributionIds || o.state==='cancelled')continue;
    const own=graph.filter(s=>s.member===o.sessionId);
    o.contributionIds=own.map(s=>ids.get(s.key)!);o.itemId=o.contributionIds[0];
    for(const stage of own) a.work!.items.push({id:ids.get(stage.key)!,key:stage.key,sessionId:o.sessionId,instructionId:a.id,
      purpose:stage.task,kind:'work',access:'reply',scope:[],after:stage.after!.map(ref=>ids.get(ref)!),state:'waiting',
      participation:{phase:'speak',generation:p.generation,eventId:p.eventId,obligationId:o.id,contributionKey:stage.key,
        requirements:stage.requirements,awaitUser:stage.awaitUser,
        ...(stage.verifies?.length?{verificationTargets:stage.verifies.map(ref=>ids.get(ref)!)}:{})}});
  }
}

/** Resolve a handoff against accepted identities, never similarity of task text.
 * Explicit stages need their stable key. The old single-step responsibility
 * envelope has no stage key from the model, so retain its unambiguous binding. */
export function acceptedExecutionContribution(a:TeamActivity,key:string) {
  if((a.work?.conversation?.participation?.schemaVersion || 0)<5)return;
  const matches=a.work!.items.filter(i=>i.access==='reply'&&!i.superseded&&i.state!=='cancelled'
    &&i.participation?.contributionKey&&(i.id===key||i.participation.contributionKey===key)&&i.participation.requirements?.includes('execution'));
  if(matches.length>1)throw Error('已登记执行贡献标识不唯一，不能推断接收成员');
  return matches[0];
}

export function executionContribution(a:TeamActivity,source:TeamWorkItem,job:TeamWorkItem,constraintsOnly=false) {
  const p=a.work?.conversation?.participation;
  if(!p || p.schemaVersion<5 || job.access!=='execute')return;
  const items=a.work!.items;
  const original=source.participation?.feedbackFor ? items.find(i=>i.id===source.participation!.feedbackFor) : source;
  const current=original?.participation?.contributionKey ? original
    : items.find(i=>i.participation?.contributionKey&&i.participation.executionItemIds?.includes(original?.id || ''));
  const candidates=items.filter(i=>!i.superseded&&i.state!=='cancelled'&&i.sessionId===job.sessionId
    &&i.participation?.contributionKey&&i.participation.requirements?.includes('execution'));
  const exact=acceptedExecutionContribution(a,job.key);
  if(exact) {
    if(exact.sessionId!==job.sessionId)throw Error('已登记执行贡献属于另一位成员，不能在工程交接中改派');
    return exact;
  }
  if(current?.sessionId===job.sessionId)return current;
  if(!p.admission?.responsibilities.find(r=>r.sessionId===job.sessionId)?.stages
    &&candidates.length===1&&!candidates[0].participation!.executionItemIds?.length)return candidates[0];
  // Supplementary work must still respect an unambiguous user's wait. A
  // narrower, differently named check does not complete that contribution.
  if(constraintsOnly&&candidates.length===1)return candidates[0];
}

/** A contribution waits for its own execution results. Producer handoffs only
 * need to finish their input; they must not turn this relation into a cycle. */
export function validateContributionExecutionGraph(all:TeamWorkItem[],bindings:Map<string,string[]>,producer:TeamWorkItem) {
  const visiting=new Set<string>(),visited=new Set<string>();
  const visit=(id:string)=>{
    if(visiting.has(id))throw Error('工程交接与已登记贡献的前提形成循环，请保留原贡献顺序调整安排');
    if(visited.has(id))return;
    const item=all.find(i=>i.id===id);
    if(!item || item.superseded || item.state==='cancelled')return;
    // Actual results are immutable historical input to repair. Replacing an
    // implementation cannot make its earlier failed test wait for the repair.
    if(item.access==='execute'&&(item.id===producer.id || item.state==='done'&&item.executionResult)) {visited.add(id);return;}
    visiting.add(id);
    const linked=item.access==='reply'&&item.participation?.contributionKey
      ? [...(item.participation.executionItemIds || []),...(bindings.get(id) || [])]
        .filter(ref=>all.some(i=>i.id===ref&&i.sessionId===item.sessionId)) : [];
    const dependencies=item.requestDependencies || item.after;
    for(const ref of [...dependencies,...linked])visit(ref);
    visiting.delete(id);visited.add(id);
  };
  for(const item of all)visit(item.id);
}

export function contributionState(a:TeamActivity,item:TeamWorkItem):'pending'|'running'|'satisfied'|'failed' {
  const p=item.participation;
  if(item.superseded || item.state==='cancelled' || p?.blocked || p?.handoffIssue || p?.coordinationIssue)return 'failed';
  const linked=(p?.executionItemIds || []).map(id=>a.work!.items.find(i=>i.id===id));
  const jobs=linked.length ? linked : [item];
  const own=jobs.filter(i=>i?.sessionId===item.sessionId);
  const active=(i:TeamWorkItem|undefined)=>i && a.turns.some(t=>t.workItemId===i.id && (t.state==='sent'||t.state==='invited'&&t.submittedAt));
  if(own.some(active))return 'running';
  if(!own.length || own.some(i=>!i || i.superseded || i.state==='cancelled' || a.turns.some(t=>t.workItemId===i.id&&t.state==='blocked')))return 'failed';
  if(own.some(i=>i!.state!=='done'))return 'pending';
  if(own.some(i=>i!.participation?.blocked || i!.participation?.handoffIssue || i!.participation?.coordinationIssue))return 'failed';
  if(own.some(i=>!a.turns.some(t=>t.id===i!.resultTurnId&&t.state==='done'&&t.reply?.text.trim())))return 'failed';
  if(own.some(i=>i!.access==='execute' && (!i!.executionResult || i!.executionResult.status && i!.executionResult.status!=='passed')))return 'failed';
  const requirements=p?.requirements || [];
  if(requirements.includes('execution') && !own.some(i=>i!.access==='execute'&&i!.executionResult))return 'failed';
  if(requirements.includes('research') && !own.some(i=>i!.researchEvidence?.length))return 'failed';
  return 'satisfied';
}

/** A prose handoff is done, but its actual operation may still be pending. */
export function contributionReady(a:TeamActivity,id:string) {
  const item=a.work!.items.find(i=>i.id===id);
  return Boolean(item && (item.participation?.contributionKey ? contributionState(a,item)==='satisfied'
    // Actual terminal engineering results are valid input to diagnosis/repair,
    // including failed tests. They still cannot satisfy a required contribution.
    : item.state==='done'&&!item.participation?.blocked&&!item.participation?.handoffIssue
      && (item.access!=='execute'||Boolean(item.executionResult&&a.turns.some(t=>t.id===item.resultTurnId&&t.state==='done')))));
}
