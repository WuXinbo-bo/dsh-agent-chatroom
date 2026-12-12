import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { MemberPresetStore, registerMemberPresetRoutes } from '../src/host/member-presets.js';
import { dispatchExpress } from '../src/host/express-transport.js';
import { decodeModel } from '../src/shared/contracts.js';

const input={engine:'dsh',label:'小禾',permission:'approve',configuration:{model:JSON.stringify(['provider','model']),reasoningValue:'high',avatarId:'sprout'}};
test('presets persist across reopen, retain reasoning and appearance, and are isolated from another plugin database',()=>{
  const directory=mkdtempSync(join(tmpdir(),'dsh-member-presets-')),file=join(directory,'profile.sqlite');
  let db=new DatabaseSync(file);
  try{
    const store=new MemberPresetStore(db),saved=store.save(input);
    assert.deepEqual(store.list(),[saved]);
    const memberCopy=structuredClone(saved);memberCopy.configuration.reasoningValue='low';
    assert.equal(store.list()[0].configuration.reasoningValue,'high','editing one member cannot mutate its template');
    assert.deepEqual(decodeModel(saved.configuration,{provider:'other',model:'default',reasoningEffort:'low'}),{provider:'provider',model:'model',reasoningEffort:'high'});
    db.close();db=new DatabaseSync(file);
    const reopened=new MemberPresetStore(db);assert.deepEqual(reopened.list(),[saved]);
    const secondLibrary=new DatabaseSync(':memory:');try{assert.deepEqual(new MemberPresetStore(secondLibrary).list(),[]);}finally{secondLibrary.close();}
    const updated=reopened.save({...input,label:'小禾更新'},saved.id);assert.equal(updated.id,saved.id);assert.equal(updated.createdAt,saved.createdAt);
    assert.equal(reopened.list().length,1);reopened.remove(saved.id);assert.deepEqual(reopened.list(),[]);
    assert.throws(()=>reopened.save(input,saved.id),/已被移除/);
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
test('preset storage contains configuration only, never copies workspace, session or approval evidence',()=>{
  const db=new DatabaseSync(':memory:');try{
    const store=new MemberPresetStore(db),saved=store.save({...input,root:'/another/project',nativeSessionId:'prior-session',verificationId:'old-grant',configuration:{...input.configuration,token:'secret',workspaceAccess:'write'}});
    assert.deepEqual(Object.keys(saved).sort(),['configuration','createdAt','engine','id','label','permission','updatedAt']);
    assert.deepEqual(saved.configuration,input.configuration);
    assert.throws(()=>store.save({...input,permission:'bypass'}),/权限无效/);
    assert.throws(()=>store.save({...input,configuration:{model:'not-a-model-route'}}),/模型标识无效/);
  }finally{db.close();}
});
test('preset CRUD uses the authenticated plugin envelope without creating a room or native session',async()=>{
  const db=new DatabaseSync(':memory:'),app=express();app.use(express.json());registerMemberPresetRoutes(app,db);
  const path='/api/multichat/member-presets';
  try{
    const saved=await (await dispatchExpress(app,{path,method:'POST',body:input})).json();
    const listed=await (await dispatchExpress(app,{path})).json();assert.deepEqual(listed.presets,[saved]);
    const changed=await (await dispatchExpress(app,{path:`${path}/${saved.id}`,method:'PATCH',body:{...input,label:'更新'}})).json();assert.equal(changed.label,'更新');
    assert.equal((await dispatchExpress(app,{path:`${path}/${saved.id}`,method:'DELETE'})).status,200);
    assert.deepEqual((await (await dispatchExpress(app,{path})).json()).presets,[]);
    assert.equal((await dispatchExpress(app,{path,method:'POST',body:{...input,label:''}})).status,400);
  }finally{db.close();}
});
