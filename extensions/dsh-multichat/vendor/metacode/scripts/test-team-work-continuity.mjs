import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { TaskContextStore } from '../server/tasks/context.ts';
import { TaskCollaborationStore } from '../server/tasks/collaboration.ts';
import { registerTaskCollaborationRoutes } from '../server/tasks/collaborationRoutes.ts';
import { applyTeamCommand } from '../server/tasks/teamActivity.ts';
import { advanceTeamActivities } from '../server/tasks/teamActivityDispatch.ts';
import { consumeTeamWorkReply } from '../server/tasks/teamWork.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-team-continuity-'));
const db = new DatabaseSync(':memory:'), contexts = new TaskContextStore(db), store = new TaskCollaborationStore(db);
const sessions = ['a','b','c'].map((id,i) => ({id,title:id,engine:i===2?'claude':'codex',ownerUserId:'owner',workspaceId:'ws',status:'idle',revision:0,messages:[],pendingInputs:[]}));
const members = sessions.map((s,i) => ({sessionId:s.id,label:`奶龙 ${i+1} 号`,permission:'full',writeScope:[]}));
const ctx = contexts.ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','接续回归');
sessions.slice(1).forEach(s=>contexts.link(ctx.id,{kind:'session',id:s.id,executionRoot:root},'owner','ws'));
let seq = 0, calls = [], inflight = new Set();
const update = (requests=[],extra={}) => `<team_update>${JSON.stringify({requests,done:true,...extra})}</team_update>`;
async function submit(s,prompt,key) {
  assert.ok(!calls.some(c=>c.key===key),'never submit the same invitation twice');
  calls.push({id:s.id,prompt,key}); inflight.add(s.id);s.status='running';
  s.messages.push({id:`input-${++seq}`,role:'user',text:prompt,payload:{clientMutationId:key},createdAt:new Date().toISOString()});
}
function finish(id,text,failed=false) {
  const s=sessions.find(s=>s.id===id);
  if(!failed)s.messages.push({id:`reply-${++seq}`,role:'assistant',text,createdAt:new Date().toISOString()});
  s.messages.push({id:`terminal-${++seq}`,role:'event',eventType:failed?'turn.failed':'turn.completed',text:failed?'test disconnect':'done',createdAt:new Date().toISOString()});
  s.status=failed?'failed':'completed';inflight.delete(id);
}
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.authUser={id:'owner',role:'owner'};next();});
let roomMode=false;
// Legacy coordinator continuity; new autonomous requests are covered by test-group-member-responsibility.
const controller=registerTaskCollaborationRoutes(app,{useAutonomousParticipation:()=>false,useRoomMessages:()=>roomMode,useNaturalTeam:()=>roomMode,store:contexts,collaboration:store,sessionById:id=>sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>root,createConversation:async()=>{throw Error('unused');},publishWorkflowResult(){},changed(){},isRunning:id=>inflight.has(id),submit:(s,_role,prompt,_mode,key)=>submit(s,prompt,key)});
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const base=`http://127.0.0.1:${server.address().port}/api/task-contexts/${ctx.id}/collaboration`;
async function send(text,id=`request-${++seq}`,recipients=['a','b','c']) {
  const res=await fetch(base+'/instructions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:'a',text,requestId:`continuity-${id}`,recipients,teamMode:'auto'})});
  const value=await res.json();assert.equal(res.status,200,JSON.stringify(value));return value;
}
const state=()=>store.get(ctx.id,root), current=()=>state().activities.at(-1);
function reset() {
  calls=[];inflight.clear();sessions.forEach(s=>{s.messages=[];s.status='idle';});
  store.update(ctx.id,root,undefined,s=>{s.activities=[];delete s.conversation;s.instructions=[];s.participants=structuredClone(members);});
}
const tick=()=>controller.tick();
function command(action,key=`command-${++seq}`,target) {store.update(ctx.id,root,undefined,s=>applyTeamCommand(s.activities.at(-1),action,action,key,target));}
try {
  reset();
  await send('奶龙1号是正方，奶龙2号是反方，奶龙3号是裁判。先不要开始，只回复明白。','roles');
  assert.equal(calls.length,3);['a','b','c'].forEach(id=>finish(id,'明白'));await tick();assert.equal(current().state,'ready');
  await send('补充规则：共五轮辩论，双方每轮真实发言，奶龙3号是裁判，最后总结。请再次确认收到，先不要开始。','rules');
  assert.equal(calls.length,6,'a new user message needs three new actual acknowledgements');
  assert.equal(current().work.rounds.target,5);assert.equal(current().work.rounds.reviewTiming,'final');
  assert.ok(current().turns.every(t=>t.kind==='ack'),'no business speech before start');
  assert.equal(state().instructions.find(i=>i.id==='continuity-rules').deliveries.filter(d=>d.receipt==='replied').length,0,'old acknowledgements never satisfy a new request');
  finish('a','新规则明白');await tick();assert.equal(state().instructions.find(i=>i.id==='continuity-rules').deliveries.filter(d=>d.receipt==='replied').length,1);
  const restored=new TaskCollaborationStore(db);await advanceTeamActivities(restored,ctx.id,root,sessions,id=>inflight.has(id),submit);
  assert.equal(calls.length,6,'restart does not replay accepted invitations');
  finish('b','新规则明白');finish('c','新规则明白');await tick();assert.equal(current().state,'ready');
  await send('补充规则：共五轮辩论，双方每轮真实发言，奶龙3号是裁判，最后总结。请再次确认收到，先不要开始。','rules');
  assert.equal(calls.length,6,'HTTP retry is idempotent');
  await send('开始','start');
  assert.match(calls.at(-1).prompt,/用户已经授权开始或继续/,'an explicit start supersedes old confirmation-only instructions');
  const sample=current(), sampleTurn=sample.turns.at(-1);
  assert.ok(consumeTeamWorkReply(sample,sampleTurn,'明白',root,members).issue,'acknowledgement alone is not a business result');
  for(let round=1;round<=5;round++) {
    assert.equal(calls.at(-1).id,'a');assert.equal(current().round,round);
    finish('a',`正方真实第${round}轮`);await tick();assert.equal(calls.at(-1).id,'b');
    assert.match(calls.at(-1).prompt,new RegExp(`正方真实第${round}轮`));
    finish('b',`反方真实第${round}轮`);await tick();
    if(round<5){assert.ok(!inflight.has('c'),'final-only reviewer cannot run early');await tick();}
  }
  assert.equal(calls.at(-1).id,'c');assert.match(calls.at(-1).prompt,/反方真实第5轮/);
  finish('c','根据双方五轮真实发言给出最后总结。');await tick();assert.equal(current().state,'completed');
  assert.equal(calls.length,17,'six confirmations and eleven business speeches');

  // Upgrade the exact old "delivered but no calls" record without starting work.
  reset();await send('先不要开始，只回复明白。方案员讨论，检查员回应，总结员负责总结。','legacy-first');
  ['a','b','c'].forEach(id=>finish(id,'明白'));await tick();
  store.update(ctx.id,root,undefined,s=>{
    const a=s.activities.at(-1);delete a.work.controlVersion;delete a.work.dispatchState;delete a.work.confirmations;
    s.instructions.push({...s.instructions[0],id:'legacy-new-rules',text:'共5轮评审，总结员负责总结，最后总结。先不要开始，理解后回复明白。',deliveries:members.map(m=>({sessionId:m.sessionId,status:'delivered'}))});
    a.work.items.push({id:`${a.id}:user:legacy-new-rules`,key:'legacy-new-rules',sessionId:'a',purpose:'legacy steer',kind:'coordinate',access:'reply',scope:[],after:[],state:'waiting'});
  });
  await advanceTeamActivities(new TaskCollaborationStore(db),ctx.id,root,sessions,id=>inflight.has(id),submit);
  assert.equal(calls.length,6);assert.equal(current().work.rounds.target,5);assert.ok(current().turns.every(t=>t.kind==='ack'));
  assert.equal(current().work.items.find(i=>i.key==='legacy-new-rules').state,'cancelled');

  // New confirmations can arrive before the first replies. Each request stays distinct.
  reset();await send('先不要开始，只回复明白。','overlap-first');
  await send('补充规则，请再次确认收到，先不要开始。','overlap-second');assert.equal(calls.length,3);
  ['a','b','c'].forEach(id=>finish(id,'第一次明白'));await tick();assert.equal(calls.length,6);
  await send('开始','overlap-start');assert.equal(calls.length,6);
  ['a','b','c'].forEach(id=>finish(id,'第二次明白'));await tick();assert.equal(calls.length,7);
  assert.equal(current().turns.filter(t=>t.kind==='ack'&&t.state==='done').length,6);

  // User pause and asking a question are separate acts. No status question authorizes work.
  reset();await send('一起实现导出并复核');
  finish('a','等待选择。'+update([],{question:'需要导出当前页还是全部？'}));await tick();assert.equal(current().state,'paused');
  await send('目前进展如何？','status');assert.equal(calls.at(-1).id,'a');
  assert.match(calls.at(-1).prompt,/工作台保存的待用户决定问题：需要导出当前页还是全部？/,'a status answer sees the persisted question even if the public reply omitted it');
  finish('a','正在等待你选择范围。'+update([{key:'must-ignore',member:'b',task:'不应执行',access:'execute'}]));await tick();
  assert.equal(current().state,'paused');assert.match(current().work.question,/当前页/);
  assert.ok(!current().work.items.some(i=>i.key==='must-ignore'));assert.ok(!inflight.has('b'));
  await send('只导出当前页','answer');finish('a','按你的决定执行。'+update([{key:'write',member:'b',task:'实现当前页导出',access:'execute'}]));await tick();
  assert.ok(inflight.has('b'));command('pause');finish('b','已实现。'+update([{key:'review',member:'c',task:'检查实际结果',access:'execute'}]));await tick();
  await send('补充：复核时也检查空数据','paused-change');finish('a','已记住补充，保持暂停。'+update());await tick();
  assert.equal(current().state,'paused');assert.ok(!inflight.has('c'),'supplemental prose never releases user pause');
  command('resume');await send('继续','continue-after-explicit-resume');
  assert.ok(inflight.has('c'));finish('c','检查完成');await tick();

  // Failure blocks only dependent work; unrelated work and its downstream continue.
  reset();await send('多人独立检查后按真实结果互证');
  finish('a','独立工作。'+update([{key:'broken',member:'a',task:'独立检查A'},{key:'healthy',member:'b',task:'独立检查B'},{key:'follow',member:'c',task:'只核对B',after:['healthy']},{key:'blocked-follow',member:'b',task:'核对A',after:['broken']}]));await tick();
  finish('a','',true);finish('b','B的真实结论');await tick();
  assert.ok(inflight.has('c'),'A failure cannot freeze B-dependent C');assert.match(calls.at(-1).prompt,/B的真实结论/);
  finish('c','B已互证');await tick();assert.equal(current().state,'blocked');
  assert.ok(!current().work.items.find(i=>i.key==='blocked-follow').resultTurnId);
  const before=calls.length;await tick();assert.equal(calls.length,before,'failures do not automatically replay');
  command('retry',undefined,'a');await send('继续','wake-retry');
  assert.ok(inflight.has('a'));finish('a','A恢复后的真实结论');await tick();assert.ok(inflight.has('b'));
  finish('b','A已核对');await tick();
  roomMode=true;reset();
  await send('先讨论，等我发令','room-first');
  finish('a','已记录。<team_update>{"room":{"action":"hold"}}</team_update>');await tick();
  assert.equal(current().state,'ready');assert.equal(inflight.size,0);
  await send('正式开辩','room-start');await send('正式开辩','room-start');
  assert.equal(calls.length,2,'a retried user message has one interpretation');
  const recovering = new TaskCollaborationStore(db);
  await advanceTeamActivities(recovering,ctx.id,root,sessions,id=>inflight.has(id),submit);
  assert.equal(calls.length,2,'recovery joins the existing interpretation');
  await send('等等，先不要开场','room-hold');
  finish(calls.at(-1).id,'准备开场。<team_update>{"room":{"action":"start"}}</team_update>');await tick();
  assert.match(calls.at(-1).prompt,/等等，先不要开场/);
  const interpreted=state().conversation.exchanges.find(e=>e.goal==='正式开辩').work.conversation;
  assert.equal(interpreted.decision.action,'start');assert.equal(interpreted.applied,true);
  assert.equal(current().work.items.find(i=>!i.roomMessage).state,'waiting');
  finish(calls.at(-1).id,'好的。<team_update>{"room":{"action":"hold"}}</team_update>');await tick();
  assert.equal(current().state,'ready');assert.equal(inflight.size,0);
  await send('@2号 查询前面的说法','room-question',['b']);
  assert.equal(calls.at(-1).id,'b');
  finish('b','这是我对前文的解释。<team_update>{"room":{"action":"answer"}}</team_update>');await tick();
  assert.equal(current().state,'ready');
  // Stall member C deterministically: B's confirmation releases A while C is still running.
  reset(); await send('等2号和3号确认，再听我发令','barrier');
  finish('a','收到。<team_update>{"room":{"action":"hold","confirm":["2号","3号"]}}</team_update>'); await tick();
  await send('只等2号确认就开场','narrow');
  finish('a','等2号。<team_update>{"room":{"action":"start","afterConfirm":["2号"]}}</team_update>'); await tick();
  assert.equal(current().work.startRequested,true);
  finish('b','收到。'); await tick();
  assert.equal(current().work.dispatchState,'running');assert.ok(inflight.has('a') && inflight.has('c'));
  assert.equal(current().work.room.startGate[0].instructionId,'continuity-barrier');
  reset();
  const each = async (id,text,recipients,references=[]) => {
    const response=await fetch(base+'/instructions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:'a',teamMode:'auto',requestId:id,text,recipients,references,responsePolicy:'each'})});
    assert.equal(response.status,200,await response.text());
  };
  await each('addressed-main','各提一个反例',['b','c']);
  finish('b','反例：空表也可以有字段单位。'); await tick();
  const original=()=>state().instructions.find(i=>i.id==='addressed-main');
  const bReply=original().deliveries.find(d=>d.sessionId==='b').replyMessageId;
  assert.ok(bReply);assert.ok(inflight.has('c'));assert.ok(!inflight.has('a'));
  const refResult=await fetch(base+'/reference',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:'a',reference:{kind:'message',sessionId:'b',messageId:bReply}})});
  assert.equal(refResult.status,200);const reference=await refResult.json();
  await each('addressed-follow','请点评这个反例',['a'],[reference]);assert.match(calls.at(-1).prompt,/字段单位/);
  finish('a','这个反例成立。');await tick();finish('c','另一反例。');await tick();
  assert.ok(original().deliveries.every(d=>d.receipt==='replied'));assert.deepEqual(original().deliveries.map(d=>d.sessionId),['b','c']);
  assert.equal(state().instructions.at(-1).references[0].messageId,bReply);
  reset(); await each('old-group-question','你们接受这个结论吗？',['a','b','c']);
  finish('a','我接受。');
  for(const id of ['b','c']) {
    finish(id,'',true);
    const failed=sessions.find(s=>s.id===id).messages.at(-1);
    failed.payload=id==='b'?{stage:'member-admission',executionStarted:false}:{};
  }
  await tick();
  // Simulate the serialized instruction from before upgrade. Recovery consults native evidence.
  store.update(ctx.id,root,undefined,v=>v.instructions[0].deliveries.forEach(d=>delete d.retryableAdmission));
  const projected=await (await fetch(base+'?sessionId=a')).json();
  assert.deepEqual(projected.instructions[0].deliveries.filter(d=>d.retryableAdmission).map(d=>d.sessionId),['b']);
  const timeline=async()=>await (await fetch(base+'/timeline?sessionId=a')).json();
  const oldB=sessions[1].messages.at(-1).id, oldC=sessions[2].messages.at(-1).id;
  assert.ok((await timeline()).entries.some(e=>e.message?.id===oldB));
  const retry=()=>fetch(base+'/retry-connection',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:'a',instructionId:'old-group-question',revision:projected.revision})});
  assert.equal((await retry()).status,200); assert.equal((await retry()).status,409);
  assert.deepEqual(calls.map(c=>c.id),['a','b','c','b']);
  const recoveryCall=calls.at(-1);
  const {teamInputPermission}=await import('../server/tasks/teamPermissions.ts');
  assert.equal(teamInputPermission(state(),'b',recoveryCall.key),'reply');
  finish('b','我接受。'); await tick();
  assert.deepEqual(state().instructions[0].deliveries.map(d=>d.receipt),['replied','replied','failed']);
  assert.equal(state().instructions.length,1);
  const recoveredFeed=await timeline();
  assert.ok(recoveredFeed.hiddenEntryIds.includes(`message:b:${oldB}`));
  assert.ok(!recoveredFeed.entries.some(e=>e.message?.id===oldB));
  assert.ok(recoveredFeed.entries.some(e=>e.message?.id===oldC));
  assert.ok(sessions[1].messages.some(m=>m.id===oldB),'native history retains the failure');
  console.log('Team continuity passed: exact-message acknowledgements, five rounds/final reviewer, no early work, idempotency, restart, status-only questions, pause preservation, dependency-scoped failure and explicit recovery.');
} finally {server.closeAllConnections();await new Promise(r=>server.close(r));db.close();fs.rmSync(root,{recursive:true,force:true});}
