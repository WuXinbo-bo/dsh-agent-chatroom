import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {registerTaskCollaborationRoutes} from '../vendor/metacode/server/tasks/collaborationRoutes.js';
import {dispatchExpress} from '../src/host/express-transport.js';
import assert from 'node:assert/strict';
import {Repository} from '../src/host/repository.js';
import {GroupRecovery} from '../src/host/group-recovery.js';
import {RecoveryCooldown} from '../src/bridge/dsh/recovery-cooldown.js';
import {classifyRecoveryFailure,recoveryDelay} from '../src/bridge/dsh/recovery-policy.js';
import type {DshRuntime} from '../src/bridge/dsh/runtime.js';
import type {MemberRecord} from '../src/shared/contracts.js';
import {TaskCollaborationStore} from '../vendor/metacode/server/tasks/collaboration.js';
import {TaskContextStore} from '../vendor/metacode/server/tasks/context.js';
import {createConversationExchange} from '../vendor/metacode/server/tasks/conversationRouting.js';
import {consumeGroupChatRouting} from '../vendor/metacode/server/tasks/groupChat.js';
import {advanceTeamWork} from '../vendor/metacode/server/tasks/teamWorkDispatch.js';
import type {Session} from '../vendor/metacode/server/workbench/types.js';
import type {TeamTurn} from '../vendor/metacode/server/tasks/teamActivity.js';

async function fixture(file=':memory:'){
  const repo=new Repository(file),contexts=new TaskContextStore(repo.db),store=new TaskCollaborationStore(repo.db),root='/recovery-project';
  const task=contexts.ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','群').id;
  let now=Date.now();const sends:string[]=[],reconciles:string[]=[];
  const sessions=['a','b'].map(id=>({id,title:id,engine:'codex',ownerUserId:'owner',workspaceId:'ws',messages:[],pendingInputs:[],status:'idle',revision:1}) as unknown as Session);
  const room={id:'room',taskId:task,root,anchorId:'a',memberIds:['a','b'],title:'群',createdAt:new Date(now).toISOString()};repo.saveRoom(room);
  for(const view of sessions)repo.saveMember({id:view.id,roomId:'room',nativeSessionId:'native-'+view.id,root,permission:'reply',configuration:{},generation:0,nativeEpoch:0,nativeState:'persisted',view});
  store.update(task,root,undefined,state=>{
    state.participants=sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]}));
    state.instructions.push({id:'message',text:'两位都回答一下吧',mode:'queue',visibility:'group',references:[],fingerprint:'message',createdAt:new Date(now).toISOString(),deliveries:[],exchangeId:'message'});
    const a=createConversationExchange(state,sessions,state.instructions[0].text,['a','b'],'message',()=>false,[],true,true,true);
    state.conversation={schemaVersion:1,exchanges:[a]};
    const first=a.work!.items[0],routing={id:'routing',sessionId:first.sessionId,workItemId:first.id,state:'done',nativeOutcome:'completed'} as TeamTurn;a.turns.push(routing);
    assert.equal(consumeGroupChatRouting(a,routing,first,JSON.stringify({members:['a','b'],exclusive:true,followup:false,responsibilities:sessions.map(s=>({member:s.id,requirements:['response']}))})).issue,undefined);
  });
  const current=()=>store.get(task,root).conversation!.exchanges[0];
  await advanceTeamWork(store,task,root,current(),sessions,()=>false,async(s,text,key)=>{
    const intent=repo.prepare(repo.members.get(s.id)!,key,text,'queue','reply');intent.failure=classifyRecoveryFailure({name:'SessionAlreadyOwnedError'},now);repo.saveIntent(intent);throw Object.assign(Error('occupied'),{name:'SessionAlreadyOwnedError'});
  });
  const runtime={running:()=>false,reconcileInput:async(member:MemberRecord,key:string)=>{reconciles.push(key);return repo.intent(member,key);}};
  const submit=async(member:MemberRecord,intent:ReturnType<Repository['prepare']>)=>{sends.push(intent.requestId);intent.state='accepted';repo.saveIntent(intent);};
  const recovery=new GroupRecovery(repo,store,runtime as unknown as DshRuntime,submit,()=>{},()=>false,()=>now,()=>0.5);
  return {repo,store,root,task,sessions,recovery,sends,reconciles,runtime,submit,current,
    tick:async()=>{recovery.advance();await recovery.whenIdle();},later:(ms=1000)=>{now+=ms;},
    turn:(id='a')=>current().turns.findLast(t=>t.sessionId===id&&t.id!=='routing')!,
    edit:(fn:(a:ReturnType<typeof current>)=>void)=>store.update(task,root,undefined,state=>fn(state.conversation!.exchanges[0])),
    close:async()=>{await recovery.dispose();repo.close();}};
}

