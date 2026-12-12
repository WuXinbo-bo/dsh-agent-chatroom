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
import { abandonedParticipationInputs, parseParticipationProposal, participationEvidence, participationOf, reconcileParticipation } from '../server/tasks/groupParticipation.ts';
import { applyTeamWorkCommand, consumeTeamWorkReply } from '../server/tasks/teamWork.ts';
import { rewriteGroupConversation } from '../server/tasks/groupConversationEdit.ts';
import { freezeGroupEntry, remapGroupHistory } from '../server/tasks/conversationHistory.ts';
import { nativeInputText } from '../server/engines/nativeInput.ts';
import { captureNativeTurnIdentity } from '../server/engines/turnLifecycle.ts';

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
  if(tool)s.messages.push({id:`tool-${++serial}`,role:'event',eventType:'tool.completed',activityCategory:'command',activityPhase:'completed',text:'actual fixture receipt',createdAt:new Date().toISOString()});
  let reply;
  if(!failure&&!cancelled){reply=`answer-${++serial}`;s.messages.push({id:reply,role:'assistant',text,createdAt:new Date().toISOString()});}
  s.messages.push({id:`end-${++serial}`,role:'event',eventType:cancelled?'turn.stopped':failure?'turn.failed':'turn.completed',text:cancelled?'cancelled optional probe':failure?'fixture failure':'done',createdAt:new Date().toISOString()});
  running.delete(id);s.status=cancelled?'stopped':failure?'failed':'completed';return reply;
}
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.authUser={id:'owner',role:'owner'};next();});
const controller=registerTaskCollaborationRoutes(app,{
  useRoomMessages:()=>true,useNaturalTeam:()=>true,useAutonomousParticipation:()=>true,
  store:contexts,collaboration:store,sessionById:id=>sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>root,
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
  // Historical v1 recovery remains stable; v2/default behavior has its own end-to-end suite.
  store.update(task.id,root,undefined,s=>{const e=s.conversation?.exchanges.at(-1);if(e?.work?.conversation?.participation)e.work.conversation.participation.schemaVersion=1;});
  let removed=[];
  store.update(task.id,root,undefined,s=>{removed=restoreLegacyGroupExchange(s.conversation?.exchanges.at(-1),1);});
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
  for(const s of sessions){s.messages=[];s.status='idle';}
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
try {
  reset();await send('较慢的可选观察不能卡住已选出的发言');
  store.update(task.id,root,undefined,s=>{participationOf(s.conversation.exchanges[0]).limits.selectionGraceMs=0;});
  finish('a',JSON.stringify(speak('我有具体回答')));finish('b',JSON.stringify({decision:'pass'}));await tick();
  assert.equal(calls.at(-1).phase,'speak');assert.equal(calls.at(-1).id,'a');
  const oldProbe=exchange().turns.find(t=>t.sessionId==='c');
  assert.ok(exchange().work.items.find(i=>i.id===oldProbe.workItemId).superseded);
  finish('c','',{cancelled:true});await tick();
  assert.equal(exchange().turns.find(t=>t.id===oldProbe.id).state,'rejected','host-cancelled obsolete probe is discarded, not a failed business turn');
  assert.ok(!exchange().turns.some(t=>t.state==='blocked'));
  finish('a','实际公开回答。'+marker({room:{action:'answer'}}));await tick();await tick();await proposals();
  assert.equal(exchange().state,'completed','cancelled optional probe cannot poison completion');

  reset();await send('这个方案有什么遗漏？',{requestId:'same-request'});
  assert.deepEqual(calls.map(c=>[c.id,c.phase]),[['a','observe'],['b','observe'],['c','observe']]);
  assert.equal(exchange().work.coordinatorId,'','no preselected interpreter');
  assert.ok(calls.every(c=>c.prompt.includes('独立判断')&&teamInputPermission(state(),c.id,c.key)==='reply'));
  const firstReply=await startAnswer();
  assert.equal(participationOf(exchange()).generation,1);
  assert.ok(calls.filter(c=>c.phase==='observe').slice(-3).every(c=>c.prompt.includes(firstReply)&&c.prompt.includes('自动恢复连接')),'every member observes the actual reply');
  assert.ok(!exchange().work.items.some(i=>i.key.startsWith('respond-')),'no coordinator-created batch');
  assert.equal(state().instructions[0].deliveries.find(d=>d.sessionId==='b').receipt,'recorded','observation is not a public response');
  await proposals({b:speak('补充恢复时避免重复投递','challenge',[firstReply])});
  assert.equal(calls.at(-1).id,'b');const secondReply=finish('b','回应1号：恢复时还应按消息ID避免重复投递。');await tick();
  assert.ok(calls.filter(c=>c.phase==='observe').slice(-3).every(c=>c.prompt.includes(secondReply)));
  await proposals();assert.equal(exchange().state,'completed');assert.equal(participationOf(exchange()).phase,'quiet');
  const published=collaborationTimelineEntries(state(),sessions).filter(e=>e.message?.role==='assistant');
  assert.deepEqual(published.map(e=>e.sessionId),['a','b']);assert.ok(published.every(e=>!e.message.text.includes('"decision"')));
  assert.ok(collaborationAgentResults(state(),sessions[2]).length===0,'private participation output is never a selectable public result');
  const before=calls.length;await send('这个方案有什么遗漏？',{requestId:'same-request'});await tick();assert.equal(calls.length,before,'idempotent source retry');
  await send('新的问题，请重新核对刚才已经公开的结论。');assert.ok(calls.length>before,'quiet is not closed room');
  await proposals({b:speak('纠正上一条交换中的真实公开结论','challenge',[firstReply])});
  assert.equal(calls.at(-1).id,'b');assert.equal(calls.at(-1).phase,'speak','a new user message does not make public history impossible to cite');

  reset();await send('@2号 你先回答。',{recipients:['b']});
  assert.deepEqual(calls.map(c=>c.id),['a','b','c'],'public observation is separate from @ reminders');
  await proposals({a:speak('另一个观点'),b:speak('回答针对我的问题')});assert.equal(calls.at(-1).id,'b');
  finish('b','我先回应。'+marker({room:{action:'answer'}}));await tick();await tick();
  await proposals({c:speak('我有一个刚出现的实际遗漏','supplement')});assert.equal(calls.at(-1).id,'c','non-mentioned member may independently supplement later');
  finish('c','补充2号刚才遗漏的去重边界。');await tick();await proposals();

  reset();await send('只让2号回答，其他人不要插话。',{recipients:['b']});
  await startAnswer('b','这是我的回答。',{action:'answer',responseScope:'addressed'});
  assert.deepEqual(calls.filter(c=>c.phase==='observe').slice(-1).map(c=>c.id),['b']);
  assert.equal(participationOf(exchange()).scope,'addressed');await proposals();

  reset();await send('没有用@选择器，但只让2号继续回答。');
  await startAnswer('b','这是限定成员的回答。',{action:'answer',responseScope:'addressed',responseMembers:['2号']});
  assert.deepEqual(participationOf(exchange()).scopeMembers,['b']);
  assert.deepEqual(calls.filter(c=>c.phase==='observe').slice(-1).map(c=>c.id),['b']);await proposals();

  reset();await send('未使用@，只让2号回答，其他人不要回答。');
  await proposals({a:speak('错误地请求首答'),b:speak('回应针对我的问题')});
  assert.equal(calls.at(-1).id,'a');
  const contradictory=structuredClone(exchange());
  const restrictedAnswer='不应公开的越界首答。'+marker({room:{action:'answer',responseScope:'addressed',responseMembers:['2号']}});
  const restrictionIssue=consumeTeamWorkReply(contradictory,contradictory.turns.at(-1),restrictedAnswer,root,members);
  assert.match(restrictionIssue.issue,/首答成员不在用户限定回应范围/);
  assert.equal(contradictory.work.conversation.decision,undefined,'contradictory constraints grant no authority');
  finish('a',restrictedAnswer);await tick();
  assert.ok(!collaborationTimelineEntries(state(),sessions).some(e=>e.message?.text.includes('不应公开的越界首答')),'a self-declared out-of-scope answer stays unpublished');
  assert.equal(calls.at(-1).id,'a','one bounded correction is still permitted');
  finish('a',restrictedAnswer);await tick();
  assert.equal(calls.at(-1).id,'b','after the invalid speaker is retired, the allowed member can answer');
  finish('b','指定成员的合法首答。'+marker({room:{action:'answer',responseScope:'addressed',responseMembers:['2号']}}));await tick();await tick();await proposals();
  assert.deepEqual(collaborationTimelineEntries(state(),sessions).filter(e=>e.message?.role==='assistant').map(e=>e.sessionId),['b']);

  reset();await send('大家分别给出自己的结论。');
  await startAnswer('a','1号自己的结论。',{action:'answer',required:['1号','2号','3号']});
  await proposals({b:speak('2号的独立结论'),c:speak('3号的独立结论')});assert.equal(calls.at(-1).id,'b');
  finish('b','2号结论。');await tick();
  await proposals({c:speak('3号的独立结论，已考虑2号刚说的内容')});assert.equal(calls.at(-1).id,'c');
  finish('c','3号结论。');await tick();await proposals();assert.equal(exchange().state,'completed');

  reset();await send('没人愿意说也不能让用户无响应。');await proposals();
  assert.equal(calls.at(-1).phase,'speak');assert.equal(participationOf(exchange()).diagnostics.fallbacks,1);
  finish(calls.at(-1).id,'还缺少具体方案，请提供你希望检查的内容。'+marker({room:{action:'answer'}}));await tick();await tick();await proposals();assert.equal(exchange().state,'completed');

  reset();await send('一位观察者故障不能锁死全组。');finish('c','',{failure:true});
  finish('a',JSON.stringify(speak('我能回答')));finish('b',JSON.stringify({decision:'pass'}));await tick();
  assert.equal(calls.at(-1).id,'a');assert.equal(calls.at(-1).phase,'speak');assert.ok(participationOf(exchange()).unavailable.includes('c'));
  finish('a','仍然可以回应。'+marker({room:{action:'answer'}}));await tick();await tick();await proposals();assert.equal(exchange().state,'completed');

  reset();await send('观察全部失败时如实保留，不假装沉默。');for(const id of [...running])finish(id,'',{failure:true});await tick();
  assert.equal(exchange().state,'blocked');assert.equal(participationOf(exchange()).diagnostics.observations,0);
  await send('现在重新提问。');assert.ok(running.size>0,'a previous failure does not poison the room');

  reset();await send('旧问题');const oldId=exchange().id;const old=calls.map(c=>({...c}));
  await send('先不要讨论旧问题，只分析这个新问题。');assert.equal(participationOf(state().conversation.exchanges[0]).phase,'superseded');
  for(const c of old)finish(c.id,JSON.stringify(speak('过期意向不得接话')));await tick();await tick();
  assert.ok(!calls.some(c=>locate(c.key)?.e.id===oldId&&c.phase==='speak'));
  assert.ok(!collaborationTimelineEntries(state(),sessions).some(e=>e.message?.text.includes('过期意向不得接话')));

  reset();await send('持久化恢复不重复调用');const sent=calls.length;
  await advanceTeamActivities(new TaskCollaborationStore(db),task.id,root,sessions,id=>running.has(id),submit);assert.equal(calls.length,sent);
  assert.ok(store.pendingActivities().some(p=>p.task===task.id));
  await proposals({b:speak('恢复后继续回答')});assert.equal(calls.at(-1).id,'b');

  reset();await send('过期观察不能阻挡已有必要回应');
  finish('a',JSON.stringify(speak('已有可回答内容')));finish('b',JSON.stringify({decision:'pass'}));await tick();
  store.update(task.id,root,undefined,s=>{const p=participationOf(s.conversation.exchanges[0]);p.firstProposalAt=new Date(Date.now()-5000).toISOString();});await tick();
  assert.equal(calls.at(-1).id,'a');assert.equal(calls.at(-1).phase,'speak','slow c is not a global barrier');

  reset();await send('调用预算包含判断与正式回复');store.update(task.id,root,undefined,s=>{s.conversation.exchanges[0].work.safetyBudget=3;});
  await proposals({a:speak('有必要回答')});assert.equal(exchange().work.pauseReason,'budget');assert.equal(calls.length,3);

  reset();await send('编辑期间不得复活旧交换');let edited=false;
  // Clear while a fresh exchange's first native submit is awaiting admission.
  for(const id of [...running])finish(id,JSON.stringify({decision:'pass'}));await tick();
  reset();duringSubmit=async()=>{if(edited)return;edited=true;store.update(task.id,root,undefined,s=>{s.conversationEpoch++;s.conversation.exchanges=[];s.instructions=[];});};
  await send('发送后立即编辑');assert.equal(state().conversation.exchanges.length,0,'late dispatch save does not resurrect removed exchange');

  reset();let rewritten=false;
  duringSubmit=async()=>{if(rewritten)return;rewritten=true;store.update(task.id,root,undefined,s=>rewriteGroupConversation(s,sessions,[],{requestId:'rewrite-live-submit',fingerprint:'new',entryId:'old',inputId:'new'}));};
  await send('真实改写流程会删除整个conversation，不只是清空列表');
  assert.equal(state().conversation,undefined,'a real group rewrite cannot be resurrected by an awaiting submit');
  assert.equal(state().conversationEpoch,1);assert.equal(calls.length,1,'no remaining old observers are submitted after rewrite');

  reset();await send('保留的用户前文');await startAnswer('a','保留的公开回答，不含私有判断。');await proposals();
  const prefix=collaborationTimelineEntries(state(),sessions).filter(e=>e.kind==='instruction'||e.message?.role==='assistant').map(freezeGroupEntry);
  assert.ok(!JSON.stringify(prefix).includes('"decision"'),'only accepted public narrative enters immutable history');
  store.update(task.id,root,undefined,s=>rewriteGroupConversation(s,sessions,prefix,{requestId:'rewrite-prefix',fingerprint:'prefix',entryId:'old',inputId:'next'}));
  const beforeHistory=calls.length;
  await advanceTeamActivities(store,task.id,root,sessions,id=>running.has(id),submit);
  assert.equal(calls.length,beforeHistory,'historical source does not trigger observations or execution');
  await send('编辑后的新问题');
  assert.equal(participationOf(exchange()).epoch,1);
  assert.ok(calls.slice(beforeHistory).every(c=>c.prompt.includes('保留的公开回答')),'fresh observations receive retained public history');

  reset();store.update(task.id,root,undefined,s=>{s.history=remapGroupHistory(prefix,new Map());});
  await advanceTeamActivities(store,task.id,root,sessions,id=>running.has(id),submit);assert.equal(calls.length,0,'new branch history is inert');
  await send('在新群里继续，不重放历史中的任务');assert.ok(calls.every(c=>c.phase==='observe'));
  await proposals({b:speak('核对保留历史中的真实说法','challenge',[prefix.find(e=>e.message?.role==='assistant').message.id])});
  assert.equal(calls.at(-1).id,'b');assert.equal(calls.at(-1).phase,'speak','frozen history is citable but never executable');

  reset();await send('private-DO-NOT-SHARE',{visibility:'private',responsePolicy:'each',recipients:['a']});const privateReply=finish('a','private-result-DO-NOT-SHARE');await tick();
  await send('公开问题');assert.ok(calls.filter(c=>c.phase==='observe').every(c=>!c.prompt.includes('DO-NOT-SHARE')));
  const visible=participationEvidence(exchange(),exchange().work.items.find(i=>i.participation?.phase==='observe'));
  assert.ok(!visible.has(privateReply),'private history is not valid evidence');
  assert.throws(()=>parseParticipationProposal(JSON.stringify(speak('伪造私聊引用','challenge',[privateReply])),visible),/实际可见/);

  reset();await send('过长公开历史');const omittedReply=await startAnswer('a','old-public-result'.repeat(2000));
  await proposals({b:speak('提供新的具体资料')});finish('b','new-public-result'.repeat(2000));await tick();
  assert.ok(!exchange().work.items.filter(i=>i.participation?.phase==='observe'&&i.participation.generation===participationOf(exchange()).generation).some(i=>participationEvidence(exchange(),i).has(omittedReply)),'current-exchange results also obey the actual prompt budget');
  await proposals();
  await send('新问题的预算内上下文');
  assert.ok(!exchange().work.items.filter(i=>i.participation?.phase==='observe').some(i=>i.participation.contextEvidence.includes(omittedReply)),'omitted history cannot be cited merely because it exists in storage');

  reset();await send('普通邀请不是强制安排');await proposals({a:speak('先给实际观点')});
  finish('a','请2号看看，但由其自行决定。'+marker({room:{action:'discuss',members:['2号']}}));await tick();await tick();
  assert.ok(!exchange().work.items.some(i=>i.key.startsWith('respond-')));await proposals();assert.equal(exchange().state,'completed');

  reset();await send('实际检查文件，并请另一位复核');await proposals({a:speak('需要实际检查文件')});
  finish('a','请2号真实检查并交由3号核对。'+marker({done:true,requests:[{key:'inspect',member:'2号',task:'实际检查文件',access:'execute'},{key:'verify',member:'3号',task:'核对真实检查依据',access:'reply',after:['inspect']}]}));await tick();
  assert.equal(calls.at(-1).id,'b');assert.equal(teamInputPermission(state(),'b',calls.at(-1).key),'full');
  finish('b','检查结论：文件符合要求。',{tool:true});await tick();assert.equal(calls.at(-1).id,'c');
  finish('c','根据2号实际结果复核通过。');await tick();assert.ok(calls.at(-1).phase==='observe','real execution results become a new observation event');await proposals();

  reset();await send('先准备辩论，等我通知');await proposals({a:speak('解释本条明确活动约定','control')});
  finish('a','已准备。'+marker({room:{action:'hold',plan:{goal:'比较方案',speakers:[{member:'1号',role:'正方'},{member:'2号',role:'反方'}],reviewer:'3号',rounds:{count:2,policy:'exact'}},confirm:['1号','2号','3号']}}));await tick();
  assert.equal(state().activities.length,1);assert.equal(state().activities[0].work.agreement.count,2);
  assert.ok(calls.slice(-3).every(c=>locate(c.key)?.t.kind==='ack'),'formal activity keeps separate confirmation scheduling');

  reset();await send('发言失败可以让另一个真实贡献者接续');await startAnswer();
  await proposals({b:speak('2号有一个补充'),c:speak('3号有另一个补充')});assert.equal(calls.at(-1).id,'b');
  finish('b','',{failure:true});await tick();assert.equal(calls.at(-1).id,'c');
  assert.equal(new Set(exchange().work.items.map(i=>i.id)).size,exchange().work.items.length,'replacement speech slots have unique identities');
  finish('c','补充失败之后由3号给出自己的不同贡献。');await tick();await proposals();

  reset();await send('成员可以自然连续发言，不强制轮流');await startAnswer();
  await proposals({a:speak('根据上一条实际答复提出新的具体问题','question')});assert.equal(calls.at(-1).id,'a');
  finish('a','还有一个待确认的问题：重试键是否稳定？');await tick();await proposals();

  reset();await send('同一个已发表贡献不能用相同摘要继续循环');await startAnswer();
  await proposals({b:speak('指出连接恢复这个具体问题')});assert.equal(exchange().state,'completed');

  reset();await send('调用预算暂停后可以显式继续');store.update(task.id,root,undefined,s=>{s.conversation.exchanges[0].work.safetyBudget=3;});
  await proposals({a:speak('需要回答')});
  await action('resume');
  await tick();assert.equal(calls.at(-1).phase,'speak');
  finish('a','预算扩展后正常回答。'+marker({room:{action:'answer'}}));await tick();await tick();await proposals();

  reset();await send('公开发言上限暂停后也能继续观察');store.update(task.id,root,undefined,s=>{participationOf(s.conversation.exchanges[0]).limits.replies=1;});
  await startAnswer();assert.equal(exchange().work.pauseReason,'budget');
  await action('resume');
  await tick();assert.equal(calls.at(-1).phase,'observe');await proposals();

  reset();await send('全部观察失败后显式重试');for(const id of [...running])finish(id,'',{failure:true});await tick();
  await action('retry');
  await tick();await proposals({c:speak('重新连接后由本人回答')});assert.equal(calls.at(-1).id,'c');

  reset();await send('源消息指纹变化后旧意向无效');const oldExchangeId=exchange().id;
  store.update(task.id,root,undefined,s=>{s.instructions[0].fingerprint='changed-source';});await tick();
  assert.equal(participationOf(exchange()).phase,'superseded');
  assert.ok(!state().instructions[0].providedTo?.length,'old prompt does not prove the edited source was delivered');
  assert.ok(abandonedParticipationInputs(state()).every(v=>locate(v.mutationId)?.e.id===oldExchangeId));

  reset();await send('编辑代次变化也要失效，不依赖交换已删除');
  store.update(task.id,root,undefined,s=>{s.conversationEpoch++;});await tick();
  assert.equal(participationOf(exchange()).phase,'superseded');
  for(const id of [...running])finish(id,JSON.stringify(speak('旧代次不能复活')));
  await tick();assert.ok(!calls.some(c=>c.phase==='speak'),'stale epoch cannot publish a speech');

  reset();await send('结束自动接话时隐藏未完成的参与回执');await proposals({a:speak('尚在进行的公开回答')});
  await action('finish');finish('a','用户已经结束后到达的过期回答。'+marker({room:{action:'start'}}));await tick();
  assert.equal(exchange().state,'completed');assert.equal(state().activities.length,0);
  assert.ok(!collaborationTimelineEntries(state(),sessions).some(e=>e.message?.text.includes('过期回答')));

  reset();await send('源消息删除也不能留下永远观察的僵局');
  store.update(task.id,root,undefined,s=>{s.instructions=[];});await tick();
  assert.equal(participationOf(exchange()).phase,'superseded');

  assert.throws(()=>parseParticipationProposal('{"decision":"speak","kind":"challenge","summary":"具体质疑","evidence":["fake"]}',new Set(['real'])),/实际可见/);
  assert.throws(()=>parseParticipationProposal('{"decision":"speak","kind":"answer","summary":"x","confidence":1}',new Set()),/未允许/);
  reset();await send('后续接话不能暗中启动活动');await startAnswer();await proposals({b:speak('补充一个相关条件')});
  const invalid=structuredClone(exchange()), fakeTurn=invalid.turns.at(-1);
  const denied=consumeTeamWorkReply(invalid,fakeTurn,'不得修改用户规则。'+marker({room:{action:'start'}}),root,members);
  assert.match(denied.issue,/不能修改活动/);
  console.log('Autonomous group participation passed: member-owned proposals, actual-message continuation, silence, mentions, explicit restrictions/obligations, optional failures, bounded waiting/budgets, user interruption, epoch/edit fencing, restart idempotency, private context, nomination semantics and execution/activity boundaries.');
} finally {server.closeAllConnections();await new Promise(r=>server.close(r));db.close();fs.rmSync(root,{recursive:true,force:true});}

// Keep the existing CI entry point; both persisted v1 compatibility and the new
// default v2 boundary must pass. No package script/provider changes are needed.
await import('./test-group-goal-lifecycle.mjs');
await import('./test-group-execution-contract.mjs');
await import('./test-group-member-responsibility.mjs');
