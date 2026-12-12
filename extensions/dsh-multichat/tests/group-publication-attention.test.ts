import assert from 'node:assert/strict';
import test from 'node:test';
import {publicationAttention} from '../vendor/metacode/server/tasks/groupChatAudience.js';
import type {TeamActivity,TeamTurn} from '../vendor/metacode/server/tasks/teamActivity.js';

function fixture() {
  function publish(id:string,sessionId:string,text:string) {
    return {id,sessionId,state:'done',workItemId:`work-${id}`,reply:{id,text}} as TeamTurn;
  }
  const earlier=publish('old','a','试试感应灯');
  const same=publish('same','a',' 试试感应灯 ');
  const newDetail=publish('detail','a','试试感应灯，延迟设成两分钟');
  const newAuthor=publish('other-author','c','试试感应灯');
  const invite=publish('invite','a','试试感应灯');
  const published=[earlier,same,newDetail,newAuthor,invite];
  const reader={sessionId:'b',state:'done',submittedAt:'2026-12-12T00:00:00Z',workItemId:'read',inputContextEvidence:['old']};
  const pass={optional:true,phase:'speak',proposal:{decision:'pass'}};
  const a={turns:[...published,reader],work:{items:[{id:'read',sessionId:'b',state:'done',participation:pass},
    {id:invite.workItemId,participation:{invitedPeers:['b']}}],conversation:{participation:{routing:{state:'applied',members:['a','b','c']}}}}} as unknown as TeamActivity;
  return {a,published,pass};
}

test('a pass suppresses a repeat already read from the same author but preserves new material and explicit invitations',()=>{
  const {a,published,pass}=fixture();
  assert.deepEqual(publicationAttention(a,'b',published,false).unread,['detail','other-author','invite']);
  assert.deepEqual(publicationAttention(a,'b',published,true).unread,['same','detail','other-author','invite']);
  pass.proposal.decision='defer';
  assert.deepEqual(publicationAttention(a,'b',published,false).unread,['same','detail','other-author','invite']);
});
