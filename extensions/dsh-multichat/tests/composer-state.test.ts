import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryPlan, finishComposer, temporaryComposer} from '../src/client/composer-state';
import type {GroupDraft} from '../vendor/metacode/src/collaboration/TaskGroupComposer';

const members=['小叶','小芽','成员 C'].map((label,i)=>({label,id:String(i),provider:'dsh'}));
const base:GroupDraft={text:'提问',visibility:'group',intent:'instruction',mode:'queue',recipients:null,refs:[],native:false,selected:['2']};
const plan=(text:string,patch:Partial<GroupDraft>={})=>deliveryPlan({...base,text,...patch},members);

test('explicit audiences accept Chinese delimiters, independent of reading filters',()=>{
  for(const separator of ['、','，','\n','；',' ']){
    const result=plan(`@小叶${separator}@小芽 检查一下`,{visibility:'private'});
    assert.equal(result.error,'');assert.deepEqual(result.recipients.sort(),['0','1']);
  }
  assert.deepEqual(plan('@成员 C 看看').recipients,['2']);
  assert.deepEqual(plan('普通消息').recipients,['0','1','2']);
  assert.deepEqual(plan('a@example.com `@小叶`').recipients,['0','1','2']);
});
test('never silently send missing, ambiguous or stale targets',()=>{
  for(const text of ['@小夜 看看','@小叶、@小夜 看看','@dsh 回答','@']) assert.ok(plan(text).error);
  assert.ok(plan('请单独分析',{visibility:'private'}).error);
  assert.ok(plan('成员已移除',{recipients:['old']}).error);
  assert.ok(plan('确认',{intent:'accepted'}).error);
  assert.equal(plan('@所有人 你好',{visibility:'private'}).error,'');
});
test('one-shot dispatch ends without broadening privacy, and temporary actions restore the entire original',()=>{
  const original:GroupDraft={...base,visibility:'private',text:'私发',recipients:['2'],mode:'steer',teamMode:'deliver'};
  const temporary={...temporaryComposer(original),recipients:['0'],text:'追问'};
  assert.equal(temporary.visibility,'private');assert.equal(temporary.mode,'queue');
  const restored=finishComposer(temporary);
  assert.equal(restored.text,original.text);assert.deepEqual(restored.recipients,['2']);assert.equal(restored.mode,'steer');
  const next=finishComposer(restored);
  assert.equal(next.mode,'queue');assert.equal(next.visibility,'private');assert.equal(next.recipients,null);
  assert.deepEqual(next.selected,['2']);assert.equal(next.text,'');assert.equal(next.teamMode,'auto');
});

test('mention completion uses the token at the caret',async()=>{
  const {mentionQuery}=await import('../src/client/composer-state');
  assert.deepEqual(mentionQuery('请 @小 看看',4),{start:2,query:'小'});
  assert.equal(mentionQuery('a@example.com',7),null);
});
