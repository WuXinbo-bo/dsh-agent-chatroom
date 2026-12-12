import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { TaskContextStore } from '../server/tasks/context.ts';
import { TaskCollaborationStore } from '../server/tasks/collaboration.ts';
import { advanceTeamActivities } from '../server/tasks/teamActivityDispatch.ts';
import { applyTeamCommand, inviteTeamTurn } from '../server/tasks/teamActivity.ts';
import { consumeTeamWorkReply, planTeamWork, readyTeamWork, teamWorkPrompt, detectTeamWorkCommand } from '../server/tasks/teamWork.ts';
import { teamInputPermission } from '../server/tasks/teamPermissions.ts';
import { collaborationTimelineEntries } from '../server/tasks/collaborationTimeline.ts';
import { registerTaskCollaborationRoutes } from '../server/tasks/collaborationRoutes.ts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'mc-team-work-')),db=new DatabaseSync(':memory:');
const contexts=new TaskContextStore(db),store=new TaskCollaborationStore(db);
const members=['a','b','c'].map((sessionId,i)=>({sessionId,label:['设计员','开发员','验证员'][i],permission:'full',writeScope:[]}));
const sessions=members.map(p=>({id:p.sessionId,engine:p.sessionId==='c'?'claude':'codex',title:p.label,ownerUserId:'owner',status:'idle',revision:0,messages:[],pendingInputs:[]}));
const ctx=contexts.ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','持续工作群');
for(const m of members.slice(1))contexts.link(ctx.id,{kind:'session',id:m.sessionId,executionRoot:root},'owner','ws');
let calls=[],inflight=new Set(),seq=0;
const update=(requests=[],extra={})=>`<team_update>${JSON.stringify({requests,done:true,...extra})}</team_update>`;
const call=(id)=>calls.filter(c=>c.id===id).at(-1);
function finish(id,text){const s=sessions.find(s=>s.id===id);s.messages.push({id:`reply-${++seq}`,role:'assistant',text,createdAt:new Date().toISOString()},{id:`done-${++seq}`,role:'event',eventType:'turn.completed',text:'done',createdAt:new Date().toISOString()});s.status='completed';inflight.delete(id);}
async function submit(s,prompt,key){assert.ok(!calls.some(c=>c.key===key),'duplicate invocation');calls.push({id:s.id,prompt,key});s.status='running';inflight.add(s.id);s.messages.push({id:`input-${++seq}`,role:'user',text:prompt,payload:{clientMutationId:key},createdAt:new Date().toISOString()});}
const advance=()=>advanceTeamActivities(store,ctx.id,root,sessions,id=>inflight.has(id),submit);
const current=()=>store.get(ctx.id,root).activities.at(-1);
function start(text='一起把导出方案做好，按真实结果继续配合',ids=['a','b','c']){
  calls=[];inflight.clear();sessions.forEach(s=>{s.messages=[];s.status='idle';});
  const a=planTeamWork(text,ids,members,`activity-${++seq}`);
  store.update(ctx.id,root,undefined,s=>{s.participants=structuredClone(members);s.activities=[a];s.instructions=[{id:`user-${seq}`,activityId:a.id,text,visibility:'group',references:[],deliveries:ids.map(sessionId=>({sessionId,status:'delivered'})),createdAt:new Date().toISOString()}];});
  return a;
}
try{
  for(const text of ['一起想个办法','做一个辩论测试','一起修好保存按钮','帮我对照这两个方案，再继续完善']){
    const a=planTeamWork(text,['a','b'],members,'no-roles');assert.equal(a.kind,'work');assert.ok(a.members.every(m=>!m.role));assert.equal(a.moderatorId,undefined);
  }
  assert.equal(planTeamWork('分别给我一个意见',['a','b'],members,'broadcast'),undefined);
  assert.equal(planTeamWork('请读取项目并修好按钮',['b'],members,'direct-execution').work.coordinatorId,'b','directed execution uses the same durable scheduler');
  assert.equal(planTeamWork('分别读取项目再互证',['a','b'],members,'real-work').kind,'work');
  start('你们先不要开始，只回复明白。之后一起完成导出。');await advance();
  assert.equal(calls.length,3);assert.ok(calls.every(c=>teamInputPermission(store.get(ctx.id,root),c.id,c.key)==='reply'));
  ['a','b','c'].forEach(id=>finish(id,'明白'));await advance();assert.equal(current().state,'ready');
  store.update(ctx.id,root,undefined,s=>applyTeamCommand(s.activities[0],'start','开始','start-once'));await advance();
  assert.equal(calls.at(-1).id,'a');
  finish('a','两项独立意见，完成后验证员核对。'+update([
    {key:'design',member:'a',task:'设计导出约定',access:'reply'},
    {key:'api',member:'b',task:'核对接口约定',access:'reply'},
    {key:'check',member:'c',task:'对照两位真实结论检查遗漏',access:'reply',after:['design','api']}
  ]));await advance();
  assert.deepEqual([...inflight].sort(),['a','b'],'independent work really overlaps');
  const before=calls.length;await advance();assert.equal(calls.length,before);
  finish('a','设计真实原文-'+'.'.repeat(1600)+'-末尾必须交接');await advance();
  assert.ok(!inflight.has('c'),'one missing real dependency prevents downstream work');
  finish('b','接口实际结论');await advance();assert.ok(inflight.has('c'));
  assert.match(call('c').prompt,/末尾必须交接/);assert.match(call('c').prompt,/接口实际结论/);
  finish('c','两条真实结果一致，无需继续。');await advance();assert.equal(current().state,'completed');
  assert.equal(calls.length,7,'three confirmations, one coordination, three actual jobs');
  assert.equal(current().work.items.filter(i=>i.state==='done').length,4);
  const ledger=store.get(ctx.id,root),feed=collaborationTimelineEntries(ledger,sessions);
  assert.ok(feed.filter(e=>e.message?.role==='assistant').every(e=>!e.message.text.includes('<team_update>')),'control protocol is hidden only in the public projection');
  assert.ok(sessions.some(s=>s.messages.some(m=>m.text.includes('<team_update>'))),'native source is retained');

  start('先不要开始，只回复明白，最多1次调用');await advance();assert.equal(calls.length,1);
  finish('a','明白');await advance();assert.equal(current().state,'paused');
  store.update(ctx.id,root,undefined,s=>applyTeamCommand(s.activities[0],'resume','继续','continue-confirmation'));await advance();
  assert.equal(current().state,'preparing');assert.equal(calls.length,3,'confirmation also respects the call cap and resumes without starting work');
  finish('b','明白');finish('c','明白');await advance();assert.equal(current().state,'ready');

  // Finishing an unrelated parallel job is not a barrier for an eligible dependent.
  start();await advance();finish('a','并行准备，先到的先交接。'+update([
    {key:'slow',member:'b',task:'独立慢任务'},
    {key:'fast',member:'a',task:'独立快任务'},
    {key:'follow',member:'c',task:'只依赖快任务',after:['fast']}
  ]));await advance();finish('a','快任务真实结果');await advance();
  assert.deepEqual([...inflight].sort(),['b','c'],'dependent work starts without waiting for an unrelated running member');
  finish('b','慢任务结果');finish('c','接续完成');await advance();assert.equal(current().state,'completed');

  // A real producer must not duplicate an already queued independent review.
  start();await advance();finish('a','已安排实现和复核。'+update([
    {key:'implement',member:'b',task:'实现约定',access:'execute'},
    {key:'review',member:'c',task:'独立复核约定',access:'execute',after:['implement']}
  ]));await advance();
  finish('b','实现完成，交给复核。'+update([{key:'review',member:'c',task:'复核真实实现',access:'execute',after:['implement']}]));await advance();
  assert.equal(current().work.items.filter(i=>i.key==='review').length,1,'same pending work and real prerequisites are reused');
  finish('c','需要修复。'+update([{key:'repair',member:'b',task:'修复实际缺口',access:'execute'},{key:'review-fixed',member:'c',task:'复核修复结果',access:'execute',after:['repair']}]));await advance();
  finish('b','修复完成');await advance();assert.equal(calls.at(-1).id,'c');finish('c','修复通过');await advance();assert.equal(current().state,'completed');

  // Stable request keys survive later producer turns, running work and reloads.
  // Restated task prose is not a second instruction to execute its side effects.
  start();await advance();
  const repeated=[{key:'fetch',member:'b',task:'真实联网读取',access:'execute',workspaceAccess:'none'},
    {key:'summary',member:'c',task:'总结真实结果',after:['fetch']}];
  finish('a','安排唯一联网任务及总结。'+update([...repeated,{key:'parallel',member:'a',task:'并行说明'}]));await advance();
  store.update(ctx.id,root,undefined,s=>s.activities[0].work.items.forEach(i=>{delete i.requestDependencies;}));
  finish('a','再次列出相同安排，不是新任务。'+update(repeated));await advance();
  assert.equal(current().work.items.filter(i=>i.key==='fetch').length,1,'running request is not recreated');
  finish('b','实际联网完成，重复提交已登记的整条依赖链。'+update(repeated.map(r=>({...r,task:r.task+'（再次说明）'}))));await advance();
  assert.equal(current().work.items.filter(i=>i.key==='fetch').length,1,'completed producer cannot recreate itself');
  assert.equal(current().work.items.filter(i=>i.key==='summary').length,1,'local after aliases resolve to the original producer');
  finish('c','总结完成。'+update(repeated));
  await advanceTeamActivities(new TaskCollaborationStore(db),ctx.id,root,sessions,id=>inflight.has(id),submit);await advance();
  assert.equal(current().state,'completed');assert.equal(calls.filter(c=>c.id==='b').length,1);assert.equal(calls.filter(c=>c.id==='c').length,1);

  start();await advance();finish('a','登记执行和并行说明。'+update([
    {key:'once',member:'b',task:'只执行一次',access:'execute',workspaceAccess:'none'},
    {key:'explain',member:'a',task:'说明'}]));await advance();
  {
    const managed=current(), turn=managed.turns.find(t=>t.sessionId==='a'&&t.state==='sent'), snapshot=structuredClone(managed.work);
    for(const changed of [{member:'c'},{access:'reply'},{workspaceAccess:'write'},{files:['new.txt']},{after:['explain']}]){
      const bad=[{key:'new-atomic',member:'c',task:'不能部分落地'},
        {key:'once',member:'b',task:'同 key 的新合同必须拒绝',access:'execute',workspaceAccess:'none',...changed}];
      assert.ok(consumeTeamWorkReply(managed,turn,'变更'+update(bad),root,members).issue);
      assert.deepEqual(managed.work,snapshot,'a duplicate contract conflict commits nothing');
    }
    const cancelled=structuredClone(managed);cancelled.work.items.find(i=>i.key==='once').state='cancelled';
    assert.ok(consumeTeamWorkReply(cancelled,turn,'重复取消项'+update([{key:'once',member:'b',task:'不能复活',access:'execute',workspaceAccess:'none'}]),root,members).issue);
    const ambiguous=structuredClone(managed);ambiguous.work.items.push({...ambiguous.work.items.find(i=>i.key==='once'),id:'legacy/once'});
    assert.match(consumeTeamWorkReply(ambiguous,turn,'旧版重复项'+update([{key:'once',member:'b',task:'不能猜测合并',access:'execute',workspaceAccess:'none'}]),root,members).issue,/不唯一/);
  }
  finish('a','说明结束');finish('b','执行完成');await advance();assert.equal(current().state,'completed');

  // Invalid control output must not turn a completed tool run into an automatic
  // execute-capable correction. Keep the native result for safe follow-up.
  start();await advance();finish('a','交给开发员。'+update([{key:'effect',member:'b',task:'有副作用的工作',access:'execute'}]));await advance();
  finish('b','实际工作完成，但交接格式错误。<team_update>{broken}</team_update>');await advance();
  assert.equal(current().state,'blocked');assert.match(current().turns.at(-1).reason,/不会自动重复执行/);
  const effectCalls=calls.length;for(let i=0;i<3;i++)await advance();assert.equal(calls.length,effectCalls);
  assert.equal(calls.filter(c=>c.id==='b').length,1,'bad protocol cannot replay tools');

  // Proposals are atomic: invalid member, path or cycle never partially commits.
  const a=start();await advance();let managed=current(),turn=managed.turns.at(-1),snapshot=structuredClone(managed.work);
  const proposals=[
    [{key:'x',member:'missing',task:'x'}],
    [{key:'x',member:'b',task:'x',files:['../escape']}],
    [{key:'x',member:'b',task:'x',after:['y']},{key:'y',member:'c',task:'y',after:['x']}],
    [{key:'x',member:'b',task:'x',after:['absent']}]
  ];
  for(const requests of proposals){assert.ok(consumeTeamWorkReply(managed,turn,'proposal'+update(requests),root,members).issue);assert.deepEqual(managed.work,snapshot);}
  finish('a','缺少交接标记');await advance();assert.equal(calls.length,2,'one bounded correction');finish('a','仍未交接');await advance();assert.equal(current().state,'blocked');

  // Runtime permission is checked again on execution, never inherited from a role.
  start();store.update(ctx.id,root,undefined,s=>{s.participants.find(p=>p.sessionId==='b').permission='reply';});await advance();
  finish('a','请开发员执行。'+update([{key:'execute',member:'b',task:'实际写文件',access:'execute',files:['result.txt']}]));await advance();
  assert.equal(current().state,'paused');assert.match(current().note,/只回答/);assert.equal(calls.length,1);
  store.update(ctx.id,root,undefined,s=>{s.participants.find(p=>p.sessionId==='b').permission='approve';applyTeamCommand(s.activities[0],'resume','继续','permission-resume');});await advance();
  assert.equal(teamInputPermission(store.get(ctx.id,root),'b',call('b').key),'approve');finish('b','实际工作完成');await advance();assert.equal(current().state,'completed');

  // Questions stop dispatch. User input changes pending work at a safe checkpoint.
  start();await advance();finish('a','需要确认范围。'+update([],{question:'只导出当前页，还是全部筛选结果？'}));await advance();assert.equal(current().state,'paused');
  assert.throws(()=>applyTeamCommand(current(),'resume','继续','missing-answer'),/回答待决/);
  store.update(ctx.id,root,undefined,s=>applyTeamCommand(s.activities[0],'steer','只导出当前页','user-answer'));await advance();
  assert.match(call('a').prompt,/只导出当前页/);finish('a','依据你的决定继续。'+update([{key:'revise',member:'b',task:'按当前页约定核对'}]));await advance();finish('b','当前页约定已核对');await advance();assert.equal(current().state,'completed');

  start();await advance();finish('a','准备工作。'+update([{key:'running',member:'b',task:'先处理真实前置'},{key:'obsolete',member:'c',task:'等待旧要求',after:['running']}]));await advance();
  const obsolete=current().work.items.find(i=>i.key==='obsolete').id;
  store.update(ctx.id,root,undefined,s=>applyTeamCommand(s.activities[0],'steer','取消旧要求，改由验证员检查新约定','new-request'));
  await advance();assert.ok(!inflight.has('a'),'interruption does not overlap a running prerequisite');finish('b','已完成的成果必须保留');await advance();assert.equal(calls.at(-1).id,'a');
  finish('a','保留前置成果并调整。'+update([{key:'new',member:'c',task:'核对新约定'}],{cancel:[obsolete]}));await advance();
  assert.equal(current().work.items.find(i=>i.id===obsolete).state,'cancelled');assert.match(call('c').prompt,/已完成的成果必须保留/);
  finish('c','新约定核对完毕');await advance();assert.equal(current().state,'completed');

  // A submitted uncertain call blocks after recovery; a durable receipt consumes once.
  start();await advance();inflight.clear();sessions[0].status='interrupted';await advance();assert.equal(current().state,'blocked');assert.match(current().turns[0].reason,/待核对/);
  assert.throws(()=>applyTeamCommand(current(),'retry','重试','unsafe-retry'),/待核对/);
  start();await advance();
  sessions[0].messages.push({id:`admission-failed-${++seq}`,role:'error',eventType:'turn.failed',text:'configuration changed',payload:{stage:'member-admission',executionStarted:false}});
  sessions[0].status='failed';inflight.delete('a');await advance();
  assert.equal(current().state,'blocked');assert.match(current().turns[0].reason,/连接检查未通过/);assert.match(current().note,/设计员.*连接检查未通过/);
  await advance();assert.equal(calls.length,1,'failed admission does not silently call or correct a model');
  store.update(ctx.id,root,undefined,s=>applyTeamCommand(s.activities[0],'resume','继续','resume-admission'));await advance();assert.ok(inflight.has('a'));assert.equal(calls.length,2,'resume requeues only the proven unstarted item');
  start();await advance();finish('a','只需这条实际答复。'+update());const recorded=calls.length;
  const restored=new TaskCollaborationStore(db);await advanceTeamActivities(restored,ctx.id,root,sessions,id=>inflight.has(id),submit);await advance();assert.equal(calls.length,recorded);assert.equal(current().state,'completed');

  // Budget pause never fabricates a result. Explicit continuation extends the budget.
  start('团队协作，最多1次调用');await advance();finish('a','还有真实工作。'+update([{key:'next',member:'b',task:'接着处理'}]));await advance();assert.equal(current().state,'paused');assert.equal(calls.length,1);
  store.update(ctx.id,root,undefined,s=>applyTeamCommand(s.activities[0],'resume','继续','budget-resume'));await advance();finish('b','接续完成');await advance();assert.equal(current().state,'completed');
  start('协作，最多1次调用');await advance();finish('a','缺少交接标记');await advance();
  assert.equal(calls.length,1,'a protocol correction also consumes the invocation budget');assert.equal(current().state,'paused');
  start('协作，最多1次调用');await advance();
  sessions[0].messages.push({id:`invalid-${++seq}`,role:'event',eventType:'shared.answer.invalid',text:'claim rejected'}, {id:`failed-${++seq}`,role:'event',eventType:'turn.failed',text:'failed'});sessions[0].status='failed';inflight.delete('a');
  await advance();assert.equal(current().state,'paused');assert.equal(current().metrics.calls,1);assert.equal(calls.length,1,'shared-content correction never bypasses the scheduler budget');
  assert.equal(detectTeamWorkCommand('继续，并增加键盘操作',current()),'steer');

  // The actual HTTP entrance uses the general scheduler without any role fields.
  store.update(ctx.id,root,undefined,s=>{s.activities=[];});
  const app=express();app.use(express.json());app.use((req,_res,next)=>{req.authUser={id:'owner',role:'owner'};next();});
  const controller=registerTaskCollaborationRoutes(app,{store:contexts,collaboration:store,sessionById:id=>sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>root,createConversation:async()=>{throw Error('unused');},publishWorkflowResult(){},changed(){},isRunning:id=>inflight.has(id),submit:(s,_role,prompt,_mode,key)=>submit(s,prompt,key)});
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const base=`http://127.0.0.1:${server.address().port}/api/task-contexts/${ctx.id}/collaboration`;
  try{
    const send=async(text,requestId,recipients=['a','b','c'])=>{const r=await fetch(base+'/instructions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:'a',text,requestId,recipients,teamMode:'auto'})});assert.equal(r.status,200);return r.json();};
    calls=[];let result=await send('一起把这个方案继续完善','generic-no-role');assert.equal(result.activities.at(-1).kind,'work');assert.equal(calls.length,1,'receiving a group instruction does not invoke every member');
    finish('a','本次方案结论。'+update());
    const pending=await (await fetch(base+'?sessionId=a')).json();assert.ok(!pending.sessions.some(s=>s.latestResult?.text.includes('<team_update>')),'an unacknowledged answer never leaks the control marker into participant previews');
    await controller.tick();assert.equal(current().state,'completed');
    const published=(await (await fetch(base+'?sessionId=a')).json()).sessions.find(s=>s.id==='a').latestResult;
    const ref=await fetch(base+'/reference',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:'a',reference:{kind:'message',sessionId:'a',messageId:published.messageId,version:published.version,excerpt:'本次方案结论。'}})});
    assert.equal(ref.status,200,'quoting an approved team answer uses its public version, not hidden native control text');assert.equal((await ref.json()).excerpt,'本次方案结论。');
    result=await send('再增加一个失败处理建议，沿用上面的结论','generic-follow-up');assert.equal(result.activities.length,2);assert.match(call('a').prompt,/本次方案结论/,'follow-up retains public task context');
    assert.ok(!result.activities.at(-1).members.some(m=>m.role));finish('a','追加处理完成。'+update());await controller.tick();
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
  console.log('General team work: no roles/scenes, actual dependency gates, independent concurrency, handoffs, bounded corrections, permissions, user checkpoints, durable recovery, continuation and HTTP admission passed.');
}finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
