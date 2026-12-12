import assert from 'node:assert/strict';
import test from 'node:test';
import {submittedDependencyChecks} from '../natural-chat-dependencies.mjs';

function fixture() {
  const items=['a','b'].flatMap(id=>[
    {id:`duty-${id}`,sessionId:id,access:'reply',state:'done',resultTurnId:`handoff-${id}`,
      participation:{contributionKey:id,requirements:['execution'],executionItemIds:[`write-${id}`]}},
    {id:`write-${id}`,sessionId:id,access:'execute',state:'done',resultTurnId:`result-${id}`,executionResult:{status:'passed'}},
  ]);
  items.push({id:'verify',sessionId:'c',access:'execute',after:['duty-a','write-a','duty-b'],requestDependencies:['write-a','duty-a','duty-b'],participation:{phase:'speak'}});
  const turns=items.filter(i=>i.resultTurnId).map(i=>({id:i.resultTurnId,state:'done',reply:{id:`message-${i.id}`,text:'实际内容'}}));
  const timeline={entries:turns.map(t=>({presentation:{kind:'reply'},message:{id:t.reply.id,createdAt:'2026-01-01T00:00:01Z'}}))};
  const input={workItemId:'verify',submittedAt:'2026-01-01T00:00:02Z',inputContextEvidence:['message-write-a','message-write-b']};
  return {exchange:{work:{items},turns},input,timeline};
}

test('an engineering dependency checks both actual results and deduplicates native and contribution references',()=>{
  const f=fixture(),checks=submittedDependencyChecks(f.exchange,f.input,f.timeline);
  assert.deepEqual(checks.map(c=>c.resultWorkItem),['write-a','write-b']);
  assert.ok(checks.every(c=>c.realResultBeforeSubmission&&c.presentInContext&&c.acceptedOutcome));
  assert.ok(checks.every(c=>c.contextEvidenceSource==='exact-input'));
});

test('a handoff message cannot substitute for an actual result or the exact submitted context',()=>{
  const f=fixture();f.input.inputContextEvidence=['message-duty-a','message-duty-b'];
  assert.ok(submittedDependencyChecks(f.exchange,f.input,f.timeline).every(c=>!c.presentInContext));
  f.exchange.work.items.find(i=>i.id==='write-b').state='waiting';
  assert.equal(submittedDependencyChecks(f.exchange,f.input,f.timeline)[1].realResultBeforeSubmission,false);
});

test('later results and failed required execution remain failures while an explicit repair may read a failed result',()=>{
  const f=fixture();f.timeline.entries.find(e=>e.message.id==='message-write-a').message.createdAt='2026-01-01T00:00:03Z';
  f.exchange.work.items.find(i=>i.id==='write-b').executionResult.status='failed';
  let checks=submittedDependencyChecks(f.exchange,f.input,f.timeline);
  assert.equal(checks[0].realResultBeforeSubmission,false);assert.equal(checks[1].acceptedOutcome,false);
  // A diagnostic dependency consumes failure; it does not fulfill the original duty.
  f.exchange.work.items.find(i=>i.id==='verify').requestDependencies=['write-b'];
  checks=submittedDependencyChecks(f.exchange,f.input,f.timeline);
  assert.equal(checks[0].executionStatus,'failed');assert.equal(checks[0].acceptedOutcome,true);
});

test('a producer handoff is not a dependency on the same execution and another member cannot fulfill the duty',()=>{
  const f=fixture(),job=f.exchange.work.items.find(i=>i.id==='write-a');
  Object.assign(job,{after:['duty-a'],requestDependencies:[],participation:{phase:'speak'}});
  assert.deepEqual(submittedDependencyChecks(f.exchange,{...f.input,workItemId:job.id},f.timeline),[]);
  f.exchange.work.items.find(i=>i.id==='duty-b').participation.executionItemIds=['write-a'];
  assert.equal(submittedDependencyChecks(f.exchange,f.input,f.timeline).find(c=>c.resultWorkItem==='duty-b').acceptedOutcome,false);
});