test('structured classification ignores message wording and respects native retry-after',()=>{
  assert.equal(classifyRecoveryFailure(Error('SessionAlreadyOwnedError 429 原生失败')).code,'unknown');
  assert.equal(classifyRecoveryFailure({name:'SessionAlreadyOwnedError'}).code,'session-owned');
  assert.equal(classifyRecoveryFailure({failure:{code:'AUTH',status:401}}).retryable,false);
  assert.equal(classifyRecoveryFailure({failure:{code:'RATE_LIMIT',status:429,providerRetryAfterMs:60_000}}).code,'rate-limit');
  for(const code of ['TRANSPORT','TIMEOUT'])assert.equal(classifyRecoveryFailure({code}).code,'connection');
  assert.equal(classifyRecoveryFailure({code:'SERVER'}).retryable,true);
  for(const code of ['QUOTA','ACCOUNT_QUOTA','INVALID_REQUEST','INVALID_CREDENTIAL','UNSUPPORTED_REASONING_EFFORT'])assert.equal(classifyRecoveryFailure({code}).code,'configuration');
  assert.ok(recoveryDelay(1,classifyRecoveryFailure({status:429,providerRetryAfterMs:60_000}),()=>0)>=60_000);
});

test('two prepared failures recover their original inputs concurrently, preserving work identities',async()=>{
  const f=await fixture();try{
    const keys=['a','b'].map(id=>f.turn(id).mutationId),items=['a','b'].map(id=>f.turn(id).workItemId);
    await f.tick();assert.equal(f.sends.length,0);f.later();await f.tick();
    assert.deepEqual(f.sends.sort(),keys.sort());assert.equal(f.current().turns.length,3);
    assert.deepEqual(['a','b'].map(id=>f.turn(id).workItemId),items);
    assert.ok(['a','b'].every(id=>f.turn(id).state==='sent'&&f.turn(id).nativeDelivery?.state==='accepted'));
  }finally{await f.close();}
});

test('unknown delivery is reconciled but never supplemented just because its input was not found',async()=>{
  const f=await fixture();try{
    const intent=f.repo.intent(f.repo.members.get('a')!,f.turn().mutationId)!;intent.state='unknown';f.repo.saveIntent(intent);
    await f.tick();f.later();await f.tick();
    assert.ok(f.reconciles.includes(intent.requestId));assert.ok(!f.sends.includes(intent.requestId));
    assert.equal(f.turn().nativeDelivery?.state,'unknown');assert.equal(f.turn().recovery?.status,'waiting');
  }finally{await f.close();}
});

test('late accepted input follows its original native work and does not resend',async()=>{
  const f=await fixture();try{
    const member=f.repo.members.get('a')!,key=f.turn().mutationId;
    f.runtime.reconcileInput=async(m,k)=>{const intent=f.repo.intent(m,k)!;if(m.id==='a'){intent.state='accepted';f.repo.saveIntent(intent);member.view.pendingInputs.push({id:'native',clientMutationId:k} as never);}return intent;};
    await f.tick();f.later();await f.tick();
    assert.equal(f.turn().state,'sent');assert.ok(!f.sends.includes(key));
  }finally{await f.close();}
});

test('successful peers remain untouched when recovering only a failed member',async()=>{
  const f=await fixture();try{
    f.edit(a=>{const t=a.turns.find(t=>t.sessionId==='a'&&t.id!=='routing')!;t.state='done';t.nativeOutcome='completed';t.reply={id:'answer',text:'已经完成',version:'v'};a.work!.items.find(i=>i.id===t.workItemId)!.state='done';});
    const before=JSON.stringify(f.turn('a'));
    await f.tick();f.later();await f.tick();
    assert.equal(f.sends.length,1);assert.equal(f.sends[0],f.turn('b').mutationId);assert.equal(JSON.stringify(f.turn('a')),before);
  }finally{await f.close();}
});

