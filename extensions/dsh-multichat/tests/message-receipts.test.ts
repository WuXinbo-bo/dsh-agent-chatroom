import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageReceiptIndex, messageReceiptText } from '../vendor/metacode/src/collaboration/messageReceiptModel.js';
import type { CollaborationSnapshot, CollaborationInstruction } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import { freezeGroupHistory, remapGroupHistory } from '../vendor/metacode/server/tasks/conversationHistory.js';
import { groupHistoryPrefix } from '../vendor/metacode/server/tasks/groupBranch.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import {replaceResponseMember} from '../vendor/metacode/server/tasks/groupResponseObligations.js';
import {groupChatAudience} from '../vendor/metacode/server/tasks/groupChatAudience.js';

test('published background never implies a requested answer or native delivery',()=>{
  const note={id:'note',text:'公开背景',createdAt:new Date(1).toISOString(),references:[],fingerprint:'note',mode:'queue',visibility:'group',teamMode:'note',
    deliveries:[{sessionId:'a',status:'pending',receipt:'recorded'},{sessionId:'b',status:'pending',receipt:'recorded'}]} satisfies CollaborationInstruction;
  const snapshot={schemaVersion:1,taskContextId:'task',executionRoot:'/workspace',revision:1,reviewed:{},participants:[],decisions:[],instructions:[note],
    sessions:[{id:'a',engine:'dsh',title:'甲',status:'running',revision:1,updatedAt:new Date(2).toISOString(),needsAttention:null},{id:'b',engine:'dsh',title:'乙',status:'idle',revision:0,updatedAt:new Date(1).toISOString(),needsAttention:null}]} satisfies CollaborationSnapshot;
  assert.deepEqual(createMessageReceiptIndex(snapshot)(note).map(r=>r.state),['not-requested','not-requested']);
  const received:CollaborationInstruction={...note,providedTo:[{sessionId:'a',inputId:'real-native-input',extent:'full'}]};
  assert.deepEqual(createMessageReceiptIndex(snapshot)(received).map(r=>r.state),['received','not-requested']);
  assert.deepEqual(createMessageReceiptIndex(snapshot)({...note,teamMode:'auto',responsePolicy:'each'}).map(r=>r.state),['queued','queued'],'ordinary pending answers retain their existing lifecycle');
});

function stagedSnapshot() {
  const instruction={id:'request',exchangeId:'request',text:'先建议，等我确认再互评',createdAt:'2026-12-10T16:00:00Z',fingerprint:'source',references:[],mode:'queue',visibility:'group',teamMode:'auto',
    deliveries:[{sessionId:'a',status:'delivered',receipt:'replied'},{sessionId:'b',status:'delivered',receipt:'recorded'}]} as CollaborationInstruction;
  const activity={id:'request',state:'ready',turns:[{id:'answer',instructionId:'request',workItemId:'first',sessionId:'a',state:'done',nativeOutcome:'completed',createdAt:'2026-12-10T16:00:01Z',reply:{id:'text',text:'先做一次散步'}}],
    work:{dispatchState:'ready',items:[{id:'first',sessionId:'a',state:'done',after:[],participation:{phase:'speak'}},{id:'later',sessionId:'a',state:'waiting',after:['first'],participation:{phase:'speak',awaitUser:true}}],
      conversation:{participation:{schemaVersion:5,epoch:0,sourceFingerprint:'source',routing:{state:'applied',members:['a']},dialogue:{holdPlans:true},obligations:[{sessionId:'a',state:'pending',contributionIds:['first','later']}]}}}};
  const snapshot={schemaVersion:1,taskContextId:'task',executionRoot:'/workspace',revision:1,reviewed:{},participants:[],decisions:[],instructions:[instruction],sessions:[],conversation:{exchanges:[activity]}} as unknown as CollaborationSnapshot;
  return {snapshot,instruction,activity};
}

