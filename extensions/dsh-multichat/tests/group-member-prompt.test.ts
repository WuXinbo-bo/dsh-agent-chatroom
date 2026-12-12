import assert from 'node:assert/strict';
import test from 'node:test';
import { teamWorkPrompt } from '../vendor/metacode/server/tasks/teamWork.js';
import { groupExecutionHandoffGuidance, groupExecutionResultGuidance } from '../vendor/metacode/server/tasks/groupExecutionContract.js';
import type { TeamActivity, TeamTurn } from '../vendor/metacode/server/tasks/teamActivity.js';
import type { TeamWorkItem } from '../vendor/metacode/server/tasks/teamWork.js';

function fixture({execution=false, optional=false, planning=false}={}) {
  const item = {id:'current',key:'current',sessionId:'a',kind:'work',purpose:'CURRENT_CONTRIBUTION',access:execution?'execute':'reply',after:[],state:'running',scope:[],
    participation:{phase:'speak',generation:0,eventId:'request',optional,requirements:planning?['execution']:['response'],contributionKey:'current',obligationId:'duty'},
    ...(execution ? {executionContract:{acceptance:['ACTUAL_ACCEPTANCE'],artifacts:[],verifies:[]}} : {})} as TeamWorkItem;
  const turn = {id:'turn',sessionId:'a',workItemId:item.id,kind:'work'} as TeamTurn;
  const activity = {id:'request',goal:'USER_SOURCE',members:[{sessionId:'a',label:'甲'},{sessionId:'b',label:'乙'}],turns:[],work:{items:[item],
    priorContext:'VISIBLE_HISTORY',dispatchState:'running',conversation:{participation:{schemaVersion:5,scope:'all',scopeMembers:['a','b'],addressed:['a','b'],
      routing:{members:['a'],state:'applied'},obligations:[{id:'duty',sessionId:'a',independent:false,requirements:planning?['execution']:['response']}],
      dialogue:{constraints:'USER_LENGTH_AND_TONE',followup:true,cycleItems:[]}}}}} as unknown as TeamActivity;
  const prompt=()=>teamWorkPrompt(activity,turn,'VISIBLE_REFERENCE',[],'EXACT_USER_MESSAGE');
  return {activity,item,prompt};
}

test('ordinary member input keeps user wording, constraints and material without the execution-result contract',()=>{
  const {prompt}=fixture();
  const text=prompt();
  for(const value of ['EXACT_USER_MESSAGE','USER_LENGTH_AND_TONE','CURRENT_CONTRIBUTION','VISIBLE_HISTORY','VISIBLE_REFERENCE'])assert.ok(text.includes(value));
  assert.equal(text.split('EXACT_USER_MESSAGE').length-1,1);
  assert.ok(text.indexOf('EXACT_USER_MESSAGE')<text.indexOf('USER_LENGTH_AND_TONE'),'the original message precedes the derived summary');
  assert.doesNotMatch(text,/本次用户约定：/,'a model-derived summary is not represented as user-authored text');
  assert.doesNotMatch(text,/ACTUAL_ACCEPTANCE|逐条覆盖验收条件|模型自报artifacts/);
  assert.match(text,/普通回复直接交付正文/);
  assert.match(text,/实际需要项目操作.*requests/,'an ordinary answer can still hand off real work');
});

