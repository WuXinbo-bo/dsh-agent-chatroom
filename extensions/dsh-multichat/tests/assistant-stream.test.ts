import test from 'node:test';
import assert from 'node:assert/strict';
import { AssistantStreamProjection } from '../src/bridge/dsh/assistant-stream.js';
import { projectDshEvents } from '../src/bridge/dsh/event-projection.js';
import { Repository } from '../src/host/repository.js';
import { BlockAssembler } from '../../../app/node_modules/@deepseek-ai/dsh-llm/lib/types/assembler.js';
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent';
import type { MemberRecord } from '../src/shared/contracts.js';

const frame=(value:unknown)=>value as AssistantStreamFrame;
test('live chunks are replaced by the exact durable settlement without duplicate answers',()=>{
  const live=new AssistantStreamProjection(()=>new BlockAssembler());
  live.handle(frame({type:'start',attemptId:'attempt',turn:1,step:1,revision:1}));
  live.handle(frame({type:'chunk',attemptId:'attempt',index:0,time:1,revision:2,chunk:{type:'text-delta',index:0,text:'正在检查'}}));
  live.handle(frame({type:'chunk',attemptId:'attempt',index:0,time:1,revision:2,chunk:{type:'text-delta',index:0,text:'重复'}}));
  assert.equal(projectDshEvents([live.event('native')!],'native').at(-1)?.text,'正在检查');
  live.settle({type:'assistant/message',seq:4,time:4,data:{turn:1,step:2}});
  assert.ok(live.event('native'),'other steps cannot retire this attempt');
  live.settle({type:'assistant/message',seq:5,time:5,data:{turn:1,step:1}});
  assert.equal(live.event('native'),undefined);
});

test('a background ledger save cannot persist transient stream messages',()=>{
  const repo=new Repository(':memory:');
  try {
    const member={id:'member',view:{messages:[{id:'durable',payload:{}},{id:'live',payload:{transient:true}}]}} as unknown as MemberRecord;
    repo.saveMember(member);repo.saveAll();
    assert.equal(repo.members.get('member')?.view.messages.length,2,'the UI retains its live view');
    const row=repo.db.prepare('SELECT json FROM multichat_members WHERE id=?').get('member') as {json:string};
    assert.deepEqual(JSON.parse(row.json).view.messages.map((m:{id:string})=>m.id),['durable']);
  } finally {repo.close();}
});
