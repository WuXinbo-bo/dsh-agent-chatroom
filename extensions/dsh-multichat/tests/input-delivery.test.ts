import assert from 'node:assert/strict';
import test from 'node:test';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-session';
import { deliverGroupInput, interruptGroupInput, STEERING_CANCEL_REASON } from '../src/bridge/dsh/input-delivery.js';
import { projectDshEvents, statusFromProjection } from '../src/bridge/dsh/event-projection.js';
import { observeNativeTurn } from '../vendor/metacode/server/engines/turnLifecycle.js';
import { advanceRoomDeliveries } from '../vendor/metacode/server/tasks/roomDelivery.js';
import type { TaskCollaborationStore } from '../vendor/metacode/server/tasks/collaboration.js';
import type { CollaborationInstruction, TaskCollaboration } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';

const message=(id:string):UserMessage=>({id:id as UserMessage['id'],role:'user',source:{kind:'user'},content:[{type:'text',text:id}]});
function agentFixture(status:'running'|'idle'='running') {
  const nextTurn=[message('queued-a'),message('queued-b')],nextStep=[message('tool-context')];
  const cancelled:unknown[]=[];
  const agent={status,inbox:{nextTurn,nextStep,remove:(id:string)=>{for(const list of [nextTurn,nextStep]){const i=list.findIndex(m=>m.id===id);if(i>=0)list.splice(i,1);}},splice:(_target:string,start:number,count:number,inserted:UserMessage[])=>nextTurn.splice(start,count,...inserted)},
    cancel:(cause:unknown,options:unknown)=>cancelled.push({cause,options}),followup:(input:UserMessage)=>nextTurn.push(input)};
  return {agent:agent as unknown as Pick<Agent,'status'|'cancel'|'followup'|'inbox'>,nextTurn,nextStep,cancelled};
}

test('steer aborts the active turn, promotes one replacement and preserves all pending work',()=>{
  const f=agentFixture();
  deliverGroupInput(f.agent,message('steer'),'steer');
  assert.deepEqual(f.cancelled,[{cause:{kind:'hook',reason:STEERING_CANCEL_REASON},options:{keepInbox:true}}]);
  assert.deepEqual(f.nextTurn.map(v=>v.id),['steer','queued-a','queued-b']);
  assert.deepEqual(f.nextStep.map(v=>v.id),['tool-context']);
});

test('durable interruption targets an exact active or queued group input and survives a late repeat',()=>{
  const f=agentFixture();
  assert.equal(interruptGroupInput(f.agent,'old',new Set(['old']),'steer'),'active');
  assert.deepEqual(f.cancelled,[{cause:{kind:'hook',reason:STEERING_CANCEL_REASON},options:{keepInbox:true}}]);
  assert.equal(interruptGroupInput(f.agent,'old',new Set(['new']),'steer'),'absent');
  assert.equal(f.cancelled.length,1,'a later active contribution is never stopped by the old effect');
  f.nextTurn.push({...message('pending-group'),source:{kind:'dsh-multichat',requestId:'pending'} as UserMessage['source']});
  assert.equal(interruptGroupInput(f.agent,'pending',new Set(['new']),'finish'),'queued');
  assert.deepEqual(f.nextTurn.map(m=>m.id),['queued-a','queued-b']);
  assert.equal(f.cancelled.length,1);assert.equal(f.nextStep.length,1);
  assert.equal(interruptGroupInput(f.agent,'new',new Set(['new']),'finish'),'active');
  assert.deepEqual(f.cancelled.at(-1),{cause:{kind:'user'},options:{keepInbox:true}});
});

test('queue does not abort or reorder and idle steering opens an ordinary fresh turn',()=>{
  for(const [status,mode] of [['running','queue'],['idle','steer']] as const){
    const f=agentFixture(status);deliverGroupInput(f.agent,message('new'),mode);
    assert.equal(f.cancelled.length,0);
    assert.deepEqual(f.nextTurn.map(v=>v.id),['queued-a','queued-b','new']);
  }
});