test('accepted engineering planning and actual execution retain their distinct mandatory contracts',()=>{
  const planning=fixture({planning:true}).prompt();
  assert.ok(planning.includes(groupExecutionHandoffGuidance));
  assert.doesNotMatch(planning, /"result":|"checks":|逐条覆盖验收条件/, 'planning must not submit future results');
  assert.match(planning, /"requests":\[\{"key":.*"member":.*"acceptance":/);
  assert.match(planning, /不是可调用工具/);
  assert.match(planning, /changesProject:false/);
  assert.match(planning, /不因此增派其他成员/);assert.match(planning,/尚未执行/);
  assert.match(planning,/已有执行项复用身份/);assert.match(planning,/不自动升权/);
  const execution=fixture({execution:true}).prompt();
  assert.ok(execution.includes(groupExecutionResultGuidance));
  assert.ok(!execution.includes(groupExecutionHandoffGuidance));
  assert.doesNotMatch(execution, /交接格式：.*"requests"/);
  assert.match(execution, /不是可调用工具/);assert.match(execution,/ACTUAL_ACCEPTANCE/);
  assert.match(execution,/结束时必须提交本项 result/);assert.match(execution,/不能为格式补交而重复执行/);
});

test('peer notifications keep the actual event, optional exit and independent turn ownership',()=>{
  const {activity,item,prompt}=fixture({optional:true});
  item.participation!.triggerIds=['peer-result'];
  activity.turns.push({id:'peer-turn',sessionId:'b',authorLabel:'乙',state:'done',workItemId:'peer-work',reply:{id:'peer-result',text:'ACTUAL_PEER_REPLY'}} as TeamTurn);
  activity.work!.items.push({id:'peer-work',sessionId:'b',state:'done',access:'reply',after:[]} as unknown as TeamWorkItem);
  const text=prompt();
  assert.match(text,/peer-result/);assert.match(text,/ACTUAL_PEER_REPLY/);
  assert.match(text,/用户没有再次提问/);assert.match(text,/本次没有新增本人责任/);
  assert.match(text,/"participation":"pass"/);assert.match(text,/dialogue.quiet:true/);
  assert.match(text,/quiet:false/);
  activity.steering='RESUME_ONLY_THIS_CONTRIBUTION';
  assert.match(prompt(),/最新用户调整：RESUME_ONLY_THIS_CONTRIBUTION/);
  activity.work!.conversation!.participation!.obligations![0].independent=true;
  assert.doesNotMatch(prompt(),/ACTUAL_PEER_REPLY/,'independent work does not gain a second copy through generic work facts');
});

test('registered cycle steps produce their contribution and current result facts keep real status',()=>{
  const {activity,item,prompt}=fixture({execution:true});
  activity.work!.conversation!.participation!.dialogue!.cycleItems=[item.id];
  item.executionResult={summary:'ACTUAL_FAILED_CHECK',status:'failed',checks:[],artifacts:[]};
  assert.match(prompt(),/已安排的实际协作步骤/);
  assert.match(prompt(),/"executionResult":\{"status":"failed","summary":"ACTUAL_FAILED_CHECK"\}/);
});

test('private reception and repair retain internal delivery instead of entering public member guidance',()=>{
  const {item,prompt}=fixture();
  item.participation!.chatRouting=true;
  assert.match(prompt(),/群消息的私有语义接收/);
  assert.doesNotMatch(prompt(),/普通回复直接交付正文/);
  delete item.participation!.chatRouting;
  item.participation!.chatRepair={itemId:item.id,turnId:'previous',raw:'ORIGINAL_HANDOFF',reason:'EXACT_FORMAT_ERROR'};
  assert.match(prompt(),/内部协作协议格式修正/);
  assert.match(prompt(),/EXACT_FORMAT_ERROR/);
  assert.doesNotMatch(prompt(),/普通回复直接交付正文/);
});

test('reception receives one original source and responsibility facts without an execution planning contract',()=>{
  const {activity,item,prompt}=fixture();
  activity.goal='EXACT_USER_MESSAGE';item.participation!.chatRouting=true;
  const text=prompt();
  assert.equal(text.split('EXACT_USER_MESSAGE').length-1,1,'the source is not copied again as goal and reception header');
  assert.match(text,/VISIBLE_REFERENCE/);assert.match(text,/VISIBLE_HISTORY/);
  assert.match(text,/responsibilities/);assert.match(text,/awaitUser/);assert.match(text,/controls/);
  assert.doesNotMatch(text,/执行工作须单独声明 workspaceAccess/,'reception does not plan resource contracts');
  assert.doesNotMatch(text,/当前待办：/,'the routing item is not itself a user task');
  assert.doesNotMatch(text,/工作台保存的待用户决定问题：|执行授权状态：/,'a fresh reception does not mistake its own empty work state for the conversational intent');
  activity.work!.conversation!.participation!.schemaVersion=4;
  assert.match(prompt(),/当前用户消息：EXACT_USER_MESSAGE/,'old persisted reception retains its original prompt path');
});

test('ordinary agenda avoids repeating this contribution while preserving distinct same-worded work and exact prerequisites',()=>{
  const {activity,item,prompt}=fixture();
  const other={...structuredClone(item),id:'later',key:'later',state:'waiting',after:['actual-result'],participation:{...item.participation,awaitUser:true}} as TeamWorkItem;
  activity.work!.items.push(other);
  const text=prompt();
  assert.equal(text.split('CURRENT_CONTRIBUTION').length-1,2,'one current task and one separately registered same-worded task');
  assert.match(text,/"id":"later"/);assert.match(text,/"after":\["actual-result"\]/);
  assert.match(text,/后续可参与范围（成员ID）/);assert.match(text,/dialogue.quiet:true/);
  assert.doesNotMatch(text,/"id":"current","key"/);
});

test('ordinary conversation omits empty execution bookkeeping but preserves actual questions and pauses',()=>{
  const {activity,prompt}=fixture();
  assert.doesNotMatch(prompt(),/工作台保存的待用户决定问题：|执行授权状态：/);
  activity.work!.question='ACTUAL_USER_DECISION';
  assert.match(prompt(),/工作台保存的待用户决定问题：ACTUAL_USER_DECISION/);
  delete activity.work!.question;
  activity.work!.dispatchState='paused';activity.work!.pauseReason='user';
  assert.match(prompt(),/执行授权状态：paused；暂停原因：user/);
  assert.match(fixture({planning:true}).prompt(),/执行授权状态：running/,'engineering keeps its real execution state');
});


test('engineering handoff correction keeps the request contract without introducing unrun result delivery',()=>{
  const {activity,item,prompt}=fixture({planning:true});
  item.participation!.chatRepair={itemId:item.id,turnId:'previous',raw:'ORIGINAL_REQUEST',reason:'ACTUAL_DELIVERY_ISSUE'};
  const text=prompt();
  assert.match(text,/changesProject:false/);
  assert.match(text,/"requests":/);
  assert.doesNotMatch(text,/"result":|"checks":/);
  activity.work!.conversation!.participation!.schemaVersion=4;
  assert.match(prompt(),/"result":/,'older persisted correction retains its original protocol');
});
