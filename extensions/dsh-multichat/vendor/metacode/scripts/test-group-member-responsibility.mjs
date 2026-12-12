import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { TaskContextStore } from '../server/tasks/context.ts';
import { TaskCollaborationStore } from '../server/tasks/collaboration.ts';
import { registerTaskCollaborationRoutes } from '../server/tasks/collaborationRoutes.ts';
import { advanceTeamActivities } from '../server/tasks/teamActivityDispatch.ts';
import { collaborationTimelineEntries, collaborationAgentResults } from '../server/tasks/collaborationTimeline.ts';
import { teamInputPermission } from '../server/tasks/teamPermissions.ts';
import { hasCollaborationInvitation } from '../server/tasks/collaborationExecutions.ts';
import { abandonedParticipationInputs, participationOf, reconcileParticipation } from '../server/tasks/groupParticipation.ts';
import { consumeTeamWorkReply } from '../server/tasks/teamWork.ts';
import { nativeInputText } from '../server/engines/nativeInput.ts';
import { captureNativeTurnIdentity } from '../server/engines/turnLifecycle.ts';
import { teamReplyTools } from '../server/tasks/teamPermissions.ts';
import { consumeRequestAdmission } from '../server/tasks/groupRequestAdmission.ts';
import { reconcileLifecycle } from '../server/tasks/groupConversationLifecycle.ts';
import { responseResearchEvidence } from '../server/tasks/groupResponseObligations.ts';
import { duplicateParticipation } from '../server/tasks/groupParticipation.ts';
import { createMessageReceiptIndex } from '../src/collaboration/messageReceiptModel.ts';

