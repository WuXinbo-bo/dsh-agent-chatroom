import assert from 'node:assert/strict';
import test from 'node:test';
import type {Context} from '@deepseek-ai/cordis';
import {NativeWorkspaces} from '../src/host/native-workspaces.js';
import {Repository} from '../src/host/repository.js';
import type {MemberRecord,RoomRecord} from '../src/shared/contracts.js';
import {NativeDirectory} from '../src/host/native-directory.js';

function fixture(){
  const repo=new Repository(':memory:');
  const attached:string[]=[],sessions:string[]=['host'];
  const workspace={id:'native-workspace',path:'/project',sessionIds:sessions,attachSession:async(id:string)=>{if(id==='bad')throw Error('header cwd mismatch');attached.push(id);sessions.push(id);}};
  const registry={list:()=>[workspace],get:(id:string)=>id===workspace.id?workspace:undefined,resolveByPath:async(root:string)=>{if(root==='/missing')throw Error('ENOENT');return root===workspace.path?workspace:undefined;}};
  const bridge=new NativeWorkspaces({workspaceRegistry:registry} as unknown as Context,repo);
  const room={id:'room',root:'/project',hostSessionId:'host',memberIds:[]} as unknown as RoomRecord;repo.saveRoom(room);
  const member=(id:string)=>({id,roomId:room.id,nativeSessionId:id,nativeState:'persisted',view:{messages:[]}} as unknown as MemberRecord);
  return {repo,bridge,room,member,attached,workspace};
}

test('native workspace is inherited and persistent members attach once without creating agents',async()=>{
  const f=fixture();try{
    assert.equal(await f.bridge.creation('/project','host'),f.workspace.id);
    await f.bridge.room(f.room);await f.bridge.member(f.member('member'));await f.bridge.member(f.member('member'));
    assert.equal(f.room.nativeWorkspaceId,f.workspace.id);assert.deepEqual(f.attached,['member']);assert.equal(f.room.workspaceRegistration?.state,'attached');
    const next={...f.member('member2'),nativeState:'new' as const};await f.bridge.member(next);assert.deepEqual(f.attached,['member']);
    const restored=new NativeWorkspaces({workspaceRegistry:{list:()=>[f.workspace],get:()=>f.workspace}} as unknown as Context,f.repo);
    await restored.member(f.member('member'));assert.deepEqual(f.attached,['member']);
  }finally{f.repo.close();}
});
test('internal workspace ids and incompatible directories cannot be treated as native membership',async()=>{
  const f=fixture();try{
    await assert.rejects(f.bridge.creation('/project',undefined,'workspace-imported'),/不存在/);
    await assert.rejects(f.bridge.creation('/other','host'),/不一致/);
    delete f.room.hostSessionId;f.room.root='/unregistered';await f.bridge.room(f.room);
    assert.equal(f.room.workspaceRegistration?.state,'unassigned');assert.equal(f.room.nativeWorkspaceId,undefined);
    f.room.root='/missing';await f.bridge.room(f.room);assert.equal(f.room.workspaceRegistration?.state,'unavailable');assert.deepEqual(f.attached,[]);
  }finally{f.repo.close();}
});
test('one successful registration cannot hide another member failure; retry repairs only its issue',async()=>{
  const f=fixture();try{
    await f.bridge.member(f.member('bad'));await f.bridge.member(f.member('good'));
    assert.equal(f.room.workspaceRegistration?.state,'unavailable');assert.equal(f.room.workspaceRegistration?.issues?.[0].sessionId,'bad');
    f.workspace.attachSession=async id=>{f.attached.push(id);f.workspace.sessionIds.push(id);};
    await f.bridge.member(f.member('bad'));assert.equal(f.room.workspaceRegistration?.state,'attached');assert.equal(f.room.workspaceRegistration?.issues,undefined);
  }finally{f.repo.close();}
});
test('sidebar directory reads persisted member labels without reopening conversation ledgers',()=>{
  const f=fixture();try{
    const member={...f.member('member'),directoryLabel:'小皮',nativeHistory:[{sessionId:'old',generation:0,createdAt:'now'}]};f.repo.saveMember(member);f.room.memberIds=[member.id];f.repo.saveRoom(f.room);
    let labelReads=0;
    const directory=new NativeDirectory({} as Context,f.repo,()=>{labelReads++;return 'fallback';});
    for(let i=0;i<3;i++){const tree=directory.tree();assert.equal(tree.groups[0].children[0].title,'小皮');assert.deepEqual(tree.hiddenSessionIds,['old']);}
    assert.equal(labelReads,0);
  }finally{f.repo.close();}
});

test('current and historical member sessions take precedence over conflicting group entry sessions', () => {
  const f = fixture();
  try {
    const member = {...f.member('member'), directoryLabel:'小皮', generation:2,
      nativeHistory:[{sessionId:'old', generation:1, createdAt:'now'}]};
    f.repo.saveMember(member);
    f.repo.saveRoom({...f.room, id:'current-conflict', title:'重复入口', hostSessionId:'member'});
    f.repo.saveRoom({...f.room, id:'history-conflict', title:'历史入口', hostSessionId:'old'});
    const directory = new NativeDirectory({} as Context, f.repo, () => 'fallback');

    assert.equal(directory.ownership('host')?.kind, 'room');
    assert.equal(directory.ownership('member')?.kind, 'member');
    assert.equal(directory.ownership('old')?.kind, 'history');
    assert.equal(directory.ownership('old')?.room?.id, f.room.id);
    assert.equal(directory.ownership('new-session'), undefined);
    assert.deepEqual(directory.ownershipConflicts().map(conflict => conflict.hostRoomId), ['current-conflict','history-conflict']);
    assert.equal(f.repo.rooms.get('history-conflict')?.hostSessionId, 'old');
  } finally {
    f.repo.close();
  }
});