function instruction(id:string,mode:'queue'|'steer',policy:'each'|'one'='each',ids=['a']):CollaborationInstruction {
  return {id,text:id,mode,responsePolicy:policy,visibility:'group',references:[],fingerprint:id,createdAt:new Date(0).toISOString(),
    deliveries:ids.map(sessionId=>({sessionId,status:'pending',receipt:'queued'}))};
}
function roomFixture(instructions:CollaborationInstruction[]) {
  let state={schemaVersion:1,taskContextId:'task',executionRoot:'/workspace',revision:0,instructions,participants:[],decisions:[],reviewed:{}} as TaskCollaboration;
  const store={get:()=>structuredClone(state),update:(_task:string,_root:string,_revision:unknown,mutate:(state:TaskCollaboration)=>void)=>{
    const next=structuredClone(state);mutate(next);state=next;return structuredClone(next);
  }} as unknown as TaskCollaborationStore;
  const sessions=['a','b'].map(id=>({id,engine:'dsh',status:'running',messages:[],pendingInputs:[],conversationEpoch:0}) as unknown as Session);
  const calls:{id:string;text:string;key:string;mode:'queue'|'steer'}[]=[];
  const submit=async(s:Session,text:string,key:string,mode:'queue'|'steer')=>{calls.push({id:s.id,text,key,mode});};
  return {store,sessions,calls,submit,state:()=>state,advance:(busy:(id:string)=>boolean)=>advanceRoomDeliveries(store,'task','/workspace',sessions,busy,submit)};
}

test('busy each deliveries honor steer immediately while ordinary messages remain queued',async()=>{
  const f=roomFixture([instruction('ordinary','queue'),instruction('guide','steer')]);
  f.sessions[0].pendingInputs=[{clientMutationId:'prior-queued'}] as Session['pendingInputs'];
  await f.advance(()=>true);
  assert.deepEqual(f.calls.map(v=>[v.text,v.mode]),[['guide','steer']]);
  assert.equal(f.state().instructions[0].deliveries[0].receipt,'queued');
  assert.equal(f.state().instructions[1].deliveries[0].receipt,'running');
  await f.advance(()=>true);
  assert.equal(f.calls.length,1,'a running receipt is reconciled, never submitted twice');
  assert.equal(f.sessions[0].pendingInputs.length,1);
});

test('one-answer steering prefers an idle recipient and selects only one when everybody is busy',async()=>{
  for(const idle of [true,false]){
    const f=roomFixture([instruction('guide','steer','one',['a','b'])]);
    await f.advance(id=>!idle || id==='a');
    assert.equal(f.calls.length,1);assert.equal(f.calls[0].id,idle?'b':'a');
    assert.equal(f.calls[0].mode,'steer');
    assert.equal(f.state().instructions[0].deliveries.filter(v=>v.receipt==='cancelled').length,1);
  }
});

