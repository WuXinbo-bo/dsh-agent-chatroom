import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversationExchange } from '../vendor/metacode/server/tasks/conversationRouting.js';
import { initializeParticipation } from '../vendor/metacode/server/tasks/groupParticipation.js';
import { reconcileLifecycle } from '../vendor/metacode/server/tasks/groupConversationLifecycle.js';
import { consumeTeamWorkReply, teamWorkPrompt } from '../vendor/metacode/server/tasks/teamWork.js';
import type { TeamActivity, TeamTurn } from '../vendor/metacode/server/tasks/teamActivity.js';
import type { TaskCollaboration } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';

function exchange(active: boolean) {
  const sessions = ['a','b','c'].map(id=>({id,title:id,engine:'codex',messages:[],pendingInputs:[],status:'idle'} as unknown as Session));
  const state = {schemaVersion:1,taskContextId:'task',executionRoot:'/workspace',revision:0,instructions:[],reviewed:{},decisions:[],
    participants:sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]}))} as TaskCollaboration;
  const activity = createConversationExchange(state,sessions,'现在正式开始辩论',['a','b','c'],'start',()=>false,[],true);
  // These assertions cover persisted pre-admission exchanges; the upstream responsibility suite covers new requests.
  activity.work!.items=activity.work!.items.filter(i=>!i.participation||i.roomMessage);
  initializeParticipation(activity,['a','b','c']);
  if (active) activity.work!.conversation!.activity={id:'formal',goal:'五轮辩论',state:'ready',round:1,ruleVersion:0,members:activity.members};
  const p = activity.work!.conversation!.participation!;
  const now = Date.now();
  p.firstProposalAt = new Date(now-5000).toISOString();
  const probes = activity.work!.items.filter(i=>i.participation?.phase==='observe');
  probes[0].state='done';probes[0].participation!.proposal={decision:'speak',kind:'answer',summary:'第一轮正方观点',evidence:[activity.id]};
  probes[2].state='done';probes[2].participation!.proposal={decision:'pass'};
  return {activity,sessions,now,probes,p,root:activity.work!.items.find(i=>i.roomMessage)!};
}

test('a fast ordinary answer cannot supersede a pending activity control interpretation', () => {
  const f = exchange(true);
  reconcileLifecycle(f.activity,f.sessions,f.now,'/workspace',()=>false);
  assert.equal(f.p.phase,'observe');
  assert.equal(f.root.sessionId,'');
  f.probes[1].state='done';
  f.probes[1].participation!.proposal={decision:'speak',kind:'control',summary:'按约定开始活动',evidence:[f.activity.id]};
  reconcileLifecycle(f.activity,f.sessions,f.now+100,'/workspace',()=>false);
  assert.equal(f.p.phase,'speak');
  assert.equal(f.root.sessionId,'b');
  assert.equal(f.root.participation!.proposal!.kind,'control');
});

test('ordinary group answers retain the existing grace period without an active activity', () => {
  const f = exchange(false);
  reconcileLifecycle(f.activity,f.sessions,f.now,'/workspace',()=>false);
  assert.equal(f.p.phase,'speak');
  assert.equal(f.root.sessionId,'a');
});

test('a side question can use an available peer while other members perform formal work', () => {
  const f = exchange(true);
  reconcileLifecycle(f.activity,f.sessions,f.now,'/workspace',id=>id==='b');
  assert.equal(f.p.phase,'speak');
  assert.equal(f.root.sessionId,'a');
});

test('internal participation and goal JSON cannot satisfy a public confirmation', () => {
  const activity = {work:{items:[],room:{epoch:0}}} as unknown as TeamActivity;
  const turn = {kind:'ack'} as TeamTurn;
  for (const raw of ['{"decision":"speak","kind":"control","summary":"明白","evidence":[]}',
    '{"status":"satisfied","summary":"已满足","evidence":[],"issues":[]}']) {
    assert.match(consumeTeamWorkReply(activity,turn,raw,'/workspace',[]).issue!,/公开确认/);
  }
  assert.equal(consumeTeamWorkReply(activity,turn,'明白，本次新规则已收到。','/workspace',[]).issue,undefined);
  assert.equal(consumeTeamWorkReply(activity,turn,'{"format":"JSON","ack":true}','/workspace',[]).issue,undefined);
});

