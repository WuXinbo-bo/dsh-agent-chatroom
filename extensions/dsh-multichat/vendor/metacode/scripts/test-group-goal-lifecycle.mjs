import { restoreLegacyGroupExchange } from './fixtures/legacy-group-exchange.mjs';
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
function finish(id,text,{failure=false,tool=false,cancelled=false}={}) {
  assert.ok(running.has(id),`real invitation for ${id}`);
  const s=sessions.find(s=>s.id===id);
  if(tool)s.messages.push({id:`tool-${++serial}`,role:'event',eventType:'tool.completed',activityCategory:'command',activityPhase:'completed',activityDetail:{command:typeof tool==='string'?tool:'fixture-command',exitCode:0},text:'actual fixture receipt',createdAt:new Date().toISOString()});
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
  let removed=[];
  store.update(task.id,root,undefined,s=>{removed=restoreLegacyGroupExchange(s.conversation?.exchanges.at(-1),2);});
  for(const r of removed) {
    calls=calls.filter(c=>c.key!==r.key);running.delete(r.sessionId);
    const session=sessions.find(s=>s.id===r.sessionId);
    session.messages=session.messages.filter(m=>m.payload?.clientMutationId!==r.key);session.status='idle';
  }
  await tick();return body;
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
const speak=(summary,kind='answer',evidence=[])=>({decision:'speak',kind,summary,evidence});
async function proposals(values={}) {
  const list=calls.filter(c=>running.has(c.id)&&locate(c.key)?.t.state==='sent'&&locate(c.key)?.item?.participation?.phase==='observe'&&!locate(c.key)?.item?.superseded);
  assert.ok(list.length,'members were individually asked whether to participate');
  for(const c of list)finish(c.id,JSON.stringify(values[c.id]||{decision:'pass'}));
  await tick();
}
async function startAnswer(id='a',text='基于当前材料，我认为应自动恢复连接。',room={action:'answer'}) {
  await proposals({[id]:speak('指出连接恢复这个具体问题')});
  assert.equal(calls.at(-1).id,id);assert.equal(calls.at(-1).phase,'speak');
  const reply=finish(id,text+marker({room}));await tick();await tick();return reply;
}
const latest = id => calls.findLast(c=>c.id===id);
function publicEntries() { return collaborationTimelineEntries(state(),sessions).filter(e=>e.message?.role==='assistant'); }
async function review(status='satisfied',issues=[]) {
  const call=calls.findLast(c=>running.has(c.id)&&locate(c.key)?.item?.participation?.review&&!locate(c.key)?.item?.superseded);
  assert.ok(call,'progress review uses its own durable private invitation');
  const item=locate(call.key).item;
  finish(call.id,JSON.stringify({status,summary:status==='satisfied'?'已覆盖用户本次问题':'仍有用户目标内的必要缺口',evidence:[item.participation.eventId],issues}));
  await tick();await tick();
}
try {
  reset();await send('2+2等于多少？');
  assert.equal(participationOf(exchange()).schemaVersion,2);
  await startAnswer('a','2+2=4。');
  assert.equal(participationOf(exchange()).phase,'review');
  assert.equal(calls.at(-1).id,'b','peer review prefers a different author');
  assert.equal(teamInputPermission(state(),'b',calls.at(-1).key),'reply');
  await review();assert.equal(exchange().state,'completed');assert.equal(participationOf(exchange()).completion.outcome,'answer_ready');
  assert.equal(publicEntries().length,1);assert.ok(!publicEntries()[0].message.text.includes('"status"'));
  assert.equal(collaborationAgentResults(state(),sessions[1]).length,0,'private review cannot become a quote or public result');
  let before=calls.length;for(let i=0;i<6;i++)await tick();assert.equal(calls.length,before,'quiet never polls or wakes the team');

  reset();await send('请每个人分别独立发表一个观点。');
  await startAnswer('a','A-INDEPENDENT-OPINION',{action:'answer',required:['1号','2号','3号']});
  assert.equal(participationOf(exchange()).phase,'required');
  assert.deepEqual(participationOf(exchange()).obligations.map(o=>o.state),['satisfied','running','running']);
  assert.deepEqual(visibleReceipts(),['replied','running','running'],'production route and UI agree: slow required responses stay green');
  assert.ok(latest('b').prompt.includes('同一问题快照'));
  assert.ok(!latest('b').prompt.includes('A-INDEPENDENT-OPINION'),'independent opinions do not see the first member answer');
  assert.ok(!latest('c').prompt.includes('A-INDEPENDENT-OPINION'));
  const slowKey=latest('c').key;
  finish('b','B-INDEPENDENT-OPINION');await tick();
  assert.equal(locate(slowKey).t.state,'sent');assert.ok(!locate(slowKey).item.superseded,'a fast peer cannot revoke the slow required response');
  assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='c').state,'running');
  assert.deepEqual(visibleReceipts(),['replied','replied','running'],'a fast required answer must not flash an error on the slow peer');
  store.update(task.id,root,undefined,s=>reconcileParticipation(s.conversation.exchanges[0],s,sessions,Date.now()+130_000));
  assert.equal(locate(slowKey).t.state,'sent','optional 120-second timeout is not a required-response deadline');
  const priorCalls=calls.length;await advanceTeamActivities(new TaskCollaborationStore(db),task.id,root,sessions,id=>running.has(id),submit);assert.equal(calls.length,priorCalls,'restart does not resubmit slow response');
  finish('c','C-INDEPENDENT-OPINION');await tick();await tick();
  assert.equal(exchange().state,'completed');assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');
  assert.equal(publicEntries().length,3);assert.ok(participationOf(exchange()).obligations.every(o=>o.state==='satisfied'));
  assert.ok(state().instructions[0].deliveries.every(d=>d.receipt==='replied'),'public receipts come only from actual answers');

  reset();await send('每个人先独立发表观点，然后1号结合大家的观点给出综合结论。');
  await startAnswer('a','A 的独立观点。',{action:'answer',required:['1号','2号','3号'],reviewAfterResponses:true});
  finish('b','B 的独立观点。');finish('c','C 的独立观点。');await tick();await tick();
  assert.equal(participationOf(exchange()).phase,'review','collecting required responses is not premature completion of a compound goal');
  await review('continue',[{id:'synthesis',question:'1号需要结合三人的真实观点给出综合结论。',evidence:[participationOf(exchange()).eventId]}]);
  assert.ok(latest('a').prompt.includes('B 的独立观点。'));assert.ok(latest('a').prompt.includes('C 的独立观点。'));
  await proposals({a:speak('依据三人的真实公开观点给出综合结论')});
  finish('a','结合 A、B、C 的独立观点，综合结论如下。');await tick();await review();
  assert.equal(exchange().state,'completed');assert.equal(publicEntries().length,4,'three independent views plus the user-required synthesis');

  reset();await send('简单问题不要等待正在忙别的任务的复核成员。');
  await proposals({a:speak('可以直接回答')});running.add('b');
  finish('a','正式回答。'+marker({room:{action:'answer'}}));await tick();await tick();
  assert.equal(latest('c').id,'c');assert.ok(locate(latest('c').key).item.participation.review,'an available peer handles review instead of waiting on the occupied CLI');
  await review();assert.equal(exchange().state,'completed');running.delete('b');

  reset();await send('大家分别回答，再慢也不要用别人的回答代替。');
  await startAnswer('a','1号回答。',{action:'answer',required:['1号','2号','3号']});
  finish('b','2号回答。');finish('c','',{failure:true});await tick();
  assert.equal(exchange().state,'blocked');assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  assert.equal(publicEntries().length,2);
  assert.deepEqual(visibleReceipts(),['replied','replied','failed'],'an actual failed required response remains visible');
  await action('retry');await tick();
  assert.equal(latest('c').phase,'speak');assert.equal(running.size,1,'only failed required member is retried');
  assert.deepEqual(visibleReceipts(),['replied','replied','running'],'actual retry clears the stale red state without re-running successful peers');
  finish('c','3号重试后的本人回答。');await tick();await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected');assert.equal(publicEntries().length,3);

  reset();await send('全员直接发表本人观点。');
  await startAnswer('a','A',{action:'answer',required:['1号','2号','3号']});finish('b','B');
  for(let i=0;i<2;i++){finish('c','不得代替本人回应的交接。'+marker({room:{action:'answer'}}));await tick();}
  assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  assert.equal(exchange().turns.filter(t=>t.sessionId==='c').at(-1).nativeOutcome,'completed','bad protocol is not an unknown native call');
  await action('retry');await tick();finish('c','C 明确本人观点。');await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected','explicit bounded retry may recover known-finished reply-only format failure');

  reset();await send('全员分别发表意见。');await startAnswer('a','A',{action:'answer',required:['1号','2号','3号']});
  const firstId=exchange().id, firstRequired=latest('c').key;
  await send('顺便问一个不影响刚才意见收集的小问题。');
  assert.equal(state().conversation.exchanges[0].work.conversation.participation.phase,'required');
  assert.ok(!locate(firstRequired).item.superseded,'a side question retains already accepted response obligations');
  finish('b','B');finish('c','C');await tick();await tick();
  assert.ok(state().conversation.exchanges.find(e=>e.id===firstId).work.conversation.participation.obligations.every(o=>o.state==='satisfied'));

  reset();await send('分别回答。');await startAnswer('a','A',{action:'answer',required:['1号','2号','3号']});
  await action('finish');for(const id of [...running])finish(id,'用户停止后迟到的回答');await tick();
  assert.equal(exchange().state,'completed');assert.equal(participationOf(exchange()).obligations.find(o=>o.sessionId==='c').state,'cancelled');
  assert.ok(!publicEntries().some(e=>e.message.text.includes('迟到')));

  reset();await send('解释如何恢复连接，并说明避免重复执行。');await startAnswer('a','可以自动恢复连接。');
  const first=publicEntries()[0].message.id;
  const issue={id:'idempotency',question:'恢复时如何避免同一命令重复执行？',evidence:[first]};
  await review('continue',[issue]);
  assert.ok(latest('a').prompt.includes('恢复时如何避免同一命令重复执行？'),'observers receive the concrete outstanding user-goal gap');
  await proposals({b:speak('按稳定消息ID去重','challenge',[first])});finish('b','恢复采用稳定消息ID，已完成命令不重新执行。');await tick();
  await review();assert.equal(exchange().state,'completed');assert.equal(publicEntries().length,2);

  reset();await send('给出一个方案。');await startAnswer('a','初始方案。');
  for(let i=0;i<3;i++) {
    const current=participationOf(exchange()).eventId;
    await review('continue',[{id:'same-gap',question:'用户明确要求但尚未回答的同一缺口',evidence:[current]}]);
    if(i<2){await proposals({a:speak(`不同措辞但仍未解决缺口${i}`)});finish('a',`未解决缺口的重复补充${i}`);await tick();}
  }
  assert.equal(exchange().state,'paused');assert.equal(participationOf(exchange()).completion.outcome,'needs_input');
  before=calls.length;await tick();await tick();assert.equal(calls.length,before,'stalled progress cannot cause an endless agent echo loop');

  reset();await send('评估这份不存在的附件。');await startAnswer('a','请先提供附件。');
  await review('needs_input',[{id:'attachment',question:'请上传需评估的附件。',evidence:[participationOf(exchange()).eventId]}]);
  assert.equal(participationOf(exchange()).completion.outcome,'needs_input');assert.ok(exchange().work.question);

  reset();await send('不能公开目标检查协议。');await startAnswer('a','正式回答。');
  const check=latest('b');finish('b',JSON.stringify({status:'satisfied',summary:'伪造引用',evidence:['not-visible'],issues:[]}));await tick();
  assert.equal(latest('b').phase,'observe','one bounded review format correction is allowed');
  finish('b',JSON.stringify({status:'satisfied',summary:'仍伪造引用',evidence:['not-visible'],issues:[]}));await tick();
  assert.equal(exchange().state,'blocked');assert.equal(publicEntries().length,1,'invalid private assessment is never published');


  reset();await send('全员独立回答，队列等待不能算超时。');await startAnswer('a','A',{action:'answer',required:['1号','2号','3号']});
  finish('b','B');await tick();
  const slow=latest('c'), cs=sessions.find(s=>s.id==='c');cs.pendingInputs=[{clientMutationId:slow.key}];
  store.update(task.id,root,undefined,s=>reconcileParticipation(s.conversation.exchanges[0],s,sessions,Date.now()+700_000));
  assert.equal(locate(slow.key).t.state,'sent','queued inputs are not subjected to the active response idle timeout');
  cs.pendingInputs=[];
  store.update(task.id,root,undefined,s=>reconcileParticipation(s.conversation.exchanges[0],s,sessions,Date.now()+700_000));
  assert.equal(exchange().state,'blocked');assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  const retryBlocked=await fetch(base+'/activity-action',{method:'POST',headers,body:JSON.stringify({sessionId:'a',activityId:exchange().id,revision:state().revision,action:'retry',requestId:'unknown-native-retry'})});
  assert.equal(retryBlocked.status,409,'idle timeout never grants permission to submit the same uncertain native response twice');
  finish('c','C 迟到但真实的本人回应');await tick();await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'responses_collected','a still-valid late native result heals the timeout without replay');

  reset();await send('请每人作答。');await startAnswer('a','A',{action:'answer',required:['1号','2号','3号']});
  const previous=exchange().id, withdrawn=participationOf(exchange()).obligations.find(o=>o.sessionId==='c').id;
  await send('不需要3号回复刚才的问题了，1号确认一下就好。');
  store.update(task.id,root,undefined,s=>{participationOf(s.conversation.exchanges.at(-1)).limits.selectionGraceMs=0;});
  finish('a',JSON.stringify(speak('解释用户对原回应义务的撤回')));await tick();
  assert.equal(latest('a').phase,'speak');
  finish('a','已撤回3号的待回应事项。'+marker({room:{action:'answer',cancelResponses:[withdrawn]}}));await tick();await tick();
  const prev=()=>state().conversation.exchanges.find(e=>e.id===previous);
  assert.equal(participationOf(prev()).obligations.find(o=>o.sessionId==='c').state,'cancelled');
  assert.ok(abandonedParticipationInputs(state()).some(v=>v.sessionId==='c'),'explicit withdrawal uses precise reply-only input cancellation');
  if(running.has('b'))finish('b','B 仍然保留的回应');await tick();
  assert.notEqual(participationOf(prev()).completion?.outcome,'responses_collected','withdrawn responses are not fabricated successes');

  reset();await send('达到安全上限后保留回答。');
  store.update(task.id,root,undefined,s=>{participationOf(s.conversation.exchanges[0]).limits.replies=1;});
  await startAnswer('a','正式回答。');
  await review('continue',[{id:'budget-gap',question:'用户要求的必要细节尚未回答',evidence:[participationOf(exchange()).eventId]}]);
  assert.equal(participationOf(exchange()).completion.outcome,'budget');
  assert.equal(participationOf(exchange()).replies,1);await action('resume');await tick();await review();
  assert.equal(participationOf(exchange()).replies,1,'budget resume does not recount or replay an accepted answer');

  reset();await send('2+2等于多少？');
  store.update(task.id,root,undefined,s=>{participationOf(s.conversation.exchanges[0]).limits.replies=1;});
  await startAnswer('a','4。');await review();
  assert.equal(participationOf(exchange()).completion.outcome,'answer_ready','reaching the reply cap is not an artificial failure when the goal is already met');

  const plan={done:true,requests:[
    {key:'implement',member:'2号',task:'修改feature.txt并验证内容',access:'execute',workspaceAccess:'write',acceptance:['文件内容正确'],artifacts:['feature.txt']},
    {key:'verify',member:'3号',task:'独立读取并测试feature.txt',access:'execute',workspaceAccess:'write',after:['implement'],verifies:['implement'],acceptance:['独立检查通过']}
  ]};
  const result=(criterion,command)=>marker({done:true,result:{summary:'完成本项真实执行与检查',checks:[{criterion,status:'passed',evidence:[`command:${command}`]}]}});
  reset();await send('修改功能，并独立检查后交付。');await proposals({a:speak('真实工程需交给执行项')});
  finish('a','分配实现与独立复验。'+marker(plan));await tick();
  assert.equal(participationOf(exchange()).phase,'work');assert.equal(latest('b').phase,undefined);assert.equal(teamInputPermission(state(),'b',latest('b').key),'full');
  assert.ok(!running.has('c'),'verification waits for real implementation output');
  fs.writeFileSync(path.join(root,'feature.txt'),'verified feature\n');
  finish('b','实现完成。'+result('文件内容正确','fixture-command'),{tool:true});await tick();
  assert.ok(running.has('c'));assert.ok(latest('c').prompt.includes('独立检查通过'));
  assert.equal(exchange().work.items.find(i=>i.key==='implement').executionResult.artifacts[0].path,'feature.txt');
  finish('c','独立验证通过。'+result('独立检查通过','fixture-check'),{tool:'fixture-check'});await tick();await tick();
  assert.equal(exchange().state,'completed');assert.equal(participationOf(exchange()).completion.outcome,'execution_verified');
  assert.ok(!calls.some(c=>locate(c.key)?.item?.participation?.review),'engineering completion never starts unbounded optional chatter');
  before=calls.length;await advanceTeamActivities(new TaskCollaborationStore(db),task.id,root,sessions,id=>running.has(id),submit);assert.equal(calls.length,before,'completed side effects are not replayed on restart');

  reset();await send('修改功能并核验。');await proposals({a:speak('工程计划')});finish('a','安排工程。'+marker(plan));await tick();
  finish('b','声称通过但使用了伪造证据。'+result('文件内容正确','not-executed'),{tool:true});await tick();
  assert.notEqual(exchange().state,'completed');assert.ok(!running.has('c'));assert.ok(exchange().turns.some(t=>t.nativeOutcome==='completed'&&t.state==='blocked'));
  assert.equal(participationOf(exchange()).completion.outcome,'incomplete');
  before=calls.length;await tick();await tick();assert.equal(calls.length,before,'invalid engineering result is not retried automatically');
  const unsafe=await fetch(base+'/activity-action',{method:'POST',headers,body:JSON.stringify({sessionId:'a',activityId:exchange().id,revision:state().revision,action:'retry',requestId:'do-not-replay-writes'})});
  assert.equal(unsafe.status,409,'a generic retry cannot replay completed write side effects');

  reset();await send('执行计划的验收合同不可偷改。');await proposals({a:speak('工程计划')});
  const bad=structuredClone(plan);bad.requests[1].member='2号';
  const copy=structuredClone(exchange());const denied=consumeTeamWorkReply(copy,copy.turns.at(-1),'不安全计划。'+marker(bad),root,members);
  assert.match(denied.issue,/不同/);assert.equal(copy.work.items.filter(i=>i.access==='execute').length,0,'a rejected graph has no partially committed execution authority');
  const noEvidence=structuredClone(plan);delete noEvidence.requests[0].acceptance;
  const rejected=consumeTeamWorkReply(structuredClone(exchange()),exchange().turns.at(-1),'不完整计划。'+marker(noEvidence),root,members);assert.match(rejected.issue,/acceptance/);

  reset();await send('修改后需要独立验收。');await proposals({a:speak('工程计划')});finish('a','安排工程。'+marker(plan));await tick();
  store.update(task.id,root,undefined,s=>{s.instructions[0].fingerprint='edited-source-fingerprint';});
  await tick();
  assert.equal(participationOf(exchange()).phase,'superseded');
  assert.equal(exchange().work.items.find(i=>i.key==='verify').state,'cancelled','edited source cannot authorize waiting execution');
  const callsBeforeStale=calls.length;
  finish('b','旧执行的真实记录保留，但不得交接后续。'+marker(plan),{tool:true});await tick();await tick();
  assert.equal(exchange().state,'completed');assert.equal(participationOf(exchange()).completion.outcome,'cancelled');
  assert.equal(calls.length,callsBeforeStale,'stale execution receipt cannot dispatch another job');
  assert.equal(exchange().work.items.filter(i=>i.access==='execute').length,2,'stale reply cannot append authority');

  reset();await send('修改功能并独立检查，允许之后明确撤回。');await proposals({a:speak('工程计划')});finish('a','安排工程。'+marker(plan));await tick();
  const stoppedGoal=exchange().id;
  await send('终止刚才的整个修改目标，未开始的工作都不要再执行。',{recipients:['a']});
  assert.ok(exchange().work.conversation.pendingGoals.some(g=>g.id===stoppedGoal),'semantic control receives the exact durable goal ID');
  store.update(task.id,root,undefined,s=>{participationOf(s.conversation.exchanges.at(-1)).limits.selectionGraceMs=0;});
  finish('a',JSON.stringify(speak('明确撤回整项工程目标','control')));await tick();
  finish('a','已停止该目标的后续派发，当前工具安全收集结果。'+marker({room:{action:'answer',cancelGoals:[stoppedGoal]}}));await tick();await tick();
  const stopped=()=>state().conversation.exchanges.find(e=>e.id===stoppedGoal);
  assert.equal(participationOf(stopped()).completion.outcome,'cancelled');
  assert.equal(stopped().work.items.find(i=>i.key==='verify').state,'cancelled');
  assert.ok(running.has('b'),'explicit cancellation does not force-kill a running write');
  finish('b','已开始的工具结果安全保留。'+marker(plan),{tool:true});await tick();
  assert.ok(!calls.some(c=>locate(c.key)?.e.id===stoppedGoal && locate(c.key)?.item.key==='verify'),'a cancelled goal never starts its waiting verifier');

  reset();await send('修改后检查产物是否仍为验收版本。');await proposals({a:speak('工程计划')});finish('a','安排工程。'+marker(plan));await tick();
  fs.writeFileSync(path.join(root,'feature.txt'),'implementation-version\n');
  finish('b','实现完成。'+result('文件内容正确','fixture-command'),{tool:true});await tick();
  fs.writeFileSync(path.join(root,'feature.txt'),'changed-after-implementation\n');
  finish('c','独立检查。'+result('独立检查通过','fixture-check'),{tool:'fixture-check'});await tick();
  assert.equal(participationOf(exchange()).completion.outcome,'incomplete','changed artifacts require real re-verification, not chat consensus');

  reset();await send('两轮正式辩论，最后由3号收尾，现在开始。');
  const debatePlan={goal:'比较两种方案',speakers:[{member:'1号',role:'正方'},{member:'2号',role:'反方'}],reviewer:'3号',rounds:{count:2,policy:'exact'},reviewTiming:'final'};
  await startAnswer('c','按用户要求开始两轮辩论。',{action:'start',plan:debatePlan});
  const activity=()=>state().activities.at(-1);
  assert.ok(running.has('a'));assert.equal(participationOf(exchange()).phase,'quiet','activity control does not start optional follow-up chat');
  finish('a','正方第一轮论证。');await tick();assert.ok(running.has('b'));
  const agreementBeforeSideQuestion=JSON.stringify(activity().work.agreement);
  await send('3号，旁问一下，轮次是什么意思？只解释词义。',{recipients:['c']});
  store.update(task.id,root,undefined,s=>{participationOf(s.conversation.exchanges.at(-1)).limits.selectionGraceMs=0;});
  finish('c',JSON.stringify(speak('只解释词义，不改变正式活动')));await tick();
  finish('c','轮次是双方各完成一次正式发言的计数。'+marker({room:{action:'answer',responseScope:'addressed',responseMembers:['3号']}}));await tick();await tick();
  assert.equal(JSON.stringify(activity().work.agreement),agreementBeforeSideQuestion);
  assert.ok(running.has('b'),'side question never cancels the pending formal contribution');
  await review();
  finish('b','反方第一轮反驳。');await tick();
  finish('a','正方第二轮论证。');await tick();finish('b','反方第二轮反驳。');await tick();
  const debateEvidence=activity().work.agreement.speakers.map(id=>{
    const i=activity().work.items.filter(i=>i.sessionId===id&&i.state==='done'&&i.agreementStep?.type==='contribution').at(-1);
    return activity().turns.find(t=>t.id===i.resultTurnId).reply.id;
  });
  finish('c','根据两轮正式发言完成收尾。'+marker({decision:'finish',evidence:debateEvidence}));await tick();
  assert.equal(activity().state,'completed');
  assert.equal(activity().turns.filter(t=>t.kind!=='ack'&&t.state==='done').length,5,'exact activity count is four contributions and one final review; side questions do not consume rounds');

  console.log('Group goal lifecycle passed: convergence, durable independent responses, slow/queued/late members, exact withdrawal, partial retry, budgets, engineering evidence and artifact versions, edit fencing, and exact debate rounds with side questions.');
} finally {server.closeAllConnections();await new Promise(r=>server.close(r));db.close();fs.rmSync(root,{recursive:true,force:true});}
