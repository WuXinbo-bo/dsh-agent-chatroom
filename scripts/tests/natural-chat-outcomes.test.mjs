import assert from 'node:assert/strict';
import test from 'node:test';
import {contributionContinuationCheck,exchangeOutcomeChecks} from '../natural-chat-outcomes.mjs';

const fixture=()=>({id:'e',state:'completed',work:{dispatchState:'running',items:[{id:'duty',state:'done'}],conversation:{participation:{
  phase:'quiet',obligations:[{state:'satisfied'}],completion:{outcome:'execution_verified'},dialogue:{blockedItems:[],coordinationIssues:[]},
}}}});

test('satisfied obligations do not hide the real r49 blocked/incomplete terminal failure',()=>{
  const e=fixture(),p=e.work.conversation.participation;
  e.state='blocked';e.work.dispatchState='paused';p.completion.outcome='incomplete';
  p.dialogue.blockedItems.push({id:'duty',reason:'earlier handoff still blocked'});
  const c=exchangeOutcomeChecks([e])[0];
  assert.equal(c.unfinished,0);assert.equal(c.accepted,false);assert.equal(c.errors.length,2);
  // Inconsistent completed projection still fails on the unresolved real blocker.
  e.state='completed';p.completion.outcome='execution_verified';
  assert.equal(exchangeOutcomeChecks([e])[0].accepted,false);
  p.dialogue.blockedItems=[];assert.equal(exchangeOutcomeChecks([e])[0].accepted,true);
});

test('an explicit expected wait differs from a failed, missing or budget result',()=>{
  const e=fixture(),p=e.work.conversation.participation;
  e.state='ready';e.work.dispatchState='ready';p.obligations=[{state:'pending'}];delete p.completion;
  assert.equal(exchangeOutcomeChecks([e],{waiting:true})[0].accepted,true);
  assert.equal(exchangeOutcomeChecks([e])[0].accepted,false);
  for(const outcome of ['incomplete','budget']) {
    p.completion={outcome};assert.equal(exchangeOutcomeChecks([e],{waiting:true})[0].accepted,false);
  }
});

test('expected cancellation is explicit and superseded history cannot substitute for an unfinished current request',()=>{
  const cancelled=fixture();cancelled.work.conversation.participation.completion.outcome='cancelled';
  assert.equal(exchangeOutcomeChecks([cancelled])[0].accepted,false);
  assert.equal(exchangeOutcomeChecks([cancelled],{outcomes:['cancelled']})[0].accepted,true);
  const old=fixture();old.work.conversation.participation.phase='superseded';old.state='superseded';
  const current=fixture();delete current.work.conversation.participation.completion;
  const checks=exchangeOutcomeChecks([old,current]);assert.equal(checks[0].accepted,true);assert.equal(checks[1].accepted,false);
});

test('an allowed conversational wait accepts either settled history or a real pending stage, never a failure',()=>{
  const e=fixture(),p=e.work.conversation.participation;
  p.completion.outcome='responses_collected';
  assert.equal(exchangeOutcomeChecks([e],{waiting:'allowed'})[0].accepted,true);
  p.obligations=[{sessionId:'a',state:'pending'}];
  assert.equal(exchangeOutcomeChecks([e],{waiting:'allowed'})[0].accepted,false,'completed cannot hide an unfinished accepted contribution');
  e.state='ready';e.work.dispatchState='ready';delete p.completion;
  assert.equal(exchangeOutcomeChecks([e],{waiting:'allowed'})[0].accepted,true);
  assert.equal(exchangeOutcomeChecks([e])[0].accepted,false);
  for(const state of ['running','blocked','completed']) {
    e.state=state;assert.equal(exchangeOutcomeChecks([e],{waiting:'allowed'})[0].accepted,false);
  }
  e.state='paused';e.work.dispatchState='paused';
  for(const outcome of ['budget','incomplete','cancelled']) {
    p.completion={outcome};assert.equal(exchangeOutcomeChecks([e],{waiting:'allowed'})[0].accepted,false);
  }
  assert.throws(()=>exchangeOutcomeChecks([e],{waiting:'yes'}),/waiting/);
});

test('actual per-contribution holds can pause the remaining stages without freezing unrelated dispatch',()=>{
  const e=fixture(),p=e.work.conversation.participation;
  e.state='ready';delete p.completion;
  p.obligations=[{sessionId:'a',state:'pending',contributionIds:['done-a','held-a']},{sessionId:'b',state:'pending',contributionIds:['held-b']}];
  e.work.items=[{id:'done-a',state:'done'},{id:'held-a',state:'waiting',participation:{userGate:'held'}},{id:'held-b',state:'waiting',after:['held-a']}];
  const check=()=>exchangeOutcomeChecks([e],{waiting:true})[0];
  assert.equal(check().scopedWait,true);assert.equal(check().accepted,true);
  assert.equal(exchangeOutcomeChecks([e])[0].accepted,false,'a declared expected wait is still required');
  e.work.items[1].participation.userGate='released';assert.equal(check().accepted,false,'unheld pending work cannot masquerade as a user wait');
  e.work.items[1].participation.userGate='held';e.turns=[{state:'sent',submittedAt:'2026-12-11T00:00:00Z'}];
  assert.equal(check().accepted,false,'in-flight work has not settled into a wait');
  e.turns=[];e.work.items[2].state='cancelled';assert.equal(check().accepted,false,'cancelled required work is not a held contribution');
  e.work.items[2].state='waiting';p.obligations[1].state='failed';assert.equal(check().accepted,false);
  p.obligations[1].state='pending';p.obligations[1].contributionIds=['missing'];assert.equal(check().accepted,false);
});

