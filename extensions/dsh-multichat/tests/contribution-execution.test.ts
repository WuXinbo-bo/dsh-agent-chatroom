import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskContextStore } from '../vendor/metacode/server/tasks/context.js';
import { TaskCollaborationStore } from '../vendor/metacode/server/tasks/collaboration.js';
import { createConversationExchange } from '../vendor/metacode/server/tasks/conversationRouting.js';
import { consumeGroupChatRouting } from '../vendor/metacode/server/tasks/groupChat.js';
import { consumeTeamWorkReply, teamWorkPrompt } from '../vendor/metacode/server/tasks/teamWork.js';
import { dialogueReady, dialogueFeedback, reconcileDialogue } from '../vendor/metacode/server/tasks/groupDialogue.js';
import { synchronizeObligations } from '../vendor/metacode/server/tasks/groupResponseObligations.js';
import { amendContributions, controlledContributions, setContributionGate } from '../vendor/metacode/server/tasks/groupContributionControl.js';
import { groupExecutionCompletionIssue } from '../vendor/metacode/server/tasks/groupExecutionContract.js';
import { contributionGraph, parseContributionStages } from '../vendor/metacode/server/tasks/groupContributions.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import type { TeamTurn } from '../vendor/metacode/server/tasks/teamActivity.js';
import type { TeamWorkItem } from '../vendor/metacode/server/tasks/teamWork.js';

function fixture({plannedVerification=false}={}) {
  const root=mkdtempSync(join(tmpdir(),'multichat-contribution-')),db=new DatabaseSync(':memory:');
  const contexts=new TaskContextStore(db),store=new TaskCollaborationStore(db);
  const sessions=['a','b','c'].map(id=>({id,title:id,engine:'codex',status:'idle',revision:1,messages:[],pendingInputs:[]}) as unknown as Session);
  const task=contexts.ensure({kind:'session',id:'a',executionRoot:root},'owner','ws','Contribution handoff');
  const state=store.get(task.id,root);
  state.participants=sessions.map(s=>({sessionId:s.id,label:s.id,permission:'full',writeScope:[]}));
  const a=createConversationExchange(state,sessions,'分别读取两个文件，再独立核对两个结果。',['a','b','c'],'request',()=>false,[],true,true,true);
  const start=a.work!.items[0];
  const reception={id:'reception',sessionId:start.sessionId,workItemId:start.id,state:'done',nativeOutcome:'completed'} as TeamTurn;
  a.turns.push(reception);
  assert.equal(consumeGroupChatRouting(a,reception,start,JSON.stringify({members:['a','b','c'],exclusive:true,followup:false,
    responsibilities:sessions.map(s=>({member:s.id,requirements:['execution'],stages:[{key:s.id==='c'?'inspect-both':`read-${s.id}`,
      task:s.id==='c'?'等待两份结果后独立核对':'实际读取本人文件',requirements:['execution'],after:s.id==='c'?['read-a','read-b']:[],
      ...(plannedVerification&&s.id==='c'?{verifies:['read-a','read-b']}:{})}]}))})).issue,undefined);
  const contribution=(id:string)=>a.work!.items.find(i=>!i.superseded&&i.sessionId===id&&i.participation?.contributionKey)!;
  let n=0;
  function receive(item:TeamWorkItem,text:string,update:unknown,handoffOnly=true) {
    const turn={id:`turn-${++n}`,sessionId:item.sessionId,kind:'work',workItemId:item.id,state:'sent',round:1,attempt:0,mutationId:`input-${n}`} as TeamTurn;
    a.turns.push(turn);
    const result=consumeTeamWorkReply(a,turn,`${text}<team_update>${JSON.stringify(update)}</team_update>`,root,state.participants,handoffOnly);
    if(!result.issue){turn.state='done';turn.reply={id:`answer-${n}`,text:result.text,version:'fixture'};}
    return result;
  }
  const job=(key:string,member:string,after:string[]=[],verifies:string[]=[])=>({key,member,task:`实际完成${key}`,access:'execute',workspaceAccess:'read',
    needs:['read-files'],after,verifies,acceptance:[`${key}实际通过`]});
  function finish(item:TeamWorkItem,text:string) {
    item.executionEvidence=[{id:`tool-${item.key}`,refs:[`tool-${item.key}`]}];
    assert.equal(receive(item,text,{result:{summary:text,checks:[{criterion:1,status:'passed',evidence:[`tool-${item.key}`]}]},done:true}).issue,undefined);
  }
  const reconcile=()=>reconcileDialogue(a,sessions,root,(copy,turn,raw,plan)=>consumeTeamWorkReply(copy,turn,raw,root,state.participants,plan));
  return {a,state,root,contribution,receive,job,finish,reconcile,dispose(){db.close();rmSync(root,{recursive:true,force:true});}};
}

