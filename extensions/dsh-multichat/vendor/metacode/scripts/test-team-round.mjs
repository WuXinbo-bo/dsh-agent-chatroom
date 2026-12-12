import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { TaskContextStore } from '../server/tasks/context.ts';
import { TaskCollaborationStore } from '../server/tasks/collaboration.ts';
import { observeStep, planTeamRound, stepMutation } from '../server/tasks/teamRound.ts';
import { advanceTeamRounds } from '../server/tasks/teamDispatch.ts';
import { collaborationTimelineEntries } from '../server/tasks/collaborationTimeline.ts';
import { consumeCodexTurnEvents,runCodexSessionTurn } from '../server/engines/codex/events.ts';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mc-team-')), db=new DatabaseSync(':memory:');
try {
  const ids=['a','b'], goal='创建 `a.js` 返回 1\n创建 `b.js` 返回 2';
  const plan=planTeamRound(goal,ids,'auto',root,[]);
  assert.deepEqual(plan.steps.map(s=>s.after),[[],[],['0','1']]);assert.equal(planTeamRound('只讨论如何实现',ids,'auto',root,[]),undefined);
  assert.deepEqual(planTeamRound('修改 a.js 然后检查',ids,'deliver',root,[]).steps[0].scope,['a.js']);
  assert.throws(()=>planTeamRound(goal,ids,'auto',root,[{sessionId:'a',writeScope:['elsewhere']}]),/范围冲突/);
  const ctx=new TaskContextStore(db).ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','task');
  const store=new TaskCollaborationStore(db);store.update(ctx.id,root,0,s=>s.instructions.push({id:'i',text:goal,references:[],deliveries:ids.map(sessionId=>({sessionId,status:'pending'})),round:plan}));
  const sessions=ids.map(id=>({id,status:'completed',messages:[],pendingInputs:[]}));let deliveries=[];
  const advance=()=>advanceTeamRounds(store,ctx.id,root,sessions,()=>false,async(session,text,id)=>{deliveries.push({text,id});session.messages.push({role:'user',text,payload:{clientMutationId:id}})});
  await advance();assert.equal(deliveries.length,2);assert.equal(store.pendingRounds()[0].task,ctx.id);
  function settle(s,name){s.messages.push({id:name,role:'assistant',text:name},{role:'event',eventType:'turn.completed'});}
  settle(sessions[0],'writer-a'); fs.writeFileSync(path.join(root,'a.js'),'1'); settle(sessions[1],'writer-b'); fs.writeFileSync(path.join(root,'b.js'),'2');
  sessions[0].messages.push({role:'user',text:'private'},{role:'assistant',text:'SECRET_PRIVATE_MARKER'});
  await advance();assert.equal(deliveries.length,3); assert.ok(deliveries[2].text.includes('writer-a'));assert.ok(!deliveries[2].text.includes('SECRET_PRIVATE_MARKER'));assert.ok(deliveries[2].text.includes('"version"'));
  settle(sessions[1],'verified');await advance();await advance(); assert.equal(deliveries.length,3); assert.equal(store.get(ctx.id,root).instructions[0].round.state,'review');assert.deepEqual(store.pendingRounds(),[]);
  const feed=collaborationTimelineEntries(store.get(ctx.id,root),sessions);assert.equal(feed.filter(e=>e.kind==='instruction').length,1);assert.equal(feed.find(e=>e.message?.id==='verified').visibility,'group');assert.equal(feed.find(e=>e.message?.text==='SECRET_PRIVATE_MARKER').visibility,'private');
  assert.equal(observeStep({...sessions[0],messages:[sessions[0].messages[0],{role:'event',eventType:'turn.stopped'}]},deliveries[0].id,false).phase,'blocked');
  assert.notEqual(stepMutation(ctx.id,'i',plan.steps[1]),stepMutation(ctx.id,'i',plan.steps[2]));
  const ac=new AbortController();let started=0;const abandoned={async *[Symbol.asyncIterator](){started++;throw Error('must never enter');}};ac.abort();await assert.rejects(consumeCodexTurnEvents(abandoned,()=>{},{signal:ac.signal}),/abort/i);assert.equal(started,0);
  await assert.rejects(runCodexSessionTurn({signal:ac.signal,createThread(){throw Error('must never spawn');}}),/abort/i);
  console.log('Team rounds: scoped parallelism, dependency handoff, durable recovery, source isolation, awaiting acceptance and pre-aborted streams passed.');
} finally {db.close();fs.rmSync(root,{recursive:true,force:true});}
