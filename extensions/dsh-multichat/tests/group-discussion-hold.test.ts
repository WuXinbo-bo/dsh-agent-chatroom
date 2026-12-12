import assert from 'node:assert/strict';
import test from 'node:test';
import {createConversationExchange} from '../vendor/metacode/server/tasks/conversationRouting.js';
import {consumeGroupChatRouting} from '../vendor/metacode/server/tasks/groupChat.js';
import {addDialogueReply,consumeDialogueReply,reconcileDialogue} from '../vendor/metacode/server/tasks/groupDialogue.js';
import type {TaskCollaboration} from '../vendor/metacode/server/tasks/collaborationTypes.js';
import type {Session} from '../vendor/metacode/server/workbench/types.js';
import type {TeamTurn} from '../vendor/metacode/server/tasks/teamActivity.js';

function fixture(waiting=false) {
  const sessions=['a','b'].map(id=>({id,title:id,engine:'codex',messages:[],pendingInputs:[],status:'idle'} as unknown as Session));
  const state={schemaVersion:1,taskContextId:'task',executionRoot:'/work',revision:0,instructions:[],reviewed:{},decisions:[],
    participants:sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]}))} as TaskCollaboration;
  const a=createConversationExchange(state,sessions,'讨论当前问题',['a','b'],'request',()=>false,[],true,true,true);
  const root=a.work!.items[0],turn={id:'route',sessionId:root.sessionId,workItemId:root.id,state:'done',kind:'work',nativeOutcome:'completed'} as TeamTurn;
  a.turns.push(turn);
  const result=consumeGroupChatRouting(a,turn,root,JSON.stringify({members:['a','b'],hold:true,followup:false,
    responsibilities:waiting?[{member:'a',requirements:['response'],stages:[{key:'later',task:'等用户确认的后续贡献',requirements:['response'],after:[],awaitUser:true}]}]:[]}));
  assert.equal(result.issue,undefined);
  for(const i of a.work!.items)if(!i.participation?.contributionKey)i.state='done';
  const reconcile=()=>reconcileDialogue(a,sessions,'/work',()=>({text:''}));
  return {a,reconcile};
}

test('finished discussion settles without turning a prohibition into phantom pending work or releasing permission',()=>{
  const {a,reconcile}=fixture();reconcile();
  assert.equal(a.state,'completed');assert.equal(a.work!.conversation!.participation!.completion?.outcome,'answer_ready');
  assert.equal(a.work!.dispatchState,'ready','settling discussion does not authorize execution');
  assert.equal(a.work!.conversation!.participation!.dialogue!.holdPlans,true);
  assert.ok(!a.work!.items.some(i=>i.access==='execute'));
});

test('actual future contributions and old protocol preparation retain their waiting gate',()=>{
  const {a,reconcile}=fixture(true);reconcile();
  assert.equal(a.state,'ready');assert.equal(a.work!.conversation!.participation!.completion,undefined);
  assert.ok(a.work!.items.some(i=>i.participation?.awaitUser&&i.state==='waiting'));
  const old=fixture();old.a.work!.conversation!.participation!.schemaVersion=4;old.reconcile();
  assert.equal(old.a.state,'ready');assert.equal(old.a.work!.conversation!.participation!.completion,undefined);
  const earlier=fixture();delete earlier.a.work!.conversation!.participation!.dialogue!.holdVersion;earlier.reconcile();
  assert.equal(earlier.a.state,'ready','earlier V5 holds retain their saved waiting meaning');
});


test('optional prose inside the reply envelope stays public without releasing the write hold',()=>{
  const {a,reconcile}=fixture();
  const item=addDialogueReply(a,'b','酌情接话',{optional:true});
  const turn={id:'reply',sessionId:'b',workItemId:item.id,state:'done',kind:'work',nativeOutcome:'completed'} as TeamTurn;
  a.turns.push(turn);
  const say='可以，就这么分。等你确认后再动文件。';
  const result=consumeDialogueReply(a,turn,item,`<team_update>${JSON.stringify({dialogue:{participation:'reply',content:say}})}</team_update>`,(_activity,_turn,raw)=>{
    assert.ok(raw.startsWith(say));return {text:say};
  });
  assert.equal(result.text,say);
  assert.equal(a.work!.conversation!.participation!.dialogue!.problem,undefined);
  assert.ok(a.work!.items.every(i=>i.access!=='execute'));
  reconcile();
  assert.equal(a.work!.conversation!.participation!.dialogue!.holdPlans,true);
});

test('reception accepts a complete later reply without reopening explicit or tool-related audience decisions',()=>{
  const duty=(member:string,key:string,after:string[]=[],requirements=['response'])=>({
    member,requirements,stages:[{key,task:`Contribution by ${member}`,after,requirements}],
  });
  const attempt=(overrides:Record<string,unknown>={},later=duty('b','later',['first']))=>{
    const sessions=['a','b'].map(id=>({id,title:id,engine:'codex',messages:[],pendingInputs:[],status:'idle'} as unknown as Session));
    const state={schemaVersion:1,taskContextId:'task',executionRoot:'/work',revision:0,instructions:[],reviewed:{},decisions:[],
      participants:sessions.map(s=>({sessionId:s.id,label:s.id,permission:'reply',writeScope:[]}))} as TaskCollaboration;
    const a=createConversationExchange(state,sessions,'先 A 再 B',['a','b'],'request',()=>false,[],true,true,true);
    const root=a.work!.items[0],turn={id:'route',sessionId:root.sessionId,workItemId:root.id,state:'done',kind:'work',nativeOutcome:'completed'} as TeamTurn;
    a.turns.push(turn);
    const result=consumeGroupChatRouting(a,turn,root,JSON.stringify({members:['a'],responsibilities:[duty('a','first'),later],...overrides}));
    return {a,result};
  };
  const {a,result}=attempt({listeners:['b']});
  assert.equal(result.issue,undefined);
  const first=a.work!.items.find(i=>i.participation?.contributionKey==='first')!;
  const later=a.work!.items.find(i=>i.participation?.contributionKey==='later')!;
  assert.equal(later.sessionId,'b');
  assert.equal(later.access,'reply');
  assert.deepEqual(later.after,[first.id]);
  assert.ok(!a.work!.items.some(i=>i.sessionId==='b'&&i.participation?.optional));
  assert.match(attempt({exclusive:true}).result.issue!,/收件成员/);
  assert.match(attempt({scopeMembers:['a']}).result.issue!,/收件成员/);
  assert.match(attempt({},duty('b','later',['first'],['execution'])).result.issue!,/收件成员/);
  assert.match(attempt({},duty('b','later')).result.issue!,/真实前置贡献/);
  assert.match(attempt({},duty('b','later',['unresolved'])).result.issue!,/不存在/);
  assert.match(attempt({invitations:[{member:'b',after:['first']}]}).result.issue!,/可选邀请/);
});
