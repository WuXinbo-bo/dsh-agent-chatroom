import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { TaskContextStore } from '../vendor/metacode/server/tasks/context.js';
import { TaskCollaborationStore } from '../vendor/metacode/server/tasks/collaboration.js';
import { registerTaskCollaborationRoutes } from '../vendor/metacode/server/tasks/collaborationRoutes.js';
import { groupRunState } from '../vendor/metacode/server/tasks/groupRunState.js';
import { createMessageReceiptIndex } from '../vendor/metacode/server/tasks/groupMessageReceipts.js';
import { createConversationExchange } from '../vendor/metacode/server/tasks/conversationRouting.js';
import { consumeGroupChatRouting, reconcileGroupChat } from '../vendor/metacode/server/tasks/groupChat.js';
import { addDialogueReply } from '../vendor/metacode/server/tasks/groupDialogue.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import type { TeamTurn } from '../vendor/metacode/server/tasks/teamActivity.js';
import type { TaskCollaboration, CollaborationSnapshot } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import { dispatchExpress } from '../src/host/express-transport.js';
import { Repository } from '../src/host/repository.js';
import { DshRuntime } from '../src/bridge/dsh/runtime.js';
import type { MemberRecord } from '../src/shared/contracts.js';
import type { Interactions } from '../src/bridge/dsh/interactions.js';

test('a native failure cannot resubscribe a member to the same peer publications every tick', () => {
  const sessions=['a','b'].map(id=>({id,title:id,engine:'codex',status:'idle',messages:[],pendingInputs:[]}) as unknown as Session);
  const state={taskContextId:'task',executionRoot:'/work',revision:0,instructions:[],participants:sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]})),decisions:[],reviewed:{}} as unknown as TaskCollaboration;
  const a=createConversationExchange(state,sessions,'你好呀',['a','b'],'hello',()=>false,[],true,true,true);
  const root=a.work!.items[0],routing={id:'route',sessionId:root.sessionId,workItemId:root.id,state:'done',nativeOutcome:'completed'} as TeamTurn;
  a.turns.push(routing);
  assert.equal(consumeGroupChatRouting(a,routing,root,JSON.stringify({members:['a','b'],followup:true,responsibilities:[]})).issue,undefined);
  for(const i of a.work!.items)i.state='done';
  const answer=addDialogueReply(a,'a','问候',{});answer.state='done';
  a.turns.push({id:'answer',sessionId:'a',workItemId:answer.id,state:'done',nativeOutcome:'completed',reply:{id:'reply-a',text:'你好！',version:'v'}} as TeamTurn);
  const failure=addDialogueReply(a,'b','阅读群消息',{optional:true,triggerIds:['reply-a']});failure.state='done';
  a.turns.push({id:'failed',sessionId:'b',workItemId:failure.id,state:'blocked',nativeOutcome:'failed',submittedAt:new Date().toISOString(),reason:'模型参数错误'} as TeamTurn);
  const count=a.work!.items.length;
  for(let n=0;n<10;n++)reconcileGroupChat(a,sessions,'/work',()=>({text:''}));
  assert.equal(a.work!.items.length,count,'failed calls require recovery, not a new optional invitation');
  assert.equal(a.state,'blocked');assert.equal(a.work!.conversation!.participation!.completion?.outcome,'incomplete');
  assert.equal(a.turns.find(t=>t.id==='answer')!.reply!.text,'你好！','a peer failure cannot erase an existing answer');
});

