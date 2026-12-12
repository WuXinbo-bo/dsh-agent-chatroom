import assert from 'node:assert/strict';
import test from 'node:test';
import { projectDshEvents } from '../src/bridge/dsh/event-projection.js';
import { toolEvidenceNote } from '../src/bridge/dsh/tool-evidence.js';
import { consumeGroupExecutionResult, groupExecutionEvidence, parseGroupExecutionContract, validateGroupExecutionGraph, assertImmutableExecutionContract } from '../vendor/metacode/server/tasks/groupExecutionContract.js';
import type { TeamActivity } from '../vendor/metacode/server/tasks/teamActivity.js';
import type { TeamWorkItem } from '../vendor/metacode/server/tasks/teamWork.js';
import { groupExecutionCompletionIssue } from '../vendor/metacode/server/tasks/groupExecutionContract.js';
import { consumeGroupChatRepair } from '../vendor/metacode/server/tasks/groupChat.js';

test('native tool IDs are valid exact evidence while injected evidence notes stay out of chat', () => {
  const callId='call-native-evidence';
  const messages=projectDshEvents([
    {seq:1,time:1,type:'tool/call',data:{callId,name:'bash',arguments:{command:"printf 'ok\\n' > parity.txt"}}},
    {seq:2,time:2,type:'tool/result',data:{message:{toolCallId:callId,isError:false,content:[{type:'text',text:'done'}]}}},
    {seq:3,time:3,type:'user/message',data:{id:'note',source:{kind:'dsh-multichat-evidence'},content:[{type:'text',text:toolEvidenceNote(callId)}]}},
    {seq:4,time:4,type:'tool/call',data:{callId:'failed',name:'bash',arguments:{command:'false'}}},
    {seq:5,time:5,type:'tool/result',data:{message:{toolCallId:'failed',isError:true,content:[{type:'text',text:'failed'}]}}},
  ],'native');
  const evidence=groupExecutionEvidence(messages);
  assert.equal(evidence.length,1);
  assert.ok(evidence[0].refs.includes(callId));
  assert.ok(evidence[0].refs.includes("command:printf 'ok\\n' > parity.txt"));
  assert.ok(!evidence.some(e=>e.refs.includes('failed')));
  assert.ok(!messages.some(m=>m.id==='note' || m.role==='user'));
  assert.match(toolEvidenceNote(callId),/失败或取消的调用不能作为成功证据/);

  const activity={work:{conversation:{participation:{schemaVersion:2}}}} as TeamActivity;
  const item={access:'execute',executionContract:{acceptance:['精确内容'],artifacts:[],verifies:[]},executionEvidence:evidence} as unknown as TeamWorkItem;
  const result=(refs:string[])=>({summary:'实际命令输出符合条件',checks:[{criterion:'精确内容',status:'passed',evidence:refs}]});
  assert.deepEqual(consumeGroupExecutionResult(activity,item,result([callId]),'/workspace')!.checks,
    [{criterion:'精确内容',evidence:[evidence[0].id]}]);
  // A shell write does not invent a separate file-change receipt. Keep the
  // source gate strict even when the same check also cites a valid native ID.
  assert.throws(()=>consumeGroupExecutionResult(activity,item,result([callId,'file:parity.txt']),'/workspace'),/实际成功的工具回执ID/);
});