test('steering does not consume or fail the ordinary obligation behind it',async()=>{
  const f=roomFixture([instruction('ordinary','queue'),instruction('guide','steer')]);
  await f.advance(()=>false);
  assert.deepEqual(f.calls.map(v=>v.text),['guide']);
  const key=f.calls[0].key;
  f.sessions[0].messages=projectDshEvents([
    {seq:1,time:1,type:'turn/start',data:{turn:1}},
    {seq:2,time:2,type:'user/message',data:{id:'guide-input',source:{kind:'dsh-multichat',requestId:key},content:[{type:'text',text:'guide'}]}},
    {seq:3,time:3,type:'assistant/message',data:{message:{id:'guide-reply',content:[{type:'text',text:'done'}]}}},
    {seq:4,time:4,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ],'native');
  f.sessions[0].status='completed';
  await f.advance(()=>false);
  assert.deepEqual(f.calls.map(v=>v.text),['guide','ordinary']);
  assert.equal(f.state().instructions[1].deliveries[0].receipt,'replied');
});

test('only the bridge steering cancellation projects as interrupted and never as a completed reply',async()=>{
  const key='old-key',f=roomFixture([{...instruction('old','queue'),deliveries:[{sessionId:'a',status:'pending',receipt:'running',turnId:key}]}]);
  // Use the same request identity the source scheduler derives for this input.
  const { collaborationDeliveryId }=await import('../vendor/metacode/server/tasks/collaborationIdentity.js');
  const mutation=collaborationDeliveryId('task','old','a');
  f.sessions[0].messages=projectDshEvents([
    {seq:1,time:1,type:'turn/start',data:{turn:1}},
    {seq:2,time:2,type:'user/message',data:{id:'old-input',source:{kind:'dsh-multichat',requestId:mutation},content:[{type:'text',text:'old'}]}},
    {seq:3,time:3,type:'assistant/message',data:{message:{id:'partial',content:[{type:'text',text:'unfinished'}]},interrupted:true}},
    {seq:4,time:4,type:'turn/end',data:{turn:1,reason:{kind:'aborted',reason:{kind:'hook',reason:STEERING_CANCEL_REASON}}}},
  ],'native');
  f.sessions[0].status=statusFromProjection(f.sessions[0].messages,false);
  assert.equal(f.sessions[0].status,'interrupted');
  assert.equal(observeNativeTurn(f.sessions[0],mutation,false).outcome,'interrupted');
  await f.advance(()=>false);
  const d=f.state().instructions[0].deliveries[0];
  assert.equal(d.receipt,'failed');assert.equal(d.nativeOutcome,'interrupted');
  assert.match(d.error!,/已中断/);assert.equal(d.replyMessageId,undefined);assert.equal(f.calls.length,0);
  f.store.update('task','/workspace',undefined,state=>Object.assign(state.instructions[0].deliveries[0],{
    nativeOutcome:'unknown',error:'旧版待核对',inputVersion:'cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4',
  }));
  await f.advance(()=>false);
  assert.equal(f.state().instructions[0].deliveries[0].nativeOutcome,'interrupted','new durable negative evidence also resolves a previously uncertain receipt');
  assert.match(f.state().instructions[0].deliveries[0].error!,/已中断/);
  assert.equal(f.calls.length,0,'reconciliation never replays the interrupted request');
  const stopped=projectDshEvents([{seq:1,time:1,type:'turn/end',data:{reason:{kind:'aborted',reason:{kind:'user'}}}}],'native');
  assert.equal(stopped[0].eventType,'turn.stopped');
});


test('an explicitly selected single public reply gets recent public context and the verified quote in one input',async()=>{
  const at=(n:number)=>new Date(n).toISOString();
  const message={...instruction('reference-follow-up','queue','one'),createdAt:at(3)};
  message.references=[{id:'ref',kind:'message',messageId:'quote',sessionId:'b',version:'v',excerpt:'SOURCE_QUOTE',label:'原话'}];
  const context=(id:string,n:number,visibility:'group'|'private'):CollaborationInstruction=>({...instruction(id,'queue'),
    responsePolicy:undefined,createdAt:at(n),visibility,deliveries:[{sessionId:'a',status:'delivered',receipt:'recorded'}]});
  const f=roomFixture([context('PUBLIC_PREVIOUS',1,'group'),context('PRIVATE_PREVIOUS',2,'private'),message,context('PUBLIC_FUTURE',4,'group')]);
  await f.advance(()=>false);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].id,'a');
  assert.match(f.calls[0].text,/PUBLIC_PREVIOUS/);
  assert.match(f.calls[0].text,/SOURCE_QUOTE/);
  assert.doesNotMatch(f.calls[0].text,/PRIVATE_PREVIOUS|PUBLIC_FUTURE/);
  assert.ok(f.calls[0].text.endsWith('reference-follow-up'));
});
