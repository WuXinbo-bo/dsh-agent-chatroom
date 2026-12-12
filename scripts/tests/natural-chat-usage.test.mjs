import assert from 'node:assert/strict';
import test from 'node:test';
import {analyzeNaturalUsage} from '../analyze-natural-chat-usage.mjs';

const event=(seq,type,data)=>({event:{seq,type,data}});
const input=(seq,id)=>event(seq,'user/message',{source:{kind:'dsh-multichat',requestId:id},content:[{type:'text',text:'自然消息'}]});
const response=(seq,id,usage)=>event(seq,'assistant/message',{turn:1,step:1,message:{id},usage});
const snapshot={conversation:{exchanges:[{id:'exchange',work:{items:[{id:'route',participation:{chatRouting:true}},{id:'read',participation:{optional:true,phase:'observe',proposal:{decision:'pass'},triggerIds:['peer-answer']}}]},turns:[
  {mutationId:'request',workItemId:'route'},{mutationId:'read-request',workItemId:'read',state:'done'},
]}]}};

test('usage attribution follows exact requests and deduplicates overlapping pages and updated assistant records',()=>{
  const records=[event(0,'turn/start',{turn:1}),input(1,'request'),response(2,'answer',{inputTokens:5,outputTokens:1}),response(3,'answer',{inputTokens:8,cacheReadTokens:12,outputTokens:2,totalTokens:22})];
  const result=analyzeNaturalUsage([{session:{sessionId:'member-native'},pages:[{records},{records:[records[2],records[3]]}]}],[snapshot]);
  assert.equal(result.calls,1);assert.equal(result.usageReported,1);assert.equal(result.unclassified,0);
  assert.deepEqual(result.tokens,{uncachedInputTokens:8,cacheReadTokens:12,cacheWriteTokens:0,outputTokens:2,totalTokens:22});
  assert.equal(result.categories.reception.calls,1);assert.equal(result.observations[0].currentInputCharacters,4);
});

test('optional reading, connection checks, unknown requests and missing usage are reported separately',()=>{
  const native=(sessionId,id,usage)=>({session:{sessionId},pages:[{records:[event(0,'turn/start',{turn:1}),input(1,id),response(2,'answer',usage)]}]});
  const result=analyzeNaturalUsage([native('member','read-request',{inputTokens:3,outputTokens:2}),native('multichat-check-owned','check',{inputTokens:4,outputTokens:1}),native('other','unknown')],[snapshot]);
  assert.equal(result.calls,3);assert.equal(result.usageReported,2);assert.equal(result.unclassified,1);
  assert.equal(result.categories['optional-reading'].calls,1);assert.equal(result.categories['connection-check'].calls,1);
  assert.equal(result.categories.unclassified.usageReported,0);assert.equal(result.observations[2].tokens,null);
  assert.equal(result.tokens.totalTokens,10);
});

test('first native text excludes reasoning and uses the timestamp of the first nonblank fragment',()=>{
  const responseWithStream = response(2,'answer',{inputTokens:5,outputTokens:1});
  responseWithStream.event.data.stream = [
    {type:'reasoning-chunks',time0:10,dt:[],texts:['internal']},
    {type:'text-chunks',time0:20,dt:[5,8],texts:['\n',' ','text']},
  ];
  const records = [event(0,'turn/start',{turn:1}),input(1,'request'),responseWithStream];
  const result = analyzeNaturalUsage([{session:{sessionId:'member'},pages:[{records}]}],[snapshot]);
  assert.equal(result.observations[0].firstTextAt,33);
});

test('optional public answers are contributions; pass and unresolved invitations remain distinct',()=>{
  const work={items:[
    {id:'answer',participation:{optional:true,phase:'speak'}},
    {id:'pass',participation:{optional:true,phase:'observe',proposal:{decision:'pass'},triggerIds:['actual-peer-answer']}},
    {id:'failed',participation:{optional:true,phase:'speak',triggerIds:['actual-peer-answer']}},
  ]};
  const turns=[
    {mutationId:'reply-request',workItemId:'answer',state:'done',reply:{text:'真实公开回答'}},
    {mutationId:'pass-request',workItemId:'pass',state:'done'},
    {mutationId:'failed-request',workItemId:'failed',state:'blocked'},
  ];
  const natives=turns.map((turn,index)=>({session:{sessionId:`member-${index}`},pages:[{records:[
    event(0,'turn/start',{turn:1}),input(1,turn.mutationId),response(2,`answer-${index}`,{inputTokens:3,outputTokens:1}),
  ]}]}));
  const result=analyzeNaturalUsage(natives,[{conversation:{exchanges:[{id:'exchange',work,turns}]}}]);
  assert.equal(result.categories['optional-public-contribution'].calls,1);
  assert.equal(result.categories['optional-reading'].calls,1);
  assert.equal(result.categories['optional-unresolved'].calls,1);
  assert.deepEqual(result.observations[0].optionalParticipation,{trigger:'initial-invitation',turnState:'done',publicReply:true});
  assert.deepEqual(result.observations[1].optionalParticipation,{trigger:'publication',turnState:'done',publicReply:false,decision:'pass'});
  assert.equal(result.observations[2].optionalParticipation.turnState,'blocked');
  assert.equal(result.tokens.totalTokens,12,'result attribution never changes official token totals');
});
