/** Explicit persisted-state fixture, not a production feature flag.
 * Existing v1/v2 recovery suites must still exercise exchanges created before
 * private request admission existed. New-entry behavior has its own HTTP suite.
 * Transport in these suites is an in-memory recorder, never a real model. */
export function restoreLegacyGroupExchange(exchange, version = 2) {
  const p = exchange?.work?.conversation?.participation;
  if (!p?.admission) return [];
  const itemId = p.admission.itemId;
  const removed = exchange.turns.filter(t=>t.workItemId===itemId);
  exchange.turns = exchange.turns.filter(t=>t.workItemId!==itemId);
  exchange.metrics.calls -= removed.filter(t=>t.submittedAt).length;
  exchange.work.items = exchange.work.items.filter(i=>i.id!==itemId);
  delete p.admission; p.phase='observe'; p.schemaVersion=version;
  for (const m of exchange.members) exchange.work.items.push({
    id:`${exchange.id}:observe:${p.generation}:${m.sessionId}`,key:`observe-${p.generation}-${m.sessionId}`,
    sessionId:m.sessionId,instructionId:exchange.id,purpose:'历史版本的本人参与判断',
    kind:'work',access:'reply',scope:[],after:[],state:'waiting',
    participation:{phase:'observe',generation:p.generation,eventId:p.eventId}
  });
  return removed.map(t=>({sessionId:t.sessionId,key:t.mutationId}));
}
