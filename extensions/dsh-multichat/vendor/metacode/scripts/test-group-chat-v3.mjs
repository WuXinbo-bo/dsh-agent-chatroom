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
import { teamPlanningMaterial } from '../server/tasks/teamHandoff.ts';
import { contributionWaitsForUser } from '../server/tasks/groupContributions.ts';
// Controlled transport only: no external models, data profile or production server.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-autonomous-group-'));
const db = new DatabaseSync(':memory:'), contexts = new TaskContextStore(db), store = new TaskCollaborationStore(db);
const sessions = ['a','b','c'].map(id=>({id,title:id,engine:'codex',ownerUserId:'owner',workspaceId:'ws',status:'idle',revision:0,messages:[],pendingInputs:[]}));
const members = sessions.map((s,i)=>({sessionId:s.id,label:['成员 A','成员 B','成员 C'][i],permission:'full',writeScope:[]}));
const task = contexts.ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','Autonomous participation test');
for (const s of sessions.slice(1)) contexts.link(task.id,{kind:'session',id:s.id,executionRoot:root},'owner','ws');
let serial=0, calls=[], duringSubmit, interruptions=[];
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
function finish(id,text,{failure=false,tool=false,toolFailure=false,web=false,cancelled=false,missingDelivery=false}={}) {
  assert.ok(running.has(id),`real invitation for ${id}`);
  const s=sessions.find(s=>s.id===id);
  if(tool)s.messages.push({id:`tool-${++serial}`,role:'event',eventType:toolFailure?'tool.failed':'tool.completed',activityCategory:'command',activityPhase:toolFailure?'failed':'completed',activityDetail:{command:typeof tool==='string'?tool:'fixture-command',exitCode:toolFailure?1:0},text:'actual fixture receipt',createdAt:new Date().toISOString()});
  if(web)s.messages.push({id:`web-${++serial}`,role:'event',eventType:'tool.completed',activityCategory:'search',activityPhase:'completed',text:'actual fixture web receipt',createdAt:new Date().toISOString()});
  let reply;
  if(!failure&&!cancelled&&!missingDelivery){reply=`answer-${++serial}`;s.messages.push({id:reply,role:'assistant',text,createdAt:new Date().toISOString()});}
  s.messages.push({id:`end-${++serial}`,role:'event',eventType:cancelled?'turn.stopped':failure?'turn.failed':'turn.completed',text:cancelled?'cancelled optional probe':failure?'fixture failure':'done',createdAt:new Date().toISOString()});
  running.delete(id);s.status=cancelled?'stopped':failure?'failed':'completed';controller.watch(task.id,'owner',root,'owner');return reply;
}
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.authUser={id:'owner',role:'owner'};next();});
const controller=registerTaskCollaborationRoutes(app,{
  useRoomMessages:()=>true,useNaturalTeam:()=>true,useAutonomousParticipation:()=>true,useDialogueProtocol:()=>true,useGroupChatProtocol:()=>true,
  store:contexts,collaboration:store,sessionById:id=>sessions.find(s=>s.id===id),workflowById:()=>null,executionRootForSession:()=>root,
  cancelParticipationInput:(s,key)=>{if(running.has(s.id)&&calls.findLast(c=>c.id===s.id)?.key===key)finish(s.id,'',{cancelled:true});},
  interruptInput:async(s,key,kind)=>{if(running.has(s.id)&&calls.findLast(c=>c.id===s.id)?.key===key){interruptions.push({id:s.id,key,kind});finish(s.id,'',{cancelled:true});return 'active';}return 'absent';},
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
  calls=[];running.clear();duringSubmit=undefined;interruptions=[];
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
const route=(members,extra={})=>{const c=activeCalls().find(c=>locate(c.key).item.participation?.chatRouting);assert.ok(c);finish(c.id,JSON.stringify({members,exclusive:true,...extra}));};
const settle=async()=>{for(let i=0;i<12;i++){await tick();const list=activeCalls();if(!list.length)return;for(const c of list)pass(c.id);}throw Error('chat did not settle');};
try {
 reset();await send('请B本人说一句话',{recipients:['a','b']});
 const privateFirst=activeCalls()[0],privateKey=privateFirst.key;
 sessions.find(s=>s.id===privateFirst.id).messages.push({id:'reasoning-only-json',role:'event',eventType:'reasoning',text:JSON.stringify({members:['a'],exclusive:true}),createdAt:new Date().toISOString()});
 finish(privateFirst.id,'',{missingDelivery:true});await tick();await tick();
 const corrected=activeCalls()[0];assert.ok(corrected);assert.notEqual(corrected.key,privateKey);
 assert.equal(calls.length,2,'only a failed no-tool internal delivery adds one correction');
 assert.match(corrected.prompt,/最终回答的文本内容/);assert.equal(exchange().work.conversation.participation.routing.state,'pending');
 assert.equal(entries().length,0,'reasoning JSON is neither accepted control nor public prose');
 assert.equal(exchange().turns.find(t=>t.mutationId===privateKey).nativeOutcome,'incomplete');
 route(['b'],{responsibilities:[{member:'b',task:'本人说一句话'}]});await tick();await tick();
 assert.deepEqual([...running],['b']);finish('b','这是B的实际回答');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,1);assert.equal(entries()[0].sessionId,'b');
 console.log('PASS private delivery corrects once through a new formal no-tool input without interpreting reasoning or inventing public answers');

 reset();await send('私有接收连续没有正式输出');
 finish(activeCalls()[0].id,'',{missingDelivery:true});await tick();await tick();
 finish(activeCalls()[0].id,'',{missingDelivery:true});await tick();await tick();await tick();
 assert.equal(exchange().state,'blocked');assert.equal(calls.length,2);assert.equal(running.size,0);assert.equal(entries().length,0);
 assert.ok(exchange().turns.every(t=>t.nativeOutcome==='incomplete'));
 console.log('PASS repeated missing private delivery preserves failure and stops after the existing correction budget');

 reset();await send('这只是全群可见的背景，本条没有回应者');
 route([],{constraints:['无人需要回应'],responsibilities:[]});await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(calls.length,1);assert.equal(entries().length,0);
 assert.equal(state().instructions.length,1,'public persistence does not require a response audience');
 await send('请B自行决定是否补充');route(['b'],{controls:[]});await tick();await tick();
 assert.deepEqual([...running],['b'],'an empty control list must not swallow a new optional invitation');
 assert.match(latest('b').prompt,/用户消息的首次可选邀请/);
 pass('b');await tick();await tick();assert.equal(exchange().state,'completed');assert.equal(entries().length,0);
 console.log('PASS an empty response audience persists without calls and empty controls retain optional participation');

 for(const after of [['a-result'],['a-result','b-result']]) {
   reset();await send('两人先产出，另一位在约定成果到齐后自行决定是否接话');
   route(['a','b'],{exclusive:false,followup:false,
     responsibilities:['a','b'].map(member=>({member,stages:[{key:`${member}-result`,task:`${member}提交实际成果`}]})),
     invitations:[{member:'c',after}]});
   await tick();await tick();
   assert.deepEqual([...running].sort(),['a','b'],'an optional invitation must not run before its real prerequisites');
   finish('a','A的真实成果');await tick();await tick();
   if(after.length===1) {
     assert.deepEqual([...running].sort(),['b','c'],'an unrelated slow member is not a barrier');
     assert.ok(latest('c').prompt.includes('A的真实成果'));pass('c');await tick();
   } else assert.deepEqual([...running],['b'],'all requested prerequisites must arrive before consideration');
   finish('b','B的真实成果');await tick();await tick();
   if(after.length===2) {
     assert.deepEqual([...running],['c']);
     assert.ok(latest('c').prompt.includes('A的真实成果')&&latest('c').prompt.includes('B的真实成果'));
     pass('c');await tick();await tick();
   }
   assert.equal(exchange().state,'completed');assert.equal(entries().length,2,'the optional member may decline without a public answer');
   assert.equal(exchange().work.conversation.participation.obligations.length,2,'being invited later does not create a personal duty');
   assert.equal(calls.length,4,'one private reception, two actual contributions, one optional consideration');
 }
 console.log('PASS optional invitations share durable contribution dependencies without global barriers or invented duties');

 reset();await send('A和B各完成当前贡献，之后有必要再交流',{recipients:['a','b']});
 route(['a','b'],{responsibilities:['a','b'],followup:true});await tick();await tick();
 finish('b','B的真实观察');await tick();assert.ok(running.has('a'));
 finish('a','A的真实观察');await tick();await tick();
 assert.deepEqual([...running].sort(),['a','b'],'a busy required member still receives an unread peer result afterwards');
 assert.match(latest('a').prompt,/B的真实观察/);assert.match(latest('b').prompt,/A的真实观察/);
 for(const id of ['a','b']) {
   assert.equal(latest(id).prompt.split('A的真实观察').length-1,1,'one actual message has one body in current input, not a second copy in planning history');
   assert.equal(latest(id).prompt.split('B的真实观察').length-1,1);
   const read=locate(latest(id).key).item.participation.contextEvidence;
   for(const t of exchange().turns.filter(t=>t.reply?.text&&t.state==='done'&&t.workItemId!==exchange().work.items.find(i=>i.participation?.chatRouting).id))assert.ok(read.includes(t.reply.id),'deduplication keeps real result provenance');
 }
 for(const id of ['a','b']) {
   assert.match(latest(id).prompt,/成员新消息的可选阅读提醒；用户没有再次提问/);
   const trigger=locate(latest(id).key).item.participation.triggerIds;
   assert.ok(trigger.length>0);for(const ref of trigger)assert.ok(latest(id).prompt.includes(ref));
   assert.match(latest(id).prompt,/本次没有新增本人责任/);
   assert.ok(!latest(id).prompt.includes('"task":"阅读新到的真实公开消息'),'optional notifications are not projected as accepted pending work');
   assert.ok(latest(id).prompt.includes('后续可参与范围（成员ID）：["a","b"]'),'eligibility to join is distinct from accepting a task');
 }
 pass('a');pass('b');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(calls.length,5,'each peer event is considered once, without a second observation call');
 assert.equal(entries().length,2,'passing does not fabricate public confirmations');
 console.log('PASS required work and coalesced unread publications coexist without duplicate optional wakes');

 const publicReply=exchange().turns.find(t=>t.reply?.text==='A的真实观察').reply;
 const allMaterial=teamPlanningMaterial(state(),sessions);
 const otherReply=exchange().turns.find(t=>t.reply?.text==='B的真实观察').reply;
 const projected=teamPlanningMaterial(state(),sessions,new Set([publicReply.id,state().instructions[0].id]));
 assert.ok(allMaterial.evidence.includes(publicReply.id));
 assert.ok(!projected.text.includes(publicReply.text)&&!projected.evidence.includes(publicReply.id));
 assert.ok(projected.text.includes(otherReply.text)&&projected.evidence.includes(otherReply.id),'unrepresented peer/history evidence remains available');
 assert.ok(!projected.evidence.includes(state().instructions[0].id),'already projected user input is excluded by identity');
 console.log('PASS shared planning material excludes only represented message identities before its evidence budget');

 reset();await send('围绕当前话题自然接话',{recipients:['a','b']});route(['a','b']);await tick();await tick();
 store.update(task.id,root,undefined,s=>s.conversation.exchanges.at(-1).work.conversation.participation.limits.replies=1);
 finish('a','先完成的真实回答');await tick();assert.ok(running.has('b'));
 finish('b','达到预算后在途回答仍然保存');await tick();await tick();
 const budget=exchange();assert.equal(budget.state,'paused');assert.equal(budget.work.pauseReason,'budget');
 assert.equal(budget.work.conversation.participation.completion.outcome,'budget');assert.equal(entries().length,2);
 await send('接着聊，有必要再说');route(['a','b'],{controls:[{target:budget.id,action:'resume'}]});await tick();await tick();
 await settle();
 const resumedBudget=state().conversation.exchanges.find(e=>e.id===budget.id);
 assert.equal(resumedBudget.state,'completed');assert.equal(resumedBudget.work.conversation.participation.completion.outcome,'answer_ready');
 assert.equal(entries().length,2,'user continuation may settle through pass without forcing more prose');
 console.log('PASS late public results preserve budget pause and user continuation reuses the original discussion');

 reset();await send('A先提交材料，B读到后评价',{recipients:['a','b']});
 route(['a','b'],{responsibilities:[{member:'a',task:'提交材料'},{member:'b',task:'评价本次材料',after:['a']}]});await tick();await tick();
 const checkpointTarget=exchange();finish('a','CHECKPOINT_SOURCE');
 await send('先暂停这项合作',{recipients:['b']});
 assert.ok(!calls.some(c=>locate(c.key)?.e.id===checkpointTarget.id&&c.id==='b'),'new admission blocks older dependent work before its control is understood');
 route([],{exclusive:false,controls:[{target:checkpointTarget.id,action:'pause'}]});await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===checkpointTarget.id).work.dispatchState,'paused');
 assert.equal(running.size,0);assert.equal(interruptions.length,0,'queue and pause never cancel existing native work');
 await send('继续原评价');route([],{exclusive:false,controls:[{target:checkpointTarget.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['b']);assert.match(latest('b').prompt,/CHECKPOINT_SOURCE/);finish('b','评价完成');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===checkpointTarget.id).state,'completed');
 console.log('PASS admission checkpoint covers earlier exchanges and applies controls before dependent dispatch');

 reset();await send('A先提交材料，再由A补一句，其他成员旁听');
 route(['a'],{followup:false,responsibilities:[{member:'a',stages:[
   {key:'source',task:'提交材料',requirements:['response'],after:[]},
   {key:'comment',task:'据此补一句',requirements:['response'],after:['source']},
 ]}]});await tick();await tick();
 const repairCheckpointTarget=exchange();finish('a','REPAIR_CHECKPOINT_SOURCE');
 await send('后一句先暂停，另外请C回答新问题');
 route(['c'],{followup:false,responsibilities:[{member:'c',task:'回答旁问'}],controls:[{target:'unresolved-reference',action:'pause'}]});
 await tick();await tick();
 const controlRepair=activeCalls().find(c=>locate(c.key).item.participation?.chatRepair);
 assert.ok(controlRepair,'invalid control uses the existing private correction');
 assert.equal(calls.filter(c=>locate(c.key)?.e.id===repairCheckpointTarget.id).length,2,'pending control repair still fences older follow-up dispatch');
 assert.ok(activeCalls().every(c=>locate(c.key).item.participation?.chatRepair),'the new side answer also waits for control correction');
 finish(controlRepair.id,JSON.stringify({controls:[{target:repairCheckpointTarget.id,action:'pause'}]}));await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===repairCheckpointTarget.id).work.dispatchState,'paused');
 assert.deepEqual([...running],['c']);finish('c','真实旁问回答');await tick();await tick();
 await send('继续原来的后一句');route([],{followup:false,controls:[{target:repairCheckpointTarget.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['a']);assert.match(latest('a').prompt,/REPAIR_CHECKPOINT_SOURCE/);finish('a','原来的补充');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===repairCheckpointTarget.id).state,'completed');
 assert.equal(interruptions.length,0,'a private control correction does not interrupt accepted native work');
 console.log('PASS semantic reception checkpoint survives private control repair before old follow-up and new side answers');

 reset();await send('A、B各自回答',{recipients:['a','b']});route(['a','b'],{responsibilities:[{member:'a',task:'A原问题'},{member:'b',task:'B原问题'}]});await tick();await tick();
 const steeringTarget=exchange(),oldA=latest('a').key,oldB=latest('b').key;
 await send('A立即换个方向，只说你现在看法',{recipients:['a'],mode:'steer'});
 assert.deepEqual(interruptions,[{id:'a',key:oldA,kind:'steer'}]);assert.equal(latest('b').key,oldB);assert.ok(running.has('b'));
 route(['a'],{responsibilities:[{member:'a',task:'只回答新方向'}]});await tick();await tick();
 assert.ok(running.has('a'));finish('a','NEW_DIRECTION');finish('b','ORIGINAL_B_RESULT');await tick();await tick();
 assert.equal(exchange().state,'completed');const interrupted=state().conversation.exchanges.find(e=>e.id===steeringTarget.id);
 assert.equal(interrupted.turns.find(t=>t.mutationId===oldA).nativeOutcome,'cancelled');
 assert.equal(interrupted.work.conversation.participation.obligations.find(o=>o.sessionId==='a').state,'failed');
 assert.equal(interrupted.work.conversation.participation.obligations.find(o=>o.sessionId==='b').state,'satisfied');
 assert.equal(calls.filter(c=>c.key===oldA).length,1);await tick();assert.equal(interruptions.length,1,'settled cancellation is not expanded to the new turn');
 await send('A原来未完成的回答不用再做，B已完成结果保留');
 route([],{exclusive:false,controls:[{target:interrupted.id,action:'cancel-responses',responses:[interrupted.work.conversation.participation.obligations.find(o=>o.sessionId==='a').id]}]});
 await tick();await tick();await tick();
 const withdrawn=state().conversation.exchanges.find(e=>e.id===interrupted.id);
 assert.equal(withdrawn.state,'completed');assert.equal(withdrawn.work.conversation.participation.completion.outcome,'cancelled');
 assert.equal(withdrawn.turns.find(t=>t.mutationId===oldA).nativeOutcome,'cancelled','withdrawal preserves the native interruption history');
 console.log('PASS natural steer interrupts selected exact input, preserves other members and never replays the old duty');

 reset();await send('A执行后B验收',{recipients:['a','b']});route(['a']);await tick();await tick();
 reply('a','按实际工程执行。',{plan:{steps:[{key:'build-stop',member:'a',task:'实际构建',access:'execute',acceptance:['构建成功']},{key:'verify-stop',member:'b',task:'独立验收',access:'execute',acceptance:['验收通过'],after:['build-stop'],verifies:['build-stop']}]}});await tick();await tick();
 const executionKey=latest('a').key,executionItemId=locate(executionKey).item.id,stopVerificationId=exchange().work.items.find(i=>i.access==='execute'&&i.sessionId==='b').id;sessions[0].messages.push({id:'partial-tool',role:'event',eventType:'tool.completed',activityCategory:'command',activityPhase:'completed',text:'already wrote an artifact',createdAt:new Date().toISOString()});
 await action('finish');await tick();await tick();
 assert.ok(interruptions.some(i=>i.key===executionKey&&i.kind==='finish'));assert.equal(running.size,0);
 assert.equal(exchange().turns.find(t=>t.mutationId===executionKey).nativeOutcome,'cancelled');
 assert.equal(exchange().work.conversation.participation.completion.outcome,'cancelled');
 assert.equal(exchange().work.items.find(i=>i.id===executionItemId).state,'cancelled','a settled stopped execution must not remain running');
 assert.equal(exchange().note,'用户结束本次工作','late cancellation is retained on its turn without overwriting the user disposition');
 assert.ok(sessions[0].messages.some(m=>m.id==='partial-tool'));assert.ok(!calls.some(c=>locate(c.key)?.item.id===stopVerificationId));
 store.update(task.id,root,undefined,s=>{const old=s.conversation.exchanges.at(-1);old.work.items.find(i=>i.id===executionItemId).state='running';old.note=old.turns.find(t=>t.mutationId===executionKey).reason;});
 controller.watch(task.id,'owner',root,'owner');await tick();
 assert.equal(exchange().work.items.find(i=>i.id===executionItemId).state,'cancelled','old V5 stopped projection settles from its saved terminal receipt');
 assert.equal(exchange().note,exchange().work.conversation.participation.completion.reason);
 console.log('PASS finish cancels actual execution while preserving native side effects and withholding downstream verification');

 reset();await send('B先回答，C随后回应B',{recipients:['b','c']});route(['b','c'],{responsibilities:[{member:'b',task:'B先回答'},{member:'c',task:'回应B',after:['b']}]});await tick();await tick();
 const withdrawTarget=exchange(),withdrawKey=latest('b').key;
 await send('B和C的回应都不用继续了',{recipients:['a']});
 route([],{exclusive:false,controls:[{target:withdrawTarget.id,action:'cancel-responses',responses:withdrawTarget.work.conversation.participation.obligations.map(o=>o.id)}]});await tick();await tick();await tick();
 const withdrawnActive=state().conversation.exchanges.find(e=>e.id===withdrawTarget.id);
 assert.equal(withdrawnActive.state,'completed');assert.equal(withdrawnActive.work.conversation.participation.completion.outcome,'cancelled');
 assert.ok(interruptions.some(i=>i.key===withdrawKey&&i.kind==='finish'));assert.equal(running.size,0);assert.ok(!calls.some(c=>locate(c.key)?.e.id===withdrawTarget.id&&c.id==='c'));
 console.log('PASS semantic withdrawal stops the exact active response and settles cancelled duties without claiming success');

 reset();await send('请A回答');route(['a'],{responsibilities:[{member:'a',task:'A本人回答'}]});await tick();await tick();
 const incompleteKey=latest('a').key;running.delete('a');sessions[0].status='completed';await tick();
 assert.equal(exchange().turns.find(t=>t.mutationId===incompleteKey).nativeOutcome,'unknown');
 sessions[0].messages.push({id:'late-missing-output-end',role:'event',eventType:'turn.completed',text:'native ended without a formal assistant message',createdAt:new Date().toISOString()});
 controller.watch(task.id,'owner',root,'owner');
 await tick();assert.equal(exchange().turns.find(t=>t.mutationId===incompleteKey).nativeOutcome,'incomplete');assert.equal(entries().length,0);
 assert.equal(exchange().work.items.find(i=>i.id===exchange().turns.find(t=>t.mutationId===incompleteKey).workItemId).state,'done','known end without delivery is failed work, not running work');
 store.update(task.id,root,undefined,s=>{const old=s.conversation.exchanges.at(-1).turns.find(t=>t.mutationId===incompleteKey);old.nativeOutcome='completed';old.reason='原生调用结果待核对，请检查会话，不能自动重复执行';});
 controller.watch(task.id,'owner',root,'owner');await tick();
 assert.equal(exchange().turns.find(t=>t.mutationId===incompleteKey).nativeOutcome,'incomplete','persisted native completion without delivery is reconciled without replay');
 await action('retry');await tick();finish('a','明确重试后的真实回答');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,1);
 console.log('PASS delayed terminal with no delivery is incomplete, never a fake answer or an endlessly unknown read-only retry');

 reset();await send('A实际实现，B独立验收');route(['a']);await tick();await tick();
 reply('a','交接工程。',{plan:{steps:[{key:'missing-build',member:'a',task:'实现',access:'execute',acceptance:['完成实现']},{key:'missing-verify',member:'b',task:'独立验收',access:'execute',acceptance:['验收通过'],after:['missing-build'],verifies:['missing-build']}]}});await tick();await tick();
 const missingExecutionKey=latest('a').key,missingVerificationId=exchange().work.items.find(i=>i.access==='execute'&&i.sessionId==='b').id;finish('a','',{tool:true,missingDelivery:true});await tick();await tick();
 assert.equal(exchange().turns.find(t=>t.mutationId===missingExecutionKey).nativeOutcome,'completed','native end is known while its result remains unaccepted');
 const resultRepair=activeCalls().find(c=>locate(c.key).item.participation?.chatRepair);
 assert.ok(resultRepair);assert.equal(teamReplyTools(state(),'a',resultRepair.key),'none');
 const incompleteExecution=locate(missingExecutionKey).item;
 assert.equal(incompleteExecution.executionEvidence.length,1);assert.equal(incompleteExecution.executionResult,undefined);
 assert.equal(locate(resultRepair.key).item.participation.chatRepair.raw,'','reasoning is not copied into a result correction');
 assert.ok(!calls.some(c=>locate(c.key)?.item.id===missingVerificationId),'dependent verification waits for accepted actual results');
 const noReplay=await fetch(base+'/activity-action',{method:'POST',headers,body:JSON.stringify({sessionId:'a',activityId:exchange().id,revision:state().revision,action:'retry',targetId:'a',requestId:`no-replay-${++serial}`})});
 assert.equal(noReplay.status,409);assert.match((await noReplay.json()).error,/不能重放|真实执行/);
 assert.equal(calls.filter(c=>c.key===missingExecutionKey).length,1);assert.ok(!calls.some(c=>locate(c.key)?.item.id===missingVerificationId));
 finish('a',JSON.stringify({summary:'按原工具整理结果',checks:[{criterion:1,status:'passed',evidence:[1]}]}));await tick();await tick();
 assert.ok(locate(missingExecutionKey).item.executionResult,JSON.stringify(exchange().work.conversation.participation.dialogue));
 assert.equal(locate(missingExecutionKey).item.executionResult.status,'passed');assert.deepEqual([...running],['b']);
 assert.ok(!entries().some(e=>e.message.text.includes('[已公开的原回复]')),'result-only correction does not invent public prose');
 finish('b','实际独立验收通过。'+marker({result:{summary:'独立验收通过',checks:[{criterion:1,status:'passed',evidence:['command:missing-verify']}]} ,done:true}),{tool:'missing-verify'});
 await tick();await tick();assert.equal(exchange().state,'completed');
 assert.equal(calls.filter(c=>locate(c.key)?.item.id===incompleteExecution.id).length,1,'missing delivery never replays actual tools');
 console.log('PASS missing engineering delivery reuses exact tool evidence and one private result correction before independent verification');

 for(const outcome of ['missing','failed','cancelled','unknown']) {
   reset();await send('A实际读取，B等待结果');route(['a']);await tick();await tick();
   reply('a','交接实际读取。',{plan:{steps:[{key:'read-once',member:'a',task:'实际读取本人文件',access:'execute',workspaceAccess:'read',needs:['read-files'],acceptance:['文件可读取']}]}});await tick();await tick();
   const original=latest('a'),job=locate(original.key).item;
   if(outcome==='unknown') {running.delete('a');sessions[0].status='idle';await tick();await tick();}
   else finish('a','',{tool:true,missingDelivery:outcome!=='cancelled',cancelled:outcome==='cancelled'});
   await tick();await tick();
   const repair=activeCalls().find(c=>locate(c.key).item.participation?.chatRepair);
   if(outcome==='unknown'||outcome==='cancelled')assert.equal(repair,undefined,'unknown effects and user cancellation cannot trigger result repair');
   else {
     assert.ok(repair);assert.equal(teamReplyTools(state(),'a',repair.key),'none');
     finish('a',outcome==='failed'?'{"result":':'',{missingDelivery:outcome==='missing'});await tick();await tick();await tick();
     assert.equal(running.size,0,'a failed correction does not loop');
     assert.equal(exchange().work.items.filter(i=>i.participation?.chatRepair).length,1);
     assert.equal(exchange().work.items.find(i=>i.id===job.id).executionResult,undefined);
   }
   assert.notEqual(exchange().state,'completed','missing, invalid, cancelled or unknown delivery cannot fabricate success');
   assert.equal(calls.filter(c=>locate(c.key)?.item.id===job.id).length,1);
 }
 console.log('PASS result correction is bounded and cannot replay unknown or cancelled execution');

 reset();await send('A、B先各提建议，读完对方本次建议后各点评一次',{recipients:['a','b']});
 route(['a','b'],{responsibilities:[
   {member:'a',stages:[{key:'a-offer',task:'提出A自己的建议'},{key:'a-review',task:'点评B本次的真实建议',after:['b-offer']}]},
   {member:'b',stages:[{key:'b-offer',task:'提出B自己的建议'},{key:'b-review',task:'点评A本次的真实建议',after:['a-offer']}]},
 ]});await tick();await tick();
 assert.deepEqual([...running].sort(),['a','b']);
 finish('a','A_REAL_OFFER');await tick();await tick();
 assert.notEqual(exchange().state,'completed');assert.equal(exchange().work.conversation.participation.obligations.find(o=>o.sessionId==='a').state,'pending');
 finish('b','B_REAL_OFFER');await tick();await tick();
 assert.deepEqual([...running].sort(),['a','b']);assert.match(latest('a').prompt,/B_REAL_OFFER/);assert.match(latest('b').prompt,/A_REAL_OFFER/);
 finish('a','A对B真实建议的点评');await tick();assert.notEqual(exchange().state,'completed');
 finish('b','B对A真实建议的点评');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,4);
 assert.deepEqual(exchange().work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);
 assert.equal(calls.filter(c=>!locate(c.key).item.participation?.chatRouting).length,4,'no extra judge or planning call');
 console.log('PASS contribution-level dependencies and complete multi-stage responsibilities');

 for(const key of ['a-review','b-review']) {
  reset();await send('A、B先各提建议，再各点评一次对方本次建议',{recipients:['a','b']});
  route(['a','b'],{responsibilities:[
   {member:'a',stages:[{key:'a-offer',task:'A提建议'},{key:'a-review',task:'A点评B',after:['b-offer']}]},
   {member:'b',stages:[{key:'b-offer',task:'B提建议'},{key:'b-review',task:'B点评A',after:['a-offer']}]},
  ]});await tick();await tick();
  const duties=structuredClone(exchange().work.conversation.participation.obligations);
  reply('a','A_REAL_OFFER',{plan:{steps:[{key,member:'b',task:'再点评A的建议',access:'reply',responsibility:true}]}});
  await tick();await tick();
  assert.match(locate(latest('a').key).item.participation.chatRepair.reason,/已对应已登记贡献/);
  assert.equal(teamReplyTools(state(),'a',latest('a').key),'none','coordination correction cannot execute work');
  assert.deepEqual(exchange().work.conversation.participation.obligations.map(o=>o.contributionIds),duties.map(o=>o.contributionIds));
  assert.equal(exchange().work.items.filter(i=>i.participation?.contributionKey).length,4,'no duplicate or newly mandatory response is admitted');
  finish('a','{}');await tick();await tick();
  finish('b','B_REAL_OFFER');await tick();await tick();
  assert.deepEqual([...running].sort(),['a','b'],'original dependent work continues');
  finish('a','A对B的点评');finish('b','B对A的点评');await tick();await tick();
  assert.equal(exchange().state,'completed');assert.equal(entries().length,4,'repair preserves the first answer without adding public prose');
 }
 console.log('PASS plan namespacing cannot hide an accepted contribution key collision or reassign its owner');

 reset();await send('A先给材料，B点评后A补充；后面的补充等我开始',{recipients:['a','b']});
 route(['a','b'],{responsibilities:[
   {member:'a',stages:[{key:'first',task:'先提供材料'},{key:'last',task:'回应本次点评',after:['review'],awaitUser:true}]},
   {member:'b',stages:[{key:'review',task:'点评这次材料',after:['first']}]},
 ]});await tick();await tick();finish('a','FIRST_FACT');await tick();await tick();finish('b','REVIEW_FACT');await tick();await tick();
 assert.equal(running.size,0);assert.notEqual(exchange().state,'completed');assert.notEqual(visibleReceipts()[0],'replied');
 const heldStages=exchange();await send('现在开始后面的补充');route([],{exclusive:false,controls:[{target:heldStages.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['a']);assert.match(latest('a').prompt,/REVIEW_FACT/);
 finish('a','',{failure:true});await tick();assert.equal(state().conversation.exchanges.find(e=>e.id===heldStages.id).state,'blocked');
 const stageOriginal=state().conversation.exchanges.find(e=>e.id===heldStages.id);
 // Retry one failed later contribution, preserving the first two actual answers.
 const retryResponse=await fetch(base+'/activity-action',{method:'POST',headers,body:JSON.stringify({sessionId:'a',activityId:stageOriginal.id,revision:state().revision,action:'retry',requestId:`retry-stage-${++serial}`})});
 assert.equal(retryResponse.status,200);await tick();assert.deepEqual([...running],['a']);finish('a','FINAL_FACT');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===stageOriginal.id).state,'completed');
 assert.equal(calls.filter(c=>locate(c.key)?.item.key==='first').length,1);assert.equal(calls.filter(c=>locate(c.key)?.item.key==='review').length,1);
 console.log('PASS per-contribution user gate, truthful pending receipts and targeted later-stage retry');

 reset();await send('A和B各提建议，等我开始后各评价对方',{recipients:['a','b']});
 route(['a','b'],{responsibilities:[
   {member:'a',stages:[{key:'offer-a',task:'提出建议'},{key:'review-b',task:'评价B',after:['offer-b'],awaitUser:true}]},
   {member:'b',stages:[{key:'offer-b',task:'提出建议'},{key:'review-a',task:'评价A',after:['offer-a'],awaitUser:true}]},
 ]});await tick();await tick();finish('a','ORIGINAL_A_OFFER');finish('b','ORIGINAL_B_OFFER');await tick();await tick();
 const amendTarget=exchange(),oldBReview=amendTarget.work.items.find(i=>i.key==='review-a');
 assert.equal(running.size,0);assert.ok(!visibleReceipts().includes('replied'));
 await send('把B还没开始的评价改给C，A继续，开始两段评价');
 route([],{exclusive:false,controls:[{target:amendTarget.id,action:'pause'},{target:amendTarget.id,action:'revise',changes:[{item:oldBReview.id,member:'c'}]},{target:amendTarget.id,action:'resume'}]});
 await tick();await tick();await tick();
 assert.deepEqual([...running].sort(),['a','c']);
 assert.match(latest('a').prompt,/ORIGINAL_B_OFFER/);assert.match(latest('c').prompt,/ORIGINAL_A_OFFER/);
 let amended=state().conversation.exchanges.find(e=>e.id===amendTarget.id);
 assert.equal(amended.work.items.find(i=>i.id===oldBReview.id).state,'cancelled');
 assert.equal(amended.work.conversation.participation.obligations.find(o=>o.sessionId==='b').state,'satisfied');
 finish('a','A对B原建议的评价');finish('c','C对A原建议的评价');await tick();await tick();
 amended=state().conversation.exchanges.find(e=>e.id===amendTarget.id);
 assert.equal(amended.state,'completed',JSON.stringify(amended));
 assert.equal(calls.filter(c=>['offer-a','offer-b'].includes(locate(c.key)?.item.key)).length,2,'completed contributions never replay or change author');
 assert.deepEqual(amended.work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied','satisfied']);
 assert.equal(amended.controlRevision,3,'same-message controls share one observed revision');
 console.log('PASS user amendments transfer only waiting contributions, preserving results and dependencies');

 reset();await send('A和B先各提建议，之后各补充一次，但等我开始');
 route(['a','b'],{responsibilities:[
   {member:'a',stages:[{key:'a-first',task:'建议'},{key:'a-later',task:'补充',after:['a-first'],awaitUser:true}]},
   {member:'b',stages:[{key:'b-first',task:'建议'},{key:'b-later',task:'补充',after:['b-first'],awaitUser:true}]},
 ]});await tick();await tick();finish('a','A_FIRST');finish('b','B_FIRST');await tick();await tick();
 const waiting=exchange(),withdraw=waiting.work.items.find(i=>i.key==='b-later');
 await send('取消B后面的补充，A仍等我开始');
 route([],{exclusive:false,hold:true,controls:[{target:waiting.id,action:'revise',changes:[{item:withdraw.id,cancel:true}]}]});
 await tick();await tick();await tick();
 assert.equal(running.size,0,'amendment does not dispatch held work');
 assert.equal(exchange().state,'completed','a pure control has no phantom wait of its own');
 let heldTarget=state().conversation.exchanges.find(e=>e.id===waiting.id);
 assert.equal(heldTarget.work.dispatchState,'ready');assert.equal(heldTarget.work.conversation.participation.dialogue.holdPlans,true);
 assert.equal(heldTarget.work.items.find(i=>i.key==='a-later').state,'waiting');
 assert.equal(heldTarget.work.conversation.participation.obligations.find(o=>o.sessionId==='b').state,'satisfied');
 await send('现在开始');route([],{exclusive:false,controls:[{target:waiting.id,action:'resume'}]});
 await tick();await tick();await tick();assert.deepEqual([...running],['a']);
 finish('a','A_LATER');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===waiting.id).state,'completed');
 assert.equal(calls.filter(c=>['a-first','b-first'].includes(locate(c.key)?.item.key)).length,2);
 console.log('PASS amendments retain user waits while control-only messages settle normally');

 reset();await send('A和B先各提一个名字，理由等我逐个确认后再说');
 route(['a','b'],{responsibilities:['a','b'].map(member=>({member,stages:[
   {key:`${member}-name`,task:'先报名字'},
   {key:`${member}-reason`,task:'解释自己的名字',after:[`${member}-name`],awaitUser:true},
 ]}))});await tick();await tick();finish('a','A_NAME');finish('b','B_NAME');await tick();await tick();
 const selective=exchange(),selectiveIds=selective.work.items.map(i=>i.id),bDuty=selective.work.conversation.participation.obligations.find(o=>o.sessionId==='b');
 await send('现在只让B继续，A仍等我确认');route([],{controls:[{target:bDuty.id,action:'resume'}]});await tick();await tick();await tick();
 const confirmation=state().instructions.at(-1);
 const confirmationReceipts=createMessageReceiptIndex({...state(),sessions})(confirmation);
 assert.deepEqual(confirmationReceipts.map(r=>r.state),['not-requested','updated','not-requested']);
 assert.deepEqual(confirmationReceipts[1].controls,[{action:'resume',instructionId:state().instructions[0].id}]);
 assert.deepEqual([...running],['b']);assert.match(latest('b').prompt,/B_NAME/);
 assert.match(latest('b').prompt,/最新用户调整：现在只让B继续，A仍等我确认/,'the original contribution receives current control wording');
 assert.equal(exchange().work.items.filter(i=>i.participation?.chatRepair).length,0,'a real responsibility reference needs no format correction');
 finish('b','B_REASON');await tick();await tick();
 assert.equal(createMessageReceiptIndex({...state(),sessions})(confirmation)[1].state,'updated','the original answer is not reassigned to the confirmation');
 let selectedState=state().conversation.exchanges.find(e=>e.id===selective.id);
 assert.equal(selectedState.state,'ready','an unreleased peer stays waiting rather than spinning as running');
 assert.deepEqual(visibleReceipts(),['queued','replied','not-requested']);
 assert.equal(createMessageReceiptIndex({...state(),sessions})(state().instructions[0])[0].reason,'waiting-user');
 const aReason=selectedState.work.items.find(i=>i.key==='a-reason');
 await send('现在A也解释刚才那个名字');route([],{controls:[{target:aReason.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['a']);assert.match(latest('a').prompt,/A_NAME/);finish('a','A_REASON');await tick();await tick();
 selectedState=state().conversation.exchanges.find(e=>e.id===selective.id);
 assert.equal(selectedState.state,'completed');assert.deepEqual(selectedState.work.items.map(i=>i.id),selectiveIds);
 assert.equal(calls.filter(c=>locate(c.key)?.e.id===selective.id).length,5,'one reception and four original contributions, no duplicates');
 const legacy=structuredClone(selectedState),legacyItem=legacy.work.items.find(i=>i.key==='a-reason');
 delete legacyItem.participation.userGate;delete legacy.work.conversation.participation.dialogue.holdPlans;
 assert.equal(legacyItem.participation.awaitUser,true);assert.equal(contributionWaitsForUser(legacy,legacyItem),false,'old resumed records retain their released semantics');
 console.log('PASS precise responsibility and contribution resumes preserve other waits, original identities and legacy releases');

 reset();await send('A和B各准备一个结果，均等我确认；B要读到A的结果才回答');
 route(['a','b'],{responsibilities:[{member:'a',stages:[{key:'a-source',task:'A的结果',awaitUser:true}]},
   {member:'b',stages:[{key:'b-dependent',task:'读A结果后回答',after:['a-source'],awaitUser:true}]}]});await tick();await tick();
 const dependent=exchange(),dependentB=dependent.work.items.find(i=>i.key==='b-dependent'),dependentA=dependent.work.items.find(i=>i.key==='a-source');
 await send('B可以继续，A仍先等候');route([],{controls:[{target:dependentB.id,action:'resume'}]});await tick();await tick();await tick();
 assert.equal(running.size,0);assert.equal(state().conversation.exchanges.find(e=>e.id===dependent.id).state,'ready');
 assert.equal(createMessageReceiptIndex({...state(),sessions})(state().instructions[0])[1].reason,'waiting-dependency','releasing B does not claim it still awaits user authorization');
 await send('A现在也可以给出结果');route([],{controls:[{target:dependentA.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['a']);finish('a','DEPENDENCY_REAL_A');await tick();await tick();
 assert.deepEqual([...running],['b']);assert.match(latest('b').prompt,/DEPENDENCY_REAL_A/);finish('b','DEPENDENCY_REAL_B');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===dependent.id).state,'completed');
 console.log('PASS scoped authorization never grants dependencies and released work follows actual prerequisite results');

 reset();await send('A和B各先给建议，然后各补充一次');
 route(['a','b'],{responsibilities:['a','b'].map(member=>({member,stages:[{key:`${member}-opening`,task:'先给建议'},{key:`${member}-follow`,task:'补充建议',after:[`${member}-opening`]}]}))});await tick();await tick();
 const localPause=exchange(),pauseB=localPause.work.conversation.participation.obligations.find(o=>o.sessionId==='b');
 await send('B的后续先暂停，A照常完成');route([],{controls:[{target:pauseB.id,action:'pause'}]});await tick();await tick();await tick();
 assert.deepEqual([...running].sort(),['a','b'],'pause collects original in-flight work');finish('a','A_OPEN');finish('b','B_OPEN');await tick();await tick();
 assert.deepEqual([...running],['a'],'the other member is not paused');finish('a','A_FOLLOW');await tick();await tick();
 const pausedB=state().conversation.exchanges.find(e=>e.id===localPause.id).work.items.find(i=>i.key==='b-follow');
 await send('B现在接着补充');route([],{controls:[{target:pausedB.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['b']);finish('b','B_FOLLOW');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===localPause.id).state,'completed');
 assert.equal(calls.filter(c=>['a-opening','b-opening'].includes(locate(c.key)?.item.key)).length,2,'pause and resume never replay completed work');
 console.log('PASS local pause preserves in-flight receipts and permits unrelated member progress');

 for(const repaired of [true,false]) {
   reset();await send('A和B各留一个问题，等我确认后回答');
   route(['a','b'],{responsibilities:[{member:'a',task:'A的原问题',awaitUser:true},{member:'b',task:'B的原问题',awaitUser:true}]});await tick();await tick();
   const held=exchange(),duties=held.work.conversation.participation.obligations;
   const originalIds=held.work.items.map(i=>i.id),badTarget=`${duties[0].id}:unknown`;
   await send('现在两位继续原问题');route([],{controls:[{target:badTarget,action:'resume'}]});await tick();await tick();
   const correction=activeCalls()[0];assert.ok(correction);
   assert.ok(locate(correction.key).item.participation.chatRepair,'unknown identities use one private correction');
   assert.match(correction.prompt,/控制目标不在本次历史协作快照中/);
   assert.ok(correction.prompt.includes(held.id));
   assert.equal(state().conversation.exchanges.find(e=>e.id===held.id).state,'ready');
   assert.equal(entries().length,0,'a reference error must not become invented member prose');
   finish(correction.id,JSON.stringify({controls:[{target:repaired?held.id:badTarget,action:'resume'}]}));await tick();await tick();await tick();
   assert.equal(exchange().work.items.filter(i=>i.participation?.chatRepair).length,1);
   assert.equal(exchange().work.conversation.participation.obligations?.length || 0,0,'control never copies original responsibilities');
   if(repaired) {
     assert.deepEqual([...running].sort(),['a','b']);
     for(const id of ['a','b'])finish(id,`ORIGINAL_${id}`);
     await tick();await tick();
     const resolved=state().conversation.exchanges.find(e=>e.id===held.id);
     assert.deepEqual(resolved.work.items.map(i=>i.id),originalIds,'resume retains original contribution identities');
     assert.deepEqual(resolved.work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);
   } else {
     assert.equal(running.size,0,'failed correction does not repeat itself or dispatch fallback voices');
     assert.equal(entries().length,0);
     assert.equal(exchange().work.conversation.participation.completion.outcome,'incomplete');
     assert.equal(state().conversation.exchanges.find(e=>e.id===held.id).state,'ready','failed correction retains real pending work');
   }
 }
 console.log('PASS control reference kinds are privately corrected once without inventing outcomes or duplicating original work');

 reset();await send('A留着一个问题，等我开始再回答');
 route(['a'],{responsibilities:[{member:'a',task:'原待办',awaitUser:true}]});await tick();await tick();
 const originalHeld=exchange();
 await send('A另外回答一个独立的新问题');
 route(['a'],{responsibilities:[{member:'a',task:'独立新问题'}]});await tick();await tick();
 finish('a','NEW_QUESTION_ONLY');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===originalHeld.id).state,'ready','genuine new questions never implicitly resume the old work');
 assert.equal(exchange().state,'completed');
 await send('继续原问题，同时A再答另一个新问题');
 const mixed={responsibilities:[{member:'a',task:'另一个新问题'}],controls:[{target:originalHeld.id,action:'resume'}]};
 route(['a'],mixed);await tick();await tick();
 assert.equal(locate(latest('a').key).e.id,originalHeld.id,'accepted controls apply before the new question, allowing existing ready work to dispatch first');
 for(let n=0;n<2;n++){assert.deepEqual([...running],['a']);finish('a',`MIXED_${n}`);await tick();await tick();}
 assert.equal(state().conversation.exchanges.find(e=>e.id===originalHeld.id).state,'completed');
 assert.equal(exchange().state,'completed');
 assert.equal(entries().filter(e=>e.message.text.startsWith('MIXED_')).length,2,'old and new real contributions are both retained exactly once');
 console.log('PASS independent new questions and mixed continuations preserve distinct contributions without extra reception calls');

 reset();await send('A完成项目，B在实现后实际独立验收',{recipients:['a','b']});
 route(['a','b'],{responsibilities:[{member:'a',requirements:['execution']},{member:'b',requirements:['execution'],after:['a']}]});await tick();await tick();
 reply('a','我会实现，并由B独立检查。',{}, {requests:[
   {key:'impl',member:'a',task:'实现文件',access:'execute',workspaceAccess:'write',acceptance:['实现已自测'],artifacts:['example.txt']},
   {key:'verify',member:'b',task:'独立运行测试',access:'execute',workspaceAccess:'write',after:['impl'],verifies:['impl'],acceptance:['独立测试通过']},
 ]});await tick();await tick();assert.deepEqual([...running],['a']);
 fs.writeFileSync(path.join(root,'example.txt'),'real fixture content');
 finish('a','实现及自测已完成。'+marker({result:{summary:'实现成功',checks:[{criterion:'实现已自测',status:'passed',evidence:['command:impl-test']}]},done:true}),{tool:'impl-test'});
 await tick();await tick();assert.deepEqual([...running],['b']);
 assert.equal(exchange().work.conversation.participation.obligations.find(o=>o.sessionId==='a').state,'satisfied');
 finish('b','这次验收无法运行：工具被禁用。'+marker({result:{summary:'工具不可用，尚未运行独立测试',checks:[{criterion:'独立测试通过',status:'blocked',reason:'工具不可用',evidence:[]}]},done:true}));
 await tick();await tick();const engineering=exchange();assert.equal(engineering.state,'blocked');assert.equal(running.size,0);
 const verifier=engineering.work.items.find(i=>i.key==='verify');assert.equal(verifier.state,'done');assert.equal(verifier.executionResult.status,'blocked');
 assert.equal(engineering.turns.find(t=>t.id===verifier.resultTurnId).state,'done','honest business outcome is not a format failure');
 assert.equal(visibleReceipts()[0],'replied');assert.equal(visibleReceipts()[1],'failed');
 await send('保留实现结果，只重新安排B的独立验收');
 route([],{exclusive:false,controls:[{target:engineering.id,action:'revise',plan:{steps:[{key:'verify-again',member:'b',task:'重新独立运行测试',access:'execute',workspaceAccess:'write',needs:['run-commands'],after:['impl'],verifies:['impl'],replaces:'verify',acceptance:['独立测试通过']}]}},{target:engineering.id,action:'resume'}]});
 await tick();await tick();await tick();assert.deepEqual([...running],['b']);
 const currentVerificationKey=locate(latest('b').key).item.key;
 finish('b','独立测试发现缺陷，交回A修复，再由我复验。'+marker({result:{summary:'独立测试失败',checks:[{criterion:'独立测试通过',status:'failed',evidence:['command:verify-test']}]},requests:[
   {key:'repair',member:'a',task:'根据失败结果修复原实现',access:'execute',workspaceAccess:'write',after:[currentVerificationKey],replaces:'impl',acceptance:['实现已修复'],artifacts:['example.txt']},
   {key:'verify-fixed',member:'b',task:'独立复验修复后的版本',access:'execute',workspaceAccess:'write',after:['repair'],replaces:currentVerificationKey,verifies:['repair'],acceptance:['独立测试通过']},
 ],done:true}),{tool:'verify-test',toolFailure:true});
 await tick();await tick();assert.deepEqual([...running],['a'],'failed test is real input to the repair');
 assert.match(latest('a').prompt,/独立测试发现缺陷/);fs.writeFileSync(path.join(root,'example.txt'),'fixed fixture content');
 finish('a','修复与自测完成。'+marker({result:{summary:'新版本修复完成',checks:[{criterion:'实现已修复',status:'passed',evidence:['command:repair-test']}]},done:true}),{tool:'repair-test'});
 await tick();await tick();assert.deepEqual([...running],['b']);
 finish('b','修复版本的独立测试已实际通过。'+marker({result:{summary:'独立复验完成',checks:[{criterion:'独立测试通过',status:'passed',evidence:['command:verify-fixed-test']}]},done:true}),{tool:'verify-fixed-test'});
 await tick();await tick();const delivered=state().conversation.exchanges.find(e=>e.id===engineering.id);assert.equal(delivered.state,'completed');
 assert.equal(delivered.work.conversation.participation.completion.outcome,'execution_verified');
 assert.equal(calls.filter(c=>locate(c.key)?.item.key==='impl').length,1,'successful implementation is never replayed');
 assert.equal(calls.filter(c=>locate(c.key)?.item.key==='verify').length,1,'one native verifier also fulfills its own responsibility');
 assert.ok(entries().some(e=>e.message.text.includes('独立测试发现缺陷')),'replaced failed result remains in readable history');
 assert.deepEqual(createMessageReceiptIndex({...state(),sessions})(state().instructions[0]).map(r=>r.state),['replied','replied']);
 console.log('PASS honest blocked verification, preserved successful implementer and result-linked recovery');

 reset();store.update(task.id,root,undefined,s=>{s.participants=s.participants.slice(0,2);});
 await send('你们两位对养猫还是养狗有什么看法？',{recipients:['a','b']});
 assert.equal(exchange().work.conversation.participation.schemaVersion,5);assert.equal(entries().length,0);
 route(['a','b'],{responsibilities:['a','b'],constraints:['只说本人看法']});await tick();await tick();
 assert.deepEqual([...running].sort(),['a','b']);finish('a','我偏猫。');await tick();assert.ok(running.has('b'));finish('b','我偏狗。');await tick();await tick();assert.equal(exchange().state,'completed');
 store.update(task.id,root,undefined,s=>s.participants.push(structuredClone(members[2])));
 await send('刚加入 C。B 和 C，你们两位认同吗？请各自回答。');
 route(['成员 B','成员 C'],{responsibilities:['成员 B','成员 C'],constraints:['四轮','先准备，不开始正式辩论']});await tick();await tick();
 assert.deepEqual([...running].sort(),['b','c']);assert.match(latest('c').prompt,/四轮/);
 assert.equal(createMessageReceiptIndex({...state(),sessions})(state().instructions.at(-1)).find(r=>r.sessionId==='a').state,'not-requested');
 finish('b','我认同，我来讲狗的优势。');await tick();finish('c','我来整理双方问题。');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,4);
 assert.equal(exchange().turns.filter(t=>t.sessionId==='a'&&t.reply?.text).length,0);
 assert.deepEqual(exchange().work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);
 assert.ok(!entries().some(e=>e.message.text.includes('members')));
 console.log('PASS dynamic membership and natural-address dispatch contract');

 reset();await send('A实际实现并自测，B等实际成果后独立验收');
 route(['a','b'],{responsibilities:[{member:'a',requirements:['execution']},{member:'b',requirements:['execution'],after:['a']}]});await tick();await tick();
 reply('a','我现在交接真实执行。',{plan:{steps:[
   {key:'make',member:'a',responsibility:true,task:'实际实现与自测',access:'execute',workspaceAccess:'write',acceptance:['实现自测通过']},
   {key:'inspect',member:'b',task:'实际独立验收',access:'execute',workspaceAccess:'write',after:['make'],verifies:['make'],acceptance:['独立验收通过']},
 ]}});await tick();await tick();
 const planned=exchange(),impl=planned.work.items.find(i=>i.access==='execute'&&i.sessionId==='a');
 assert.deepEqual(planned.work.conversation.participation.obligations.map(o=>o.contributionIds.length),[1,1],'a plan implements existing contributions, not duplicate responsibilities');
 assert.deepEqual([...running],['a']);
 finish('a','真实实现自测已通过。'+marker({result:{summary:'实际成功',checks:[{criterion:'实现自测通过',status:'passed',evidence:['command:plan-self-test']}],extra:'bad envelope'},done:true}),{tool:'plan-self-test'});
 await tick();await tick();
 assert.equal(locate(latest('a').key).item.participation?.chatRepair?.itemId,impl.id);
 assert.equal(teamReplyTools(state(),'a',latest('a').key),'none','result repair has no native tools');
 finish('a','{"result":');await tick();await tick();
 assert.equal(running.size,0,'failed private repair does not loop automatically');
 assert.equal(exchange().state,'blocked');
 const ended=exchange().work.items.find(i=>i.id===impl.id);
 assert.equal(ended.state,'done','completed native execution cannot remain running after result rejection');
 assert.equal(ended.executionResult,undefined,'ended execution does not fabricate an accepted result');
 const resultOwner=exchange();await send('继续核对原结果，不重做实际执行');
 const prior=exchange().work.conversation.dialogues.find(a=>a.id===resultOwner.id).work.find(i=>i.id===impl.id);
 assert.equal(prior.nativeOutcome,'completed');assert.equal(prior.resultPending,true);
 assert.match(prior.issue,/交接|执行结果/);
 route([],{exclusive:false,controls:[{target:resultOwner.id,action:'resume'}]});await tick();await tick();
 assert.equal(locate(latest('a').key).item.participation?.chatRepair?.itemId,impl.id);
 assert.equal(teamReplyTools(state(),'a',latest('a').key),'none','explicit continuation still cannot run tools');
 finish('a',JSON.stringify({summary:'按原工具结果接收',checks:[{criterion:1,status:'passed',evidence:[1]}]}));
 await tick();await tick();assert.deepEqual([...running],['b']);
 assert.equal(calls.filter(c=>locate(c.key)?.item.id===impl.id).length,1,'format repair never replays execution');
 finish('b','独立验收通过。'+marker({result:{summary:'独立通过',checks:[{criterion:'独立验收通过',status:'passed',evidence:['command:plan-verify']}]},done:true}),{tool:'plan-verify'});
 await tick();await tick();
 const settledOwner=state().conversation.exchanges.find(a=>a.id===resultOwner.id);
 assert.equal(settledOwner.state,'completed',JSON.stringify(settledOwner.work.conversation.participation));
 assert.deepEqual(settledOwner.work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);
 assert.equal(settledOwner.work.items.filter(i=>i.participation?.chatRepair).length,2,'only the user can request another bounded repair attempt');
 console.log('PASS plan handoffs share duties and user-authorized result repair never replays tools');

 reset();await send('A实现已有项目的新功能，B等真实实现后独立复验',{recipients:['a','b']});
 route(['a','b'],{responsibilities:[{member:'a',requirements:['execution']},{member:'b',requirements:['execution'],after:['a']}]});await tick();await tick();
 const feedbackOwner=exchange(),originalContribution=feedbackOwner.work.items.find(i=>i.participation?.obligationId&&i.sessionId==='a');
 const invalidContract={key:'make',member:'a',responsibility:true,task:'实际增量实现',access:'execute',workspaceAccess:'write',acceptance:['重复条件','重复条件']};
 const feedbackVerify={key:'inspect',member:'b',task:'独立验收',access:'execute',workspaceAccess:'write',after:['make'],verifies:['make'],acceptance:['独立通过']};
 reply('a','我来交接实际实现和独立验收。',{plan:{steps:[invalidContract,feedbackVerify]}});await tick();await tick();
 const rejectedRepair=activeCalls().find(c=>locate(c.key).item.participation?.chatRepair);assert.ok(rejectedRepair);
 finish(rejectedRepair.id,JSON.stringify({dialogue:{plan:{steps:[invalidContract,feedbackVerify]}}}));await tick();await tick();
 const feedbackCall=activeCalls().find(c=>locate(c.key).item.participation?.feedback);assert.ok(feedbackCall);
 reply(feedbackCall.id,'已根据真实限制调整交接。',{plan:{steps:[{...invalidContract,acceptance:['实际自测通过']},feedbackVerify]}});await tick();await tick();
 const repairedHandoff=state().conversation.exchanges.find(e=>e.id===feedbackOwner.id);
 assert.deepEqual(repairedHandoff.work.conversation.participation.obligations.map(o=>o.contributionIds.length),[1,1],'feedback continues the original contributions, not extra duties');
 assert.deepEqual(repairedHandoff.work.conversation.participation.dialogue.blockedItems,[],'accepted correction clears only its original handoff blocker');
 assert.equal(repairedHandoff.work.items.find(i=>i.id===originalContribution.id).participation.executionItemIds.length,1);
 finish('a','实际实现并自测完成。'+marker({result:{summary:'实际通过',checks:[{criterion:'实际自测通过',status:'passed',evidence:['command:feedback-self-test']}]},done:true}),{tool:'feedback-self-test'});await tick();await tick();
 assert.deepEqual([...running],['b']);
 finish('b','独立验收完成。'+marker({result:{summary:'独立通过',checks:[{criterion:'独立通过',status:'passed',evidence:['command:feedback-verify']}]},done:true}),{tool:'feedback-verify'});await tick();await tick();
 const feedbackSettled=state().conversation.exchanges.find(e=>e.id===feedbackOwner.id);
 assert.equal(feedbackSettled.state,'completed');assert.deepEqual(feedbackSettled.work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);
 assert.equal(calls.filter(c=>locate(c.key)?.item.access==='execute').length,2,'the implementation and its verifier each run once');
 assert.ok(feedbackSettled.work.items.some(i=>i.id===originalContribution.id+':repair'),'failed proposal history remains available');
 console.log('PASS public feedback preserves the exact failed handoff contribution through actual execution and independent verification');

 for(const pauseDuringRepair of [false,true]) {
   reset();await send('A实现并自测，B独立验收',{recipients:['a','b']});
   route(['a','b'],{responsibilities:[{member:'a',requirements:['execution']},{member:'b',requirements:['execution'],after:['a']}]});await tick();await tick();
   const make={key:'make',member:'a',task:'真实实现并自测',access:'execute',workspaceAccess:'write',acceptance:['自测通过']};
   const inspect={key:'inspect',member:'b',task:'独立运行验收',access:'execute',workspaceAccess:'write',after:['make'],verifies:['make'],acceptance:['独立通过']};
   reply('a','交接实现及随后独立验收。',{plan:{steps:[make]}});await tick();await tick();
   const fix=activeCalls().find(c=>locate(c.key).item.participation?.chatRepair);assert.ok(fix);
   assert.equal(exchange().work.items.filter(i=>i.participation?.feedback).length,0,'pending private repair is not yet a public business blocker');
   assert.deepEqual(exchange().work.conversation.participation.dialogue.blockedItems,[]);
   if(pauseDuringRepair)await action('pause');
   finish(fix.id,JSON.stringify({dialogue:{plan:{steps:[make,inspect]}}}));await tick();await tick();
   assert.equal(exchange().work.items.filter(i=>i.access==='execute').length,2);
   assert.deepEqual(exchange().work.conversation.participation.dialogue.blockedItems,[]);
   if(pauseDuringRepair) {
     assert.equal(running.size,0,'successful format repair does not override user pause');
     assert.equal(exchange().work.dispatchState,'paused');
     const held=exchange();await send('继续原实现与验收');route([],{exclusive:false,controls:[{target:held.id,action:'resume'}]});await tick();await tick();
   }
   assert.deepEqual([...running],['a'],'accepted handoff can dispatch without stale rejection');
   finish('a','实际完成。'+marker({result:{summary:'实际自测通过',checks:[{criterion:'自测通过',status:'passed',evidence:['command:handoff-test']}]},done:true}),{tool:'handoff-test'});await tick();await tick();
   assert.deepEqual([...running],['b']);
   finish('b','独立验收完成。'+marker({result:{summary:'独立通过',checks:[{criterion:'独立通过',status:'passed',evidence:['command:handoff-verify']}]},done:true}),{tool:'handoff-verify'});await tick();await tick();
   assert.equal(state().conversation.exchanges[0].state,'completed');
 }
 console.log('PASS incomplete engineering handoffs repair before public blockers and respect user pause');

 reset();await send('请 B/C 各自回应');route(['b','c'],{responsibilities:['b','c'],constraints:{bad:'presentation'}});await tick();await tick();
 assert.deepEqual([...running].sort(),['b','c']);finish('b','B 的实际回答。');finish('c','C 的实际回答。');await tick();await tick();assert.equal(exchange().state,'completed');

 reset();await send('B，请直接说明你的看法');route(['b']);await tick();await tick();
 reply('b','这是我的真实看法。',{plan:{steps:[{key:'bad',member:'c',task:'错误依赖',after:['missing']}]}});await tick();await tick();
 const correction=activeCalls().find(c=>locate(c.key).item.participation?.chatRepair);assert.ok(correction);assert.equal(entries().length,1);assert.match(correction.prompt,/内部协作协议格式修正/);
 finish(correction.id,'{}');await tick();await tick();assert.equal(entries().length,1);assert.equal(exchange().state,'completed');assert.ok(!exchange().work.items.some(i=>i.purpose==='错误依赖'));
 console.log('PASS optional metadata and private coordination repair');

 reset();await send('随口聊聊');
 route(['b'],{exclusive:false,followup:true,listeners:['c']});await tick();await tick();
 assert.deepEqual([...running],['b']);pass('b');await tick();await tick();
 assert.deepEqual([...running],['c'],'an invited listener gets a real opportunity after initial silence');
 finish('c','C接住话题');await tick();await tick();
 assert.equal(exchange().state,'completed');assert.equal(entries().length,1);
 assert.equal(calls.length,3,'no broadcast to unrelated peers');

 reset();await send('两位先各说一句，互相追问');
 route(['a','b'],{exclusive:false,followup:true,listeners:[],responsibilities:['a','b']});await tick();await tick();
 assert.deepEqual([...running].sort(),['a','b']);
 reply('a','A问B',{invite:['b'],quiet:true});reply('b','B问A',{invite:['a'],quiet:true});
 await tick();await tick();assert.deepEqual([...running].sort(),['a','b'],'parallel invitations must not overwrite one another');
 assert.match(latest('a').prompt,/B问A/);assert.match(latest('b').prompt,/A问B/);
 pass('a');pass('b');await tick();await tick();assert.equal(exchange().state,'completed');
 assert.equal(calls.length,5);assert.ok(!calls.some(c=>c.id==='c'&&c.phase==='speak'));

 reset();await send('一起聊聊手边的想法');
 route(['a','b','c'],{exclusive:false,followup:true,listeners:[]});await tick();await tick();
 reply('a','A自己的说法',{watch:['c']});await tick();
 finish('b','B新观察');await tick();await tick();assert.deepEqual([...running],['c']);
 finish('c','C新观察');await tick();await tick();assert.deepEqual([...running],['a']);
 assert.match(latest('a').prompt,/C新观察/);assert.match(latest('a').prompt,/B新观察/);
 reply('a','A回应C',{invite:['c'],quiet:true});await tick();await tick();
 assert.deepEqual([...running],['c']);reply('c','C再次回应',{invite:['a']});await tick();await tick();
 assert.deepEqual([...running],['a']);assert.match(latest('a').prompt,/C再次回应/);
 assert.match(latest('a').prompt,/A回应C/);assert.doesNotMatch(latest('a').prompt,/B新观察|C新观察|A自己的说法/,'do not reinsert previously read bodies through planning history');
 pass('a');await tick();await tick();assert.equal(exchange().state,'completed');
 assert.equal(entries().length,5,'all original public answers remain in the timeline');
 console.log('PASS V3.1 scoped attention, fallback reader, simultaneous peer questions and incremental inputs');

 for(const mode of ['open','open-duty','exclusive','ui-subset','no-followup','legacy']) {
   reset();await send('先听A的看法，有必要再接话',{recipients:mode==='ui-subset'?['a','b']:['a','b','c']});
   route(['a'],{exclusive:mode==='exclusive',...(mode==='open-duty'?{responsibilities:['a']}:{}),...(mode==='no-followup'?{followup:false}:{})});await tick();await tick();
   assert.deepEqual([...running],['a'],'only the first invite is submitted initially');
   if(mode==='legacy')store.update(task.id,root,undefined,s=>{delete s.conversation.exchanges.at(-1).work.conversation.participation.routing.followupMembers;});
   if(mode==='no-followup')reply('a','A的首项真实观察',{invite:['b']});
   else finish('a','A的首项真实观察');await tick();await tick();
   const peers=mode==='open'||mode==='open-duty'?['b','c']:mode==='ui-subset'?['b']:[];
   assert.deepEqual([...running].sort(),peers,'subsequent candidates follow the accepted response range, not the first invitation');
   for(const id of peers) {
     assert.match(latest(id).prompt,/A的首项真实观察/);
     assert.equal(createMessageReceiptIndex({...state(),sessions})(state().instructions[0]).find(r=>r.sessionId===id).state,'running');
   }
   if(peers.length) {
     // A member's mention is not authority to enlarge the UI/user range.
     reply('b','B针对A补充一项真实观察',{invite:['c']});
     if(running.has('c'))pass('c');
     await tick();await tick();
     if(mode==='ui-subset')assert.ok(!calls.some(c=>c.id==='c'),'peer invite cannot enlarge the accepted range');
     const bReceipt=createMessageReceiptIndex({...state(),sessions})(state().instructions[0]).find(r=>r.sessionId==='b');
     assert.equal(bReceipt.state,'replied');assert.ok(bReceipt.replyMessageId);
   }
   await settle();assert.equal(exchange().state,'completed');
 }
 console.log('PASS first invitation and continuing audience share dispatch, model facts and receipts; UI scope, exclusivity and legacy ranges survive');

 for(const invitedAgain of [false,true]) {
   reset();await send('先听A，其他人有需要再接',{recipients:['a','b']});
   route(['a'],{exclusive:false,responsibilities:['a'],followup:true});await tick();await tick();
   reply('a','我的观察说完了，暂时先听。',{quiet:true});await tick();await tick();
   assert.equal(entries().length,1,'a final useful message remains public');
   assert.deepEqual(exchange().work.conversation.participation.quietMembers,['a']);
   assert.deepEqual([...running],['b'],'other members still have their own opportunity');
   reply('b','我补充另一点。',{quiet:true,...(invitedAgain?{invite:['a']}:{})});await tick();await tick();
   if(invitedAgain) {
     assert.deepEqual([...running],['a'],'an explicit peer invitation can still notify a quiet member');
     assert.match(latest('a').prompt,/我补充另一点/);pass('a');await tick();await tick();
   }
   assert.equal(running.size,0,'ordinary peer publications do not reopen a quiet member');
   assert.equal(exchange().state,'completed');
   assert.equal(exchange().work.conversation.participation.obligations[0].state,'satisfied');
   assert.equal(calls.filter(c=>c.id==='a'&&c.phase==='speak').length,invitedAgain?2:1);
   await send('A，现在另外问你一个问题',{recipients:['a']});route(['a'],{responsibilities:['a'],followup:false});await tick();await tick();
   assert.deepEqual([...running],['a'],'a new user message starts its own attention scope');
   finish('a','新问题的回答');await tick();await tick();assert.equal(exchange().state,'completed');
 }
 console.log('PASS a member can publish then leave optional follow-up while direct invitations and new user input remain available');

 reset();await send('A先贡献，B读到后回应，再由A完成已约定的第二步',{recipients:['a','b']});
 route(['a','b'],{exclusive:false,followup:true,responsibilities:[
   {member:'a',stages:[{key:'a-first',task:'A的第一项贡献'},{key:'a-final',task:'A已接受的第二项贡献',after:['b-middle']}]},
   {member:'b',stages:[{key:'b-middle',task:'B的中间贡献',after:['a-first']}]},
 ]});await tick();await tick();
 reply('a','A的第一项实际结果',{quiet:true});await tick();await tick();assert.deepEqual([...running],['b']);
 reply('b','B的实际结果',{quiet:true});await tick();await tick();assert.deepEqual([...running],['a'],'quiet never cancels accepted later duties');
 assert.equal(locate(latest('a').key).item.key,'a-final');
 finish('a','A的第二项实际结果');await tick();await tick();assert.equal(exchange().state,'completed');
 assert.deepEqual(exchange().work.conversation.participation.obligations.map(o=>o.state),['satisfied','satisfied']);
 assert.equal(entries().length,3);assert.equal(calls.length,4);
 console.log('PASS leaving optional follow-up never cancels or satisfies a required later contribution');

 reset();await send('大家聊聊不同看法');route(['a','b','c'],{exclusive:false});await tick();await tick();
 finish('a','观点甲');await tick();await tick();assert.ok(running.has('c'));finish('b','我回应甲，提出观点乙');await tick();await tick();
 assert.ok(running.has('a'),'A receives B publication while C is still working');assert.ok(running.has('c'));assert.match(latest('a').prompt,/观点乙/);
 assert.ok(exchange().work.items.filter(i=>i.sessionId==='c'&&i.state==='waiting'&&i.participation?.optional).length<=1);
 pass('a');pass('c');await settle();assert.equal(exchange().state,'completed');console.log('PASS event-driven peers and notification coalescing');

 reset();await send('两位各自独立判断，然后一起综合',{recipients:['a','b']});route(['a','b'],{responsibilities:[{member:'a',independent:true},{member:'b',independent:true}]});await tick();await tick();
 const obligations=exchange().work.conversation.participation.obligations;
 reply('a','A_INDEPENDENT',{plan:{steps:[{key:'combine',member:'a',task:'综合两人的真实判断',after:obligations.map(o=>o.itemId)}]}});await tick();
 assert.ok(running.has('b'));assert.ok(!running.has('a'));assert.ok(!latest('b').prompt.includes('A_INDEPENDENT'));
 finish('b','B_INDEPENDENT');await tick();await tick();assert.ok(running.has('a'));assert.match(latest('a').prompt,/B_INDEPENDENT/);
 finish('a','综合判断。');await tick();await tick();assert.equal(exchange().state,'completed');assert.equal(exchange().turns.filter(t=>t.reply?.text).length,3);
 console.log('PASS existing independent duties and dependent synthesis');

 reset();await send('B、C 分别独立贡献，A 读完二人结果后综合');
 route(['a','b','c'],{responsibilities:[{member:'b',task:'B 本人的独立建议',independent:true},{member:'c',task:'C 本人的独立建议',independent:true},{member:'a',task:'读完二人后综合',after:['b','c']}]});await tick();await tick();
 assert.deepEqual([...running].sort(),['b','c']);assert.match(latest('c').prompt,/C 本人的独立建议/);
 finish('b','B_SOURCE');await tick();assert.ok(!running.has('a'));assert.ok(!latest('c').prompt.includes('B_SOURCE'));
 finish('c','C_SOURCE');await tick();await tick();assert.deepEqual([...running],['a']);assert.match(latest('a').prompt,/B_SOURCE/);assert.match(latest('a').prompt,/C_SOURCE/);
 finish('a','依据二人结果综合');await tick();await tick();assert.equal(exchange().state,'completed');assert.equal(entries().length,3);
 console.log('PASS user-assigned prerequisite duties without a separate planning round');

 reset();await send('A 说明安排；B 和 C 的实际贡献等我确认后开始');
 route(['a','b','c'],{hold:true,responsibilities:[{member:'a',task:'仅说明安排'},{member:'b',task:'实际预算建议',awaitUser:true},{member:'c',task:'实际时间建议',awaitUser:true}]});await tick();await tick();
 assert.deepEqual([...running],['a']);finish('a','安排已说明，等待开始。');await tick();await tick();
 assert.equal(running.size,0);assert.equal(exchange().state,'ready');assert.deepEqual(exchange().work.conversation.participation.obligations.map(o=>o.state),['satisfied','pending','pending']);
 const prepared=exchange();await send('开始');route(['b','c'],{exclusive:false,controls:[{target:prepared.id,action:'resume',constraints:'沿用原分工'}]});await tick();await tick();await tick();
 assert.deepEqual([...running].sort(),['b','c']);finish('b','实际预算建议');finish('c','实际时间建议');await tick();await tick();assert.equal(state().conversation.exchanges.find(e=>e.id===prepared.id).state,'completed');
 assert.equal(exchange().turns.filter(t=>t.reply?.text).length,0,'control never duplicates existing member duties');
 console.log('PASS preparation voices and user-gated future duties remain distinct');

 reset();await send('先请 A 准备，等我确认');route(['a'],{hold:true});await tick();await tick();
 reply('a','安排已准备。',{hold:true,plan:{steps:[{key:'one',member:'b',task:'实际贡献',access:'reply'}],repeat:{policy:'exact',count:2}}});await tick();await tick();
 const held=exchange();assert.equal(held.state,'ready');assert.equal(running.size,0);
 await send('继续刚才的安排');route([],{exclusive:false,controls:[{target:held.id,action:'resume'}]});await tick();await tick();await tick();
 assert.ok(running.has('b'));finish('b','第一次实际贡献');await tick();await tick();finish('b','第二次实际贡献');await tick();await tick();
 assert.equal(state().conversation.exchanges.find(e=>e.id===held.id).state,'completed',JSON.stringify(state().conversation.exchanges.find(e=>e.id===held.id)));console.log('PASS generic counts and cross-message control');

 reset();await send('B 先贡献，C 读到 B 后接续');
 route(['b','c'],{responsibilities:[{member:'b',task:'B 的实际贡献'},{member:'c',task:'C 的后续贡献',after:['b']}]});await tick();await tick();
 const ongoing=exchange();assert.deepEqual([...running],['b']);
 await send('暂停刚才的合作');route([],{exclusive:false,controls:[{target:ongoing.id,action:'pause'}]});await tick();await tick();
 assert.ok(running.has('b'),'pause collects native work already in flight');
 finish('b','B 的真实完成结果');await tick();await tick();assert.equal(running.size,0,'paused dependency is not dispatched');
 await send('旁问 A 一个无关问题，原合作保持暂停');route(['a'],{responsibilities:[{member:'a',task:'只回答旁问'}]});await tick();await tick();
 finish('a','旁问的本人回答');await tick();await tick();assert.equal(state().conversation.exchanges.find(e=>e.id===ongoing.id).work.dispatchState,'paused');
 await send('继续原合作');route([],{exclusive:false,controls:[{target:ongoing.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['c']);assert.match(latest('c').prompt,/B 的真实完成结果/);
 finish('c','读完 B 后接续');await tick();await tick();assert.equal(state().conversation.exchanges.find(e=>e.id===ongoing.id).state,'completed');
 console.log('PASS pause, unrelated question and resumption retain the original duties');

 reset();await send('A 准备一个后续步骤，先等确认');route(['a'],{hold:true});await tick();await tick();
 reply('a','已准备。',{hold:true,plan:{steps:[{key:'same-step',member:'b',task:'原步骤'}]}});await tick();await tick();
 const original=exchange();await send('改为 C 完成新步骤，然后开始');
 route([],{exclusive:false,controls:[{target:original.id,action:'revise',constraints:['采用用户的新分工'],plan:{steps:[{key:'same-step',member:'c',task:'用户改派的新步骤'}]}},{target:original.id,action:'resume'}]});await tick();await tick();await tick();
 assert.deepEqual([...running],['c']);assert.match(latest('c').prompt,/用户改派的新步骤/);
 assert.equal(state().conversation.exchanges.find(e=>e.id===original.id).work.items.find(i=>i.purpose==='原步骤').state,'cancelled');
 finish('c','新步骤已实际完成');await tick();await tick();assert.equal(state().conversation.exchanges.find(e=>e.id===original.id).state,'completed');
 console.log('PASS revised plan replaces waiting work through the existing transaction');

 reset();store.update(task.id,root,undefined,s=>{s.participants.find(p=>p.sessionId==='a').permission='reply';});
 await send('请 A 检查项目');route(['a']);await tick();await tick();
 reply('a','我先检查可用权限。',{}, {requests:[{key:'read-project',member:'a',task:'读取项目',access:'execute',workspaceAccess:'read',acceptance:['读到文件']}]});await tick();await tick();
 const feedback=activeCalls().find(c=>locate(c.key).item.participation?.feedback);assert.ok(feedback);assert.match(feedback.prompt,/只有回答权限/);
 finish(feedback.id,'我现在只有回答权限，不能直接读取项目。你可以调整权限，或者把检查交给有权限的成员。');await tick();await tick();
 assert.equal(exchange().state,'blocked');assert.ok(entries().some(e=>e.message.text.includes('不能直接读取项目')));
 assert.ok(!calls.some(c=>locate(c.key)?.item.access==='execute'),'permission limitation never dispatches project execution');
 console.log('PASS business limitation is explained by the member without unauthorized execution');

 reset();await send('请 C 回答');route(['c']);await tick();await tick();
 const n=calls.length;await advanceTeamActivities(new TaskCollaborationStore(db),task.id,root,sessions,id=>running.has(id),submit);assert.equal(calls.length,n);
 finish('c','',{failure:true});await tick();assert.equal(exchange().state,'blocked');assert.equal(entries().length,0);
 await action('retry');await tick();assert.ok(running.has('c'));finish('c','重试后本人的实际回答。');await tick();await tick();assert.equal(exchange().state,'completed');assert.equal(entries().length,1);
 reset();await send('请 B 回答');finish(activeCalls()[0].id,'invalid JSON');await tick();await tick();assert.equal(entries().length,0);
 finish(activeCalls()[0].id,'invalid again');await tick();await tick();assert.equal(exchange().state,'blocked');assert.equal(entries().length,0);assert.equal(running.size,0);
 await action('retry');await tick();route(['b']);await tick();await tick();finish('b','接收重试后由本人回答。');await tick();await tick();assert.equal(exchange().state,'completed');assert.equal(entries().length,1);
 console.log('PASS durable native recovery and bounded private reception failure');
} finally { await new Promise(r=>server.close(r));db.close();fs.rmSync(root,{recursive:true,force:true}); }
