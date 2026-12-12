import test from 'node:test';
import assert from 'node:assert/strict';
import type { TaskCollaboration, CollaborationSnapshot } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import type { TaskCollaborationStore } from '../vendor/metacode/server/tasks/collaboration.js';
import { applyDialogueControls } from '../vendor/metacode/server/tasks/groupDialogueControl.js';
import { dialogueContext, parseDialogueControls } from '../vendor/metacode/server/tasks/groupDialogue.js';
import { createMessageReceiptIndex, messageReceiptText } from '../vendor/metacode/src/collaboration/messageReceiptModel.js';
import { freezeGroupHistory } from '../vendor/metacode/server/tasks/conversationHistory.js';

function fixture() {
  const instruction=(id:string,text:string)=>({id,exchangeId:id,text,fingerprint:id,createdAt:'2026-12-11T01:00:00Z',references:[],mode:'queue',visibility:'group',teamMode:'auto',
    deliveries:['a','b'].map(sessionId=>({sessionId,status:'delivered',receipt:'recorded'}))});
  const dialogue=()=>({initialized:true,holdPlans:true,cycle:0,cycleItems:[],seenReplies:[],repairs:0,blockedItems:[]});
  const target={id:'original',state:'ready',version:1,goal:'各自解释',members:['a','b'].map(sessionId=>({sessionId,label:sessionId})),turns:[],
    work:{coordinatorId:'a',dispatchState:'ready',items:['a','b'].map(sessionId=>({id:`${sessionId}-explain`,key:`${sessionId}-explain`,sessionId,instructionId:'original',kind:'work',purpose:'解释',state:'waiting',access:'reply',scope:[],after:[],
      participation:{phase:'speak',generation:0,eventId:'original',contributionKey:`${sessionId}-explain`,awaitUser:true}})),conversation:{participation:{schemaVersion:5,epoch:0,sourceFingerprint:'original',generation:0,eventId:'original',phase:'speak',
      required:['a','b'],obligations:['a','b'].map(sessionId=>({id:`${sessionId}-duty`,sessionId,state:'pending',contributionIds:[`${sessionId}-explain`]})),dialogue:dialogue()}}}};
  const origin={id:'confirm',state:'completed',version:1,members:target.members,turns:[],work:{coordinatorId:'a',items:[],conversation:{participation:{schemaVersion:5,epoch:0,sourceFingerprint:'confirm',generation:0,eventId:'confirm',phase:'quiet',
    obligations:[],dialogue:{...dialogue(),controls:[{target:'b-duty',action:'resume'}]}}}}};
  const state={schemaVersion:1,taskContextId:'task',executionRoot:'/workspace',revision:1,participants:[],decisions:[],instructions:[instruction('original','先各报名字，解释等我确认'),instruction('confirm','B继续，A仍等候')],reviewed:{},conversation:{exchanges:[target,origin]}} as unknown as TaskCollaboration;
  origin.work.conversation=Object.assign(origin.work.conversation,{dialogues:dialogueContext(state,'confirm')});
  const store={get:()=>structuredClone(state),update:(_task:string,_root:string,_revision:unknown,mutate:(value:TaskCollaboration)=>void)=>mutate(state)} as unknown as TaskCollaborationStore;
  const receipts=()=>createMessageReceiptIndex({...state,sessions:[]} as CollaborationSnapshot)(state.instructions[1]);
  return {state,store,receipts,target:state.conversation!.exchanges[0],origin:state.conversation!.exchanges[1]};
}

test('successful scoped control records exact effects without borrowing the original answer',()=>{
  const {state,store,receipts}=fixture();
  assert.equal(applyDialogueControls(store,'task','/workspace','confirm'),true);
  const [target,origin]=state.conversation!.exchanges;
  assert.equal(target.work!.items[0].participation!.userGate,'held');
  assert.equal(target.work!.items[1].participation!.userGate,'released');
  assert.deepEqual(origin.work!.conversation!.participation!.dialogue!.controlEffects,[{target:'original',reference:'b-duty',instructionId:'original',action:'resume',sessionIds:['b']}]);
  assert.deepEqual(receipts().map(r=>r.state),['not-requested','updated']);
  assert.equal(messageReceiptText(receipts()[1]),'原任务进行中');
  assert.equal(receipts()[1].replyMessageId,undefined);
  assert.equal(applyDialogueControls(store,'task','/workspace','confirm'),false,'already processed controls are not reapplied');
  const stored=JSON.parse(JSON.stringify(state));
  assert.deepEqual(createMessageReceiptIndex({...stored,sessions:[]})(stored.instructions[1]),receipts(),'readback retains the actual committed effect');
  assert.deepEqual(createMessageReceiptIndex({...state,instructions:[state.instructions[1]],sessions:[]} as CollaborationSnapshot)(state.instructions[1]),receipts(),
    'a paginated bootstrap does not require loading the controlled original message');
});