// Controlled transport only: no external models, data profile or production server.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-autonomous-group-'));
const db = new DatabaseSync(':memory:'), contexts = new TaskContextStore(db), store = new TaskCollaborationStore(db);
const sessions = ['a','b','c'].map(id=>({id,title:id,engine:'codex',ownerUserId:'owner',workspaceId:'ws',status:'idle',revision:0,messages:[],pendingInputs:[]}));
const members = sessions.map((s,i)=>({sessionId:s.id,label:`${i+1}号`,permission:'full',writeScope:[]}));
const task = contexts.ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','Autonomous participation test');
for (const s of sessions.slice(1)) contexts.link(task.id,{kind:'session',id:s.id,executionRoot:root},'owner','ws');
let serial=0, calls=[], duringSubmit;
const running=new Set();
const state=()=>store.get(task.id,root), exchange=()=>state().conversation.exchanges.at(-1), marker=v=>`<team_update>${JSON.stringify(v)}</team_update>`;
const visibleReceipts=()=>createMessageReceiptIndex({...state(),sessions})(state().instructions[0]).map(r=>r.state);
function locate(key) {
  for (const e of state().conversation?.exchanges || []) {
    const t=e.turns.find(t=>t.mutationId===key);
    if(t)return {e,t,item:e.work.items.find(i=>i.id===t.workItemId)};
  }
  for (const e of state().activities || []) {const t=e.turns.find(t=>t.mutationId===key);if(t)return {e,t,item:e.work.items.find(i=>i.id===t.workItemId)};}
}
async function submit(s,prompt,key) {
  assert.equal(prompt,nativeInputText(prompt),'dispatch hashes the exact canonical text the native route accepts');
  assert.ok(!calls.some(c=>c.key===key),'each durable invitation is submitted once');
  assert.ok(!running.has(s.id),'a member has at most one native turn');
  if(locate(key))assert.ok(hasCollaborationInvitation(state(),s.id,key));
  calls.push({id:s.id,prompt,key,phase:locate(key)?.item?.participation?.phase}); running.add(s.id);s.status='running';
  s.messages.push({id:`input-${++serial}`,role:'user',text:nativeInputText(prompt),payload:{clientMutationId:key},createdAt:new Date().toISOString()});
  const turn=locate(key)?.t;
  if(turn)assert.equal(turn.inputVersion,captureNativeTurnIdentity(s,key).inputVersion,'observation/speech/work receipts survive native input trimming');
  if(duringSubmit)await duringSubmit(s,prompt,key);
}
function finish(id,text,{failure=false,tool=false,web=false,cancelled=false}={}) {
  assert.ok(running.has(id),`real invitation for ${id}`);
  const s=sessions.find(s=>s.id===id);
  if(tool)s.messages.push({id:`tool-${++serial}`,role:'event',eventType:'tool.completed',activityCategory:'command',activityPhase:'completed',activityDetail:{command:typeof tool==='string'?tool:'fixture-command',exitCode:0},text:'actual fixture receipt',createdAt:new Date().toISOString()});
  if(web)s.messages.push({id:`web-${++serial}`,role:'event',eventType:'tool.completed',activityCategory:'search',activityPhase:'completed',text:'actual fixture web receipt',createdAt:new Date().toISOString()});
  let reply;
  if(!failure&&!cancelled){reply=`answer-${++serial}`;s.messages.push({id:reply,role:'assistant',text,createdAt:new Date().toISOString()});}
  s.messages.push({id:`end-${++serial}`,role:'event',eventType:cancelled?'turn.stopped':failure?'turn.failed':'turn.completed',text:cancelled?'cancelled optional probe':failure?'fixture failure':'done',createdAt:new Date().toISOString()});
  running.delete(id);s.status=cancelled?'stopped':failure?'failed':'completed';return reply;
}
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.authUser={id:'owner',role:'owner'};next();});
const controller=registerTaskCollaborationRoutes(app,{
  useRoomMessages:()=>true,useNaturalTeam:()=>true,useAutonomousParticipation:()=>true,
  store:contexts,collaboration:store,sessionById:id=>sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>root,
  cancelParticipationInput:(s,key)=>{if(running.has(s.id)&&calls.findLast(c=>c.id===s.id)?.key===key)finish(s.id,'',{cancelled:true});},
  createConversation:async()=>{throw Error('unused');},publishWorkflowResult(){},changed(){},isRunning:id=>running.has(id),submit:(s,_role,prompt,_mode,key)=>submit(s,prompt,key),
});
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const base=`http://127.0.0.1:${server.address().port}/api/task-contexts/${task.id}/collaboration`;
const tick=()=>controller.tick();
// CPU-heavy history fixtures can outlive an idle keep-alive socket. Each test
// request uses a fresh connection; do not retry a failed mutation to hide errors.
const headers={'content-type':'application/json',connection:'close'};
async function send(text,extra={}) {
  const response=await fetch(base+'/instructions',{method:'POST',headers,body:JSON.stringify({sessionId:'a',text,requestId:`message-${++serial}`,recipients:['a','b','c'],teamMode:'auto',...extra})});
  const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));
  return body;
}
async function action(action) {
  const response=await fetch(base+'/activity-action',{method:'POST',headers,body:JSON.stringify({sessionId:'a',activityId:exchange().id,revision:state().revision,action,requestId:`action-${++serial}`})});
  const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));return body;
}
function reset() {
  calls=[];running.clear();duringSubmit=undefined;
  for(const s of sessions){s.messages=[];s.pendingInputs=[];s.status='idle';}
  store.update(task.id,root,undefined,s=>{s.participants=structuredClone(members);s.instructions=[];s.activities=[];delete s.conversation;delete s.conversationEdit;delete s.history;s.conversationEpoch=0;});
}

