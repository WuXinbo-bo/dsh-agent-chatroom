import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareWorkRevisions,applyWorkRevisions} from '../vendor/metacode/server/tasks/groupWorkRevisions.js';
import {contributionGraph,contributionReady,contributionState} from '../vendor/metacode/server/tasks/groupContributions.js';
import {teamWorkItemLabel} from '../vendor/metacode/src/collaboration/teamWorkItemLabel.js';
import {teamTurnReceiptKind} from '../vendor/metacode/server/tasks/teamTurnReceipt.js';
import {amendContributions} from '../vendor/metacode/server/tasks/groupContributionControl.js';
import {parseDialogueControls,resumeDialogue} from '../vendor/metacode/server/tasks/groupDialogue.js';
import type {TeamActivity} from '../vendor/metacode/server/tasks/teamActivity.js';
import type {TeamWorkItem} from '../vendor/metacode/server/tasks/teamWork.js';

test('a failed native result can feed repair without satisfying a required contribution or erasing history',()=>{
  const result={summary:'test failed',status:'failed' as const,checks:[],artifacts:[]};
  const job={id:'test',key:'test',sessionId:'b',state:'done',access:'execute',scope:[],after:[],executionResult:result,resultTurnId:'turn'} as unknown as TeamWorkItem;
  const contribution:TeamWorkItem={id:'duty',key:'duty',purpose:'verify',kind:'work',sessionId:'b',state:'done',access:'reply',scope:[],after:[],participation:{phase:'speak',generation:0,eventId:'request',contributionKey:'verify',executionItemIds:['test']}};
  const turn={id:'turn',workItemId:'test',sessionId:'b',state:'done',nativeOutcome:'completed',reply:{text:'actual failed check'}};
  const p={schemaVersion:5,obligations:[{sessionId:'b',state:'failed',contributionIds:['duty'],executionItemIds:['test']}],dialogue:{cycleItems:['test'],blockedItems:[]}};
  const activity={turns:[turn],work:{items:[job,contribution],conversation:{participation:p}}} as unknown as TeamActivity;
  assert.equal(contributionReady(activity,'test'),true);assert.equal(contributionState(activity,contribution),'failed');
  assert.equal(teamWorkItemLabel(activity,job),'验收未通过');
  const replacement={...job,id:'new-test',key:'new-test',state:'waiting',executionResult:undefined,resultTurnId:undefined,replaces:'test'} as TeamWorkItem;
  const changes=prepareWorkRevisions(activity,job,[replacement],true);applyWorkRevisions(activity,changes);activity.work!.items.push(replacement);
  assert.equal(job.executionResult,result);assert.equal(job.replacedBy,'new-test');
  assert.deepEqual(contribution.participation!.executionItemIds,['new-test']);assert.equal(p.obligations[0].state,'pending');
  assert.equal(contributionReady(activity,'test'),true,'historical failed result remains available for diagnosis');
  assert.equal(teamTurnReceiptKind(activity,activity.turns[0]),'public');
  assert.equal(teamWorkItemLabel(activity,job),'已替代，保留原结果');
});

test('replacement cannot turn an uncertain native operation into a fresh replay',()=>{
  const job={id:'write',key:'write',sessionId:'a',state:'running',access:'execute',scope:[],after:[]} as unknown as TeamWorkItem;
  const a={turns:[{workItemId:'write',state:'blocked',submittedAt:'now',nativeOutcome:'unknown'}],work:{items:[job],conversation:{participation:{schemaVersion:5,obligations:[]}}}} as unknown as TeamActivity;
  assert.throws(()=>prepareWorkRevisions(a,job,[{...job,id:'other',key:'other',replaces:'write'}],false),/尚未终结/);
  assert.equal(job.state,'running');assert.equal(job.superseded,undefined);
});

test('stage graph cannot omit promised tool work or replace concrete dependencies with a cycle',()=>{
  assert.throws(()=>contributionGraph([{sessionId:'a',requirements:['response','execution'],independent:false,stages:[{key:'say',task:'only prose',requirements:['response']}]}]),/全部工作要求/);
  assert.throws(()=>contributionGraph([{sessionId:'a',requirements:['response'],independent:false,stages:[{key:'one',task:'one',after:['two']},{key:'two',task:'two',after:['one']}]}]),/不能循环/);
});

