import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Repository } from '../src/host/repository.js';
import { decodeModel, modelRoute, normalizeModelConfiguration, type MemberRecord } from '../src/shared/contracts.js';

test('valid API model routes match UI option values without changing model or reasoning',()=>{
  const fallback={provider:'account',model:'default',reasoningEffort:'high'};
  const configuration={model:'[ "provider", "model" ]',reasoningValue:'low'};
  const normalized=normalizeModelConfiguration(configuration);
  assert.equal(normalized.model,modelRoute({provider:'provider',model:'model'}));
  assert.deepEqual(decodeModel(normalized,fallback),decodeModel(configuration,fallback));
  assert.equal(configuration.model,'[ "provider", "model" ]','caller configuration is not mutated');
  assert.deepEqual(normalizeModelConfiguration({}),{},'following-account configuration stays unpinned');
  assert.deepEqual(decodeModel({},fallback),fallback);
  assert.deepEqual(decodeModel({model:modelRoute({provider:'peer',model:'other'})},fallback),{provider:'peer',model:'other'},'account reasoning cannot leak to a different route');
});

test('malformed model routes cannot become a following-account selection',()=>{
  for(const model of ['not-json','["one"]','["", "model"]','["p",3]','{}','null']) {
    assert.throws(()=>normalizeModelConfiguration({model}),/模型标识无效/);
    assert.throws(()=>decodeModel({model},{provider:'p',model:'m'}),/模型标识无效/);
  }
});

test('legacy routes normalize across persistence while invalid peers remain explicitly invalid',()=>{
  const directory=mkdtempSync(join(tmpdir(),'multichat-model-')),file=join(directory,'test.sqlite');
  const member=(id:string,model?:string)=>({id,configuration:{...(model?{model}:{}),reasoningValue:'low'},view:{messages:[],memberConfiguration:{...(model?{model}:{}),reasoningValue:'low'}}}) as unknown as MemberRecord;
  let repo=new Repository(file);
  try {
    const legacy=member('legacy','[ "p", "m" ]');
    repo.db.prepare('INSERT INTO multichat_members VALUES (?,?)').run(legacy.id,JSON.stringify(legacy));
    repo.saveMember(member('invalid','{bad-json'));
    repo.saveMember(member('following'));
    repo.close();repo=new Repository(file);
    const restored=repo.members.get('legacy')!;
    assert.equal(restored.configuration.model,'["p","m"]');
    assert.equal(restored.view.memberConfiguration?.model,restored.configuration.model);
    assert.equal(repo.members.get('invalid')!.configuration.model,'{bad-json');
    assert.throws(()=>decodeModel(repo.members.get('invalid')!.configuration,{provider:'p',model:'m'}),/无效/);
    assert.equal(repo.members.get('following')!.configuration.model,undefined);
    repo.saveAll();
    const saved=JSON.parse((repo.db.prepare('SELECT json FROM multichat_members WHERE id=?').get('legacy') as {json:string}).json);
    assert.equal(saved.view.memberConfiguration.model,'["p","m"]');
  } finally {repo.close();rmSync(directory,{recursive:true,force:true});}
});