test('one published stage cannot hide the remaining user-held contribution',()=>{
  const {snapshot,instruction,activity}=stagedSnapshot();
  const receipt=createMessageReceiptIndex(snapshot)(instruction);
  assert.equal(receipt[0].state,'queued');assert.equal(messageReceiptText(receipt[0]),'等待你确认后继续');
  assert.equal(receipt[1].state,'not-requested');
  activity.state='blocked';
  Object.assign(activity.work.conversation.participation,{completion:{outcome:'incomplete',reason:'剩余贡献安排尚未生效'}});
  assert.equal(createMessageReceiptIndex(snapshot)(instruction)[0].state,'failed');
  assert.equal(activity.turns[0].reply.text,'先做一次散步','a blocked continuation keeps the actual earlier answer');
});

test('stopping optional chat retains cancelled receipts before native results arrive',()=>{
  const {snapshot,instruction,activity}=stagedSnapshot();
  activity.state='completed';activity.turns=[];
  Object.assign(activity.work.conversation.participation,{obligations:[],completion:{outcome:'cancelled'}});
  instruction.deliveries.forEach(d=>{d.receipt='recorded';d.status='pending';});
  assert.deepEqual(createMessageReceiptIndex(snapshot)(instruction).map(r=>r.state),['cancelled','not-requested'],
    'selected work was stopped; an excluded member was never asked');
  const p=snapshot.conversation!.exchanges[0].work!.conversation!.participation!;
  p.routing!.state='pending';p.addressed=['a','b'];
  const pending=createMessageReceiptIndex(snapshot)(instruction);
  assert.deepEqual(pending.map(r=>r.state),['cancelled','cancelled'],'stop during private reception covers the addressed members');
  assert.equal(messageReceiptText(pending[0]),'已停止');
});

test('stopping later optional work never replaces a completed public answer receipt',()=>{
  const {snapshot,instruction,activity}=branchFixture();
  Object.assign(activity.work.conversation.participation,{completion:{outcome:'cancelled'}});
  const receipt=createMessageReceiptIndex(snapshot)(instruction)[0];
  assert.equal(receipt.state,'replied');assert.equal(receipt.replyMessageId,'text');
});

test('an optional native input considers participation without promising a required public answer',()=>{
  const {snapshot,instruction}=stagedSnapshot(),activity=snapshot.conversation!.exchanges[0];
  activity.state='running';activity.work!.dispatchState='running';
  activity.work!.conversation!.participation!.obligations=[];
  const item=activity.work!.items[0];item.state='running';item.access='reply';
  item.participation={phase:'speak',optional:true,generation:0,eventId:instruction.id};
  const turn=activity.turns[0];turn.state='sent';delete turn.reply;delete turn.nativeOutcome;
  turn.submittedAt='2026-12-10T16:00:01Z';
  snapshot.sessions=[{id:'a',engine:'dsh',title:'甲',status:'running',revision:1,updatedAt:turn.submittedAt,needsAttention:null}];
  const receipt=()=>createMessageReceiptIndex(snapshot)(instruction)[0];
  assert.equal(receipt().state,'running');assert.equal(receipt().phase,'considering');
  assert.equal(messageReceiptText(receipt()),'正在阅读并酌情接话');
  // A mandatory contribution and real execution keep their actual meaning.
  item.participation.obligationId='required';assert.equal(receipt().phase,'replying');
  delete item.participation.obligationId;item.access='execute';assert.equal(receipt().phase,'executing');
  item.access='reply';turn.state='blocked';turn.nativeOutcome='failed';turn.reason='真实供应商错误';
  assert.equal(receipt().state,'failed');assert.match(messageReceiptText(receipt()),/^本次接话未完成：真实供应商错误$/);
  turn.state='done';turn.nativeOutcome='completed';turn.reply={id:'published',text:'有必要补充的真实正文',version:'published-version'};
  assert.equal(receipt().state,'replied');assert.equal(receipt().replyMessageId,'published');
});

test('optional pass and stop remain distinct from an accepted public reply',()=>{
  const {snapshot,instruction}=stagedSnapshot(),activity=snapshot.conversation!.exchanges[0];
  instruction.deliveries[0].receipt='recorded';
  activity.state='running';activity.work!.conversation!.participation!.obligations=[];
  activity.work!.conversation!.participation!.generation=0;
  const item=activity.work!.items[0];item.state='done';item.access='reply';
  item.participation={phase:'observe',optional:true,generation:0,eventId:instruction.id,proposal:{decision:'pass'}};
  const turn=activity.turns[0];delete turn.reply;
  const receipt=()=>createMessageReceiptIndex(snapshot)(instruction)[0];
  assert.equal(receipt().state,'idle');assert.equal(messageReceiptText(receipt()),'暂不补充');
  item.participation.phase='speak';turn.nativeOutcome='cancelled';
  assert.equal(receipt().state,'cancelled');assert.equal(messageReceiptText(receipt()),'已停止');
});

