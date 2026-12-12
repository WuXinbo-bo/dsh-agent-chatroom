import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Context} from '@deepseek-ai/cordis';
import {MultiChatService} from '../src/host/service.js';
import type {MemberRecord} from '../src/shared/contracts.js';

test('necessary recovery is bounded, precedes scheduling, and does not wait for idle directory work',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'multichat-recovery-performance-'));
  const service=new MultiChatService({} as Context,directory);
  const inspected:string[]=[],release:Array<()=>void>=[];
  let active=0,peak=0,recovered=false,migrating=false,finishMigration!:()=>void;
  const internals=service as unknown as {scheduler:{recoverEdits:()=>Promise<void>;recover:()=>void;tick:()=>Promise<void>}};
  internals.scheduler={recoverEdits:async()=>{},recover:()=>{assert.equal(active,0);assert.equal(inspected.length,4);recovered=true;},tick:async()=>{assert.equal(recovered,true);}};
  service.repo.rooms.set('room',{id:'room'} as never);
  for(const [id,status,pending,unknown,nativeState] of [
    ['running','running',false,false,'persisted'],['approval','paused',true,false,'persisted'],
    ['unknown','idle',false,true,'persisted'],['running2','running',false,false,'persisted'],
    ['idle','idle',false,false,'persisted'],['new','idle',false,false,'new'],
  ] as const){
    const member={id,roomId:'room',nativeState,view:{id,status,messages:[],pendingInputs:pending?[{id:'approval'}]:[]}} as unknown as MemberRecord;
    service.repo.members.set(id,member);
    if(unknown)service.repo.unresolved=entry=>entry.id==='unknown'?[{} as never]:[];
  }
  service.runtime.refresh=async member=>{inspected.push(member.id);active++;peak=Math.max(peak,active);await new Promise<void>(resolve=>release.push(resolve));active--;};
  service.native.migrate=async()=>{migrating=true;await new Promise<void>(resolve=>{finishMigration=resolve;});};
  try{
    const starting=service.start();
    assert.deepEqual(inspected,['running','approval']);assert.equal(recovered,false);
    release.splice(0).forEach(resolve=>resolve());
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.deepEqual(inspected,['running','approval','unknown','running2']);assert.equal(recovered,false);
    release.splice(0).forEach(resolve=>resolve());await starting;
    assert.equal(peak,2);assert.equal(recovered,true);assert.equal(migrating,true);
    assert.equal(service.recovery.state,'ready');assert.equal(service.recovery.remaining,0);
    assert.equal(service.recovery.directoryPending,true,'readiness does not wait for idle metadata');
  }finally{
    release.splice(0).forEach(resolve=>resolve());finishMigration?.();await service.dispose();rmSync(directory,{recursive:true,force:true});
  }
});
