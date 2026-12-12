import assert from 'node:assert/strict';
import test from 'node:test';
import { projectDshEvents, statusFromProjection } from '../src/bridge/dsh/event-projection.js';
import { observeNativeTurn } from '../vendor/metacode/server/engines/turnLifecycle.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import type { DshEvent } from '../src/shared/contracts.js';

test('receipts require the exact durable request and explicit turn end', () => {
  const events: DshEvent[] = [
    {seq: 0, time: 1, type: 'turn/start', data: {turn: 1}},
    {seq: 1, time: 2, type: 'user/message', data: {id: 'in-1', content: [{type: 'text', text: 'question'}], source: {kind: 'dsh-multichat', requestId: 'request-1'}}},
    {seq: 2, time: 3, type: 'assistant/message', data: {message: {id: 'answer-1', content: [{type: 'text', text: 'All done.'}]}}},
  ];
  const view = {id: 'member', engine: 'dsh', messages: projectDshEvents(events, 'native'), status: 'idle'} as Session;
  assert.equal(observeNativeTurn(view, 'request-1', false).outcome, 'unknown');
  events.push({seq: 3, time: 4, type: 'turn/end', data: {reason: {kind: 'completed'}}});
  view.messages = projectDshEvents(events, 'native'); view.status = statusFromProjection(view.messages, false);
  assert.equal(observeNativeTurn(view, 'request-1', false).outcome, 'completed');
  assert.equal(observeNativeTurn(view, 'another-request', false).outcome, 'unknown');
});
test('truncation and unknown events cannot become successful turns', () => {
  const out = projectDshEvents([{seq: 0, time: 1, type: 'turn/end', data: {reason: {kind: 'max-tokens'}}}, {seq: 1, time: 2, type: 'future/event', data: {value: 'retained'}}], 'native');
  assert.equal((out[0].activityDetail as {stopReason: string}).stopReason, 'max_tokens');
  assert.deepEqual(out[1].payload, {dshSeq: 1, nativeEvent: 'future/event', data: {value: 'retained'}});
});

test('injected DSH user-role context cannot split a group receipt or leak as personal chat', () => {
  const events:DshEvent[]=[
    {seq:0,time:1,type:'turn/start',data:{turn:1}},
    {seq:1,time:2,type:'user/message',data:{id:'input',content:[{type:'text',text:'用户的问题'}],source:{kind:'dsh-multichat',requestId:'request'}}},
    ...['agent-instructions','runtime-context','skill-catalog','time-context','dsh-multichat-context','future-injection'].map((kind,i)=>({seq:i+2,time:i+3,type:'user/message',data:{id:`injected-${i}`,content:[{type:'text',text:'内部上下文，不是用户发言'}],source:{kind}}})),
    {seq:8,time:10,type:'assistant/message',data:{turn:1,step:1,message:{id:'answer',content:[{type:'text',text:'实际回答'}]}}},
    {seq:9,time:11,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ];
  const messages=projectDshEvents(events,'native');
  assert.deepEqual(messages.filter(m=>m.role==='user').map(m=>m.id),['input']);
  assert.ok(!JSON.stringify(messages).includes('内部上下文'));
  const session={id:'member',engine:'dsh',messages,status:'completed'} as Session;
  assert.equal(observeNativeTurn(session,'request',false).reply?.id,'answer');
  assert.equal(observeNativeTurn(session,'request',false).outcome,'completed');
});

test('a following turn start belongs to its admitted input, without hiding unclaimed continuations',()=>{
  for(const kind of ['completed','aborted'] as const){
    const events:DshEvent[]=[
      {seq:1,time:1,type:'turn/start',data:{turn:1}},
      {seq:2,time:2,type:'user/message',data:{id:'first',source:{kind:'dsh-multichat',requestId:'first-request'},content:[{type:'text',text:'first'}]}},
      {seq:3,time:3,type:'assistant/message',data:{message:{id:'first-reply',content:[{type:'text',text:'first answer'}]}}},
      {seq:4,time:4,type:'turn/end',data:{turn:1,reason:{kind,reason:{kind:'hook',reason:'dsh-multichat:steer'}}}},
      {seq:5,time:5,type:'turn/start',data:{turn:2}},
      {seq:6,time:6,type:'user/message',data:{id:'second',source:{kind:'dsh-multichat',requestId:'second-request'},content:[{type:'text',text:'second'}]}},
      {seq:7,time:7,type:'assistant/message',data:{message:{id:'second-reply',content:[{type:'text',text:'second answer'}]}}},
      {seq:8,time:8,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}},
    ];
    const session={id:'member',engine:'dsh',status:'completed',messages:projectDshEvents(events,'native')} as Session;
    const first=observeNativeTurn(session,'first-request',false);
    assert.equal(first.outcome,kind==='completed'?'completed':'interrupted');
    assert.equal(first.reply?.id,'first-reply');
    assert.equal(observeNativeTurn(session,'second-request',false).reply?.id,'second-reply');
    session.messages=projectDshEvents(events.slice(0,5),'native');
    assert.equal(observeNativeTurn(session,'first-request',false).outcome,'unknown','a start without an admitted following input is still uncertain');
    session.messages=projectDshEvents(events,'native');
    delete session.messages.find(v=>v.id==='second')!.turnRunId;
    assert.equal(observeNativeTurn(session,'first-request',false).outcome,'unknown','do not infer a run boundary from prose or position alone');
  }
});