test('a failed atomic batch records no success even though its attempt is processed',()=>{
  const {state,store,receipts,origin}=fixture();
  origin.work!.conversation!.participation!.dialogue!.controls!.push({target:'missing',action:'pause'});
  const before=structuredClone(state.conversation!.exchanges[0]);
  applyDialogueControls(store,'task','/workspace','confirm');
  assert.deepEqual(state.conversation!.exchanges[0],before,'the first control rolls back with the failed second control');
  assert.equal(origin.work!.conversation!.participation!.dialogue!.controlsApplied,true);
  assert.equal(origin.work!.conversation!.participation!.dialogue!.controlEffects,undefined);
  assert.ok(receipts().every(r=>r.state!=='updated'));
});

test('proposed controls and legacy processed flags do not imply success; stale sources cannot claim it',()=>{
  const {state,store,receipts,origin}=fixture();
  origin.work!.conversation!.participation!.dialogue!.controlsApplied=true;
  assert.ok(receipts().every(r=>r.state!=='updated'));
  origin.work!.conversation!.participation!.dialogue!.controlsApplied=false;
  applyDialogueControls(store,'task','/workspace','confirm');
  state.conversationEpoch=1;
  assert.ok(receipts().every(r=>r.state!=='updated'));
  state.conversationEpoch=0;state.instructions[1].fingerprint='edited';
  assert.ok(receipts().every(r=>r.state!=='updated'));
});

test('branch history does not inherit control targets or execution authority',()=>{
  const {state,store}=fixture();applyDialogueControls(store,'task','/workspace','confirm');
  const instruction=state.instructions[1];
  const entries=freezeGroupHistory([{id:'instruction:confirm',kind:'instruction',createdAt:instruction.createdAt,visibility:'group',recipients:['a','b'],instruction}],state,[]);
  assert.deepEqual(entries[0].instruction!.historicalReceipts,[{sessionId:'a',state:'not-requested'},{sessionId:'b',state:'historical'}]);
  assert.equal(entries[0].instruction!.exchangeId,undefined);
  assert.ok(entries[0].instruction!.historicalReceipts!.every(r=>!('controls' in r)));
});


test('continuation progress follows its original execution through interruption and verified delivery',()=>{
  const {state,store,receipts}=fixture();
  applyDialogueControls(store,'task','/workspace','confirm');
  const target=state.conversation!.exchanges[0];
  const participation=target.work!.conversation!.participation!;
  assert.equal(receipts()[1].linkedWork?.[0].progress,'running');
  target.work!.items[1].state='done';
  target.state='ready';
  assert.equal(messageReceiptText(receipts()[1]),'原任务等待你处理','a resumed contribution can finish while another still needs confirmation');
  assert.equal(receipts()[0].state,'not-requested');
  target.work!.items[0].participation!.userGate='released';
  assert.equal(messageReceiptText(receipts()[1]),'原任务等待继续','a queued continuation still has visible progress');
  target.state='paused';
  assert.equal(receipts()[1].linkedWork?.[0].progress,'paused');
  target.state='completed';
  participation.completion={outcome:'answer_ready',reason:'讨论结束'};
  assert.equal(receipts()[1].linkedWork?.[0].progress,'settled');
  participation.completion={outcome:'execution_verified',reason:'工具与验收已完成'};
  assert.equal(messageReceiptText(receipts()[1]),'原任务已验收');
  assert.equal(receipts()[1].replyMessageId,undefined);
});

test('a scoped wording amendment and continuation use the same original contribution in one batch',()=>{
  const {state,store,origin}=fixture();
  const d=origin.work!.conversation!.participation!.dialogue!;
  const raw=[
    {target:'b-explain',action:'revise',changes:[{item:'b-explain',task:'用一句话解释原短句'}]},
    {target:'b-explain',action:'resume'},
    {target:'a-explain',action:'pause'},
  ];
  assert.throws(()=>parseDialogueControls(origin,[{...raw[0],changes:[{item:'a-explain',task:'跨成员调整'}]}]),/调整范围/);
  d.controls=parseDialogueControls(origin,raw);
  assert.equal(applyDialogueControls(store,'task','/workspace','confirm'),true);
  const [original,control]=state.conversation!.exchanges;
  const changed=original.work!.items.find(i=>i.replaces==='b-explain');
  assert.equal(changed?.purpose,'用一句话解释原短句');
  assert.equal(changed?.sessionId,'b');
  assert.equal(changed?.participation?.userGate,'released');
  assert.equal(original.work!.items.find(i=>i.id==='a-explain')?.participation?.userGate,'held');
  assert.equal(original.work!.conversation!.participation!.obligations?.find(o=>o.id==='b-duty')?.contributionIds?.[0],changed?.id);
  assert.deepEqual(control.work!.conversation!.participation!.dialogue!.controlEffects?.map(e=>e.sessionIds),[['b'],['b'],['a']]);
  assert.equal(control.work!.items.length,0);
});
