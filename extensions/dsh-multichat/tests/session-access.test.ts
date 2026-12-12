import test from 'node:test';
import assert from 'node:assert/strict';
import { withSessionAccess, sessionAccessOwner } from '../src/bridge/dsh/session-access.js';

function deferred(){let resolve!:()=>void;return {promise:new Promise<void>(r=>{resolve=r;}),get resolve(){return resolve;}};}

test('one session coordinates acquisition across consumers while unrelated sessions stay concurrent',async()=>{
  const persistence={},gate=deferred(),order:string[]=[];
  const first=withSessionAccess(persistence,'a','runtime',async()=>{order.push('open');await gate.promise;order.push('published');});
  const second=withSessionAccess(persistence,'a','directory',async()=>{order.push('metadata');});
  const other=withSessionAccess(persistence,'b','runtime',async()=>{order.push('other');});
  await other;
  assert.deepEqual(order,['open','other']);assert.equal(sessionAccessOwner(persistence,'a')?.purpose,'runtime');
  gate.resolve();await Promise.all([first,second]);assert.deepEqual(order,['open','other','published','metadata']);
  assert.equal(sessionAccessOwner(persistence,'a'),undefined);
});

test('failed acquisition releases its reservation and does not poison later legitimate work',async()=>{
  const persistence={};
  const failed=withSessionAccess(persistence,'a','failed',async()=>{throw Error('occupied');});
  const next=withSessionAccess(persistence,'a','next',async()=>42);
  await assert.rejects(failed,/occupied/);assert.equal(await next,42);
  assert.equal(sessionAccessOwner(persistence,'a'),undefined);
});

test('published live owner can update metadata without a reentrant acquisition deadlock',async()=>{
  const persistence={};let live=false,coldWrites=0;
  await withSessionAccess(persistence,'a','open',async()=>{live=true;});
  await withSessionAccess(persistence,'a','nativeReady',async()=>{if(!live)coldWrites++;});
  assert.equal(coldWrites,0);
});
