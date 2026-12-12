import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Repository } from '../src/host/repository.js';
import type { MemberRecord } from '../src/shared/contracts.js';
import { GroupEvents } from '../src/host/events.js';
import { ToolGrants, independentlySchedulesAgents } from '../src/bridge/dsh/permission-policy.js';

test('durable outbox preserves uncertainty, exact content and generation across restart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'multichat-recovery-')),file=join(dir,'private','ledger.sqlite');
  const member={id:'member-a',generation:0} as MemberRecord;
  let repo=new Repository(file);
  try {
    const intent=repo.prepare(member,'request-1','change a file','queue','approve');
    intent.state='submitting';repo.saveIntent(intent);repo.close();repo=new Repository(file);
    assert.equal(repo.prepare(member,'request-1','change a file','queue','approve').state,'submitting');
    assert.throws(()=>repo.prepare(member,'request-1','different content','queue','approve'),/不同内容/);
    assert.throws(()=>repo.prepare(member,'request-1','change a file','queue','full'),/不同内容/);
    member.generation=1;
    assert.equal(repo.prepare(member,'request-1','new epoch','queue','reply').state,'prepared');
    assert.equal(statSync(file).mode&0o777,0o600);
    assert.equal(statSync(join(dir,'private')).mode&0o777,0o700);
  }finally{repo.close();rmSync(dir,{recursive:true,force:true});}
});

test('group grants remain per-call and cannot authorize other schedulers',()=>{
  const grants=new ToolGrants(),first={name:'write_file'},other={name:'write_file'};
  assert.ok(grants.denial('approve',first));grants.approve(first);
  assert.equal(grants.denial('approve',first),undefined);
  assert.ok(grants.denial('approve',other));assert.ok(grants.denial('reply',first));
  for(const name of ['spawn_teammate','send_message','wait_agent','interrupt_agent','list_agents','team_task_update','subagent_fork','adapter.delegate']){
    assert.ok(independentlySchedulesAgents(name),name);assert.ok(grants.denial('full',{name}),name);
  }
  assert.equal(grants.denial('full',{name:'read_file'}),undefined);
});

test('prepared inputs survive restart as unfinished delivery with immutable capabilities',()=>{
  const repo=new Repository(':memory:'),member={id:'member',generation:0} as MemberRecord;
  try{
    repo.prepare(member,'request','hello','queue','reply',{replyTools:'none',workspaceAccess:'none'});
    assert.equal(repo.unresolved(member)[0].state,'prepared');
    assert.throws(()=>repo.prepare(member,'request','hello','queue','reply',{replyTools:'web',workspaceAccess:'none'}),/工具权限已变化/);
    const intent=repo.intent(member,'request')!;intent.state='accepted';repo.saveIntent(intent);
    assert.equal(repo.unresolved(member).length,0);
  }finally{repo.close();}
});

test('reconnect gaps use the original coordinator contract and advance the cursor',async()=>{
  const events=new GroupEvents();events.publish('session.changed',{sessionId:'a'});
  const response=events.response(new Request('http://localhost/api/multichat/events?after=1'));
  const reader=response.body!.getReader(),decoder=new TextDecoder();
  await reader.read();const ready=decoder.decode((await reader.read()).value);
  assert.match(ready,/"replayComplete":false/);assert.match(ready,/"latestEventId":\d+/);
  await reader.cancel();events.dispose();
});

test('slow or cancelled stream releases its queue without leaking listeners',async()=>{
  const events=new GroupEvents(1024),response=events.response(new Request('http://localhost/api/multichat/events'));
  // Deliberately do not consume the connection while publishing.
  for(let i=0;i<30;i++)events.publish('session.changed',{text:'x'.repeat(300)});
  const reader=response.body!.getReader();let total=0;
  for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;}
  assert.ok(total<=1024,`queued ${total} bytes`);
  const second=events.response(new Request('http://localhost/api/multichat/events'));
  await second.body!.cancel();events.publish('sessions.changed',{});events.dispose();
});

test('retired event publishers close existing streams and cannot accept new subscribers',async()=>{
  const events=new GroupEvents(),response=events.response(new Request('http://localhost/api/multichat/events'));
  const reader=response.body!.getReader();await reader.read();await reader.read();
  events.dispose();
  assert.equal((await reader.read()).done,true,'retirement ends the old connection rather than leaving healthy heartbeats');
  events.publish('session.changed',{sessionId:'late-native-drain'});
  assert.equal(events.response(new Request('http://localhost/api/multichat/events')).status,503);
  events.dispose();
});
