import test from 'node:test';
import assert from 'node:assert/strict';
import { Session as NativeSession, SessionId, pluginRecordOf } from '@deepseek-ai/dsh-session';
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title';
import { PRESENCE_RECORD, presenceProjection, presentSession } from '../../dsh-session-presence/src/presence.js';
import { NativeDirectory, managedNativeTitle, rememberGeneration } from '../src/host/native-directory.js';
import { Repository } from '../src/host/repository.js';
import { ToolGrants, intersectTurnAccess, noTurnAccess, turnDenial, turnAllowsTool, turnCapabilities, turnCapabilityContext } from '../src/bridge/dsh/permission-policy.js';
import { registerTeamExecutionPolicy } from '../vendor/metacode/server/providers/teamPolicy.js';
import { validateWorkNeeds } from '../vendor/metacode/server/tasks/groupCapabilities.js';
import type { TeamActivity } from '../vendor/metacode/server/tasks/teamActivity.js';
import type { TeamWorkItem } from '../vendor/metacode/server/tasks/teamWork.js';
import { teamReplyTools, teamInputPermission } from '../vendor/metacode/server/tasks/teamPermissions.js';
import type { TaskCollaboration } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import type { MemberRecord, RoomRecord } from '../src/shared/contracts.js';
import type { Context } from '@deepseek-ai/cordis';

test('formal web capability is independent of saved grants and private participation',()=>{
  const state={taskContextId:'task',participants:[{sessionId:'m',permission:'full'}],instructions:[{id:'q',deliveries:[{sessionId:'m',turnId:'direct'}]}],activities:[{turns:[{sessionId:'m',mutationId:'observe',kind:'work',workItemId:'ob'},{sessionId:'m',mutationId:'speak',kind:'work',workItemId:'sp'},{sessionId:'m',mutationId:'execute',kind:'work',workItemId:'ex'}],work:{items:[{id:'ob',access:'reply',participation:{phase:'observe'}},{id:'sp',access:'reply',participation:{phase:'speak'}},{id:'ex',access:'execute'}]}}]} as unknown as TaskCollaboration;
  assert.equal(teamReplyTools(state,'m','direct'),'web');assert.equal(teamInputPermission(state,'m','direct'),'reply');
  assert.equal(teamReplyTools(state,'m','observe'),'none');assert.equal(teamReplyTools(state,'m','speak'),'web');
  assert.equal(teamInputPermission(state,'m','execute'),'full');assert.equal(teamReplyTools(state,'m','execute'),'none');
  assert.equal(teamReplyTools(state,'m','unknown'),'none');assert.equal(state.participants[0].permission,'full');
});

test('native tool presentation and execution share the web/read/write boundary',()=>{
  const web={...noTurnAccess,replyTools:'web' as const},read={permission:'approve' as const,replyTools:'none' as const,workspaceAccess:'read' as const};
  for(const name of ['web_search','web_fetch'])assert.ok(turnAllowsTool(web,name));
  for(const name of ['read','bash','mcp.web_search','write','spawn_teammate'])assert.equal(turnAllowsTool(web,name),false,name);
  for(const name of ['read','read_image','glob','grep','web_fetch'])assert.ok(turnAllowsTool(read,name),name);
  for(const name of ['bash','write','edit','run_code','mcp.read','send_message'])assert.equal(turnAllowsTool(read,name),false,name);
  const grants=new ToolGrants(),call={name:'read'};
  assert.ok(grants.denial('approve',call,read));grants.approve(call);assert.equal(grants.denial('approve',call,read),undefined);
  assert.ok(grants.denial('approve',{name:'read'},read));assert.equal(grants.denial('reply',{name:'web_search'},web),undefined);
  assert.deepEqual(intersectTurnAccess(read,web),{permission:'reply',replyTools:'none',workspaceAccess:'none'});
});