test('four-state engineering results retain real failures and honest unrun checks without success',()=>{
  const trace=projectDshEvents([
    {seq:1,time:1,type:'tool/call',data:{callId:'test-call',name:'bash',arguments:{command:'python -m unittest'}}},
    {seq:2,time:2,type:'tool/result',data:{message:{toolCallId:'test-call',isError:true,content:[{type:'text',text:'FAIL: expected 2 got 1'}]}}},
  ],'native');
  const failure=groupExecutionEvidence(trace,'failure');assert.equal(failure.length,1);assert.equal(groupExecutionEvidence(trace).length,0);
  const item={id:'verify',key:'verify',access:'execute',workspaceAccess:'read',state:'done',executionContract:{acceptance:['测试全部通过'],artifacts:[],verifies:[]},executionEvidence:[],executionFailureEvidence:failure} as unknown as TeamWorkItem;
  const activity={work:{items:[item],conversation:{participation:{schemaVersion:5}}}} as TeamActivity;
  const raw=(status:string,evidence:string[]=[])=>({summary:'本次实际结果',checks:[{criterion:'测试全部通过',status,evidence,reason:'原生记录中的实际原因'}]});
  for(const status of ['blocked','not-run']) {
    const result=consumeGroupExecutionResult(activity,item,raw(status),'/workspace')!;
    assert.equal(result.status,status);item.executionResult=result;
    assert.ok(groupExecutionCompletionIssue(activity,'/workspace'));
  }
  assert.equal(consumeGroupExecutionResult(activity,item,raw('failed',['test-call']),'/workspace')!.status,'failed');
  assert.throws(()=>consumeGroupExecutionResult(activity,item,raw('passed',['test-call']),'/workspace'),/实际成功/);
  assert.throws(()=>consumeGroupExecutionResult(activity,item,raw('failed',['made-up']),'/workspace'),/工具回执/);
  assert.throws(()=>consumeGroupExecutionResult(activity,item,{...raw('blocked'),status:'passed'},'/workspace'),/整体工程状态/);
  item.executionEvidence=[{id:'actual-read',refs:['read-call']}];
  const result=consumeGroupExecutionResult(activity,item,{...raw('passed',['read-call']),artifacts:[{path:'invented',version:'invented'}]},'/workspace')!;
  assert.equal(result.status,'passed');assert.deepEqual(result.artifacts,[],'model artifacts never become host versions');
  assert.equal(consumeGroupExecutionResult(activity,item,{...raw('passed',['read-call']),done:true},'/workspace')!.status,'passed');
  assert.throws(()=>consumeGroupExecutionResult(activity,item,{summary:'done',done:true,checks:[]},'/workspace'),/覆盖全部/);
  assert.throws(()=>consumeGroupExecutionResult(activity,item,{...raw('passed',['made-up']),done:true},'/workspace'),/工具回执/);
});

test('numbered checks reference exact saved criteria without relaxing coverage, outcomes or evidence',()=>{
  const acceptance=['完整保留「👨‍👩‍👧」与引号 "text"','真实构建通过'];
  const item={access:'execute',executionContract:{acceptance,artifacts:[],verifies:[]},executionEvidence:[{id:'actual',refs:['tool-call']}]} as unknown as TeamWorkItem;
  const activity={work:{conversation:{participation:{schemaVersion:5}}}} as TeamActivity;
  const check=(criterion:unknown)=>({criterion,status:'passed',evidence:['tool-call']});
  const raw=(checks:unknown[])=>({summary:'实际通过',checks});
  const result=consumeGroupExecutionResult(activity,item,raw([check(1),check(2)]),'/workspace')!;
  assert.deepEqual(result.checks.map(c=>c.criterion),acceptance);
  assert.deepEqual(consumeGroupExecutionResult(activity,item,raw([check('1'),check('2')]),'/workspace')!.checks,result.checks);
  for(const invalid of [0,3,-1,1.5,'0','01','1.0','1e0',' 1','3'])assert.throws(()=>consumeGroupExecutionResult(activity,item,raw([check(invalid),check(2)]),'/workspace'),/实际合同/);
  assert.throws(()=>consumeGroupExecutionResult(activity,item,raw([check(1),check(acceptance[0])]),'/workspace'),/不能重复/);
  assert.throws(()=>consumeGroupExecutionResult(activity,item,raw([check(1)]),'/workspace'),/覆盖全部/);
  assert.throws(()=>consumeGroupExecutionResult(activity,item,raw([check(1),{...check(2),evidence:['invented']}]),'/workspace'),/工具回执/);
  activity.work!.conversation!.participation!.schemaVersion=2;
  assert.throws(()=>consumeGroupExecutionResult(activity,item,raw([check(1),check(2)]),'/workspace'),/实际合同/);
});

