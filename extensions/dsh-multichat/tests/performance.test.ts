import assert from 'node:assert/strict';
import test from 'node:test';
import {DshEventProjector,projectDshEvents} from '../src/bridge/dsh/event-projection.js';
import {SharedReads,DisplayCache} from '../src/client/shared-read.js';
import type {DshEvent} from '../src/shared/contracts.js';

const events:DshEvent[]=[
  {seq:0,time:1,type:'turn/start',data:{turn:2}},
  {seq:1,time:2,type:'user/message',data:{id:'input',source:{kind:'dsh-multichat',requestId:'exact-input'},content:[{type:'text',text:'inspect'}]}},
  {seq:2,time:3,type:'tool/call',data:{callId:'web',name:'web_search',arguments:'{"query":"reference"}'}},
  {seq:3,time:4,type:'tool/result',data:{message:{toolCallId:'web',content:[{type:'text',text:'real result'}]}}},
  {seq:4,time:5,type:'assistant/message',data:{message:{id:'answer',content:[{type:'reasoning',text:'thought'},{type:'text',text:'answer'}]}}},
  {seq:5,time:6,type:'turn/end',data:{reason:{kind:'completed'}}},
];
test('incremental projection equals full projection at every event boundary and streaming settlement',()=>{
  for(let cut=0;cut<=events.length;cut++){
    const projector=new DshEventProjector('native');
    projector.update(events.slice(0,cut));
    for(let end=cut;end<=events.length;end++){
      const prefix=events.slice(0,end);
      assert.deepEqual(projector.update(prefix),projectDshEvents(prefix,'native'));
      const before=projector.revision;
      assert.equal(projector.update(prefix),projector.update(prefix));
      assert.equal(projector.revision,before,'unchanged inspection must not invalidate a member');
      const live={seq:-1,time:50,type:'assistant/message',data:{turn:2,transient:true,message:{id:'live',content:[{type:'text',text:'stream'}]}}};
      assert.deepEqual(projector.update(prefix,live),projectDshEvents([...prefix,live],'native'));
      assert.deepEqual(projector.update(prefix),projectDshEvents(prefix,'native'));
    }
    assert.deepEqual(projector.update(events.slice(0,2)),projectDshEvents(events.slice(0,2),'native'),'truncation rebuilds tool/turn context');
  }
});
test('shared reads preserve remaining subscribers and retry after the last subscriber aborts',async()=>{
  const reads=new SharedReads();let calls=0,resolve!:(n:number)=>void;
  const load=async(signal:AbortSignal)=>{calls++;return new Promise<number>((done,reject)=>{resolve=done;signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});};
  const first=new AbortController(),second=new AbortController();
  const a=reads.read('same',load,first.signal),b=reads.read('same',load,second.signal);
  first.abort();await assert.rejects(a);await Promise.resolve();assert.equal(calls,1);
  resolve(7);assert.equal(await b,7);
  const c=reads.read('same',load,second.signal);second.abort();await assert.rejects(c);
  assert.equal(await reads.read('same',async()=>9),9);
});
test('display cache is bounded and keeps recently visited rooms',()=>{
  const cache=new DisplayCache<number>(2);cache.set('a',1);cache.set('b',2);assert.equal(cache.get('a'),1);cache.set('c',3);
  assert.equal(cache.get('b'),undefined);assert.equal(cache.get('a'),1);cache.clear();assert.equal(cache.get('a'),undefined);
});
