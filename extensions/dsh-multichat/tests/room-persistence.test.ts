import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Repository } from '../src/host/repository.js';
import { RoomPersistence, type RoomPlan } from '../src/host/room-persistence.js';
import { TaskContextStore } from '../vendor/metacode/server/tasks/context.js';
import { TaskCollaborationStore } from '../vendor/metacode/server/tasks/collaboration.js';
import { OWNER, type MemberRecord } from '../src/shared/contracts.js';

function plan():RoomPlan {
  const room={id:'room-1',taskId:'',anchorId:'a',root:tmpdir(),title:'恢复测试',createdAt:new Date().toISOString(),memberIds:['a','b']};
  return {kind:'room-plan',state:'prepared',digest:'same-input',workspaceId:'workspace',room,
    members:['a','b'].map(id=>({id,roomId:room.id,nativeSessionId:`native-${id}`,nativeState:'new',root:room.root,generation:0,configuration:{},permission:'reply',nativeEpoch:0,view:{id,workspaceId:'workspace',title:id,ownerUserId:OWNER,messages:[],scopeKind:'workspace',codexThreadId:null,engine:'dsh',engineSessionId:null,createdAt:room.createdAt,updatedAt:room.createdAt,usage:{input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0},pendingInputs:[],status:'idle',revision:0}} as MemberRecord)),
    ledger:{participants:['a','b'].map(id=>({sessionId:id,label:id,permission:'reply',writeScope:[]}))}};
}
for(const failure of ['prepared','context','member:a','member:b','ledger','published'])test(`room publication survives failure at ${failure} without duplicating identities`,()=>{
  const directory=mkdtempSync(join(tmpdir(),'multichat-publish-')),file=join(directory,'db.sqlite');
  let repo=new Repository(file);
  try {
    let contexts=new TaskContextStore(repo.db),collaboration=new TaskCollaborationStore(repo.db);
    const writer=new RoomPersistence(repo,contexts,collaboration,step=>{if(step===failure)throw new Error('injected failure');});
    assert.throws(()=>writer.commit('create:stable',plan()),/injected failure/);
    if(failure!=='published')assert.equal(repo.rooms.size,0);
    repo.close();repo=new Repository(file);contexts=new TaskContextStore(repo.db);collaboration=new TaskCollaborationStore(repo.db);
    const recovery=new RoomPersistence(repo,contexts,collaboration);recovery.recover();
    const room=recovery.commit('create:stable',plan());
    assert.equal(repo.rooms.size,1);assert.equal(repo.members.size,2);
    assert.equal(repo.members.get('a')!.nativeSessionId,'native-a');
    assert.equal(contexts.get(room.taskId,OWNER)!.executions.length,2);
    assert.equal(collaboration.get(room.taskId,room.root).participants.length,2);
    assert.equal(repo.operation<RoomPlan>('create:stable')!.state,'complete');
    assert.throws(()=>recovery.commit('create:stable',{...plan(),digest:'changed'}),/不一致/ );
    collaboration.update(room.taskId,room.root,undefined,s=>s.participants[0].label='renamed');
    recovery.commit('create:stable',plan());
    assert.equal(collaboration.get(room.taskId,room.root).participants[0].label,'renamed');
  }finally{repo.close();rmSync(directory,{recursive:true,force:true});}
});
