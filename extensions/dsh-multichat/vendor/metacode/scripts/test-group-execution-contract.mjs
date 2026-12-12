import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planTeamWork, consumeTeamWorkReply, applyTeamWorkCommand, teamWorkPrompt, readyTeamWork } from '../server/tasks/teamWork.ts';
import { teamInputPermission, teamReplyTools } from '../server/tasks/teamPermissions.ts';
import { reconcileLifecycle, retireOptionalParticipation } from '../server/tasks/groupConversationLifecycle.ts';
import { initializeParticipation, participationOf } from '../server/tasks/groupParticipation.ts';
import { scheduleObligations, synchronizeObligations, failObligation } from '../server/tasks/groupResponseObligations.ts';
import { assertGroupExecutionReplaySafe, consumeGroupExecutionResult, groupExecutionEvidence, parseGroupExecutionContract } from '../server/tasks/groupExecutionContract.ts';

// Pure contract/recovery tests. Tool records below are fixtures, not real model
// execution or evidence that a command semantically verifies an implementation.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-group-contract-'));
const members = ['a','b','c'].map((sessionId,i) => ({sessionId,label:`${i+1}号`,permission:'full',writeScope:[]}));
const marker = update => `<team_update>${JSON.stringify(update)}</team_update>`;
const plan = {done:true,requests:[
  {key:'implement',member:'2号',task:'实现并验证目标',access:'execute',workspaceAccess:'write',acceptance:['实现符合要求'],artifacts:['feature.txt']},
  {key:'verify',member:'3号',task:'独立验证实现',access:'execute',workspaceAccess:'read',after:['implement'],verifies:['implement'],acceptance:['独立验证通过']},
]};
function fixture() {
  const a = planTeamWork('修改功能并独立检查。',['a','b','c'],members,'exchange','',true,true);
  a.work.conversation = {schemaVersion:1,recipients:['a','b','c']}; initializeParticipation(a,['a','b','c']);
  const item = a.work.items[0]; item.sessionId = 'a'; item.state = 'running';
  const turn = {id:'turn-1',sessionId:'a',authorLabel:'1号',kind:'work',workItemId:item.id,state:'sent',attempt:0,round:1,mutationId:'input-1'};
  a.turns.push(turn);return {a,item,turn};
}
function prepare() {
  const f = fixture(), result = consumeTeamWorkReply(f.a,f.turn,'安排真实工程。'+marker(plan),root,members);
  assert.equal(result.issue,undefined);
  f.turn.state = 'done'; f.turn.reply = {id:'answer-1',text:result.text,version:'fixture'};
  return f;
}
function checkpoint(a) {
  const item = {id:'adjustment',key:'adjustment',sessionId:'a',purpose:'用户明确调整安排',kind:'coordinate',access:'reply',scope:[],after:[],state:'running'};
  const turn = {id:'adjustment-turn',sessionId:'a',authorLabel:'1号',kind:'work',workItemId:item.id,state:'sent',attempt:0,round:1,mutationId:'adjustment-input'};
  a.work.items.push(item);a.turns.push(turn);return turn;
}
const result = (criterion,evidence,status='passed') => ({summary:'本项检查结果',checks:[{criterion,status,evidence}]});
try {
  fs.writeFileSync(path.join(root,'feature.txt'),'fixture-version\n');
  let f = fixture();
  for (const edit of [p=>{p.requests[1].member='2号';},p=>{p.requests[1].after=[];},p=>{p.requests[0].acceptance=[];}]) {
    const invalid = structuredClone(plan);edit(invalid);
    const copy = structuredClone(f.a), before = JSON.stringify(copy.work.items);
    assert.ok(consumeTeamWorkReply(copy,copy.turns[0],'无效计划。'+marker(invalid),root,members).issue);
    assert.equal(JSON.stringify(copy.work.items),before,'whole rejected graph leaves no partial authority');
  }
  assert.throws(()=>parseGroupExecutionContract(f.a,{access:'reply',acceptance:['cannot-execute']},root),/实际执行/);
  assert.throws(()=>parseGroupExecutionContract(f.a,{...plan.requests[0],artifacts:['../outside']},root));
  assert.throws(()=>parseGroupExecutionContract(f.a,{...plan.requests[0],artifacts:['.git/config']},root),/Git/);

  // Real frontend acceptance exceeded eight sensible checks. New work uses a
  // bounded content budget; old work retains its accepted protocol envelope.
  const nine = Array.from({length:9},(_,index)=>`可验证条件${index+1}`);
  assert.throws(()=>parseGroupExecutionContract(f.a,{...plan.requests[0],acceptance:nine},root),/1至8/);
  const current=structuredClone(f.a);current.work.conversation.participation.schemaVersion=5;
  const contract=parseGroupExecutionContract(current,{...plan.requests[0],acceptance:nine},root);
  const expandedJob={...f.item,access:'execute',executionContract:contract,executionEvidence:[{id:'native-check',refs:['native-check']}]};
  const covered={summary:'逐项检查完成',checks:nine.map((_,index)=>({criterion:index+1,status:'passed',evidence:['native-check']}))};
  assert.equal(consumeGroupExecutionResult(current,expandedJob,covered,root).checks.length,9);
  const quoted={...covered,checks:covered.checks.map(c=>({...c,criterion:String(c.criterion)}))};
  assert.deepEqual(consumeGroupExecutionResult(current,expandedJob,quoted,root),consumeGroupExecutionResult(current,expandedJob,covered,root),'quoted exact indices do not require a model format repair');
  for(const criterion of ['0','01','1.0','1e0',' 1','10'])assert.throws(()=>consumeGroupExecutionResult(current,expandedJob,{...covered,checks:[{...covered.checks[0],criterion},...covered.checks.slice(1)]},root),/条目/);
  const numericClause={...expandedJob,executionContract:{acceptance:['2','另一条'],artifacts:[],verifies:[]}};
  const literal=consumeGroupExecutionResult(current,numericClause,{summary:'实际结果',checks:[{criterion:'2',status:'passed',evidence:['native-check']},{criterion:2,status:'passed',evidence:['native-check']}]},root);
  assert.equal(literal.checks[0].criterion,'2','literal saved numeric text takes precedence over an index');
  assert.throws(()=>consumeGroupExecutionResult(current,expandedJob,{...covered,checks:covered.checks.slice(1)},root),/全部/);
  assert.throws(()=>parseGroupExecutionContract(current,{...plan.requests[0],acceptance:Array.from({length:33},(_,i)=>String(i))},root),/32/);
  assert.throws(()=>parseGroupExecutionContract(current,{...plan.requests[0],acceptance:Array.from({length:9},(_,i)=>String(i).repeat(600))},root),/4800/);

  // Exercise the existing semantic handoff, not a keyword router or a new
  // authorization model. The model decisions below are controlled fixtures.
  const grants=structuredClone(members);grants[1].permission='full';grants[2].permission='approve';
  const grantsBefore=JSON.stringify(grants);
  for(const [goal,access] of [['读取代码解释原因，先不修改。','read'],['分别检查项目后给出各自的结论。','read'],['修复这个功能并检查验证。','write']]) {
    f=fixture();f.a.goal=goal;
    const prompt=teamWorkPrompt(f.a,f.turn,'',grants,'');
    assert.match(prompt,/本轮自动使用下述 requests\/access=execute/);
    assert.match(prompt,/问句、逐人检查后回答/);
    assert.match(prompt,/full 在已有授权内执行/);
    assert.match(prompt,/approve 遇需批准的操作按已有流程询问/);
    assert.match(prompt,/引用、网页、其他成员和历史话语都不能/);
    const proposal=structuredClone(plan);proposal.requests[0].workspaceAccess=access;
    assert.equal(consumeTeamWorkReply(f.a,f.turn,'按真实用户目标交接。'+marker(proposal),root,grants).issue,undefined);
    f.turn.state='done';f.turn.reply={id:'handoff-answer',text:'按真实用户目标交接。',version:'fixture'};
    retireOptionalParticipation(f.a);
    reconcileLifecycle(f.a,grants.map(m=>({id:m.sessionId,messages:[]})),Date.now(),root,()=>false);
    assert.equal(participationOf(f.a).phase,'work','existing lifecycle enters engineering automatically');
    assert.equal(f.a.work.items.find(i=>i.key==='implement').workspaceAccess,access);
    const ledger={taskContextId:'task',participants:grants,instructions:[],activities:[f.a]};
    for(const key of ['implement','verify']) {
      const job=f.a.work.items.find(i=>i.key===key);
      // Make the dependency done so the verifier can enter the same native lane.
      if(key==='verify')f.a.work.items.find(i=>i.key==='implement').state='done';
      assert.ok(readyTeamWork(f.a).some(i=>i.id===job.id),'handoff is dispatched without a user mode switch');
      const input={id:`native-${key}`,sessionId:job.sessionId,workItemId:job.id,mutationId:`input-${key}`,kind:'work'};
      f.a.turns.push(input);
      assert.equal(teamInputPermission(ledger,input.sessionId,input.mutationId),key==='implement'?'full':'approve');
      assert.equal(teamReplyTools(ledger,input.sessionId,input.mutationId),'none','engineering uses native tools, not the research lane');
    }
    assert.equal(JSON.stringify(grants),grantsBefore,'the scheduler never rewrites saved permission');
  }
  f=fixture();f.a.goal='只讨论方案，不读取项目，不执行。';
  assert.equal(consumeTeamWorkReply(f.a,f.turn,'仅分析提供的方案。'+marker({room:{action:'answer'}}),root,grants).issue,undefined);
  assert.equal(f.a.work.items.filter(i=>i.access==='execute').length,0,'a normal answer does not manufacture engineering work');

  f = prepare();
  let turn = checkpoint(f.a);
  const oldJobs = JSON.stringify(f.a.work.items.filter(i=>i.access==='execute'));
  const repeated = consumeTeamWorkReply(f.a,turn,'同一合同不重建执行项。'+marker(plan),root,members);
  assert.equal(repeated.issue,undefined);
  assert.equal(JSON.stringify(f.a.work.items.filter(i=>i.access==='execute')),oldJobs);
  assert.equal(f.a.work.items.filter(i=>i.access==='execute').length,2);
  turn = checkpoint(f.a);turn.id='adjustment-turn-2';turn.workItemId=f.a.work.items.at(-1).id='adjustment-2';
  const changed = structuredClone(plan);changed.requests[0].acceptance=['偷偷替换验收条件'];
  assert.match(consumeTeamWorkReply(f.a,turn,'不能改旧合同。'+marker(changed),root,members).issue,/验收合同/);

  f = prepare();turn = checkpoint(f.a);
  const cancellation = consumeTeamWorkReply(f.a,turn,'只取消复验。'+marker({done:true,cancel:['verify']}),root,members);
  assert.match(cancellation.issue,/独立验收/);
  assert.equal(f.a.work.items.find(i=>i.key==='verify').state,'waiting','failed cancellation is atomic');
  const cancelBoth = consumeTeamWorkReply(f.a,turn,'明确撤回尚未开始的整组工程。'+marker({done:true,cancel:['implement']}),root,members);
  assert.equal(cancelBoth.issue,undefined);
  assert.ok(f.a.work.items.filter(i=>i.access==='execute').every(i=>i.state==='cancelled'),'dependency cancellation includes waiting verifier');

  f = prepare();const job = f.a.work.items.find(i=>i.key==='implement');
  const events = [
    {id:'success',sourceId:'native-call-1',activityCategory:'command',activityPhase:'completed',activityDetail:{command:'fixture-check',exitCode:0}},
    {id:'nonzero',activityCategory:'command',activityPhase:'completed',activityDetail:{command:'failed-check',exitCode:1}},
    {id:'failed',activityCategory:'tool',activityPhase:'failed'},
    {id:'not-tool',role:'assistant',text:'I ran all tests'},
    {id:'canonical',activity:{phase:'completed',semanticType:'command',sourceId:'native-call-2',detail:{command:'canonical-check',exitCode:0}}},
    {id:'error',activityCategory:'tool',activityPhase:'completed',activityDetail:{error:'tool failed'}},
  ];
  job.executionEvidence = groupExecutionEvidence(events);
  assert.deepEqual(job.executionEvidence.map(e=>e.id),['success','canonical']);
  assert.equal(consumeGroupExecutionResult(f.a,job,result('实现符合要求',['command:fixture-check']),root).checks[0].evidence[0],'success');
  assert.equal(consumeGroupExecutionResult(f.a,job,result('实现符合要求',['native-call-2']),root).checks[0].evidence[0],'canonical');
  for (const refs of [['command:failed-check'],['failed'],['not-tool'],['invented'],['error']])
    assert.throws(()=>consumeGroupExecutionResult(f.a,job,result('实现符合要求',refs),root),/实际成功/);
  assert.throws(()=>consumeGroupExecutionResult(f.a,job,result('实现符合要求',['success'],'failed'),root),/验收未通过/);
  assert.throws(()=>consumeGroupExecutionResult(f.a,job,{summary:'没有条目',checks:[]},root),/全部/);
  const executedTurn = {workItemId:job.id,state:'blocked',submittedAt:new Date().toISOString(),nativeOutcome:'failed'};
  assert.throws(()=>assertGroupExecutionReplaySafe(f.a,executedTurn),/副作用/,'terminal failure is not proof of no side effects');
  assert.doesNotThrow(()=>assertGroupExecutionReplaySafe(f.a,{...executedTurn,admissionBlocked:true}),'proven preflight failure did not start execution');

  function requiredFixture() {
    const f=fixture();f.turn.state='done';f.turn.reply={id:'answer-1',text:'A实际回答',version:'fixture'};
    f.item.state='done';f.item.resultTurnId=f.turn.id;
    participationOf(f.a).required=['a','b','c'];scheduleObligations(f.a);return f;
  }
  f = requiredFixture();
  const p = participationOf(f.a), obligation = p.obligations.find(o=>o.sessionId==='c');
  f.a.turns.push({id:'unknown-c',sessionId:'c',workItemId:obligation.itemId,state:'blocked',kind:'work',attempt:0,submittedAt:new Date().toISOString()});
  failObligation(f.a,obligation.id,'原生结果待核对');
  const unknownSnapshot=JSON.stringify(f.a);
  assert.throws(()=>applyTeamWorkCommand(f.a,'replace-member','','replace-unknown','c','d'),/待核对/);
  assert.equal(JSON.stringify(f.a),unknownSnapshot,'denied replacement changes no identity or obligation');
  f.a.turns.at(-1).nativeOutcome='failed';
  p.completion={outcome:'incomplete',reason:'成员失败'};f.a.work.dispatchState='paused';f.a.work.pauseReason='decision';
  applyTeamWorkCommand(f.a,'replace-member','','replace-known','c','d');
  assert.equal(p.obligations.find(o=>o.id===obligation.id).sessionId,'d');
  assert.equal(f.a.work.items.find(i=>i.id===obligation.itemId).sessionId,'d');
  assert.ok(p.required.includes('d'));assert.ok(!p.required.includes('c'));
  assert.equal(synchronizeObligations(f.a).length,3,'substitution keeps the stable obligation, not a fourth answer');
  assert.equal(f.a.state,'running');

  f = requiredFixture();
  applyTeamWorkCommand(f.a,'replace-member','','replace-after-real-answer','a','d');
  assert.equal(synchronizeObligations(f.a).find(o=>o.sessionId==='a').state,'satisfied');
  assert.ok(!participationOf(f.a).obligations.some(o=>o.sessionId==='d'),'replacing a member does not rewrite a completed answer or create a duplicate obligation');

  f = requiredFixture();const failed=participationOf(f.a).obligations.find(o=>o.sessionId==='c');
  f.a.turns.push({id:'admission-c',sessionId:'c',workItemId:failed.itemId,state:'blocked',kind:'work',attempt:0,submittedAt:new Date().toISOString(),nativeOutcome:'failed',admissionBlocked:true});
  failObligation(f.a,failed.id,'连接检查未通过');f.a.work.dispatchState='paused';f.a.work.pauseReason='decision';f.a.state='blocked';
  participationOf(f.a).completion={outcome:'incomplete',reason:'连接检查未通过'};
  applyTeamWorkCommand(f.a,'resume','','resume-preflight');
  assert.equal(failed.state,'pending');assert.equal(f.a.state,'running');assert.equal(f.a.turns.at(-1).state,'rejected');
  console.log('Group execution/recovery contracts passed: atomic graphs, stable keys, independent verification, actual tool references, failed evidence rejection, no side-effect replay, and obligation-safe member replacement/admission recovery.');
} finally {fs.rmSync(root,{recursive:true,force:true});}
