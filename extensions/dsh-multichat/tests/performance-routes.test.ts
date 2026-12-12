import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {TaskContextStore} from '../vendor/metacode/server/tasks/context.js';
import {TaskCollaborationStore} from '../vendor/metacode/server/tasks/collaboration.js';
import {registerTaskCollaborationRoutes} from '../vendor/metacode/server/tasks/collaborationRoutes.js';
import {dispatchExpress} from '../src/host/express-transport.js';
import type {Session} from '../vendor/metacode/server/workbench/types.js';
import {createConversationExchange} from '../vendor/metacode/server/tasks/conversationRouting.js';

test('saved acknowledgments precede native dispatch; bootstrap retains epochs, pagination and versions',async()=>{
  const root=mkdtempSync(join(tmpdir(),'multichat-performance-')),db=new DatabaseSync(':memory:');
  const store=new TaskContextStore(db),collaboration=new TaskCollaborationStore(db);
  const sessions=['one','two'].map(id=>({id,engine:'codex',ownerUserId:'owner',workspaceId:'ws',title:id,status:'idle',revision:1,updatedAt:new Date().toISOString(),messages:[],pendingInputs:[]}) as unknown as Session);
  const task=store.ensure({kind:'session',id:'one',executionRoot:root},'owner','ws','Project');store.link(task.id,{kind:'session',id:'two',executionRoot:root},'owner','ws');
  let wake=0,submitted=0;
  const app=express();app.use(express.json());app.use((req,_res,next)=>{Object.assign(req,{authUser:{id:'owner',role:'owner'}});next();});
  const scheduler=registerTaskCollaborationRoutes(app,{store,collaboration,sessionById:(id,owner)=>owner==='owner'?sessions.find(s=>s.id===id):undefined,workflowById:()=>null,executionRootForSession:()=>root,createConversation:async()=>{throw Error('unused');},publishWorkflowResult(){},changed(){},isRunning:()=>false,submit:async()=>{submitted++;},deferDispatch:true,wake:()=>wake++,useRoomMessages:()=>true});
  const base=`/api/task-contexts/${task.id}/collaboration`;
  const request={sessionId:'one',conversationEpoch:0,requestId:'performance-saved-input',text:'Hello',recipients:['one','two'],responsePolicy:'each',teamMode:'auto',mode:'queue',visibility:'group'};
  try{
    const response=await dispatchExpress(app,{path:base+'/instructions',method:'POST',body:request});
    assert.equal(response.status,200);assert.equal(submitted,0);assert.equal(wake,1);
    assert.equal(collaboration.get(task.id,root).instructions.length,1,'accepted input is already durable');
    await dispatchExpress(app,{path:base+'/instructions',method:'POST',body:request});assert.equal(submitted,0,'a retry also returns without waiting for native admission');
    const initial=await (await dispatchExpress(app,{path:base+'/bootstrap?sessionId=one'})).json();
    assert.equal(initial.snapshot.conversationEpoch || 0,initial.timeline.conversationEpoch);assert.ok(initial.timeline.entries.some((row:{id:string})=>row.id.includes(request.requestId)));
    const unchanged=await (await dispatchExpress(app,{path:base+`/bootstrap?sessionId=one&since=${initial.timeline.version}`})).json();
    assert.equal(unchanged.timeline.unchanged,true);assert.equal(unchanged.snapshot.taskContextId,task.id);
    collaboration.update(task.id,root,undefined,state=>{
      state.participants=sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]}));
      const exchange=createConversationExchange(state,sessions,'stored history',['one','two'],'history',()=>false,[],true,true,true);
      exchange.state='completed';exchange.work!.items[0].state='done';exchange.work!.conversation!.participation!.phase='quiet';
      exchange.work!.priorContext='historical model input '.repeat(12000);
      state.conversation={schemaVersion:1,exchanges:[exchange]};
    });
    const full=await (await dispatchExpress(app,{path:base+'/bootstrap?sessionId=one'})).json();
    const retained=`&stateRevision=${full.snapshot.revision}&stateEpoch=${full.snapshot.conversationEpoch||0}`;
    sessions[0].status='running';sessions[0].revision++;
    const incremental=await (await dispatchExpress(app,{path:base+`/bootstrap?sessionId=one&since=${full.timeline.version}${retained}`})).json();
    assert.equal(incremental.retainedState,true);
    assert.equal(incremental.snapshot.conversation,undefined,'stream refreshes need not retransmit unchanged execution history');
    assert.equal(incremental.snapshot.sessions[0].status,'running','native state still refreshes independently of the ledger revision');
    assert.deepEqual(incremental.snapshot.instructions,full.snapshot.instructions,'receipts and recovery facts are still projected');
    assert.ok(JSON.stringify(incremental).length<JSON.stringify(full).length/5,'large saved context is not paid again for a native update');
    const durable=await (await dispatchExpress(app,{path:base+'?sessionId=one'})).json();
    assert.equal(durable.conversation.exchanges[0].work.priorContext,full.snapshot.conversation.exchanges[0].work.priorContext,'full inspection and the durable ledger remain intact');
    const wrongEpoch=await (await dispatchExpress(app,{path:base+`/bootstrap?sessionId=one&stateRevision=${full.snapshot.revision}&stateEpoch=999`})).json();
    assert.ok(wrongEpoch.snapshot.conversation);assert.equal(wrongEpoch.retainedState,undefined);
    collaboration.update(task.id,root,undefined,state=>{state.conversation!.exchanges[0].state='paused';});
    const changed=await (await dispatchExpress(app,{path:base+`/bootstrap?sessionId=one${retained}`})).json();
    assert.equal(changed.retainedState,undefined);assert.equal(changed.snapshot.conversation.exchanges[0].state,'paused','a durable edit always sends the new execution state');
    await scheduler.tick();assert.equal(submitted,2,'the existing scheduler independently dispatches both recipients');
  }finally{db.close();rmSync(root,{recursive:true,force:true});}
});

