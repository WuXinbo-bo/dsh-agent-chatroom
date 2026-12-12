import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {compareRuns, measureRun} from '../compare-natural-chat.mjs';

test('paired audit refuses to count an unrecorded native input as a token saving', async () => {
  const dir = await mkdtemp(path.join(tmpdir(),'natural-chat-paired-'));
  try {
    const cases = [{id:'quiet',labels:['甲'],steps:[{text:'先到这里',counts:[0]}]}];
    const save = (name,value) => writeFile(path.join(dir,name),JSON.stringify(value));
    await save('summary.json',{teardown:{status:'completed'},observations:[{id:'quiet-1',mechanical:'passed',
      steps:[{requestId:'exchange',mechanical:'passed',counts:[0]}]}]});
    const turns = [{mutationId:'route',workItemId:'first',submittedAt:'2026-12-12T01:00:00Z'}];
    const exchange = {id:'exchange',state:'completed',turns,work:{items:[{id:'first',participation:{chatRouting:true}}]}};
    const evidence = {prompt:cases[0].steps[0].text,snapshot:{participants:[{label:'甲'}],conversation:{exchanges:[exchange]}}};
    await save('quiet-1-1.json',evidence);
    const event = (seq,type,data)=>({event:{seq,type,data}});
    await save('native-a.json',{session:{sessionId:'a'},pages:[{records:[
      event(1,'turn/start',{turn:1}),
      event(2,'request/header',{header:{config:{provider:'p',model:'m',reasoningEffort:'high'}}}),
      event(3,'user/message',{source:{kind:'dsh-multichat',requestId:'route'},content:[]}),
      event(4,'assistant/message',{turn:1,usage:{inputTokens:12,outputTokens:3},message:{id:'answer'}}),
    ]}]});
    const run = await measureRun(dir,cases);
    const comparison = compareRuns(run,run);
    assert.deepEqual(comparison.medians.tokens,{samples:1,before:15,after:15,reductionPct:0});
    assert.equal(comparison.medians.firstPublicMs.samples,0);
    assert.throws(()=>compareRuns(run,{...run,model:{...run.model,reasoningEffort:'low'}}),/Model or effort changed/);

    turns.push({mutationId:'missing',workItemId:'first',submittedAt:'2026-12-12T01:00:01Z'});
    await save('quiet-1-1.json',evidence);
    await assert.rejects(measureRun(dir,cases),/submitted request has no native usage record/);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