test('a blocked accepted request cannot leave its audience queued without any public attempt',()=>{
  const {snapshot,instruction,activity}=stagedSnapshot();
  activity.state='blocked';activity.turns=[];
  Object.assign(activity.work.conversation.participation,{obligations:[],completion:{outcome:'incomplete',reason:'本次协作安排未生效'}});
  const receipt=createMessageReceiptIndex(snapshot)(instruction);
  assert.equal(receipt[0].state,'failed');assert.equal(receipt[0].detail,'本次协作安排未生效');
  assert.equal(receipt[1].state,'not-requested','excluded members do not acquire a requested reply');
});

test('an open peer does not inherit another member\'s failed contribution',()=>{
  const {snapshot,instruction,activity}=stagedSnapshot();
  const p=snapshot.conversation!.exchanges[0].work!.conversation!.participation!;
  p.routing={state:'applied',members:['a'],followupMembers:['a','b'],exclusive:false};
  activity.state='blocked';
  Object.assign(p,{completion:{outcome:'incomplete',reason:'A的后续工作未完成'}});
  assert.deepEqual(createMessageReceiptIndex(snapshot)(instruction).map(r=>r.state),['failed','not-requested'],
    'permission to join later is not an accepted task or a failed attempt');
  const current=snapshot.conversation!.exchanges[0];
  current.work!.items.push({...current.work!.items[0],id:'invite',sessionId:'b',state:'waiting',after:['later'],participation:{phase:'speak',generation:0,eventId:'request',optional:true}});
  const waiting=createMessageReceiptIndex(snapshot)(instruction)[1];
  assert.equal(waiting.state,'idle');assert.equal(waiting.reason,'waiting-dependency','an undelivered invitation retains its actual prerequisite');
  current.work!.items.push({...current.work!.items[0],id:'peer',sessionId:'b',state:'done',after:[],participation:{phase:'speak',generation:0,eventId:'request',optional:true}});
  current.turns.push({...current.turns[0],id:'peer-attempt',workItemId:'peer',sessionId:'b',state:'blocked',nativeOutcome:'incomplete',reply:undefined,
    createdAt:'2026-12-10T16:00:03Z',reason:'B未交付正式结果'});
  const own=createMessageReceiptIndex(snapshot)(instruction)[1];
  assert.equal(own.state,'failed');assert.equal(own.detail,'B未交付正式结果','real optional attempts retain their own failure');
});

test('optional follow-up range is persistent, and explicit member substitution keeps the same range fact',()=>{
  const {snapshot,instruction,activity}=stagedSnapshot();
  const p=snapshot.conversation!.exchanges[0].work!.conversation!.participation!;
  Object.assign(p,{addressed:['a','b'],nominees:[],unavailable:[],obligations:[],scopeMembers:['a','b']});
  p.routing={state:'applied',members:['a'],followupMembers:['a','b'],exclusive:false};
  activity.turns=[];
  // Before a peer answers, it is eligible rather than prematurely excluded.
  assert.equal(createMessageReceiptIndex(snapshot)(instruction)[1].state,'queued');
  replaceResponseMember(snapshot.conversation!.exchanges[0],'b','c');
  assert.deepEqual(groupChatAudience(p),['a','c']);
  assert.deepEqual(p.addressed,['a','c']);
  delete p.routing.followupMembers;
  assert.deepEqual(groupChatAudience(p),['a'],'legacy records never expand on projection or recovery');
});