test('native team delivery attempts stay denied with the actual text handoff instruction',()=>{
  const grants=new ToolGrants();
  for(const permission of ['reply','approve','full'] as const) {
    const access={permission,replyTools:'web' as const,workspaceAccess:'write' as const};
    for(const name of ['team_update','team.send_message','send_message','spawn_teammate']) {
      const call={name};grants.approve(call);
      assert.equal(turnAllowsTool(access,name),false);
      assert.match(turnDenial(access,name)!,/不是可调用工具/);
      assert.match(grants.denial(permission,call,access)!,/最终回答文本/);
    }
  }
  assert.match(turnDenial(noTurnAccess,'bash')!,/项目操作须交接/);
});

test('planning, model facts and native guard agree on actual capabilities without elevating read',()=>{
  const installed=['read','glob','bash','write','web_fetch','spawn_teammate'];
  registerTeamExecutionPolicy('capability-test',{id:'test',transport:'native',permissions:['reply','approve','full'],
    capabilities:(_id,permission,workspaceAccess)=>turnCapabilities({permission,workspaceAccess,replyTools:'web'},installed)});
  const activity={members:[{sessionId:'m',label:'成员',engine:'capability-test'}],work:{conversation:{participation:{schemaVersion:5}}}} as unknown as TeamActivity;
  const participants=[{sessionId:'m',permission:'full' as const,label:'成员',writeScope:[]}];
  const item={sessionId:'m',access:'execute',workspaceAccess:'read',needs:['run-commands']} as TeamWorkItem;
  assert.throws(()=>validateWorkNeeds(activity,item,participants),/不提供 run-commands/);
  assert.equal(item.workspaceAccess,'read');
  item.workspaceAccess='write';assert.doesNotThrow(()=>validateWorkNeeds(activity,item,participants));
  assert.throws(()=>validateWorkNeeds(activity,item,[{...participants[0],permission:'reply'}]),/不提供/);
  const access={permission:'full' as const,workspaceAccess:'read' as const,replyTools:'web' as const};
  assert.deepEqual(turnCapabilities(access,installed).tools,installed.filter(name=>turnAllowsTool(access,name)));
  assert.deepEqual(turnCapabilities(access,installed).abilities,['network','read-files']);
  assert.deepEqual(turnCapabilities({...access,workspaceAccess:'write'},['read']).abilities,['read-files'],'advertising full does not invent bash');
});

test('capability context separates current tools from executable saved grants and refreshes revocations',()=>{
  const installed=['web_search','read','bash','write','spawn_teammate'];
  const access={...noTurnAccess,replyTools:'web' as const};
  const full=turnCapabilityContext(access,installed,'full',['web_search']);
  const current=JSON.parse(full.split('：')[1].split('。')[0]);
  assert.deepEqual(current.tools,['web_search']);assert.deepEqual(current.abilities,['network']);
  const future=JSON.parse(full.split('按资源为：')[1].split('。')[0]);
  assert.deepEqual(future.read.abilities,['network','read-files']);
  assert.ok(future.write.abilities.includes('run-commands'));
  assert.equal(turnAllowsTool(access,'bash'),false,'facts do not alter the current turn grant');
  const revoked=turnCapabilityContext(access,installed,'reply');
  const after=JSON.parse(revoked.split('按资源为：')[1].split('。')[0]);
  assert.deepEqual(after.write.abilities,['network']);
});

test('actual execution context uses current tools without another handoff or broader future grants',()=>{
  const installed=['read','bash','write','web_search','spawn_teammate'];
  for(const permission of ['approve','full'] as const) {
    const access={permission,workspaceAccess:'read' as const,replyTools:'none' as const};
    const text=turnCapabilityContext(access,installed,'full');
    const current=JSON.parse(text.split('：')[1].split('。')[0]);
    assert.deepEqual(current.tools,['read','web_search']);
    assert.equal(current.approval,permission==='approve'?'each-call':'saved-grant');
    assert.match(text,/本回合已经进入实际执行/);
    assert.doesNotMatch(text,/后续execute可申请|项目操作须交接execute/);
    assert.equal(turnAllowsTool(access,'bash'),false,'a concise execution context does not elevate a read-only turn');
  }
});