test('stop during reconciliation fences a late recovery before any supplemental native input',async()=>{
  const f=await fixture();let release!:()=>void;const waiting=new Promise<void>(r=>{release=r;});
  try{
    f.runtime.reconcileInput=async(m,k)=>{await waiting;return f.repo.intent(m,k);};
    await f.tick();f.later();f.recovery.advance();
    f.edit(a=>{a.state='completed';a.work!.dispatchState='paused';});release();await f.recovery.whenIdle();
    assert.equal(f.sends.length,0);assert.equal(f.current().state,'completed');
  }finally{release();await f.close();}
});

test('configuration errors wait for settings/manual recovery instead of automatic model retries',async()=>{
  const f=await fixture();try{
    for(const id of ['a','b']){const member=f.repo.members.get(id)!,intent=f.repo.intent(member,f.turn(id).mutationId)!;intent.failure=classifyRecoveryFailure({status:401});f.repo.saveIntent(intent);}
    await f.tick();f.later(300_000);await f.tick();assert.equal(f.sends.length,0);assert.equal(f.turn().recovery?.status,'configuration');
    f.recovery.configurationChanged();await f.tick();assert.equal(f.sends.length,2);
  }finally{await f.close();}
});

test('exhausted native retries pause automatically but an explicit new cycle can retry a confirmed reply failure',async()=>{
  const f=await fixture();try{
    const member=f.repo.members.get('a')!,key=f.turn().mutationId,intent=f.repo.intent(member,key)!;
    intent.state='accepted';intent.nativeRetries=3;intent.failure=classifyRecoveryFailure({code:'ECONNRESET'});f.repo.saveIntent(intent);
    f.edit(a=>{a.turns.find(t=>t.mutationId===key)!.nativeOutcome='failed';});
    await f.tick();f.later();await f.tick();assert.equal(f.turn().recovery?.status,'paused');assert.ok(!f.sends.includes(key));
    const total=f.turn().recovery!.totalAttempts;f.recovery.request(member,f.turn().id);await f.tick();
    assert.equal(f.turn().state,'rejected');assert.equal(f.turn().recovery?.cycle,2);assert.ok(f.turn().recovery!.totalAttempts>total);
    assert.equal(f.current().work!.items.find(i=>i.id===f.turn().workItemId)!.state,'waiting');
  }finally{await f.close();}
});

test('provider Retry-After survives a manual recovery request',async()=>{
  const f=await fixture();try{
    const member=f.repo.members.get('a')!,intent=f.repo.intent(member,f.turn().mutationId)!;intent.failure=classifyRecoveryFailure({status:429,providerRetryAfterMs:60_000});f.repo.saveIntent(intent);
    await f.tick();f.recovery.request(member,f.turn().id);await f.tick();assert.equal(f.sends.length,0);assert.equal(f.turn().recovery?.status,'waiting');
    f.later(61_000);await f.tick();assert.ok(f.sends.includes(intent.requestId));
  }finally{await f.close();}
});

test('known executed work has a continuation exit and cannot be directly replayed',async()=>{
  const f=await fixture();try{
    const member=f.repo.members.get('a')!,intent=f.repo.intent(member,f.turn().mutationId)!;intent.state='accepted';f.repo.saveIntent(intent);
    f.edit(a=>{const t=a.turns.find(t=>t.id===f.turn().id)!;t.nativeOutcome='failed';a.work!.items.find(i=>i.id===t.workItemId)!.access='execute';});
    await f.tick();f.later();await f.tick();assert.ok(!f.sends.includes(intent.requestId));assert.deepEqual(f.turn().recovery?.actions,['continue-work','record']);
  }finally{await f.close();}
});

test('half-open cooldown probes one actual pending request and keeps other models concurrent',async()=>{
  const repo=new Repository(':memory:'),cooldown=new RecoveryCooldown(repo),signal=new AbortController();
  try{
    repo.saveOperation('recovery:cooldown:broken',{until:Date.now()-1,failures:1});
    const probe=await cooldown.acquire('broken',signal.signal);let second=false;
    const waiting=cooldown.acquire('broken',signal.signal).then(release=>{second=true;return release;});
    await cooldown.acquire('healthy',signal.signal);assert.equal(second,false);probe(true);await waiting;assert.equal(second,true);
    repo.saveOperation('recovery:cooldown:broken',{until:Date.now()+60_000});
    const blocked=cooldown.acquire('broken',signal.signal);signal.abort();await assert.rejects(blocked);
  }finally{repo.close();}
});


