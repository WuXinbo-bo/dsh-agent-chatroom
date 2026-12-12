import assert from 'node:assert/strict';
import test from 'node:test';
import {realtimeCoordinator} from '../vendor/metacode/src/realtimeCoordinator.js';
import {coalescedWorkflowRefresh} from '../vendor/metacode/src/workflow/eventRefresh.js';

test('prose accelerates a pending status refresh without overlapping reads or losing the final batch',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  let calls=0,finish!:()=>void;
  const refresh=coalescedWorkflowRefresh(()=>{calls++;return new Promise<void>(resolve=>{finish=resolve;});},450);
  refresh.schedule();t.mock.timers.tick(40);refresh.scheduleSoon();
  assert.equal(calls,0);t.mock.timers.tick(0);assert.equal(calls,1,'a published prose batch does not wait through another coalescing window');
  for(let n=0;n<20;n++){refresh.scheduleSoon();refresh.schedule();}
  t.mock.timers.tick(1000);assert.equal(calls,1,'a slow bootstrap is never overlapped');
  finish();await new Promise<void>(resolve=>setImmediate(resolve));
  t.mock.timers.tick(0);assert.equal(calls,2,'an already elapsed prose deadline is not restarted after a slow read');
  refresh.scheduleSoon();refresh.dispose();finish();await new Promise<void>(resolve=>setImmediate(resolve));
  t.mock.timers.tick(1000);assert.equal(calls,2,'a hidden/unmounted view does not keep refreshing');
});
test('a fast read retains the actual deadline of notifications received in flight',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  let calls=0,finish!:()=>void;
  const refresh=coalescedWorkflowRefresh(()=>{calls++;return new Promise<void>(resolve=>{finish=resolve;});},450);
  refresh.scheduleSoon();t.mock.timers.tick(0);assert.equal(calls,1);
  t.mock.timers.tick(10);refresh.scheduleSoon(); // Earliest next read: 80ms.
  t.mock.timers.tick(20);finish();await new Promise<void>(resolve=>setImmediate(resolve));
  t.mock.timers.tick(49);assert.equal(calls,1);t.mock.timers.tick(1);assert.equal(calls,2);
  refresh.dispose();finish();await new Promise<void>(resolve=>setImmediate(resolve));
  t.mock.timers.tick(1000);assert.equal(calls,2,'no notification means no periodic read');
});
test('continuous prose stays bounded while an idle stream and its last batch need no extra delay',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const starts:number[]=[];
  const refresh=coalescedWorkflowRefresh(async()=>{starts.push(Date.now());},450);
  const drain=()=>new Promise<void>(resolve=>setImmediate(resolve));
  for(let time=0;time<=160;time+=10){
    refresh.scheduleSoon();t.mock.timers.tick(0);await drain();
    if(time<160){t.mock.timers.tick(10);await drain();}
  }
  assert.deepEqual(starts,[0,80,160],'repeated notifications share the bounded stream cadence');
  t.mock.timers.tick(80);await drain();assert.deepEqual(starts,[0,80,160,240],'the last in-flight batch is retained');
  t.mock.timers.tick(1000);await drain();assert.equal(starts.length,4,'quiet streams never poll');
  refresh.scheduleSoon();t.mock.timers.tick(0);await drain();assert.equal(starts.at(-1),1240,'a later burst starts immediately');
  refresh.dispose();
});
test('the event stream follows visible demand and reconnects for reconciliation',()=>{
  const previous={document:globalThis.document,window:globalThis.window,EventSource:globalThis.EventSource};
  const doc=Object.assign(new EventTarget(),{hidden:false});
  const streams:Array<{closed:boolean}>=[];
  let watchdogs=0;
  class Source {closed=false;onopen?:()=>void;onerror?:()=>void;constructor(){streams.push(this);}addEventListener(){}close(){this.closed=true;}}
  Object.assign(globalThis,{document:doc,window:{setInterval:()=>++watchdogs,clearInterval(){watchdogs--;},setTimeout,clearTimeout},EventSource:Source});
  try{
    assert.equal(streams.length,0,'plain conversations do not reserve an event connection');
    const one=realtimeCoordinator.subscribe('task.collaboration.changed',()=>{}),two=realtimeCoordinator.subscribeReconcile(()=>{});
    assert.equal(streams.length,1,'a lazy view starts its own subscription without entry activation');
    assert.equal(watchdogs,1);one();assert.equal(streams[0].closed,false);
    doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));assert.equal(streams[0].closed,true);
    doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));assert.equal(streams.length,2);
    two();assert.equal(streams[1].closed,true,'the last view releases the connection');
    assert.equal(watchdogs,0,'the last view also releases the health timer');
    const remounted=realtimeCoordinator.subscribeReconcile(()=>{});
    assert.equal(streams.length,3,'a replacement view resumes the same demand lifecycle');
    assert.equal(watchdogs,1);remounted();assert.equal(watchdogs,0);
  }finally{realtimeCoordinator.stop();Object.assign(globalThis,previous);}
});
test('native ownership events reach the live directory without a page reload',()=>{
  const previous={document:globalThis.document,window:globalThis.window,EventSource:globalThis.EventSource};
  const streams:EventTarget[]=[];
  class Source extends EventTarget {constructor(){super();streams.push(this);}close(){}}
  Object.assign(globalThis,{document:Object.assign(new EventTarget(),{hidden:false}),window:{setInterval:()=>1,clearInterval(){},setTimeout,clearTimeout},EventSource:Source});
  const received:unknown[]=[];
  let stop:(()=>void)|undefined;
  try{
    stop=realtimeCoordinator.subscribe('native.directory.changed',detail=>received.push(detail));
    streams[0].dispatchEvent(new MessageEvent('native.directory.changed',{data:JSON.stringify({roomId:'new-room'})}));
    assert.deepEqual(received,[{roomId:'new-room'}]);
    stop();stop=undefined;
    streams[0].dispatchEvent(new MessageEvent('native.directory.changed',{data:'{}'}));
    assert.equal(received.length,1,'an unmounted directory stops receiving events');
  }finally{stop?.();realtimeCoordinator.stop();Object.assign(globalThis,previous);}
});