for(const natural of [true,false])test(`urgent stop bypasses an awaiting dispatch and closes ${natural?'natural':'direct'} pending inputs`, {timeout:5000}, async()=>{
  const root=mkdtempSync(join(tmpdir(),'multichat-stop-')),db=new DatabaseSync(':memory:');
  const store=new TaskContextStore(db),collaboration=new TaskCollaborationStore(db);
  const sessions=['a','b'].map(id=>({id,title:id,ownerUserId:'owner',workspaceId:'ws',engine:'codex',status:'idle',messages:[],pendingInputs:[],revision:1}) as unknown as Session);
  const task=store.ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','Stop');store.link(task.id,{kind:'session',id:'b',executionRoot:root},'owner','ws');
  const app=express();app.use(express.json());app.use((req,_res,next)=>{Object.assign(req,{authUser:{id:'owner',role:'owner'}});next();});
  let release!:()=>void,started!:()=>void,calls=0,ended=false;
  const waiting=new Promise<void>(r=>{release=r;}),began=new Promise<void>(r=>{started=r;});
  const scheduler=registerTaskCollaborationRoutes(app,{store,collaboration,sessionById:id=>sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>root,
    createConversation:async()=>{throw Error('unused');},publishWorkflowResult(){},changed(){},isRunning:()=>false,
    submit:async()=>{calls++;started();await waiting;},interruptInput:async()=>{release();return 'queued';},deferDispatch:true,wake(){},
    useRoomMessages:()=>true,useNaturalTeam:()=>natural,useAutonomousParticipation:()=>natural,useDialogueProtocol:()=>natural,useGroupChatProtocol:()=>natural});
  const base=`/api/task-contexts/${task.id}/collaboration`;
  collaboration.update(task.id,root,undefined,state=>{state.participants=sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]}));});
  try {
    const sent=await dispatchExpress(app,{path:base+'/instructions',method:'POST',body:{sessionId:'a',conversationEpoch:0,requestId:'stop-pending-input',text:'你好呀',recipients:['a','b'],mode:'queue',visibility:'group',teamMode:'auto',...(!natural?{responsePolicy:'each'}:{})}});
    assert.equal(sent.status,200,JSON.stringify(await sent.json()));
    const tick=scheduler.tick().then(()=>{ended=true;});await began;
    const snapshot=await (await dispatchExpress(app,{path:base+'?sessionId=a'})).json();
    assert.equal(ended,false);
    const scope=groupRunState(snapshot);
    const stop={sessionId:'a',requestId:'stop-current-group',conversationEpoch:0,revision:-1,activityIds:scope.activityIds,instructionIds:scope.instructionIds};
    const response=await dispatchExpress(app,{path:base+'/stop',method:'POST',body:stop});
    assert.equal(response.status,200,'stop does not wait behind the dispatch queue or depend on a streaming revision');
    await tick;await scheduler.tick();
    const state=collaboration.get(task.id,root);
    assert.equal(calls,1,'no second member may dispatch after the stop fence');
    if(natural){
      const a=state.conversation!.exchanges[0];assert.equal(a.state,'completed');assert.equal(a.turns[0].nativeOutcome,'cancelled');
      assert.ok(!a.work!.items.some(i=>i.state==='running'||i.state==='waiting'));
    }else assert.ok(state.instructions[0].deliveries.every(d=>d.receipt==='cancelled'));
    const after=await (await dispatchExpress(app,{path:base+'?sessionId=a'})).json();assert.equal(groupRunState(after).running,false);
    assert.ok(createMessageReceiptIndex(after)(after.instructions[0]).every(receipt=>receipt.state==='cancelled'),
      'the actual stop transaction also settles every addressed message receipt');
    await dispatchExpress(app,{path:base+'/instructions',method:'POST',body:{sessionId:'a',conversationEpoch:0,requestId:'new-after-the-stop',text:'新的问题',recipients:['a','b'],mode:'queue',visibility:'group',teamMode:'auto',...(!natural?{responsePolicy:'each'}:{})}});
    await dispatchExpress(app,{path:base+'/stop',method:'POST',body:stop});
    const fresh=collaboration.get(task.id,root);
    if(natural)assert.notEqual(fresh.conversation!.exchanges.at(-1)!.state,'completed','a retry of the old stop cannot cancel a new exchange');
    else assert.ok(fresh.instructions.at(-1)!.deliveries.every(d=>d.receipt==='queued'));
    const before=JSON.stringify(fresh);
    const stale=await dispatchExpress(app,{path:base+'/stop',method:'POST',body:{...stop,conversationEpoch:99}});
    assert.equal(stale.status,409);assert.equal(JSON.stringify(collaboration.get(task.id,root)),before);
  }finally{release();db.close();rmSync(root,{recursive:true,force:true});}
});

test('an exact stop during native open retires the prepared outbox before late submission', async()=>{
  const repo=new Repository(':memory:');
  const member={id:'member',generation:0,roomId:'room',nativeSessionId:'native',root:'/work',view:{messages:[],pendingInputs:[]}} as unknown as MemberRecord;
  let release!:(agent:Agent)=>void;
  const opening=new Promise<Agent>(r=>{release=r;});let followups=0;
  const runtime=new DshRuntime({} as Context,repo,()=>{},{} as Interactions,()=> '');
  runtime.open=async()=>opening;
  try {
    const pending=runtime.submit(member,'hello','queue','exact-request','reply');
    await Promise.resolve();
    assert.equal(repo.intent(member,'exact-request')?.state,'prepared');
    assert.equal(await runtime.interruptInput(member,'exact-request','finish'),'queued');
    release({followup:()=>{followups++;}} as unknown as Agent);
    await assert.rejects(pending,/已停止/);
    assert.equal(repo.intent(member,'exact-request')?.state,'cancelled');assert.equal(followups,0);
    await assert.rejects(runtime.submit(member,'hello','queue','exact-request','reply'),/已停止/);
  }finally{repo.close();}
});

test('scheduled recovery keeps stop available while paused and obsolete work does not',()=>{
  const a={id:'recovering',state:'blocked',work:{dispatchState:'running',items:[]},turns:[{state:'blocked',recovery:{status:'scheduled'}}]};
  const snapshot={activities:[],conversation:{exchanges:[a]},instructions:[],sessions:[]} as unknown as CollaborationSnapshot;
  assert.equal(groupRunState(snapshot).running,true);
  assert.ok(groupRunState(snapshot).activityIds.includes(a.id));
  a.turns[0].recovery.status='paused';assert.equal(groupRunState(snapshot).running,false);
  a.turns[0].recovery.status='waiting';assert.equal(groupRunState(snapshot).running,true);
  a.state='paused';assert.equal(groupRunState(snapshot).running,false);
  a.state='completed';assert.equal(groupRunState(snapshot).running,false);
});