test('new natural input dispatches without reopening every completed exchange',async()=>{
  const root=mkdtempSync(join(tmpdir(),'multichat-closed-history-')),db=new DatabaseSync(':memory:');
  const store=new TaskContextStore(db),collaboration=new TaskCollaborationStore(db);
  const sessions=['one','two'].map(id=>({id,engine:'codex',ownerUserId:'owner',workspaceId:'ws',title:id,status:'idle',revision:1,updatedAt:new Date().toISOString(),messages:[],pendingInputs:[]}) as unknown as Session);
  const task=store.ensure({kind:'session',id:'one',executionRoot:root},'owner','ws','History');store.link(task.id,{kind:'session',id:'two',executionRoot:root},'owner','ws');
  const app=express();app.use(express.json());app.use((req,_res,next)=>{Object.assign(req,{authUser:{id:'owner',role:'owner'}});next();});
  const submitted:string[]=[];
  const scheduler=registerTaskCollaborationRoutes(app,{store,collaboration,sessionById:id=>sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>root,createConversation:async()=>{throw Error('unused');},publishWorkflowResult(){},changed(){},isRunning:()=>false,submit:async(s)=>{submitted.push(s.id);},deferDispatch:true,wake(){},useRoomMessages:()=>true,useNaturalTeam:()=>true,useAutonomousParticipation:()=>true,useDialogueProtocol:()=>true,useGroupChatProtocol:()=>true});
  try {
    collaboration.update(task.id,root,undefined,state=>{
      state.participants=sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]}));
      const closed=createConversationExchange(state,sessions,'old completed input',['one','two'],'closed',()=>false,[],true,true,true);
      closed.state='completed';closed.work!.items[0].state='done';closed.work!.conversation!.participation!.phase='quiet';
      state.conversation={schemaVersion:1,exchanges:Array.from({length:120},(_,index)=>({...structuredClone(closed),id:`history-${index}`}))};
    });
    const response=await dispatchExpress(app,{path:`/api/task-contexts/${task.id}/collaboration/instructions`,method:'POST',body:{sessionId:'one',requestId:'new-natural-history-input',text:'两位，晚上好。',recipients:['one','two'],teamMode:'auto',mode:'queue',visibility:'group'}});
    assert.equal(response.status,200);
    const get=collaboration.get.bind(collaboration);let reads=0;
    collaboration.get=(...args)=>{reads++;return get(...args);};
    await scheduler.tick();
    assert.equal(submitted.length,1,'the new request reaches private admission');
    assert.ok(reads<30,`completed history must not multiply full-ledger reads: ${reads}`);
    assert.equal(get(task.id,root).conversation!.exchanges.filter(e=>e.id.startsWith('history-')&&e.state==='completed').length,120);
  }finally{db.close();rmSync(root,{recursive:true,force:true});}
});