test('a held actual execution is checked through its accepted contribution, including linked dependencies',()=>{
  const e=fixture(),p=e.work.conversation.participation;e.state='ready';delete p.completion;
  p.obligations=[{sessionId:'a',state:'pending',contributionIds:['handoff']}];
  e.work.items=[{id:'handoff',state:'done',participation:{executionItemIds:['run']}},{id:'run',state:'waiting',participation:{userGate:'held'}}];
  assert.equal(exchangeOutcomeChecks([e],{waiting:true})[0].accepted,true);
  e.work.items[1].participation.userGate='released';assert.equal(exchangeOutcomeChecks([e],{waiting:true})[0].accepted,false);
  e.work.items[1].after=['run'];assert.equal(exchangeOutcomeChecks([e],{waiting:true})[0].accepted,false,'a cycle cannot invent a user hold');
});

const sequence=(id,sessionId,state='pending')=>({conversation:{exchanges:[{id,turns:[],work:{items:[],conversation:{participation:{obligations:[{id:`${id}-duty`,sessionId,state}]}}}}]}});

test('a contextual follow-up can create a response only when it does not duplicate an already accepted pending duty',()=>{
  const settled=sequence('old','a','satisfied'),fresh=sequence('new','a','satisfied');
  const ordinary=contributionContinuationCheck(settled,fresh,'new','when-pending');
  assert.equal(ordinary.accepted,true);assert.deepEqual(ordinary.pending,[]);
  assert.equal(contributionContinuationCheck(settled,fresh,'new',true).accepted,false,'strict staged cases retain their original no-new-work requirement');
  const pending=sequence('old','a');
  assert.equal(contributionContinuationCheck(pending,fresh,'new','when-pending').accepted,false);
  assert.equal(contributionContinuationCheck(sequence('old','b'),fresh,'new','when-pending').accepted,true,'another member waiting does not prohibit a new follow-up');
  const continued=sequence('old','a','satisfied');
  continued.conversation.exchanges.push({id:'new',turns:[],work:{items:[],conversation:{participation:{obligations:[]}}}});
  assert.equal(contributionContinuationCheck(pending,continued,'new','when-pending').accepted,true);
  assert.equal(contributionContinuationCheck(pending,continued,'new',true).accepted,true);
  assert.equal(contributionContinuationCheck(undefined,fresh,'new','when-pending').accepted,false,'a missing original before-state is not proof of no prior duty');
});

test('continuation checks use actual member identity and keep frozen or superseded work out of the pending set',()=>{
  const before=sequence('old','a'),after=sequence('new','a','satisfied');
  before.conversation.exchanges[0].work.conversation.participation.phase='superseded';
  assert.equal(contributionContinuationCheck(before,after,'new','when-pending').accepted,true);
  delete before.conversation.exchanges[0].work.conversation.participation.phase;
  after.conversation.exchanges[0].work.conversation.participation.obligations=[];
  after.conversation.exchanges[0].turns=[{id:'t',sessionId:'a',state:'done',workItemId:'reply',reply:{text:'实际正文'}}];
  after.conversation.exchanges[0].work.items=[{id:'reply',participation:{phase:'speak'}}];
  assert.equal(contributionContinuationCheck(before,after,'new','when-pending').accepted,false,'public work cannot bypass the check by omitting its obligation');
  after.conversation.exchanges[0].work.items[0].participation.phase='observe';
  assert.equal(contributionContinuationCheck(before,after,'new','when-pending').accepted,true,'private reading is not a duplicate public contribution');
  assert.throws(()=>contributionContinuationCheck(before,after,'new','anything'),/policy/);
});

test('a control acknowledgement is terminal only with an applied effect on another evaluated exchange',()=>{
  const target=fixture(),control=fixture();
  control.id='control';
  const p=control.work.conversation.participation;
  p.obligations=[];p.completion.outcome='control_applied';
  const check=()=>exchangeOutcomeChecks([target,control]);
  assert.equal(check()[1].accepted,false);
  p.dialogue.controlEffects=[{target:control.id,action:'resume'}];
  assert.equal(check()[1].accepted,false);
  p.dialogue.controlEffects=[{target:target.id,action:'resume'}];
  assert.equal(check()[1].accepted,true);
  target.state='blocked';
  assert.deepEqual(check().map(c=>c.accepted),[false,true],'control does not stand in for the original task');
});