test('user amendments cannot transfer submitted or uncertain native work, or assign an absent recipient',()=>{
  const item={id:'later',key:'later',sessionId:'a',purpose:'review',kind:'work',state:'waiting',after:[],access:'reply',scope:[],participation:{phase:'speak',generation:0,eventId:'request',contributionKey:'later',obligationId:'oa'}} as TeamWorkItem;
  const target={id:'request',turns:[{workItemId:'later',state:'blocked',submittedAt:'now',nativeOutcome:'unknown'}],work:{items:[item],conversation:{participation:{schemaVersion:5,obligations:[{id:'oa',sessionId:'a',state:'pending',contributionIds:['later']}]}}}} as unknown as TeamActivity;
  const origin={members:[{sessionId:'c',label:'C'}]} as TeamActivity;
  assert.throws(()=>amendContributions(target,origin,[{item:'later',member:'c'}]),/已经提交/);
  assert.equal(item.state,'waiting');assert.equal(item.sessionId,'a');
  target.turns=[];
  assert.throws(()=>amendContributions(target,origin,[{item:'later',member:'outside'}]),/真实成员/);
  assert.equal(item.superseded,undefined);
});

test('control changes identify one contribution while whole-duty withdrawal requires a responsibility reference',()=>{
  const activity={members:[{sessionId:'c',label:'C'}]} as TeamActivity;
  assert.deepEqual(parseDialogueControls(activity,[{target:'request',action:'revise',changes:[{item:'review-a',member:'C'}]}])[0].changes,[{item:'review-a',member:'c'}]);
  assert.throws(()=>parseDialogueControls(activity,[{target:'request',action:'resume',changes:[{item:'review-a',cancel:true}]}]),/revise/);
  assert.throws(()=>parseDialogueControls(activity,[{target:'request',action:'revise',changes:[{item:'review-a',cancel:true,member:'C'}]}]),/调整需/);
});

test('continuing a blocked handoff reopens only unfinished prose work and retires stale planning issues',()=>{
  const item={id:'handoff',key:'handoff',sessionId:'a',state:'done',access:'reply',resultTurnId:'old',participation:{contributionKey:'handoff',requirements:['execution'],coordinationIssue:'missing verifier'}} as unknown as TeamWorkItem;
  const feedback={id:'explanation',sessionId:'a',state:'done',access:'reply',participation:{feedback:'missing verifier',coordinationIssue:'permission missing'}} as unknown as TeamWorkItem;
  const peer={id:'peer',sessionId:'b',state:'done',access:'reply'} as TeamWorkItem;
  const p={schemaVersion:5,phase:'quiet',obligations:[{sessionId:'a',state:'failed',contributionIds:['handoff']}],dialogue:{blockedItems:[{id:'handoff',reason:'missing verifier'}],coordinationIssues:[{itemId:'handoff',reason:'missing verifier'},{itemId:'explanation',reason:'permission missing'}]}};
  const prior={id:'old',workItemId:'handoff',state:'done',nativeOutcome:'completed',reply:{text:'original public answer'}};
  const a={turns:[prior],work:{items:[item,feedback,peer],conversation:{participation:p}}} as unknown as TeamActivity;
  assert.equal(resumeDialogue(a,false),true);assert.equal(item.state,'waiting');assert.equal(p.obligations[0].state,'pending');
  assert.deepEqual(p.dialogue.coordinationIssues,[]);assert.equal(peer.state,'done');
  assert.equal(prior.reply.text,'original public answer');assert.equal(feedback.participation!.coordinationIssue,'permission missing');assert.equal(feedback.superseded,undefined);
});

test('ordinary continue never replays real execution or an unknown native input',()=>{
  for(const execution of [true,false]) {
    const item={id:'job',key:'job',sessionId:'a',state:'done',access:'reply',participation:{contributionKey:'job',coordinationIssue:'blocked',...(execution?{executionItemIds:['actual-exec']}:{})}} as TeamWorkItem;
    const p={schemaVersion:5,obligations:[{sessionId:'a',state:'failed',contributionIds:['job'],...(execution?{executionItemIds:['actual-exec']}:{})}],dialogue:{blockedItems:[]}};
    const a={turns:execution?[]:[{workItemId:'job',state:'blocked',submittedAt:'now',nativeOutcome:'unknown'}],work:{items:[item],conversation:{participation:p}}} as unknown as TeamActivity;
    resumeDialogue(a,false);assert.equal(item.state,'done');assert.equal(p.obligations[0].state,'failed');
  }
});
