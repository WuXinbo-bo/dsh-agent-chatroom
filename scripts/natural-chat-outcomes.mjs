// Read-only evaluator facts. A quiet scheduler or satisfied duty array is not
// sufficient proof that the exchange reached the requested result.
export function exchangeOutcomeChecks(exchanges,{waiting=false,outcomes}={}) {
  if(![false,true,'allowed'].includes(waiting))throw Error('waiting must be false, true or allowed');
  const allowed=outcomes || ['answer_ready','responses_collected','execution_verified'];
  const byExchangeId=new Map(exchanges.map(exchange=>[exchange.id,exchange]));
  return exchanges.map(exchange=>{
    const work=exchange.work,p=work?.conversation?.participation,d=p?.dialogue;
    if(p?.phase==='superseded')return {id:exchange.id,disposition:'superseded',accepted:true};
    const current=id=>!work?.items.some(i=>i.id===id&&(i.superseded||i.state==='cancelled'));
    const blockers=(d?.blockedItems||[]).filter(b=>current(b.id));
    const coordinationIssues=(d?.coordinationIssues||[]).filter(b=>current(b.itemId));
    const unfinished=(p?.obligations||[]).filter(o=>!['satisfied','cancelled'].includes(o.state));
    const outcome=p?.completion?.outcome;
    const errors=[];
    if(blockers.length||coordinationIssues.length||d?.problem)errors.push('unresolved dialogue blocker');
    // A user can hold only the next contributions while leaving unrelated
    // dispatch open. Inspect the actual held work instead of requiring the
    // whole exchange to use the global paused/ready switch.
    const byId=new Map((work?.items||[]).map(i=>[i.id,i]));
    const waitsOnUser=(id,seen=new Set())=>{
      const item=byId.get(id);if(!item||item.superseded||item.state!=='waiting'||seen.has(id))return false;
      if(item.participation?.userGate==='held'||!item.participation?.userGate&&item.participation?.awaitUser&&d?.holdPlans)return true;
      const next=new Set(seen).add(id);
      return (item.after||[]).some(id=>waitsOnUser(id,next));
    };
    const heldContributions=unfinished.length>0&&unfinished.every(o=>{
      if(o.state!=='pending'||!o.contributionIds?.length)return false;
      const ids=new Set(o.contributionIds);
      for(const id of ids)for(const linked of byId.get(id)?.participation?.executionItemIds||[])ids.add(linked);
      if([...ids].some(id=>!byId.has(id)))return false;
      const pending=[...ids].map(id=>byId.get(id)).filter(i=>i.state!=='done');
      return pending.length>0&&pending.every(i=>waitsOnUser(i.id));
    });
    const active=exchange.turns?.some(t=>['sent','invited'].includes(t.state)&&t.submittedAt);
    const scopedWait=work?.dispatchState==='running'&&heldContributions&&!active;
    const expectedWait=waiting&&unfinished.length>0&&['ready','paused'].includes(exchange.state)
      &&(['ready','paused'].includes(work?.dispatchState)||scopedWait)&&(!outcome||outcome==='needs_input');
    if(unfinished.length&&!expectedWait)errors.push('unfinished contributions have no valid waiting state');
    const appliedControl=outcome==='control_applied'&&!unfinished.length&&d?.controlEffects?.length>0
      &&d.controlEffects.every(effect=>effect.target!==exchange.id&&byExchangeId.has(effect.target));
    const terminal=outcome==='control_applied'?appliedControl&&(!outcomes||allowed.includes(outcome)):allowed.includes(outcome);
    if(!expectedWait&&(exchange.state!=='completed'||!terminal))
      errors.push('exchange did not reach an expected terminal outcome');
    return {id:exchange.id,state:exchange.state,dispatchState:work?.dispatchState,outcome,
      unfinished:unfinished.length,blockers,coordinationIssues,scopedWait:Boolean(scopedWait),expectedWait:Boolean(expectedWait),accepted:!errors.length,errors};
  });
}

// Ordinary follow-up questions can create a new response when no earlier
// contribution was accepted. They must not duplicate an actual pending duty.
// This check uses recorded identities, never the wording of a user message.
export function contributionContinuationCheck(before,after,requestId,policy=true) {
  if(![true,'when-pending'].includes(policy))throw Error('continuation policy must be true or when-pending');
  if(policy==='when-pending'&&!before)return {policy,accepted:false,reason:'original before snapshot is unavailable'};
  const pending=(before?.conversation?.exchanges||[]).filter(e=>e.work?.conversation?.participation?.phase!=='superseded')
    .flatMap(e=>(e.work?.conversation?.participation?.obligations||[])
      .filter(o=>!['satisfied','cancelled'].includes(o.state)).map(o=>({exchangeId:e.id,sessionId:o.sessionId,obligationId:o.id})));
  const current=after.conversation?.exchanges.find(e=>e.id===requestId);
  const created=new Set((current?.work?.conversation?.participation?.obligations||[]).map(o=>o.sessionId));
  for(const turn of current?.turns||[])if(turn.state==='done'&&turn.reply?.text?.trim()
    &&current.work?.items.some(i=>i.id===turn.workItemId&&i.participation?.phase==='speak'))created.add(turn.sessionId);
  const duplicates=[...created].filter(id=>policy===true||pending.some(o=>o.sessionId===id));
  return {policy,pending,createdMembers:[...created],duplicateMembers:duplicates,accepted:!duplicates.length};
}