test('public confirmation prompts replace the previous private response format', () => {
  const f = exchange(true);
  const turn = {kind:'ack',sessionId:'a',instructionId:'new-rule'} as TeamTurn;
  const prompt = teamWorkPrompt(f.activity,turn,'',[], '本次只确认收到');
  assert.match(prompt,/本回合是公开确认/);
  assert.match(prompt,/不要返回 decision\/status JSON/);
});

test('a selected control proposal requires an explicit semantic handoff before it can settle', () => {
  const f = exchange(true);
  f.root.sessionId='a';
  f.root.participation={phase:'speak',generation:0,eventId:f.activity.id,
    proposal:{decision:'speak',kind:'control',summary:'开始已确认的活动',evidence:[f.activity.id]}};
  const turn = {id:'control-turn',kind:'work',sessionId:'a',workItemId:f.root.id} as TeamTurn;
  const missing=consumeTeamWorkReply(f.activity,turn,'第一轮，我的观点如下。','/workspace',[]);
  assert.match(missing.issue!,/必须附带有效/);
  assert.equal(f.activity.work!.conversation!.decision,undefined);
  assert.equal(f.root.state,'waiting');
  const valid=consumeTeamWorkReply(f.activity,turn,'现在按约定开始。\n<team_update>{"room":{"action":"start"}}</team_update>','/workspace',[]);
  assert.equal(valid.issue,undefined);
  assert.equal(f.activity.work!.conversation!.decision!.action,'start');
  assert.equal(f.root.resultTurnId,turn.id);
});

test('a control interpretation can explicitly clarify instead of applying uncertain authority', () => {
  const f = exchange(true);
  f.root.sessionId='a';
  f.root.participation={phase:'speak',generation:0,eventId:f.activity.id,
    proposal:{decision:'speak',kind:'control',summary:'待核对用户意思',evidence:[f.activity.id]}};
  const turn = {id:'clarify',kind:'work',sessionId:'a',workItemId:f.root.id} as TeamTurn;
  const prompt=teamWorkPrompt(f.activity,turn,'',[],'');
  assert.match(prompt,/本回合负责将该判断/);
  assert.match(prompt,/允许明确提交 room.action=answer/);
  const result=consumeTeamWorkReply(f.activity,turn,'请说明要继续哪项活动。<team_update>{"room":{"action":"answer"}}</team_update>','/workspace',[]);
  assert.equal(result.issue,undefined);
  assert.equal(f.activity.work!.conversation!.decision!.action,'answer');
});

test('control proposals can hand off real engineering work through the existing execution contract', () => {
  const f = exchange(false);
  f.root.sessionId='a';
  f.root.participation={phase:'speak',generation:0,eventId:f.activity.id,
    proposal:{decision:'speak',kind:'control',summary:'实际实施并独立验证',evidence:[f.activity.id]}};
  const turn = {id:'engineering',kind:'work',sessionId:'a',workItemId:f.root.id} as TeamTurn;
  const result=consumeTeamWorkReply(f.activity,turn,'由两位成员分别实施与验证。<team_update>'+JSON.stringify({requests:[
    {key:'impl',member:'a',task:'写入验收文件',access:'execute',workspaceAccess:'write',after:[],acceptance:['创建验收文件']},
    {key:'verify',member:'b',task:'独立读取验收文件',access:'execute',workspaceAccess:'read',after:['impl'],verifies:['impl'],acceptance:['独立读取核对内容']}
  ],done:true})+'</team_update>','/workspace',[]);
  assert.equal(result.issue,undefined);
  const jobs=f.activity.work!.items.filter(i=>i.access==='execute');
  assert.equal(jobs.length,2);
  assert.notEqual(jobs[0].sessionId,jobs[1].sessionId);
  assert.deepEqual(jobs[1].executionContract!.verifies,[jobs[0].id]);
  assert.equal(f.activity.work!.conversation!.decision,undefined);
});
