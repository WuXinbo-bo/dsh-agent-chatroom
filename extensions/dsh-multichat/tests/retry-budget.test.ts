import assert from 'node:assert/strict';
import test from 'node:test';
import { apply as installNativeRetry } from '@deepseek-ai/dsh-llm-retry';
import type { Context } from '@deepseek-ai/cordis';
import { enforceGroupRetryBudget, GROUP_RETRY_LIMIT_REASON } from '../src/bridge/dsh/retry-budget.js';
import { projectDshEvents } from '../src/bridge/dsh/event-projection.js';
import type { DshEvent } from '../src/shared/contracts.js';

test('only a valid over-budget retry ends as failure; user cancellation remains a stop',()=>{
  const cancelled:unknown[]=[];
  const agent={cancel:(...args:unknown[])=>{cancelled.push(args);}};
  for(const retry of [undefined,NaN,'4',0,1,2,3,3.5])assert.equal(enforceGroupRetryBudget(agent,{type:'llm/retry',data:{retry}} as DshEvent),false);
  assert.equal(enforceGroupRetryBudget(agent,{type:'llm/retry',data:{retry:4}} as DshEvent),true);
  assert.equal(cancelled.length,1);
  const events=(reason:unknown)=>projectDshEvents([{seq:1,time:1,type:'turn/end',data:{reason:{kind:'aborted',reason}}}],'native');
  assert.equal(events({kind:'hook',reason:GROUP_RETRY_LIMIT_REASON})[0].eventType,'turn.failed');
  assert.match(events({kind:'hook',reason:GROUP_RETRY_LIMIT_REASON})[0].text,/3 次自动重试后已停止/);
  assert.equal(events({kind:'user'})[0].eventType,'turn.stopped');
});

test('the installed native always-retry executor aborts its wait before a fourth request retry', {timeout:5000}, async()=>{
  let projection:any,listener:any,dispose:any,state:unknown={};const control=new AbortController();const events:DshEvent[]=[];
  const ctx={sessionProjections:{register:(p:unknown)=>{projection=p;},stateOf:()=>state},
    on:(_name:string,callback:unknown)=>{listener=callback;return ()=>{};},effect:(setup:()=>unknown)=>{dispose=setup();},logger:{warn(){}}} as unknown as Context;
  installNativeRetry(ctx,{}, {random:()=>0});
  const agent={cancel:()=>control.abort(),session:{append:(type:string,data:unknown)=>{
    const event={seq:events.length,time:Date.now(),type,data};events.push(event);state=projection.apply(state,event);
    enforceGroupRetryBudget(agent,event as DshEvent);
  }}};
  const payload={agent,turn:1,step:1,provider:'local-test',failure:{code:'PI_AI_ERROR'},signal:control.signal,
    retryPolicy:{mode:'always',initialDelayMs:1,maxDelayMs:1,jitterRatio:0}};
  try {
    for(let n=0;n<3;n++)assert.deepEqual(await listener(payload,async()=>undefined),{kind:'retry'});
    assert.equal(await listener(payload,async()=>undefined),undefined);
    assert.equal(control.signal.aborted,true);
    assert.equal(events.filter(e=>e.type==='llm/retry-started').length,3,'the cancelled backoff never announces another attempt');
  }finally{await dispose();}
});