test('one accepted review lets each writer hand off only its own work and later inherits both review targets',()=>{
  const f=fixture({plannedVerification:true});try {
    const write=(key:string,member:string)=>({...f.job(key,member),workspaceAccess:'write',needs:['write-files']});
    for(const id of ['a','b'])assert.equal(f.receive(f.contribution(id),'交接本人实际写入',{requests:[write(`read-${id}`,id)]}).issue,undefined);
    const actual=(key:string)=>f.a.work!.items.find(i=>i.access==='execute'&&i.key===key)!;
    assert.equal(f.a.work!.items.filter(i=>i.access==='execute').length,2);
    assert.ok(groupExecutionCompletionIssue(f.a,f.root),'an accepted plan is not completed independent verification');
    f.finish(actual('read-a'),'A实际写入');
    assert.ok(!dialogueReady(f.a,()=>false).some(i=>i.id===f.contribution('c').id));
    f.finish(actual('read-b'),'B实际写入');
    assert.ok(dialogueReady(f.a,()=>false).some(i=>i.id===f.contribution('c').id));
    assert.equal(f.receive(f.contribution('c'),'开始已登记的共同核对',{requests:[f.job('inspect-both','c')]}).issue,undefined);
    const review=actual('inspect-both');
    assert.deepEqual(review.executionContract!.verifies,[f.contribution('a').id,f.contribution('b').id]);
    assert.ok(review.requestDependencies!.includes(f.contribution('a').id)&&review.requestDependencies!.includes(f.contribution('b').id));
    f.finish(review,'独立检查两份真实成果');f.reconcile();
    assert.equal(f.a.state,'completed');assert.equal(f.a.work!.conversation!.participation!.completion!.outcome,'execution_verified');
    assert.equal(f.a.work!.items.filter(i=>i.access==='execute').length,3);
  } finally {f.dispose();}
});

test('host-supplied full contribution identities and short keys resolve to the same execution without replay',()=>{
  const f=fixture({plannedVerification:true});try {
    const a=f.contribution('a'),request={...f.job(a.id,'a'),workspaceAccess:'write',needs:['write-files']};
    const {member,...byIdentity}=request;
    assert.equal(f.receive(a,'使用宿主提供的完整贡献ID',{requests:[byIdentity]}).issue,undefined);
    const jobs=f.a.work!.items.filter(i=>i.access==='execute');
    assert.equal(jobs.length,1);assert.equal(jobs[0].key,a.key);assert.equal(jobs[0].sessionId,a.sessionId);
    assert.equal(f.receive(a,'沿用同一工作短key',{requests:[{...request,key:a.key}]}).issue,undefined);
    assert.equal(f.a.work!.items.filter(i=>i.access==='execute').length,1);
    assert.match(f.receive(f.contribution('b'),'不能用另一成员的完整ID改派',{requests:[{...request,member:'b'}]}).issue!,/另一位成员/);
    assert.match(f.receive(f.contribution('b'),'未知完整ID不是已接受的身份',{requests:[{...request,key:'unknown:full:id',member:'b'}]}).issue!,/key 无效/);
  } finally {f.dispose();}
});

test('an exact accepted execution retains its original task without redundant metadata or a false blocker',()=>{
  const f=fixture({plannedVerification:true});try {
    const a=f.contribution('a'),{member,task,...request}=f.job(a.id,'a');
    assert.equal(f.receive(a,'交接已登记的本人实际工作',{requests:[request],dialogue:{blocked:false}},false).issue,undefined);
    const jobs=f.a.work!.items.filter(i=>i.access==='execute');
    assert.equal(jobs.length,1);assert.equal(jobs[0].purpose,a.purpose);assert.equal(jobs[0].sessionId,'a');
    assert.equal(a.participation!.blocked,undefined);assert.equal(a.participation!.coordinationIssue,undefined);
    const b=f.contribution('b');
    assert.match(f.receive(b,'不能为空白新任务推断目的',{requests:[{...request,key:'new-unknown-task',member:'b'}]}).issue!,/工作内容/);
    assert.equal(f.a.work!.items.filter(i=>i.access==='execute').length,1);
  } finally {f.dispose();}
});