test('private result correction resolves numbered native evidence without authorizing new work or turning failure into success',()=>{
  function correct(evidence:unknown[],status='passed',extra={}) {
    const source={id:'execution',access:'execute',state:'done',participation:{phase:'speak'},
      executionContract:{acceptance:['实际测试通过'],artifacts:[],verifies:[]},
      executionEvidence:[{id:'actual-success',refs:['actual-success','call-success']}],
      executionFailureEvidence:[{id:'actual-failure',refs:['actual-failure','call-failure']}]} as unknown as TeamWorkItem;
    const original={id:'original',state:'blocked',reply:{text:'真实原结果'}};
    const repair={id:'repair',participation:{chatRepair:{itemId:source.id,turnId:original.id}}} as TeamWorkItem;
    const activity={state:'blocked',turns:[original],work:{dispatchState:'paused',items:[source,repair],conversation:{participation:{schemaVersion:5,required:[],obligations:[],
      dialogue:{blockedItems:[],coordinationIssues:[{itemId:source.id,reason:'旧格式错误'}]}}}}} as unknown as TeamActivity;
    consumeGroupChatRepair(activity,{id:'correction'} as TeamActivity['turns'][number],repair,
      JSON.stringify({summary:'按原始工具整理',checks:[{criterion:1,status,evidence}],...extra}),(_a,_t,raw)=>{
        const value=JSON.parse(raw.match(/<team_update>([\s\S]*)<\/team_update>/)![1]);
        source.executionResult=consumeGroupExecutionResult(activity,source,value.result,'/workspace');
        return {text:'真实原结果'};
      });
    assert.equal(activity.work!.items.length,2,'correction cannot create or execute work');
    return {result:source.executionResult,issues:activity.work!.conversation!.participation!.dialogue!.coordinationIssues};
  }
  assert.deepEqual(correct([1]).result!.checks[0].evidence,['actual-success']);
  assert.equal(correct([2],'failed').result!.status,'failed');
  assert.equal(correct(['call-success']).result!.status,'passed','existing ID representation remains valid');
  for(const bad of [0,-1,3,1.5,'1','invented']) {
    const actual=correct([bad]);assert.equal(actual.result,undefined);assert.equal(actual.issues!.length,1);
  }
  assert.equal(correct([2]).result,undefined,'real failed tool cannot become successful evidence');
  assert.equal(correct([1],'passed',{requests:[{member:'other',access:'execute'}]}).result,undefined);
});


test('inspection effect is separate from terminal resource locking while modifications keep independent review',()=>{
  const a={work:{items:[],conversation:{participation:{schemaVersion:5}}}} as unknown as TeamActivity;
  const request={access:'execute',workspaceAccess:'write',needs:['read-files','run-commands'],acceptance:['运行现有测试并如实报告，不修改项目'],changesProject:false};
  const contract=parseGroupExecutionContract(a,request,'/workspace')!;
  const job={id:'inspect',key:'inspect',sessionId:'a',access:'execute',workspaceAccess:'write',after:[],state:'done',executionContract:contract,
    executionEvidence:[{id:'actual',refs:['call']}],executionResult:{summary:'检测到缺陷，未改项目',status:'passed',checks:[],artifacts:[]}} as unknown as TeamWorkItem;
  a.work!.items=[job];
  assert.doesNotThrow(()=>validateGroupExecutionGraph(a,[job]));
  assert.equal(groupExecutionCompletionIssue(a,'/workspace'),undefined,'inspection completion does not imply project health');
  const result={summary:'检测到已有测试失败，按要求完成诊断',checks:[{criterion:1,status:'passed',evidence:['call']}]};
  assert.equal(consumeGroupExecutionResult(a,job,result,'/workspace')!.status,'passed');
  for(const changesProject of [undefined,true]) {
    job.executionContract={...contract,changesProject};
    assert.throws(()=>validateGroupExecutionGraph(a,[job]),/独立验收/);
    assert.match(groupExecutionCompletionIssue(a,'/workspace')!,/独立验收/);
  }
  job.executionContract=contract;
  assert.throws(()=>assertImmutableExecutionContract(job,{...job,executionContract:{...contract,changesProject:true}}),/已登记/);
  assert.throws(()=>parseGroupExecutionContract(a,{...request,needs:['write-files']},'/workspace'),/写文件/);
  assert.deepEqual(parseGroupExecutionContract(a,{...request,artifacts:['package.json']},process.cwd())!.artifacts,['package.json'],'checking an existing artifact does not imply writing it');
  assert.throws(()=>parseGroupExecutionContract(a,{...request,changesProject:'false'},'/workspace'),/布尔值/);
  job.executionEvidence!.push({id:'changed',refs:['file:src/lib.js']});
  assert.throws(()=>consumeGroupExecutionResult(a,job,result,'/workspace'),/实际文件变更/);
  assert.match(groupExecutionCompletionIssue(a,'/workspace')!,/独立验收/,'saved unexpected write evidence cannot keep an inspection exemption');
  job.executionEvidence!.pop();
  a.work!.conversation!.participation!.schemaVersion=4;
  assert.throws(()=>parseGroupExecutionContract(a,request,'/workspace'),/当前协议/);
  assert.throws(()=>validateGroupExecutionGraph(a,[job]),/独立验收/,'old data never gains an inspection exemption');
});
