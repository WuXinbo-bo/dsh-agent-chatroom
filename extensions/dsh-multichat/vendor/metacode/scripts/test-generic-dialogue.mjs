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
import { collaborationTimelineEntries } from '../server/tasks/collaborationTimeline.ts';
import { teamReplyTools } from '../server/tasks/teamPermissions.ts';
import { hasCollaborationInvitation } from '../server/tasks/collaborationExecutions.ts';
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
  useRoomMessages:()=>true,useNaturalTeam:()=>true,useAutonomousParticipation:()=>true,useDialogueProtocol:()=>true,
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


const latest = id=>calls.findLast(c=>c.id===id);
const activeCalls = ()=>calls.filter(c=>running.has(c.id)&&latest(c.id)?.key===c.key);
const entries = ()=>collaborationTimelineEntries(state(),sessions).filter(e=>e.message?.role==='assistant'&&e.presentation?.kind==='reply');
const reply = (id,text,dialogue,other={})=>finish(id,text+marker({...other,...(dialogue===undefined?{}:{dialogue})}));
const pass = id=>reply(id,'',{participation:'pass'});
const steps = [
 {key:'left',member:'a',task:'提交自己的第一项观察',access:'reply',after:[]},
 {key:'right',member:'b',task:'提交自己的第二项观察',access:'reply',after:[]},
 {key:'combine',member:'a',task:'阅读两项结果后接续',access:'reply',after:['left','right']},
];
try {
 reset();await send('随便聊聊');
 assert.equal(exchange().work.conversation.participation.schemaVersion,3);
 assert.equal(calls.length,1,'one actual reply, no separate private admission');
 assert.doesNotMatch(calls[0].prompt,/准备活动的 room 示例|活动需要实际发言者|reviewer:|你获得当前一次公开发言机会/);
 assert.equal(teamReplyTools(state(),calls[0].id,calls[0].key),'none');
 reply(calls[0].id,'我想先听听你最近在忙什么。',{});await tick();await tick();
 assert.equal(entries().length,1,'actual first response is public immediately');
 assert.equal(activeCalls().length,2,'both peers directly consider responding concurrently');
 for(const c of activeCalls())pass(c.id);
 await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(calls.length,3,'no mandatory review after a simple exchange');
 assert.equal(entries().length,1,'pass controls never become chat messages');

 reset();await send('按我说的分工合作');
 const receiver=calls[0].id;
 reply(receiver,'我先登记分工，两项观察同时开始，再一起接续。',{plan:{steps}});await tick();await tick();
 assert.deepEqual([...running].sort(),['a','b'],'no global one-speaker barrier');
 const submittedBeforeRestart=calls.length;
 await advanceTeamActivities(new TaskCollaborationStore(db),task.id,root,sessions,id=>running.has(id),submit);
 assert.equal(calls.length,submittedBeforeRestart,'reopening persisted work does not duplicate in-flight native inputs');
 finish('a','第一项观察。');await tick();
 assert.ok(running.has('b'));assert.ok(!running.has('a'),'dependent step waits for the slow peer');
 finish('b','第二项观察。');await tick();await tick();
 assert.equal(activeCalls().length,1);assert.equal(activeCalls()[0].id,'a');
 assert.match(activeCalls()[0].prompt,/第一项观察/);assert.match(activeCalls()[0].prompt,/第二项观察/);
 finish('a','两项结果共同支持这个判断。');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,4);

 reset();await send('我们两人依次交换观点，按这个约定重复三次',{recipients:['a','b']});
 reply(calls[0].id,'按你约定的次数交换观点。',{plan:{steps:[{key:'a-view',member:'a',task:'自己的观点',access:'reply'}, {key:'b-view',member:'b',task:'回应对方真实观点',access:'reply',after:['a-view']}],repeat:{policy:'exact',count:3}}});
 for(let round=1;round<=3;round++) {
   await tick();await tick();assert.ok(running.has('a'));
   finish('a',`本人观点${round}`);await tick();await tick();assert.ok(running.has('b'));
   finish('b',`本人接续${round}`);await tick();await tick();
 }
 assert.equal(exchange().state,'completed');assert.equal(exchange().work.conversation.participation.dialogue.cycle,3);
 assert.equal(entries().length,7,'two real participants, no invented third reviewer');

 reset();await send('各自说一下自己的看法',{recipients:['a','b']});
 reply(calls[0].id,'我认为先把目标说清楚。',{responsibilities:[{member:'a',requirements:['response'],independent:false},{member:'b',requirements:['response'],independent:false}]});
 await tick();await tick();assert.deepEqual([...running],['b']);
 finish('b','我认为可以先提出几个选择。');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,2);
 assert.deepEqual(exchange().work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);

 reset();await send('两人各自独立回应，再由一号接续',{recipients:['a','b']});
 reply(calls[0].id,'这是我本人的实际回答。',{plan:{steps:[{key:'peer',member:'b',task:'二号本人观点'},{key:'after',member:'a',task:'综合双方观点',after:['peer']}]}},{responsibilities:[{member:'a',requirements:['response'],independent:true},{member:'b',requirements:['response'],independent:true}]});
 await tick();await tick();assert.deepEqual([...running],['b']);
 assert.ok(!latest('b').prompt.includes('这是我本人的实际回答。'));
 reply('b','二号独立实际回答。',{responsibilities:[{member:'b',requirements:['response'],independent:false}],controls:[{target:'not-user-authorized',action:'finish'}]});
 await tick();await tick();finish('a','双方观点的综合。');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(calls.length,3,'normalized responsibility envelope never duplicates planned personal work');
 assert.ok(exchange().work.conversation.participation.obligations.every(o=>o.independent),'echoed member metadata cannot alter user constraints');

 reset();await send('两人分别独立说出自己的判断，再一起综合',{recipients:['a','b']});
 reply(calls[0].id,'按你的要求先独立形成判断，再综合。',{
   responsibilities:['a','b'].map(member=>({member,requirements:['response'],independent:true})),
   plan:{steps:[{key:'own-a',member:'a',task:'A本人独立判断',responsibility:true},{key:'own-b',member:'b',task:'B本人独立判断',responsibility:true},{key:'summary',member:'a',task:'根据两人判断综合',after:['own-a','own-b']}]}
 });
 await tick();await tick();assert.deepEqual([...running].sort(),['a','b']);
 assert.match(latest('a').prompt,/本次是已经派发的实际工作步骤/);
 reply('a','A_PRIVATE_BATCH_JUDGEMENT',{plan:exchange().work.conversation.participation.dialogue.plan,participation:'pass'});await tick();assert.ok(running.has('b'));assert.ok(!running.has('a'));
 assert.ok(!latest('b').prompt.includes('A_PRIVATE_BATCH_JUDGEMENT'));
 reply('b','B_PRIVATE_BATCH_JUDGEMENT',{plan:{steps:[{key:'echo-new',member:'b',task:'不得替换已批准的计划'}]}});await tick();await tick();
 assert.equal(activeCalls().length,1);assert.match(latest('a').prompt,/A_PRIVATE_BATCH_JUDGEMENT/);assert.match(latest('a').prompt,/B_PRIVATE_BATCH_JUDGEMENT/);
 finish('a','依据两人的实际判断形成综合。');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(calls.length,4,'duties and plan refer to the same actual work');
 assert.ok(!exchange().work.items.some(i=>i.purpose==='不得替换已批准的计划'),'later metadata cannot replace an accepted plan or block a real response');
 assert.deepEqual(exchange().work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);
 assert.ok(exchange().work.conversation.participation.obligations.every(o=>exchange().turns.find(t=>t.id===o.turnId)?.workItemId===o.itemId),'personal completion points to the real planned response');

 reset();await send('帮我组织一下');
 reply(calls[0].id,'这段实际答复不能因安排错误而消失。',{plan:{steps:[{key:'bad',member:'a',task:'依赖不存在',after:['absent']}]}});
 await tick();await tick();
 assert.ok(entries().some(e=>e.message.text==='这段实际答复不能因安排错误而消失。'));
 assert.ok(!exchange().work.items.some(i=>i.purpose==='依赖不存在'),'invalid plan never acquires authority');
 assert.equal(activeCalls().length,1);assert.match(activeCalls()[0].prompt,/真实执行\/安排反馈/);
 reply(activeCalls()[0].id,'刚才的接续安排不成立，我先给出能确定的部分。',{});
 await tick();await tick();
 for(const c of activeCalls())pass(c.id);
 await tick();await tick();assert.equal(exchange().state,'completed');

 reset();await send('先不要开始，请先准备，等我确认再进行');
 assert.ok(calls[0].prompt.includes('目标：先不要开始，请先准备，等我确认再进行'),'generic dialogue retains the exact user goal rather than applying legacy keyword removal');
 reply(calls[0].id,'已按你的要求准备，等你确认。',{hold:true,plan:{steps:[{key:'work',member:'b',task:'进行用户约定的工作',access:'reply'}]}});
 await tick();await tick();assert.equal(exchange().state,'ready');assert.equal(running.size,0);
 const previous=exchange();
 await send('现在继续。');
 assert.match(activeCalls()[0].prompt,new RegExp(previous.id));
 reply(activeCalls()[0].id,'现在继续。',{controls:[{target:previous.id,action:'resume'}]});
 await tick();await tick();
 assert.ok(running.has('b'),'natural user control resumes the actual prior plan');
 finish('b','约定工作完成。');await tick();await tick();
 for(const c of activeCalls())pass(c.id);
 await tick();await tick();assert.equal(state().conversation.exchanges.find(e=>e.id===previous.id).state,'completed');

 reset();await send('只由二号回答');
 reply(calls[0].id,'内部接收，不该以一号公开发表。',{scopeMembers:['b']});
 await tick();await tick();assert.ok(!entries().length);assert.deepEqual([...running],['b']);
 finish('b','这是我的本人回答。');await tick();await tick();assert.equal(entries().length,1);assert.equal(exchange().state,'completed');

 reset();await send('每个人先独立查询再说',{recipients:['a','b']});
 reply(calls[0].id,'按你要求分别调查。',{responsibilities:[{member:'a',requirements:['research'],independent:true},{member:'b',requirements:['research'],independent:true}]});
 await tick();await tick();assert.deepEqual([...running].sort(),['a','b']);
 finish('a','A_UNIQUE_RESEARCH',{web:true});await tick();
 assert.equal(exchange().work.conversation.participation.obligations.find(o=>o.sessionId==='a').state,'satisfied');
 assert.equal(exchange().work.conversation.participation.obligations.find(o=>o.sessionId==='b').state,'running');
 assert.ok(!latest('b').prompt.includes('A_UNIQUE_RESEARCH'),'same-batch independent answer isolated');
 finish('b','B_UNIQUE_RESEARCH',{web:true});await tick();await tick();assert.equal(exchange().state,'completed');

 reset();store.update(task.id,root,undefined,s=>{s.participants.find(p=>p.sessionId==='a').permission='reply';});
 await send('需要读取项目');
 reply(calls[0].id,'我先确认可用的项目读取方式。',{}, {requests:[{key:'read',member:'a',task:'读取项目',access:'execute',workspaceAccess:'read',acceptance:['读取完成']}]});
 await tick();await tick();
 const feedback=activeCalls().find(c=>locate(c.key).item.participation?.feedback);
 assert.ok(feedback,'permission limitation goes back to member for explanation');
 assert.match(feedback.prompt,/只有回答权限/);
 finish(feedback.id,'我目前没有项目读取权限，你可以调整我的权限，或把检查交给有权限的成员。');
 await tick();await tick();assert.equal(exchange().state,'blocked');
 assert.ok(entries().some(e=>e.message.text.includes('没有项目读取权限')));
 assert.ok(!calls.some(c=>locate(c.key)?.item.access==='execute'),'no unauthorized execution');

 reset();await send('先实际检查项目，再按结果回答');
 reply(calls[0].id,'开始进行实际检查。',{}, {requests:[{key:'read',member:'a',task:'读取项目',access:'execute',workspaceAccess:'read',acceptance:['读取完成']}]});
 await tick();await tick();assert.equal(locate(latest('a').key).item.access,'execute');
 finish('a','实际读取结果。'+marker({result:{summary:'已读取',checks:[{criterion:'读取完成',status:'passed',evidence:['command:fixture-command']}]},done:true}),{tool:true});
 await tick();await tick();
 for(const c of activeCalls())pass(c.id);
 await tick();await tick();assert.equal(exchange().state,'completed');assert.equal(exchange().work.conversation.participation.completion.outcome,'execution_verified');

 reset();await send('按目标推进，最多两次');
 reply(calls[0].id,'先完成第一组步骤，再按结果判断。',{plan:{steps:[{key:'observe',member:'b',task:'实际观察'}],repeat:{policy:'maximum',count:2}}});
 await tick();await tick();finish('b','第一组已有足够结果。');await tick();await tick();
 const check=activeCalls()[0];assert.ok(locate(check.key).item.participation.checkpoint);
 reply(check.id,'',{cycleDecision:'stop'});await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(exchange().work.conversation.participation.dialogue.cycle,1);

 reset();await send('先准备一项工作，暂不开始');
 const initialPlan={steps:[{key:'same-key',member:'b',task:'原本的工作'}]};
 reply(calls[0].id,'先保留安排。',{hold:true,plan:initialPlan});await tick();
 const held=exchange();
 await send('修改刚才的工作再开始');
 reply(activeCalls()[0].id,'按新要求调整。',{controls:[{target:held.id,action:'revise',plan:{steps:[{key:'same-key',member:'b',task:'新要求的工作'}]}}]});
 await tick();await tick();
 assert.ok(running.has('b'));assert.match(latest('b').prompt,/新要求的工作/);
 const revised=state().conversation.exchanges.find(e=>e.id===held.id);
 assert.equal(revised.work.conversation.participation.dialogue.planRevision,2);
 assert.equal(revised.work.items.find(i=>i.purpose==='原本的工作').state,'cancelled');
 finish('b','新要求已完成。');await tick();await tick();
 for(const c of activeCalls())pass(c.id);await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===held.id).state,'completed');

 reset();await send('两位分别回应',{recipients:['a','b']});
 reply(calls[0].id,'这是我的观点。',{responsibilities:[{member:'a',requirements:['response'],independent:false},{member:'b',requirements:['response'],independent:false}]});
 await tick();await tick();
 const duty=exchange(),pendingDuty=duty.work.conversation.participation.obligations.find(o=>o.sessionId==='b');
 await send('二号不用回答刚才那条了');
 reply(activeCalls().find(c=>c.id==='a').id,'按你的要求撤回二号的待回应责任。',{controls:[{target:duty.id,action:'cancel-responses',responses:[pendingDuty.id]}]});
 await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===duty.id).work.conversation.participation.obligations.find(o=>o.id===pendingDuty.id).state,'cancelled');
 for(const c of activeCalls())pass(c.id);await tick();await tick();

 reset();await send('实际执行');
 reply(calls[0].id,'开始检查。',{}, {requests:[{key:'invalid-result',member:'a',task:'实际检查',access:'execute',workspaceAccess:'read',acceptance:['读到文件']}]});
 await tick();await tick();
 finish('a','实际读到文件，但结果交接缺少验收证据。',{tool:true});await tick();await tick();
 assert.equal(exchange().state,'blocked');
 assert.ok(entries().some(e=>e.message.text==='实际读到文件，但结果交接缺少验收证据。'),'unaccepted execution prose stays public without completing the job');
 const effectCalls=calls.length;await tick();assert.equal(calls.length,effectCalls,'unaccepted execution is never automatically replayed');

 reset();await send('简单回应');
 finish(calls[0].id,'只有自然正文。');await tick();await tick();
 const correction=activeCalls()[0];assert.ok(correction);
 finish(correction.id,'仍然只有自然正文。');await tick();await tick();
 assert.equal(exchange().state,'blocked','failed semantic correction settles instead of spinning forever');
 assert.equal(entries().length,2,'both genuine public responses are retained');

 reset();await send('讨论入口的新消息',{teamMode:'discuss'});
 assert.equal(exchange().work.conversation.participation.schemaVersion,3);
 assert.doesNotMatch(latest('a').prompt,/活动需要实际发言者|reviewer:/);

 reset();await send('交付入口的新消息',{teamMode:'deliver'});
 assert.equal(exchange().work.conversation.participation.schemaVersion,3);
 assert.match(latest('a').prompt,/用户选择了协作交付入口/);

 reset();await send('请回答');finish(calls[0].id,'',{failure:true});await tick();await tick();
 assert.equal(exchange().state,'blocked');assert.equal(entries().length,0,'technical error does not create fake AI prose');
 await action('retry');await tick();
 assert.equal(activeCalls().length,1,'known terminal failure can be retried through the actual activity action');
 reply(activeCalls()[0].id,'重试后的真实回答。',{});await tick();await tick();
 for(const c of activeCalls())pass(c.id);await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,1);
 console.log('PASS generic dialogue: direct replies, concurrent cooperation, explicit counts, personal duties, feedback, cross-message controls and technical failures');
} finally { await new Promise(r=>server.close(r));db.close();fs.rmSync(root,{recursive:true,force:true}); }
