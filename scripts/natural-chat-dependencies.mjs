// Read-only acceptance evidence. A prose handoff is not an execution result.
// Keep this independent of the product scheduler's completion calculation.
export function submittedDependencyChecks(exchange,turn,timeline) {
  const items=exchange.work?.items||[],item=items.find(i=>i.id===turn.workItemId);
  if(!turn.submittedAt||item?.participation?.phase!=='speak')return [];
  // An execution's producer barrier only waits for its handoff. The saved
  // request dependencies name the results that actual execution must consume.
  const references=item.access==='execute' ? item.requestDependencies??item.after : item.after;
  const required=new Map();
  for(const id of new Set(references||[])) {
    const source=items.find(i=>i.id===id);
    if(!source?.participation?.contributionKey&&source?.access!=='execute')continue;
    const contribution=source.access==='reply'&&source.participation?.contributionKey;
    const linked=contribution&&(source.participation.executionItemIds||[])
      .map(ref=>items.find(i=>i.id===ref)).filter(job=>job?.sessionId===source.sessionId);
    const targets=linked?.length?linked:[source];
    for(const target of targets) {
      const row=required.get(target.id)||{target,sources:[],needsSuccessfulExecution:false};
      row.sources.push(id);
      row.needsSuccessfulExecution ||= Boolean(contribution&&source.participation.requirements?.includes('execution'));
      required.set(target.id,row);
    }
  }
  const inputEvidence=turn.inputContextEvidence??item.participation.contextEvidence;
  return [...required.values()].map(({target,sources,needsSuccessfulExecution})=>{
    const result=exchange.turns.find(t=>t.id===target.resultTurnId);
    const entry=timeline.entries.find(e=>e.message?.id===result?.reply?.id&&e.presentation?.kind==='reply');
    const receivedAt=entry?.message?.createdAt||entry?.createdAt;
    return {contribution:item.id,prerequisites:sources,resultWorkItem:target.id,resultId:result?.reply?.id,
      executionStatus:target.executionResult?.status,
      realResultBeforeSubmission:Boolean(target.state==='done'&&result?.state==='done'&&result.reply?.text?.trim()
        &&receivedAt&&Date.parse(receivedAt)<=Date.parse(turn.submittedAt)),
      acceptedOutcome:!needsSuccessfulExecution||Boolean(target.access==='execute'&&target.executionResult
        &&(!target.executionResult.status||target.executionResult.status==='passed')),
      contextEvidenceSource:turn.inputContextEvidence?'exact-input':'legacy-work-item',
      presentInContext:Boolean(result?.reply?.id&&inputEvidence?.includes(result.reply.id))};
  });
}
