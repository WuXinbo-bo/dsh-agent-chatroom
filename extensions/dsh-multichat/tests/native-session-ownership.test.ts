import test from 'node:test';
import assert from 'node:assert/strict';
import {Session,SessionId} from '@deepseek-ai/dsh-session';
import type {Context} from '@deepseek-ai/cordis';
import {DshRuntime} from '../src/bridge/dsh/runtime.js';
import {NativeDirectory} from '../src/host/native-directory.js';
import {Repository} from '../src/host/repository.js';
import type {MemberRecord,RoomRecord} from '../src/shared/contracts.js';
import type {Interactions} from '../src/bridge/dsh/interactions.js';

test('runtime publication and directory cold writes cannot compete for the same native writer', {timeout:3000},async()=>{
  const repo=new Repository(':memory:'),session=Session.create(SessionId('native'));
  let publish!:()=>void;const opening=new Promise<void>(r=>{publish=r;});
  let entered!:()=>void;const acquired=new Promise<void>(r=>{entered=r;});
  let live:Session|undefined,coldOpens=0,disposed=0;
  const agent={id:session.id,session,status:'idle',inbox:{nextStep:[],nextTurn:[],clear(){}},cancel(){},whenIdle:async()=>{}};
  const room={id:'room',hostSessionId:'native',title:'群',memberIds:['m'],createdAt:new Date().toISOString()} as RoomRecord;
  const member={id:'m',roomId:'room',nativeSessionId:'native',nativeState:'persisted',generation:0,configuration:{},view:{id:'m',messages:[],pendingInputs:[],status:'idle',revision:0}} as unknown as MemberRecord;
  repo.rooms.set('room',room);repo.members.set('m',member);
  const ctx={
    sessionController:{modelCatalog:async()=>({default:{provider:'p',model:'m'}}),inspect:async()=>({events:session.snapshotEvents()})},
    agents:{resume:async()=>{entered();await opening;live=session;return {agent,dispose:async()=>{disposed++;live=undefined;}};}},
    sessionPersistence:{open:async()=>{coldOpens++;throw Error('cold writer must not overlap Agent creation');}},
    sessions:{get:()=>live,flush:async()=>true},
    sessionTitle:{rename:(s:Session,title:string)=>s.append('session/title',{title,messageSeqs:[],source:{kind:'user'}})},
    sessionQuery:{observeSession:async()=>({[Symbol.dispose](){}})},get:()=>undefined,
  } as unknown as Context;
  const directory=new NativeDirectory(ctx,repo,()=> '成员');
  // nativeReady deliberately re-enters the directory after the publication gate.
  const runtime=new DshRuntime(ctx,repo,()=>{}, {cancel(){}} as unknown as Interactions,()=>'',()=>directory.room(room));
  try{
    const first=runtime.open(member);await acquired;
    const metadata=directory.room(room);await Promise.resolve();assert.equal(coldOpens,0);
    publish();await Promise.all([first,metadata]);
    assert.equal(coldOpens,0);assert.equal((await runtime.open(member)),agent);
    await runtime.detach(member);assert.equal(disposed,1);
  }finally{publish();await runtime.dispose();repo.close();}
});
