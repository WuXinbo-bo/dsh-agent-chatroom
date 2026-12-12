import test from 'node:test';
import assert from 'node:assert/strict';
import {privateReception,turnSelection} from '../src/bridge/dsh/turn-reasoning.js';
import type {TeamActivity,TeamTurn} from '../vendor/metacode/server/tasks/teamActivity.js';

test('only a fresh private admission may opt into a supported intermediate effort',()=>{
  const a={work:{conversation:{inputMode:'queue',dialogues:[]},items:[
    {id:'routing',access:'reply',participation:{chatRouting:true}},
    {id:'chat',access:'reply',participation:{optional:true}},
    {id:'exec',access:'execute'},
  ]}} as unknown as TeamActivity;
  const t={workItemId:'routing',attempt:0} as TeamTurn;
  const original=Object.freeze({model:'model',provider:'provider',reasoningEffort:'high'});
  const select=(activity:TeamActivity,turn:TeamTurn)=>turnSelection(original,['medium','high'],privateReception(activity,turn),false);
  assert.equal(select(a,t).reasoningEffort,'medium');
  assert.equal(select(a,{...t,attempt:1}),original);
  for(const workItemId of ['chat','exec','unknown'])assert.equal(select(a,{...t,workItemId}),original);
  assert.equal(select({...a,steering:'changed'},t),original);
  a.work!.conversation!.inputMode='steer';assert.equal(select(a,t),original);
  a.work!.conversation!.inputMode='queue';a.work!.conversation!.dialogues=[{id:'pending'} as never];assert.equal(select(a,t),original);
  assert.equal(turnSelection(original,['high'],true,false),original);
  assert.equal(turnSelection(original,['low','high'],true,false),original);
  assert.equal(turnSelection(original,['high','medium'],true,true),original);
});
