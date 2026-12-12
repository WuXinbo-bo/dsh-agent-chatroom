import assert from 'node:assert/strict';
import {test} from 'node:test';
import {roomCreateAttempts} from '../src/client/room-create-attempt';

test('retain identity for the same intent after a lost response and allocate a new key after success',()=>{
  let sequence=0;
  const attempts=roomCreateAttempts(()=>`create-${++sequence}` as ReturnType<typeof crypto.randomUUID>);
  const body={title:'讨论',members:[{label:'A'},{label:'B'}]};
  assert.equal(attempts.forBody(body),'create-1');
  assert.equal(attempts.forBody({...body,title:'另一个群'}),'create-2');
  assert.equal(attempts.forBody({...body}),'create-1');
  attempts.clear();
  assert.equal(attempts.forBody(body),'create-3');
});
