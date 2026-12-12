import assert from 'node:assert/strict';
import test from 'node:test';
import { projectDshEvents } from '../src/bridge/dsh/event-projection.js';
import { collaborationTimelineEntries,renderPublicCollaborationContext } from '../vendor/metacode/server/tasks/collaborationTimeline.js';
import { timelineBlocks } from '../vendor/metacode/src/collaboration/timelineModel.js';
import { workActivityLogs,workRecordSummary } from '../vendor/metacode/src/collaboration/workPresentation.js';
import { projectActivityLogs } from '../vendor/metacode/src/components/activityPresentation.js';
import type { TaskCollaboration } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import type { DshEvent } from '../src/shared/contracts.js';

function fixture(){
  let seq=0;
  const events:DshEvent[]=[];
  const add=(type:string,data:unknown)=>events.push({type,data,seq:seq++,time:1000+seq*1000});
  add('permission/preset',{preset:'workspace-write'});
  add('turn/start',{turn:1});
  add('user/message',{id:'input',source:{kind:'dsh-multichat',requestId:'delivery-1'},content:[{type:'text',text:'派发给模型的包装输入'}]});
  add('user/message',{id:'skills',source:{kind:'skill-catalog'},content:[{type:'text',text:'INTERNAL_CATALOG'}]});
  add('assistant/message',{turn:1,step:1,message:{id:'progress',content:[{type:'text',text:'先检查文件'},{type:'tool-call',id:'call',name:'bash',arguments:'{}'}]}});
  add('tool/call',{turn:1,step:1,callId:'call',name:'bash',arguments:JSON.stringify({command:'pwd',workdir:'/workspace',description:'检查工作目录'})});
  add('approval/asked',{toolName:'bash'});
  add('approval/decided',{outcome:'allowed-once'});
  add('job/registered',{id:'job'});
  add('job/settled',{id:'job'});
  add('tool/result',{turn:1,step:1,message:{toolCallId:'call',content:[{type:'text',text:'/workspace'}]},meta:{cwd:'/workspace'}});
  add('assistant/message',{turn:1,step:2,message:{id:'final',content:[{type:'text',text:'项目目录检查完成。'}]}});
  add('turn/end',{turn:1,reason:{kind:'completed'}});
  const state={schemaVersion:1,taskContextId:'task',executionRoot:'/workspace',revision:1,reviewed:{},participants:[{sessionId:'member',label:'成员 A',permission:'reply',writeScope:[]}],decisions:[],instructions:[{id:'instruction',responsePolicy:'each',text:'请检查项目',createdAt:new Date(500).toISOString(),references:[],visibility:'group',deliveries:[{sessionId:'member',turnId:'delivery-1',status:'delivered'}]}]} as unknown as TaskCollaboration;
  const messages=projectDshEvents(events,'native');
  return {state,messages,events,sessions:[{id:'member',title:'成员 A',messages}]};
}

test('DSH events use the real Meta-Code timeline and work-record pipeline',()=>{
  const f=fixture(),entries=collaborationTimelineEntries(f.state,f.sessions);
  assert.equal(entries.filter(e=>e.kind==='instruction').length,1);
  assert.equal(entries.filter(e=>e.message?.role==='user').length,0);
  const replies=entries.filter(e=>e.presentation?.kind==='reply');
  assert.deepEqual(replies.map(e=>e.message?.id),['final']);
  assert.equal(replies[0].visibility,'group');
  assert.equal(entries.find(e=>e.message?.id==='progress')?.presentation?.kind,'progress');
  const blocks=timelineBlocks(entries,[]),reply=blocks.find(b=>b.entries[0].message?.id==='final')!;
  assert.ok(reply.workEntries?.some(e=>e.message?.id==='progress'));
  const logs=workActivityLogs(reply.workEntries!);
  const visible=projectActivityLogs(logs,'completed');
  assert.equal(visible.filter(log=>log.category==='command').length,1,'call/result share a single activity identity');
  assert.equal(visible.filter(log=>log.category==='tool').length,0,'approvals and job bookkeeping are not extra tool executions');
  const command=visible.find(log=>log.category==='command')!;
  assert.equal(command.phase,'completed');
  assert.equal((command.detail as {command:string}).command,'pwd');
  assert.equal((command.detail as {output:string}).output,'/workspace');
  assert.match(workRecordSummary(logs,false),/运行 1 个命令/);
  assert.ok(!JSON.stringify(entries).includes('INTERNAL_CATALOG'));
  const context=renderPublicCollaborationContext(f.state,f.sessions,'other-member');
  assert.match(context,/项目目录检查完成/);
  assert.doesNotMatch(context,/先检查文件|派发给模型的包装输入|INTERNAL_CATALOG/);
});

test('an unfinished assistant step remains work until an actual terminal receipt',()=>{
  const f=fixture();
  const messages=projectDshEvents(f.events.slice(0,-1),'native');
  const entries=collaborationTimelineEntries(f.state,[{id:'member',messages}]);
  assert.equal(entries.filter(e=>e.presentation?.kind==='reply').length,0);
  assert.equal(entries.find(e=>e.message?.id==='final')?.presentation?.kind,'progress');
});

test('nested tool calls retain their own identity and failures remain inspectable',()=>{
  const messages=projectDshEvents([
    {seq:0,time:1,type:'turn/start',data:{turn:1}},
    {seq:1,time:2,type:'tool/ptc-dispatch-start',data:{subCallId:'child',parentCallId:'parent',name:'read',arguments:{path:'a.ts'}}},
    {seq:2,time:3,type:'tool/ptc-dispatch',data:{subCallId:'child',parentCallId:'parent',name:'read',arguments:{path:'a.ts'},isError:true,content:[{type:'text',text:'File missing'}]}},
  ],'native');
  const logs=projectActivityLogs(workActivityLogs(messages.map(message=>({id:message.id,createdAt:message.createdAt,kind:'message' as const,visibility:'group' as const,recipients:[],message}))),'completed');
  assert.equal(logs.length,1);assert.equal(logs[0].category,'read');assert.equal(logs[0].phase,'failed');
  assert.match(logs[0].text,/File missing/);
});