test('accepted review targets survive a user amendment and held review, while a failed review preserves successful writers',()=>{
  const f=fixture({plannedVerification:true});try {
    const c=f.contribution('c');c.participation!.userGate='held';
    const oldB=f.contribution('b');amendContributions(f.a,f.a,[{item:oldB.id,task:'按用户调整完成B'}]);
    const b=f.contribution('b');assert.ok(c.participation!.verificationTargets!.includes(b.id));
    for(const contribution of [f.contribution('a'),b]) {
      assert.equal(f.receive(contribution,'交接本人写入',{requests:[{...f.job(contribution.key,contribution.sessionId),workspaceAccess:'write',needs:['write-files']}]}).issue,undefined);
      f.finish(f.a.work!.items.find(i=>i.access==='execute'&&i.key===contribution.key)!,'真实写入成功');
    }
    assert.ok(!dialogueReady(f.a,()=>false).some(i=>i.id===c.id),'the real results do not release the user hold');
    setContributionGate(f.a,controlledContributions(f.a,c.id),'released');
    assert.equal(f.receive(c,'独立检查实际成果',{requests:[f.job('inspect-both','c')]}).issue,undefined);
    const review=f.a.work!.items.find(i=>i.access==='execute'&&i.key==='inspect-both')!;
    review.executionEvidence=[{id:'actual-failed-check',refs:['actual-failed-check']}];
    assert.equal(f.receive(review,'发现实际缺陷',{result:{summary:'成果未满足约定',checks:[{criterion:1,status:'failed',evidence:['actual-failed-check']}]}}).issue,undefined);
    const obligations=synchronizeObligations(f.a);
    assert.deepEqual(obligations.map(o=>o.state),['satisfied','satisfied','failed']);
    assert.equal(review.executionResult!.status,'failed');
    assert.ok(groupExecutionCompletionIssue(f.a,f.root),'failed independent verification prevents overall delivery');
    assert.equal(f.a.work!.items.filter(i=>i.access==='execute').length,3,'failed review does not replay either writer');
  } finally {f.dispose();}
});

test('review declarations require distinct real execution targets and remain cycle checked',()=>{
  assert.throws(()=>parseContributionStages([{key:'review',task:'检查',verifies:'write'}]),/验收目标/);
  const duties=(targetMember:string,targetRequirements:string[]= ['execution'],targetKey='write')=>[
    {sessionId:targetMember,independent:false,requirements:targetRequirements,stages:[{key:targetKey,task:'产出'}]},
    {sessionId:'c',independent:false,requirements:['execution'],stages:[{key:'review',task:'实际检查',verifies:['write']}]},
  ] as Parameters<typeof contributionGraph>[0];
  assert.throws(()=>contributionGraph(duties('c')),/独立验收/);
  assert.throws(()=>contributionGraph(duties('a',['response'])),/独立验收/);
  assert.throws(()=>contributionGraph(duties('a',['execution'],'missing')),/独立验收/);
  const cycle=duties('a');cycle[0].stages![0].after=['review'];
  assert.throws(()=>contributionGraph(cycle),/循环/);
});

test('a withdrawn, same-member or old-protocol review cannot authorize an unverified write',()=>{
  for(const mode of ['withdrawn','same-member','legacy']) {
    const f=fixture({plannedVerification:true});try {
      const c=f.contribution('c');
      if(mode==='withdrawn')amendContributions(f.a,f.a,[{item:c.id,cancel:true}]);
      if(mode==='same-member')amendContributions(f.a,f.a,[{item:c.id,member:'a'}]);
      if(mode==='legacy')f.a.work!.conversation!.participation!.schemaVersion=4;
      const before=f.a.work!.items.map(i=>i.id);
      const write={...f.job('read-a','a'),workspaceAccess:'write',needs:['write-files']};
      assert.match(f.receive(f.contribution('a'),'不能绕过独立验收',{requests:[write]}).issue!,/独立验收/);
      assert.deepEqual(f.a.work!.items.map(i=>i.id),before);
    } finally {f.dispose();}
  }
});