function branchFixture() {
  const {snapshot,instruction,activity}=stagedSnapshot();
  activity.state='completed';
  Object.assign(activity.work.conversation.participation,{dialogue:{},obligations:[{sessionId:'a',state:'satisfied',turnId:'answer',contributionIds:['first']}]});
  Object.assign(activity.turns[0],{mutationId:'input-a',submittedAt:'2026-12-10T16:00:01Z'});
  const sessions=[{id:'a',status:'completed',messages:[
    {id:'native-user',role:'user',text:'请回答',createdAt:'2026-12-10T16:00:01Z',payload:{clientMutationId:'input-a'}},
    {id:'text',role:'assistant',text:'先做一次散步',createdAt:'2026-12-10T16:00:02Z'},
    {id:'native-end',role:'event',text:'',eventType:'turn.completed',createdAt:'2026-12-10T16:00:03Z'},
  ]},{id:'b',status:'idle',messages:[]}] as unknown as Session[];
  return {snapshot,instruction,activity,sessions};
}

test('branch freezes actual audience and only replies retained before its cut, without native authority',()=>{
  const {snapshot,instruction,sessions}=branchFixture();
  instruction.deliveries[0].inputId='do-not-inherit';
  instruction.providedTo=[{sessionId:'a',inputId:'do-not-inherit',extent:'full'}];
  const before=structuredClone(instruction);
  const early=groupHistoryPrefix(snapshot,sessions,'instruction:request');
  assert.deepEqual(early[0].instruction!.historicalReceipts!.map(r=>r.state),['historical','not-requested']);
  const late=groupHistoryPrefix(snapshot,sessions,'message:a:text');
  assert.deepEqual(late[0].instruction!.historicalReceipts!.map(r=>r.state),['replied','not-requested']);
  assert.equal(late[0].instruction!.historicalReceipts![0].replyMessageId,'text');
  assert.equal(late[0].instruction!.exchangeId,undefined);
  assert.equal(late[0].instruction!.providedTo,undefined);
  assert.equal(late[0].instruction!.deliveries[0].inputId,undefined);
  assert.equal(late[0].instruction!.deliveries[0].turnId,undefined);
  assert.deepEqual(instruction,before,'freezing never mutates the original running room');
  const history=remapGroupHistory(late,new Map([['a','new-a'],['b','new-b']]));
  const branched={...snapshot,instructions:[],conversation:undefined,history,sessions:[]};
  assert.deepEqual(createMessageReceiptIndex(branched)(history[0].instruction!),[
    {sessionId:'new-a',state:'replied',replyMessageId:'text'},
    {sessionId:'new-b',state:'not-requested'},
  ]);
  const second=groupHistoryPrefix(branched,[],'instruction:request');
  assert.equal(second[0].instruction!.historicalReceipts![0].state,'historical','branching again cannot borrow the removed answer');
});

test('partial stages and another member\'s retained message cannot prove a complete historical reply',()=>{
  const {snapshot,instruction}=stagedSnapshot();
  const entries=[{id:'instruction:request',kind:'instruction',createdAt:instruction.createdAt,visibility:'group',recipients:['a','b'],instruction},
    {id:'message:b:text',kind:'message',createdAt:'2026-12-10T16:00:02Z',visibility:'group',recipients:['b'],sessionId:'b',message:{id:'text',role:'assistant',text:'无关答复',createdAt:'2026-12-10T16:00:02Z'},presentation:{turnId:'other',workGroupId:'instruction:request',kind:'reply',settled:true}}] as Parameters<typeof freezeGroupHistory>[0];
  const partial=freezeGroupHistory(entries,snapshot,[]);
  assert.equal(partial[0].instruction!.historicalReceipts![0].state,'historical');
  const complete=branchFixture();
  const wrongAuthor=freezeGroupHistory(entries,complete.snapshot,[]);
  assert.equal(wrongAuthor[0].instruction!.historicalReceipts![0].state,'historical');
});

test('legacy frozen history does not invent stopped work or successful answers from old delivery flags',()=>{
  const {snapshot,instruction}=stagedSnapshot();
  instruction.deliveries[0].receipt='cancelled';instruction.deliveries[1].receipt='replied';
  snapshot.history=[{id:'old',kind:'instruction',createdAt:instruction.createdAt,visibility:'group',recipients:['a','b'],instruction,historical:true}];
  assert.deepEqual(createMessageReceiptIndex(snapshot)(instruction).map(r=>r.state),['historical','historical']);
  assert.deepEqual(freezeGroupHistory(snapshot.history,snapshot,[])[0].instruction!.historicalReceipts!.map(r=>r.state),['historical','historical']);
});
