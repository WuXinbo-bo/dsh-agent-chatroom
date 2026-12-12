import assert from 'node:assert/strict';
import test from 'node:test';
import {memberGroupPresentation} from '../vendor/metacode/src/collaboration/teamActivityPresentation.js';
import {workRecordDisclosure} from '../vendor/metacode/src/collaboration/workPresentation.js';
import type {CollaborationSnapshot,CollaborationTimelineEntry} from '../vendor/metacode/server/tasks/collaborationTypes.js';

test('member label and indicator follow unfinished group work after a native call settles',()=>{
  const snapshot={activities:[],conversation:{exchanges:[{state:'running',kind:'work',createdAt:'2026-12-11',members:[{sessionId:'a'}],turns:[{sessionId:'a',state:'sent',kind:'work'}],work:{items:[]}}]}} as unknown as CollaborationSnapshot;
  assert.deepEqual(memberGroupPresentation(snapshot,{id:'a',status:'completed',needsAttention:null}),{state:'running',label:'正在工作'});
  assert.deepEqual(memberGroupPresentation(snapshot,{id:'a',status:'completed',needsAttention:'input'}),{state:'approval',label:'等待批准'});
  snapshot.conversation!.exchanges[0].state='completed';
  assert.deepEqual(memberGroupPresentation(snapshot,{id:'a',status:'completed',needsAttention:null}),{state:'idle',label:'待命'});
});

test('compact work records stay collapsed during work and respect explicit choices afterwards',()=>{
  const entries=[{id:'entry',createdAt:'2026-12-11',kind:'message',visibility:'group',recipients:['a'],sessionId:'a',presentation:{workGroupId:'work-a'}}] as unknown as CollaborationTimelineEntry[];
  const initial=workRecordDisclosure(entries,[],true,{},false);
  assert.equal(initial.open,false);
  assert.equal(workRecordDisclosure(entries,[],true,{[initial.key]:true},false).open,true);
  assert.equal(workRecordDisclosure(entries,[],false,{[initial.key]:true},false).open,true);
  assert.equal(workRecordDisclosure(entries,[],true,{[initial.key]:false},false).open,false);
});