test('a corrected missing execution retires its original feedback only after real completion',()=>{
  const f=fixture();try {
    const b=f.contribution('b'),p=f.a.work!.conversation!.participation!,d=p.dialogue!;
    assert.equal(f.receive(f.contribution('a'),'交接A与共同核对',{requests:[f.job('read-a','a'),f.job('inspect-both','c',['read-a','read-b'],['read-a','read-b'])]}).issue,undefined);
    assert.equal(f.receive(b,'我稍后去读取。',{done:true}).issue,undefined);
    f.reconcile();
    assert.equal(d.blockedItems[0]?.id,b.id,'missing actual execution creates the real feedback path');
    const feedback=f.a.work!.items.find(i=>i.participation?.feedbackFor===b.id)!;
    const prompt=teamWorkPrompt(f.a,{id:'feedback-phase',sessionId:'b',workItemId:feedback.id,kind:'work'} as TeamTurn,'',f.state.participants,'');
    assert.match(prompt,/本回合先交接实际工程工作，尚未执行/,'feedback keeps the original engineering phase instead of becoming ordinary chat');
    assert.equal(f.receive(feedback,'补上本人实际读取',{requests:[f.job('read-b','b')]}).issue,undefined);
    f.reconcile();assert.equal(d.blockedItems[0]?.id,b.id,'a corrected prose handoff is still not success');
    const actual=(key:string)=>f.a.work!.items.find(i=>i.access==='execute'&&i.key===key)!;
    f.finish(actual('read-a'),'A真实结果');f.finish(actual('read-b'),'B真实结果');f.finish(actual('inspect-both'),'核对两个真实结果');
    // Persisted exchanges can already be paused when the final result arrives.
    f.a.state='blocked';f.a.work!.dispatchState='paused';f.a.work!.pauseReason='decision';
    p.completion={outcome:'incomplete',reason:d.blockedItems[0].reason};
    f.reconcile();
    assert.deepEqual(d.blockedItems,[]);assert.ok(p.obligations!.every(o=>o.state==='satisfied'));
    assert.equal(f.a.state,'completed');assert.equal(p.completion.outcome,'execution_verified');
  } finally {f.dispose();}
});

test('feedback reconciliation keeps failed or unknown actual work and a different source blocker',()=>{
  for(const mode of ['failed','unknown','other-source']) {
    const f=fixture();try {
      const b=f.contribution('b'),d=f.a.work!.conversation!.participation!.dialogue!;
      assert.equal(f.receive(b,'交接B实际读取',{requests:[f.job('read-b','b')]}).issue,undefined);
      dialogueFeedback(f.a,'b','缺少本人实际结果',b.id);
      const actual=f.a.work!.items.find(i=>i.access==='execute')!;
      f.finish(actual,'B实际结果');
      if(mode==='failed')actual.executionResult!.status='failed';
      if(mode==='unknown') {
        const t=f.a.turns.find(t=>t.id===actual.resultTurnId)!;t.state='blocked';t.nativeOutcome='unknown';
      }
      if(mode==='other-source')dialogueFeedback(f.a,'a','A仍然缺少实际结果',f.contribution('a').id);
      f.reconcile();
      assert.ok(d.blockedItems.some(i=>i.id===(mode==='other-source'?f.contribution('a').id:b.id)),mode);
      assert.notEqual(f.a.state,'completed');
    } finally {f.dispose();}
  }
});

test('resolving exact feedback does not release a user pause or reinterpret an older protocol',()=>{
  for(const mode of ['user-pause','legacy']) {
    const f=fixture();try {
      const b=f.contribution('b'),p=f.a.work!.conversation!.participation!,d=p.dialogue!;
      assert.equal(f.receive(b,'交接B读取',{requests:[f.job('read-b','b')]}).issue,undefined);
      dialogueFeedback(f.a,'b','缺少本人实际结果',b.id);
      f.finish(f.a.work!.items.find(i=>i.access==='execute')!,'B实际结果');
      f.a.state='paused';f.a.work!.dispatchState='paused';f.a.work!.pauseReason='user';
      if(mode==='legacy')p.schemaVersion=4;
      f.reconcile();
      assert.equal(f.a.state,'paused');assert.equal(f.a.work!.pauseReason,'user');
      assert.equal(d.blockedItems.some(i=>i.id===b.id),mode==='legacy');
    } finally {f.dispose();}
  }
});