test('cold native directory persists presence/title without any user turn or Agent',async()=>{
  const repo=new Repository(':memory:'),native=NativeSession.create(SessionId('native'));
  const room:RoomRecord={id:'room',taskId:'task',title:'项目讨论',root:'/project',anchorId:'m',memberIds:['m'],hostSessionId:'native',createdAt:new Date(1).toISOString()};repo.saveRoom(room);
  let log=[...native.snapshotEvents()],writes=0,observations=0,snapshots=0;
  const ctx={get:(key:string)=>key==='sessionProjectionCache'?{coldSnapshot:()=>{snapshots++;}}:undefined,sessions:{get:()=>undefined,messageProjections:[]},sessionPersistence:{open:async()=>({id:native.id,header:native.header,inheritedEventCount:native.inheritedEventCount,read:async()=>({events:log,eventState:'detached'}),append:async(events:typeof log)=>{writes++;log.push(...events);},flush:async()=>{},close:async()=>{}})},sessionQuery:{observeSession:async()=>{observations++;return {[Symbol.dispose](){}};}}} as unknown as Context;
  try {
    const directory=new NativeDirectory(ctx,repo,()=> '小皮');await directory.room(room);
    assert.equal(foldSessionTitle(log)?.title,'项目讨论');assert.ok(log.some(e=>pluginRecordOf(e)?.type===PRESENCE_RECORD));
    assert.ok(log.every(e=>e.type!=='turn/start'&&e.type!=='user/message'));
    let presence=null;for(const event of log)presence=presenceProjection.apply(presence,event);
    const row=presentSession({blank:true,updatedAt:0,projections:{values:{sessionListPresence:presence}}});assert.equal(row.blank,false);
    await directory.room(room);assert.equal(writes,1,'unchanged metadata does not append constructor or plugin records');assert.equal(observations,1);assert.equal(snapshots,1);
    room.title='设计讨论';await directory.room(room);assert.equal(foldSessionTitle(log)?.title,'设计讨论');
    assert.equal(managedNativeTitle('我自己命名','设计讨论','新群名'),undefined);
  }finally{repo.close();}
});

test('native generation history retains stable logical ownership',()=>{
  const member={id:'m',nativeSessionId:'old',generation:2,view:{createdAt:'2026-12-10'},managedTitle:'群 · 小皮'} as MemberRecord;
  const old=rememberGeneration(member);assert.equal(old.generation,2);assert.equal(rememberGeneration(member),old);assert.equal(member.nativeHistory?.length,1);
  member.nativeSessionId='new';member.generation++;assert.equal(member.id,'m');assert.equal(member.nativeHistory?.[0].sessionId,'old');
});

test('historical transcript uses cold inspection and leaves archive and execution untouched',async()=>{
  const repo=new Repository(':memory:');
  const room={id:'room',title:'群',hostSessionId:'host'} as RoomRecord;
  const member={id:'m',roomId:'room',nativeSessionId:'current',generation:1,nativeHistory:[{sessionId:'old',generation:0,createdAt:'2026-12-10'}]} as MemberRecord;
  repo.rooms.set(room.id,room);repo.members.set(member.id,member);
  let inspections=0;
  const ctx={sessionController:{inspect:async(id:string)=>{assert.equal(id,'old');inspections++;return {events:[{type:'assistant/message',seq:1,time:0,data:{message:{id:'answer',content:[{type:'text',text:'历史回答'}]}}}]};}}} as unknown as Context;
  try {
    const directory=new NativeDirectory(ctx,repo,()=> '小皮');
    const transcript=await directory.transcript('old');assert.equal(transcript.generation,0);assert.equal(transcript.messages[0].text,'历史回答');
    await assert.rejects(directory.transcript('host'),/成员会话/);await assert.rejects(directory.transcript('unrelated'),/成员会话/);
    assert.equal(inspections,1);assert.equal(member.nativeHistory?.length,1);
  }finally{repo.close();}
});