const latest=id=>calls.findLast(c=>c.id===id);
const activeCalls=()=>calls.filter(c=>running.has(c.id)&&latest(c.id)?.key===c.key);
const publicEntries=()=>collaborationTimelineEntries(state(),sessions).filter(e=>e.message?.role==='assistant');
const responsibility=(id,requirement='response',independent=false)=>({member:id,requirements:Array.isArray(requirement)?requirement:[requirement],independent});
async function admit(responsibilities=[],room={action:'answer'}) {
  const input=activeCalls().find(c=>locate(c.key)?.item?.participation?.admission);
  assert.ok(input,'request is received before public work');
  assert.equal(teamReplyTools(state(),input.id,input.key),'none','reception is tool-free');
  finish(input.id,JSON.stringify({room,responsibilities}));await tick();await tick();
  assert.equal(participationOf(exchange()).admission.state,'applied');
}
async function answerShared(text='共同答案') {
  const list=activeCalls().filter(c=>locate(c.key)?.item?.participation?.phase==='observe');
  for(const c of list)finish(c.id,JSON.stringify(c===list[0]?{decision:'speak',kind:'answer',summary:'具体回答'}:{decision:'pass'}));
  await tick();const call=activeCalls().find(c=>locate(c.key)?.item?.participation?.phase==='speak');
  assert.ok(call);finish(call.id,text);await tick();
}
async function finishReview(status='satisfied',issues=[]) {
  const call=activeCalls().find(c=>locate(c.key)?.item?.participation?.review);
  assert.ok(call);const item=locate(call.key).item;
  finish(call.id,JSON.stringify({status,summary:status==='satisfied'?'共同目标已满足':'仍需综合',evidence:[item.participation.eventId],issues}));await tick();await tick();
}
const request=(id,key)=>({done:true,requests:[{key,member:id,task:'本人读取项目并提交实际检查结果',access:'execute',workspaceAccess:'read',acceptance:['本人实际检查完成']}]});
const result=()=>({done:true,result:{summary:'本人检查完成',checks:[{criterion:'本人实际检查完成',status:'passed',evidence:['command:fixture-command']}]}});
try {
  reset();await send('你好呀，两位。',{recipients:['a','b']});
  assert.equal(calls.length,1);assert.ok(locate(calls[0].key).item.participation.admission);
  assert.equal(publicEntries().length,0,'private reception does not masquerade as a member answer');
  await advanceTeamActivities(new TaskCollaborationStore(db),task.id,root,sessions,id=>running.has(id),submit);
  assert.equal(calls.length,1,'restart never duplicates the pending admission');
  await admit([responsibility('a'),responsibility('b')]);
  assert.deepEqual([...running].sort(),['a','b']);
  assert.ok(participationOf(exchange()).obligations.every(o=>o.itemId),'responsibilities exist before public replies');
  finish('a','你好呀！');await tick();
  assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='b').state,'running');
  assert.ok(!locate(latest('b').key).item.superseded,'a greeting from A cannot retire B');
  finish('b','你好呀！');await tick();await tick();
  assert.equal(publicEntries().length,2,'same words from distinct people are not duplicate deliveries');
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');
  assert.deepEqual(visibleReceipts(),['replied','replied'],'retired start placeholder is not a cancelled user request');
  assert.equal(state().instructions[0].effect,'指定成员均已本人回应，等待用户下一步');
  assert.ok(!calls.some(c=>c.id==='c'),'non-addressed peers are not forced to greet');
  assert.equal(collaborationAgentResults(state(),sessions[0]).length,1,'private admission is not a selectable public result');
  let count;
  reset();await send('两位都去调查资料。',{recipients:['a','b'],requestId:'research-once'});
  await admit([responsibility('a','research'),responsibility('b','research')]);
  assert.ok(activeCalls().every(c=>teamReplyTools(state(),c.id,c.key)==='web'));
  finish('a','第一人的充分调查结果。',{web:true});await tick();
  finish('b','第一人已经调查得很充分，我无需再查。');await tick();
  assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='b').state,'running','missing own research gets a bounded correction, not a pass');
  assert.ok(latest('b').prompt.includes('不能用他人的调查替代'));
  assert.equal(publicEntries().length,1,'unverified research does not become a completed answer');
  finish('b','我本人查询后的结论与第一人一致。',{web:true});await tick();await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');
  assert.equal(publicEntries().length,2);assert.deepEqual(visibleReceipts(),['replied','replied']);count=calls.length;
  await send('两位都去调查资料。',{recipients:['a','b'],requestId:'research-once'});await tick();
  assert.equal(calls.length,count,'same accepted message never creates duplicate research');

  reset();await send('你们合作给一份答案。');await admit();
  await answerShared();await finishReview();
  assert.equal(publicEntries().length,1);assert.equal(participationOf(exchange()).obligations.length,0,'shared outcome does not manufacture per-member duties');

  reset();await send('合作检查一份项目即可，不修改。');await admit();
  await answerShared('我来进行共同需要的真实检查。'+marker(request('a','shared-inspect')));
  assert.equal(locate(latest('a').key).item.access,'execute');
  finish('a','共同项目检查的真实结果。'+marker(result()),{tool:true});await tick();await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'execution_verified');
  assert.equal(participationOf(exchange()).obligations.length,0,'shared execution keeps its own contract without creating fictitious personal duties');

  reset();await send('各自先独立回答。',{recipients:['a','b']});
  await admit([responsibility('a','response',true),responsibility('b','response',true)]);
  assert.ok(latest('b').prompt.includes('同一问题快照'));
  finish('a','A_SECRET_OPINION');await tick();
  assert.ok(!latest('b').prompt.includes('A_SECRET_OPINION'));
  finish('b','本人独立观点');await tick();assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');

  reset();await send('两位都去查，可以参考对方资料。',{recipients:['a','b']});
  const admissionCall=activeCalls()[0];running.add('b');
  finish(admissionCall.id,JSON.stringify({room:{action:'answer'},responsibilities:[responsibility('a','research'),responsibility('b','research')]}));await tick();await tick();
  finish('a','A_SHARED_FINDING',{web:true});await tick();running.delete('b');await tick();
  assert.ok(latest('b').prompt.includes('A_SHARED_FINDING'),'non-independent collaborators can see peers without losing their own work');
  finish('b','B 自己实际查询结果',{web:true});await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');

  reset();await send('两位都实际检查项目，不修改。',{recipients:['a','b']});
  await admit([responsibility('a','execution'),responsibility('b','execution')]);
  finish('a','本人检查交接。'+marker(request('a','a-inspect')));await tick();
  assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='a').state,'running');
  assert.equal(locate(latest('a').key).item.access,'execute');
  finish('a','本人真实检查完成。'+marker(result()),{tool:true});await tick();
  assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='a').state,'satisfied');
  assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='b').state,'running');
  finish('b','我同意 A 的结论，不需要检查。');await tick();
  assert.ok(latest('b').prompt.includes('不能仅发表意见代替执行'));
  finish('b','本人也检查。'+marker(request('b','b-inspect')));await tick();
  finish('b','本人实际检查完成。'+marker(result()),{tool:true});await tick();await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'execution_verified');

  reset();await send('两位既要本人调查网页，也要本人实际检查项目。',{recipients:['a','b']});
  await admit([responsibility('a',['research','execution']),responsibility('b',['research','execution'])]);
  finish('a','我已查阅网页，再实际检查项目。'+marker(request('a','combined-a')),{web:true});await tick();
  finish('a','本人项目检查结果。'+marker(result()),{tool:true});await tick();
  assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='a').state,'satisfied','one member can collect own web proof before an accepted execution handoff');
  finish('b','本人将调查并检查。'+marker(request('b','combined-b')));await tick();
  finish('b','本人查询和实际检查均完成。'+marker(result()),{tool:true,web:true});await tick();await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'execution_verified','combined duties are conjunctive, not a choice between research and project execution');

  reset();await send('两人分别回答，出错不要重跑其他人。',{recipients:['a','b']});
  await admit([responsibility('a'),responsibility('b')]);finish('a','A 完成');finish('b','',{failure:true});await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  await action('retry');await tick();assert.deepEqual([...running],['b']);
  finish('b','B 恢复后的本人回答');await tick();assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');

  reset();await send('只有2号回答。');await admit([responsibility('b')],{action:'answer',responseScope:'addressed',responseMembers:['b']});
  assert.deepEqual([...running],['b'],'a private receiver cannot answer on behalf of the restricted member');
  finish('b','这是我本人的回答。');await tick();assert.equal(publicEntries()[0].sessionId,'b');
  assert.deepEqual(visibleReceipts(),['not-requested','replied','not-requested'],'unassigned members are not shown as cancelled when the addressed member finishes');

  reset();await send('不允许伪造本人责任。');
  const call=activeCalls()[0], original=structuredClone(exchange()), turn=original.turns.at(-1), item=original.work.items.find(i=>i.id===turn.workItemId);
  for(const body of [
    {room:{action:'answer'},responsibilities:[responsibility('not-member')]},
    {room:{action:'answer'},responsibilities:[responsibility('a',[])]},
    {room:{action:'answer'},responsibilities:[responsibility('a',['research','research'])]},
    {room:{action:'answer'},responsibilities:[responsibility('a'),responsibility('a')]},
    {room:{action:'answer',required:['a']},responsibilities:[]},
    {room:{action:'finish'},responsibilities:[responsibility('a')]},
    {room:{action:'answer',responseScope:'addressed',responseMembers:['a']},responsibilities:[responsibility('b')]},
    {room:{action:'answer'},responsibilities:[],requests:[]}
  ]) {
    const clone=structuredClone(original), before=JSON.stringify(clone);
    assert.throws(()=>consumeRequestAdmission(clone,turn,clone.work.items.find(i=>i.id===item.id),JSON.stringify(body)));
    assert.equal(JSON.stringify(clone),before,'rejected reception is atomic');
  }
  finish(call.id,'invalid admission');await tick();assert.ok(locate(latest(call.id).key).item.participation.admission,'one bounded private correction');
  finish(call.id,'invalid admission again');await tick();assert.equal(exchange().state,'blocked');assert.equal(publicEntries().length,0);
  await action('retry');await tick();await admit([responsibility('a')]);finish('a','恢复后的本人回应');await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');

  reset();await send('两位分别回应。',{recipients:['a','b']});await admit([responsibility('a'),responsibility('b')]);
  const previous=exchange().id, obligation=participationOf(exchange()).obligations.find(o=>o.sessionId==='b');
  finish('a','A 的回答');await tick();await send('不用2号回答刚才那一条了。',{recipients:['c']});
  await admit([],{action:'answer',cancelResponses:[obligation.id]});
  const old=state().conversation.exchanges.find(e=>e.id===previous);
  assert.equal(participationOf(old).obligations.find(o=>o.id===obligation.id).state,'cancelled','only an explicit new user decision withdraws a responsibility');

  reset();await send('第一条：两人都回应。',{recipients:['a','b']});const firstId=exchange().id;
  await send('顺便一个新问题。',{recipients:['c']});
  const pending=activeCalls().find(c=>locate(c.key)?.item?.participation?.admission);
  finish(pending.id,JSON.stringify({room:{action:'answer'},responsibilities:[responsibility('a'),responsibility('b')]}));await tick();await tick();
  const oldPending=state().conversation.exchanges.find(e=>e.id===firstId);
  assert.equal(participationOf(oldPending).obligations.length,2,'a side question arriving during reception cannot erase the older distributed request');
  assert.ok(participationOf(oldPending).obligations.every(o=>o.state==='running'));

  reset();await send('旧输入接收期间被编辑。');const obsolete=activeCalls()[0];
  store.update(task.id,root,undefined,s=>{s.conversationEpoch++;});
  finish(obsolete.id,JSON.stringify({room:{action:'answer'},responsibilities:[responsibility('a'),responsibility('b')]}));await tick();await tick();
  assert.equal(participationOf(exchange()).phase,'superseded');assert.equal(publicEntries().length,0);
  assert.equal(participationOf(exchange()).obligations.length,0,'stale admission never revives execution authority');

  reset();await send('各自调查后给一个综合结论。',{recipients:['a','b']});
  await admit([responsibility('a','research'),responsibility('b','research')],{action:'answer',reviewAfterResponses:true});
  finish('a','A 实际查询结论',{web:true});await tick();
  assert.ok(!activeCalls().some(c=>locate(c.key)?.item?.participation?.review),'global review waits for every required member');
  finish('b','B 实际查询结论',{web:true});await tick();await tick();
  await finishReview('continue',[{id:'synthesis',question:'还需要依据两人的调查形成综合结论。',evidence:[participationOf(exchange()).eventId]}]);
  assert.ok(participationOf(exchange()).obligations.every(o=>o.state==='satisfied'));
  await answerShared('依据 A 与 B 的本人资料，综合结论。');await finishReview();
  assert.equal(publicEntries().length,3,'two personal investigations plus requested synthesis, not an early shared answer');
  assert.equal(participationOf(exchange()).completion.outcome,'answer_ready');

  reset();await send('各自实际调查，不能代查。',{recipients:['a','b']});
  await admit([responsibility('a','research'),responsibility('b','research')]);
  const researchTurn=locate(latest('b').key).t;
  assert.equal(duplicateParticipation(exchange(),locate(latest('b').key).item,{decision:'speak',summary:'相同结论'}),false);
  for(const update of [
    {done:true},
    {room:{action:'answer',required:[]}},
    {requests:[{key:'substitute',member:'a',task:'替B调查',access:'execute',workspaceAccess:'read',acceptance:['调查完成']}],done:true},
    {done:true,researchEvidence:['fake']},
    {requests:[]}
  ]) {
    const clone=structuredClone(exchange()), before=JSON.stringify(clone);
    assert.ok(consumeTeamWorkReply(clone,researchTurn,'别人已完成。'+marker(update),root,members).issue,'markers cannot bypass own research or transfer responsibility');
    assert.equal(JSON.stringify(clone),before,'invalid handoff cannot partially mutate responsibilities');
  }
  finish('a','查询完成。',{web:true});finish('b','工具当前不可用。'+marker({question:'需要修复当前成员的查询能力。',done:true}));await tick();
  assert.notEqual(participationOf(exchange()).obligations.find(o=>o.sessionId==='b').state,'satisfied','a genuine blocker is not accepted as completed research');
  assert.equal(exchange().work.dispatchState,'paused');assert.ok(exchange().work.question);

  reset();await send('旧调用里的搜索不能满足这条新要求。',{recipients:['a']});
  const oldSession=sessions[0];oldSession.messages.unshift({id:'old-search',role:'event',activityCategory:'search',activityPhase:'completed',text:'previous input',createdAt:new Date().toISOString()});
  await admit([responsibility('a','research')]);
  finish('a','我之前查过。');await tick();
  assert.ok(latest('a').prompt.includes('不能用他人的调查替代'));
  finish('a','这次仍没查。');await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  assert.equal(publicEntries().length,0,'bounded format correction never publishes unperformed research');

  reset();await send('先接收，不要把超时当作完成。',{recipients:['a','b']});
  const delayed=activeCalls()[0], originalCalls=calls.length;
  store.update(task.id,root,undefined,s=>{
    const e=s.conversation.exchanges.at(-1);
    reconcileLifecycle(e,sessions,Date.now()+participationOf(e).limits.observationMs+1000,root,id=>running.has(id));e.version++;
  });
  assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  const retry=await fetch(base+'/activity-action',{method:'POST',headers,body:JSON.stringify({sessionId:'a',activityId:exchange().id,revision:state().revision,action:'retry',requestId:'unknown-admission-retry'})});
  assert.equal(retry.status,409,'unknown native input is not replayed');await retry.json();
  assert.equal(calls.length,originalCalls);
  finish(delayed.id,JSON.stringify({room:{action:'answer'},responsibilities:[responsibility('a'),responsibility('b')]}));await tick();await tick();
  assert.equal(participationOf(exchange()).admission.state,'applied','late successful receipt reconciles automatically');
  assert.deepEqual([...running].sort(),['a','b']);
  finish('a','A 真实回应');finish('b','B 真实回应');await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');

  reset();await send('暂停后不要因为迟到接收擅自继续。',{recipients:['a','b']});
  const pausedReceiver=activeCalls()[0];await action('pause');
  finish(pausedReceiver.id,JSON.stringify({room:{action:'answer'},responsibilities:[responsibility('a'),responsibility('b')]}));await tick();await tick();
  assert.equal(exchange().work.pauseReason,'user');assert.equal(participationOf(exchange()).admission.state,'received');
  assert.equal(running.size,0,'user pause fences both reception effects and public dispatch');
  await action('resume');await tick();await tick();
  assert.equal(participationOf(exchange()).admission.state,'applied');assert.deepEqual([...running].sort(),['a','b']);
  finish('a','A 恢复回应');finish('b','B 恢复回应');await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');

  reset();await send('明确原生失败可以有限重试。',{recipients:['a']});
  finish(activeCalls()[0].id,'',{failure:true});await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  await action('retry');await tick();await admit([responsibility('a')]);
  finish('a','本人已恢复');await tick();assert.equal(exchange().state,'completed');

  reset();await send('以下只是背景材料，不需要回答。');await admit([],{action:'note'});
  assert.equal(exchange().state,'completed');assert.equal(running.size,0);assert.equal(publicEntries().length,0,'background is not forced public activity');
  assert.ok(visibleReceipts().every(s=>s!=='cancelled'),'accepted background is not cancelled work');

  reset();await send('先准备两轮辩论，等我通知。');
  await admit([],{action:'hold',confirm:['a','b','c'],plan:{goal:'比较方案',speakers:[{member:'a',role:'正方'},{member:'b',role:'反方'}],reviewer:'c',rounds:{count:2,policy:'exact'}}});
  assert.equal(state().activities.length,1);assert.equal(state().activities[0].work.agreement.count,2);
  assert.ok(activeCalls().every(c=>locate(c.key).t.kind==='ack'),'activity confirmations remain their own state machine');
  assert.equal(publicEntries().length,0,'private reception never becomes a debate argument');
  assert.ok(state().activities[0].work.coordinatorId,'activity retains a real coordinator even though conversation has none');

  reset();await send('公开回答不得反悔已接收的责任和范围。');await admit([],{action:'answer',responseScope:'addressed',responseMembers:['a']});
  const observer=activeCalls()[0];finish(observer.id,JSON.stringify({decision:'speak',kind:'answer',summary:'本人回答'}));await tick();
  const publicCall=activeCalls()[0], publicTurn=locate(publicCall.key).t;
  const frozen=structuredClone(exchange()), beforeDecision=JSON.stringify(frozen.work.conversation.decision);
  assert.ok(consumeTeamWorkReply(frozen,publicTurn,'撤销。'+marker({room:{action:'answer',required:['b']}}),root,members).issue);
  assert.equal(JSON.stringify(frozen.work.conversation.decision),beforeDecision);
  finish(publicCall.id,'本人正常回答。');await tick();await finishReview();

  reset();duringSubmit=async()=>{store.update(task.id,root,undefined,s=>{s.conversationEpoch++;delete s.conversation;});};
  await send('提交期间整个对话被重写。');duringSubmit=undefined;
  await tick();assert.equal(state().conversation,undefined,'late private submit cannot resurrect a rewritten conversation');

  assert.deepEqual(responseResearchEvidence([
    {id:'ok',role:'event',activityCategory:'search',activityPhase:'completed'},
    {id:'failed',role:'event',activityCategory:'search',activityPhase:'failed'},
    {id:'error',role:'event',activityCategory:'search',activityPhase:'completed',activityDetail:{error:'failure'}},
    {id:'command',role:'event',activityCategory:'command',activityPhase:'completed'},
    {id:'canonical',role:'event',activity:{semanticType:'search',phase:'completed'}},
    {id:'canonical-error',role:'event',activity:{semanticType:'search',phase:'completed',detail:{error:'failed'}}},
    {id:'fake-assistant',role:'assistant',activityCategory:'search',activityPhase:'completed'}
  ]),['ok','canonical']);
  console.log('Member responsibility passed: private pre-answer reception, per-member greetings/research/execution, non-substitution, identical results, shared outcomes, explicit independence, slow members, bounded correction/retry, scope, cancellation, new-message/epoch and restart fences (controlled HTTP/SQLite/native fixtures, not real-model semantic acceptance).');
} finally {server.closeAllConnections();await new Promise(r=>server.close(r));db.close();fs.rmSync(root,{recursive:true,force:true});}