test('an execution handoff retains both accepted prerequisites, user gate and actual reply provenance',()=>{
  const f=fixture();try {
    const {a}=f, c=f.contribution('c');c.participation!.userGate='held';
    assert.equal(f.receive(f.contribution('a'),'A交接实际读取',{requests:[f.job('read-a','a'),f.job('inspect-both','c',['read-a'],['read-a'])],done:true}).issue,undefined);
    const inspect=a.work!.items.find(i=>i.access==='execute'&&i.key==='inspect-both')!;
    assert.ok(inspect.requestDependencies!.includes(f.contribution('a').id));
    assert.ok(inspect.requestDependencies!.includes(f.contribution('b').id),'the original second prerequisite survives the narrower proposed after');
    assert.equal(inspect.participation!.userGate,'held');
    assert.deepEqual(c.participation!.executionItemIds,[inspect.id]);
    assert.equal(f.receive(f.contribution('b'),'B交接实际读取',{requests:[f.job('read-b','b')],done:true}).issue,undefined);
    f.finish(a.work!.items.find(i=>i.access==='execute'&&i.key==='read-a')!,'A实际读到的内容');
    assert.ok(!dialogueReady(a,()=>false).some(i=>i.id===inspect.id),'a handoff alone cannot satisfy B');
    f.finish(a.work!.items.find(i=>i.access==='execute'&&i.key==='read-b')!,'B实际读到的内容');
    synchronizeObligations(a);
    assert.ok(!dialogueReady(a,()=>false).some(i=>i.id===inspect.id),'user pause survives completed prerequisites');
    setContributionGate(a,controlledContributions(a,c.id),'released');
    assert.ok(dialogueReady(a,()=>false).some(i=>i.id===inspect.id));
    const turn={id:'inspect-input',sessionId:'c',workItemId:inspect.id,kind:'work'} as TeamTurn;
    const prompt=teamWorkPrompt(a,turn,'',f.state.participants,'实际用户原话');
    assert.match(prompt,/A实际读到的内容/);assert.match(prompt,/B实际读到的内容/);
    for(const key of ['read-a','read-b']) {
      const result=a.turns.find(t=>t.id===a.work!.items.find(i=>i.key===key&&i.access==='execute')!.resultTurnId)!;
      assert.ok(inspect.participation!.contextEvidence!.includes(result.reply!.id));
      assert.ok(turn.inputContextEvidence!.includes(result.reply!.id));
    }
    const frozen=[...turn.inputContextEvidence!];inspect.participation!.contextEvidence=[];
    assert.deepEqual(turn.inputContextEvidence,frozen,'a later item update cannot change the actual input provenance');
    f.finish(inspect,'独立核对了两个真实结果');
    assert.ok(synchronizeObligations(a).every(o=>o.state==='satisfied'));
    assert.equal(a.work!.items.filter(i=>i.sessionId==='c'&&i.access==='execute').length,1);
  } finally {f.dispose();}
});

test('a supplementary check cannot replace a differently named explicit contribution, but keeps its waits',()=>{
  const f=fixture();try {
    const c=f.contribution('c');c.participation!.userGate='held';
    assert.equal(f.receive(f.contribution('a'),'交接本人读取及一个局部核对',{requests:[f.job('read-a','a'),f.job('inspect-a-only','c',['read-a'],['read-a'])],done:true}).issue,undefined);
    const partial=f.a.work!.items.find(i=>i.key==='inspect-a-only')!;
    assert.equal(c.participation!.executionItemIds,undefined,'a local check is not the accepted full contribution');
    assert.equal(c.state,'waiting');
    assert.ok(partial.requestDependencies!.includes(f.contribution('b').id));
    assert.equal(partial.participation!.userGate,'held');
  } finally {f.dispose();}
});

test('a cycle through a contribution and its proposed execution is rejected atomically',()=>{
  const f=fixture();try {
    const before=f.a.work!.items.map(i=>i.id);
    const result=f.receive(f.contribution('a'),'无效的循环安排',{requests:[f.job('read-a','a',[f.contribution('c').id])],done:true});
    assert.match(result.issue!,/循环/);
    assert.deepEqual(f.a.work!.items.map(i=>i.id),before);
    assert.equal(f.contribution('a').participation!.executionItemIds,undefined);
  } finally {f.dispose();}
});

