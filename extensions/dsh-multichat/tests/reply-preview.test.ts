import assert from 'node:assert/strict';
import test from 'node:test';
import { collaborationAgentResults, collaborationTimelineEntries, renderPublicCollaborationContext } from '../vendor/metacode/server/tasks/collaborationTimeline.js';
import { timelineBlocks } from '../vendor/metacode/src/collaboration/timelineModel.js';
import { groupReplyText } from '../vendor/metacode/server/tasks/groupReplyPreview.js';
import type { TaskCollaboration } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';

function fixture() {
  const turn={id:'turn',sessionId:'a',mutationId:'request',workItemId:'work',instructionId:'question',state:'sent',submittedAt:'2026-12-10T12:00:01Z'};
  const item={id:'work',state:'running',participation:{phase:'speak'}};
  const activity={id:'exchange',turns:[turn],work:{items:[item],conversation:{participation:{schemaVersion:4}}}};
  const state={schemaVersion:1,taskContextId:'task',participants:[{sessionId:'a',label:'A'}],decisions:[],instructions:[{id:'question',text:'say hello',createdAt:'2026-12-10T12:00:00Z',visibility:'group',references:[],deliveries:[]}],conversation:{exchanges:[activity]}} as unknown as TaskCollaboration;
  const session={id:'a',messages:[{id:'input',role:'user',text:'request',createdAt:'2026-12-10T12:00:01Z',payload:{clientMutationId:'request'}},
    {id:'native-live',role:'assistant',text:'你好。<team_up',createdAt:'2026-12-10T12:00:02Z',payload:{transient:true}}]} as Session;
  return {state,session,turn,item};
}

test('live public speech has one stable preview, never completion evidence or peer context',()=>{
  const {state,session,turn}=fixture();
  let rows=collaborationTimelineEntries(state,[session]);
  const preview=rows.find(e=>e.presentation?.kind==='preview')!;
  assert.equal(preview.message?.text,'你好。');assert.equal(preview.presentation?.settled,false);
  assert.equal(collaborationAgentResults(state,session).length,0);
  assert.doesNotMatch(renderPublicCollaborationContext(state,[session],'b'),/你好/);
  session.messages[1].text='你好。我们来聊一聊。<team_update>{"done":true}';
  rows=collaborationTimelineEntries(state,[session]);
  assert.equal(rows.filter(e=>e.presentation?.kind==='preview').length,1);
  assert.equal(rows.find(e=>e.presentation?.kind==='preview')?.id,preview.id);
  const block=timelineBlocks(rows,[]).find(b=>b.entries[0].presentation?.kind==='preview')!;
  Object.assign(turn,{state:'done',reply:{id:'final',text:'你好。我们来聊一聊。',version:'v1'}});
  session.messages.splice(1,1,{...session.messages[1],id:'final',payload:{},sourceId:'native:final',eventType:'assistant',text:'你好。我们来聊一聊。<team_update>{"done":true}'});
  session.messages.push({id:'terminal',role:'event',text:'done',eventType:'turn.completed',createdAt:'2026-12-10T12:00:03Z'});
  const hidden:string[]=[];rows=collaborationTimelineEntries(state,[session],hidden);
  assert.equal(rows.filter(e=>e.presentation?.kind==='preview').length,0);assert.ok(hidden.includes(preview.id));
  assert.equal(timelineBlocks(rows,[]).find(b=>b.entries[0].presentation?.kind==='reply')?.id,block.id,'settlement replaces the same visual row');
  assert.equal(collaborationAgentResults(state,session).length,1);assert.match(renderPublicCollaborationContext(state,[session],'b'),/我们来聊一聊/);
});

test('private routing, protocol-only output and tool commentary never become speech previews',()=>{
  const {state,session,item}=fixture();
  item.participation.phase='observe';assert.ok(!collaborationTimelineEntries(state,[session]).some(e=>e.presentation?.kind==='preview'));
  item.participation.phase='speak';session.messages[1].text='<team_update>{"dialogue":{"participation":"pass"}}';
  assert.ok(!collaborationTimelineEntries(state,[session]).some(e=>e.presentation?.kind==='preview'));
  session.messages[1].text='tool commentary';session.messages[1].payload={phase:'commentary'};
  assert.ok(!collaborationTimelineEntries(state,[session]).some(e=>e.presentation?.kind==='preview'));
  session.messages[1].payload={};(state.conversation!.exchanges[0].work!.conversation!.participation! as {schemaVersion:number}).schemaVersion=3;
  assert.ok(!collaborationTimelineEntries(state,[session]).some(e=>e.presentation?.kind==='preview'),'old protocol keeps its original semantics');
});

test('streaming control prefixes are held without stripping ordinary angle-bracket prose',()=>{
  for(const tag of ['<team_update>','<team_decision>','<team_finish/>'])for(let n=1;n<=tag.length;n++)assert.equal(groupReplyText('正文。'+tag.slice(0,n)),'正文。');
  assert.equal(groupReplyText('比较 < 3 和 <div>。'),'比较 < 3 和 <div>。');
});