test('a followed attempt that fails again re-enters recovery with the same bounded budget',async()=>{
  const f=await fixture();try{
    await f.tick();f.later();await f.tick();
    assert.equal(f.turn().state,'sent');assert.equal(f.turn().recovery?.status,'checking');
    const member=f.repo.members.get('a')!,intent=f.repo.intent(member,f.turn().mutationId)!;
    intent.failure=classifyRecoveryFailure({code:'ECONNRESET'});f.repo.saveIntent(intent);
    f.edit(a=>{const t=a.turns.find(t=>t.id===f.turn().id)!;t.state='blocked';t.nativeOutcome='failed';});
    const attempts=f.turn().recovery!.attempts;
    await f.tick();assert.equal(f.turn().recovery?.status,'scheduled');assert.ok(f.turn().recovery?.nextAttemptAt);
    assert.equal(f.turn().recovery?.attempts,attempts);
    f.later(10_000);await f.tick();assert.equal(f.turn().state,'rejected');
    assert.equal(f.turn().recovery?.attempts,attempts+1);
  }finally{await f.close();}
});


test('the authenticated recovery route deduplicates a manual cycle and resumes the original input',async()=>{
  const f=await fixture();try{
    await f.tick();const member=f.repo.members.get('a')!,turn=f.turn();let commands=0;
    const app=express();app.use(express.json());app.use((req,_res,next)=>{Object.assign(req,{authUser:{id:'owner',role:'owner'}});next();});
    registerTaskCollaborationRoutes(app,{store:new TaskContextStore(f.repo.db),collaboration:f.store,
      sessionById:id=>f.sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>f.root,
      createConversation:async()=>{throw Error('unused');},publishWorkflowResult(){},changed(){},isRunning:()=>false,
      submit:async()=>{throw Error('recovery uses original submit');},deferDispatch:true,wake(){},
      recoverInput:(s,id,version)=>{commands++;f.recovery.request(f.repo.members.get(s.id)!,id,version);}});
    const path=`/api/task-contexts/${f.task}/collaboration/recover-input`,body={sessionId:member.id,turnId:turn.id,activityId:f.current().id,activityVersion:f.current().version,requestId:'recover-exact-original-input'};
    const first=await dispatchExpress(app,{path,method:'POST',body});assert.equal(first.status,200,JSON.stringify(await first.json()));
    const second=await dispatchExpress(app,{path,method:'POST',body});assert.equal(second.status,200);assert.equal(commands,1);
    await f.tick();assert.equal(f.turn().state,'sent');assert.equal(f.sends.filter(key=>key===turn.mutationId).length,1);
    assert.equal(f.turn().recovery?.cycle,2);
  }finally{await f.close();}
});


test('a member configuration change wakes only that members configuration recovery',async()=>{
  const f=await fixture();try{
    for(const id of ['a','b']){const intent=f.repo.intent(f.repo.members.get(id)!,f.turn(id).mutationId)!;intent.failure=classifyRecoveryFailure({code:'INVALID_CREDENTIAL'});f.repo.saveIntent(intent);}
    await f.tick();f.recovery.configurationChanged('b');await f.tick();
    assert.deepEqual(f.sends,[f.turn('b').mutationId]);assert.equal(f.turn('a').recovery?.status,'configuration');
  }finally{await f.close();}
});


test('restart retains scheduled recovery and resumes exact prepared requests once',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'dsh-recovery-restart-')),f=await fixture(join(dir,'ledger.sqlite'));
  let repo:Repository|undefined,recovery:GroupRecovery|undefined;
  try{
    await f.tick();const keys=['a','b'].map(id=>f.turn(id).mutationId);await f.close();
    repo=new Repository(join(dir,'ledger.sqlite'));const store=new TaskCollaborationStore(repo.db),sent:string[]=[];
    const runtime={running:()=>false,reconcileInput:async(m:MemberRecord,k:string)=>repo!.intent(m,k)};
    recovery=new GroupRecovery(repo,store,runtime as unknown as DshRuntime,async(m,intent)=>{sent.push(intent.requestId);intent.state='accepted';repo!.saveIntent(intent);},()=>{},()=>false,()=>Date.now()+20_000);
    recovery.advance();await recovery.whenIdle();recovery.advance();await recovery.whenIdle();
    assert.deepEqual(sent.sort(),keys.sort());
    const a=store.get(f.task,f.root).conversation!.exchanges[0];
    assert.equal(a.turns.length,3);assert.ok(a.turns.filter(t=>t.id!=='routing').every(t=>t.state==='sent'));
  }finally{await recovery?.dispose();if(repo)repo.close();else await f.close();rmSync(dir,{recursive:true,force:true});}
});