test('execution provenance does not make a repeated stable key create another native job',()=>{
  const f=fixture();try {
    const request={requests:[f.job('read-a','a'),f.job('inspect-both','c',['read-a'],['read-a'])],done:true};
    assert.equal(f.receive(f.contribution('a'),'第一次交接',request).issue,undefined);
    const jobs=JSON.stringify(f.a.work!.items.filter(i=>i.access==='execute'));
    assert.equal(f.receive(f.contribution('a'),'复用同一交接',request).issue,undefined);
    assert.equal(JSON.stringify(f.a.work!.items.filter(i=>i.access==='execute')),jobs);
  } finally {f.dispose();}
});

test('execution provenance retains the existing pending native work budget without partial additions',()=>{
  const f=fixture();try {
    assert.equal(f.receive(f.contribution('a'),'交接当前实际工作',{requests:[f.job('read-a','a')],done:true}).issue,undefined);
    const original=f.a.work!.items.find(i=>i.access==='execute')!;
    for(let n=1;n<48;n++)f.a.work!.items.push({...original,id:`pending-${n}`,key:`pending-${n}`,after:[],requestDependencies:[]});
    const before=JSON.stringify(f.a.work!.items);
    assert.match(f.receive(f.contribution('a'),'追加会超过未结工作上限',{requests:[f.job('one-more','a')],done:true}).issue!,/工作项过多/);
    assert.equal(JSON.stringify(f.a.work!.items),before);
  } finally {f.dispose();}
});

test('an exact accepted execution identity supplies its own recipient without a repeated member field',()=>{
  const f=fixture();try {
    const omitMember=(job:ReturnType<typeof f.job>)=>{const {member,...rest}=job;return rest;};
    assert.equal(f.receive(f.contribution('a'),'按既有分工交接实际工作',{requests:[omitMember(f.job('read-a','a')),
      omitMember(f.job('inspect-both','c',['read-a','read-b'],['read-a','read-b']))],done:true}).issue,undefined);
    assert.equal(f.receive(f.contribution('b'),'按本人的既有分工交接',{requests:[omitMember(f.job('read-b','b'))],done:true}).issue,undefined);
    const jobs=f.a.work!.items.filter(i=>i.access==='execute');
    assert.deepEqual(jobs.map(i=>[i.key,i.sessionId]),[['read-a','a'],['inspect-both','c'],['read-b','b']]);
    assert.ok(jobs.every(i=>i.candidates===undefined),'the accepted owner is not an unclaimed candidate');
    f.finish(jobs[0],'A已实际读取');f.finish(jobs[2],'B已实际读取');
    assert.ok(dialogueReady(f.a,()=>false).some(i=>i.id===jobs[1].id));
    f.finish(jobs[1],'独立读完两份实际成果');
    assert.ok(synchronizeObligations(f.a).every(o=>o.state==='satisfied'));
  } finally {f.dispose();}
});

test('execution keys cannot silently reassign an accepted contribution or invent an owner',()=>{
  for(const mode of ['wrong-member','ambiguous-candidates','unknown-key','cancelled','legacy']) {
    const f=fixture();try {
      const request:Record<string,unknown>={...f.job('read-a','a')};
      if(mode==='wrong-member')request.member='b';
      else {delete request.member;if(mode==='ambiguous-candidates')request.candidates=['a','b'];}
      if(mode==='unknown-key')request.key='not-accepted';
      if(mode==='cancelled')f.contribution('a').state='cancelled';
      if(mode==='legacy')f.a.work!.conversation!.participation!.schemaVersion=2;
      const original=JSON.stringify(f.a.work!.items);
      const result=f.receive(f.a.work!.items.find(i=>i.key==='read-a')!,'拒绝无来源的接收人推断',{requests:[request],done:true});
      assert.ok(result.issue,mode);assert.equal(JSON.stringify(f.a.work!.items),original,mode);
    } finally {f.dispose();}
  }
});

test('one independent verifier can cover two accepted writers before the second native job exists',()=>{
  const f=fixture();try {
    const write=(key:string,member:string)=>({...f.job(key,member),workspaceAccess:'write',needs:['write-files']});
    const common=f.job('inspect-both','c',['read-a','read-b'],['read-a','read-b']);
    assert.equal(f.receive(f.contribution('a'),'交接A写入和已有的共同验收',{requests:[write('read-a','a'),common],done:true}).issue,undefined);
    const verifier=f.a.work!.items.find(i=>i.access==='execute'&&i.key==='inspect-both')!;
    assert.ok(verifier.executionContract!.verifies.includes(f.contribution('b').id));
    assert.equal(f.receive(f.contribution('b'),'B沿用共同验收，只交接本人写入',{requests:[write('read-b','b')],done:true}).issue,undefined);
    for(const id of ['a','b'])f.finish(f.a.work!.items.find(i=>i.key===`read-${id}`&&i.access==='execute')!,`${id}已实际写入`);
    assert.ok(dialogueReady(f.a,()=>false).some(i=>i.id===verifier.id));
    f.finish(verifier,'独立核对了两份实际成果');
    assert.equal(groupExecutionCompletionIssue(f.a,f.root),undefined);
    assert.ok(synchronizeObligations(f.a).every(o=>o.state==='satisfied'));
    assert.equal(f.a.work!.items.filter(i=>i.access==='execute').length,3,'two writers share one actual verifier');
  } finally {f.dispose();}
});

test('future verification references cannot target ordinary prose or the same member',()=>{
  for(const invalid of ['ordinary-response','own-verification']) {
    const f=fixture();try {
      if(invalid==='ordinary-response')f.contribution('b').participation!.requirements=['response'];
      const verify=f.job(invalid==='ordinary-response'?'inspect-both':'self-verifier',invalid==='ordinary-response'?'c':'b',['read-a','read-b'],['read-a','read-b']);
      const result=f.receive(f.contribution('a'),'不能将不合格的目标当作独立验收',{requests:[f.job('read-a','a'),verify],done:true});
      assert.match(result.issue!,/独立验收/);
      assert.equal(f.a.work!.items.filter(i=>i.access==='execute').length,0);
    } finally {f.dispose();}
  }
});

test('a user amendment redirects the verification handle while still waiting for actual execution',()=>{
  const f=fixture();try {
    const write=(key:string,member:string)=>({...f.job(key,member),workspaceAccess:'write',needs:['write-files']});
    const oldB=f.contribution('b');
    assert.equal(f.receive(f.contribution('a'),'交接已登记工程与共同验收',{requests:[write('read-a','a'),f.job('inspect-both','c',['read-a','read-b'],['read-a','read-b'])],done:true}).issue,undefined);
    const verifier=f.a.work!.items.find(i=>i.access==='execute'&&i.key==='inspect-both')!;
    amendContributions(f.a,f.a,[{item:oldB.id,task:'按用户最新要求完成B'}]);
    const nextB=f.contribution('b');assert.notEqual(nextB.id,oldB.id);
    assert.ok(verifier.after.includes(nextB.id));assert.ok(verifier.requestDependencies!.includes(nextB.id));
    assert.ok(verifier.executionContract!.verifies.includes(oldB.id),'retain the original reference for audit');
    f.finish(f.a.work!.items.find(i=>i.key==='read-a'&&i.access==='execute')!,'A实际完成');
    assert.equal(f.receive(nextB,'B交接调整后的真实工作',{requests:[write(nextB.key,'b')],done:true}).issue,undefined);
    assert.ok(!dialogueReady(f.a,()=>false).some(i=>i.id===verifier.id),'the amended handoff is not its native execution result');
    f.finish(f.a.work!.items.find(i=>i.key===nextB.key&&i.access==='execute')!,'B调整后的实际成果');
    assert.ok(dialogueReady(f.a,()=>false).some(i=>i.id===verifier.id));
    f.finish(verifier,'已独立核对当前两份成果');
    assert.equal(groupExecutionCompletionIssue(f.a,f.root),undefined);
  } finally {f.dispose();}
});


test('accepted inspection uses its original execution identity without commissioning an unrelated reviewer',()=>{
  const f=fixture();try {
    const original=f.contribution('a');
    const request={...f.job(original.key,'a'),workspaceAccess:'write',needs:['read-files','run-commands'],changesProject:false};
    assert.equal(f.receive(original,'只运行既有检查，不修改项目',{requests:[request]}).issue,undefined);
    const jobs=f.a.work!.items.filter(i=>i.access==='execute');
    assert.equal(jobs.length,1);assert.equal(jobs[0].sessionId,'a');
    assert.equal(jobs[0].executionContract!.changesProject,false);
    assert.deepEqual(original.participation!.executionItemIds,[jobs[0].id]);
    f.finish(jobs[0],'真实检查完成，按约报告缺陷');
    assert.equal(groupExecutionCompletionIssue(f.a,f.root),undefined);
    assert.equal(f.a.work!.items.filter(i=>i.access==='execute'&&i.sessionId!=='a').length,0);
  }finally{f.dispose();}
});
