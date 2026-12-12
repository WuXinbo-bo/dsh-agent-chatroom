import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {analyzeEvidenceDirectory} from './analyze-natural-chat-usage.mjs';

function median(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a,b)=>a-b);
  const middle = Math.floor(sorted.length/2);
  return (sorted[middle]+sorted[Math.floor((sorted.length-1)/2)])/2;
}

// Only fresh, one-exchange-per-step runs are comparable. Continuations can
// spend tokens against older exchanges and need separate attribution.
export async function measureRun(directory, cases) {
  const read = async file=>JSON.parse(await readFile(path.join(directory,file),'utf8'));
  const summary = await read('summary.json');
  const usage = await analyzeEvidenceDirectory(directory);
  assert.equal(summary.teardown.status,'completed','Incomplete teardown');
  assert.equal(usage.unclassified,0,'Unattributed calls');
  assert.equal(usage.calls,usage.usageReported,'Missing usage');
  assert.equal(summary.observations.length,cases.length,'Different case count');
  const models = new Set(usage.observations.map(c=>JSON.stringify(c.model)));
  assert.equal(models.size,1,'Expected a single model configuration');
  const model = JSON.parse([...models][0]);
  assert.ok(model?.provider && model.model,'Missing model identity');
  const steps = [], ids = new Set();
  const checks = usage.categories['connection-check'];
  for (const spec of cases) {
    const run = summary.observations.find(o=>o.id===`${spec.id}-1`);
    assert.ok(run && !run.reusedRoom && run.mechanical==='passed',`Incomplete or reused case: ${spec.id}`);
    assert.equal(run.steps.length,spec.steps.length);
    for (const [index,expected] of spec.steps.entries()) {
      const step = run.steps[index];
      assert.ok(step.requestId && !ids.has(step.requestId) && !step.reusedInput && step.mechanical==='passed');
      ids.add(step.requestId);
      const {snapshot,prompt} = await read(`${run.id}-${index+1}.json`);
      assert.equal(prompt,expected.text,'Input changed');
      assert.deepEqual(snapshot.participants.map(p=>p.label),spec.labels,'Member names or order changed');
      const exchange = snapshot.conversation.exchanges.find(e=>e.id===step.requestId);
      assert.ok(exchange && exchange.state==='completed','Exchange did not complete');
      const calls = usage.observations.filter(c=>c.exchangeId===step.requestId);
      assert.ok(calls.length && calls.every(c=>Number.isFinite(c.tokens?.totalTokens)),'Missing per-step usage');
      const submitted = exchange.turns.filter(t=>t.submittedAt).map(t=>t.mutationId);
      const attributed = new Set(calls.flatMap(c=>c.requestIds));
      assert.deepEqual(attributed,new Set(submitted),'A submitted request has no native usage record');
      const replyExpected = expected.counts ? expected.counts.some(n=>n>0) : expected.minimum>0;
      if (expected.counts) assert.deepEqual(step.counts,expected.counts,'Different recipients');
      const publicCount = step.counts.reduce((s,n)=>s+n,0);
      assert.equal(publicCount>0,replyExpected,'Unexpected public reply count');
      assert.equal(Number.isFinite(step.firstPublicMs),replyExpected,'Missing or unexpected first reply timing');
      const items = new Map(exchange.work.items.map(i=>[i.id,i.participation]));
      const routing = exchange.turns.find(t=>items.get(t.workItemId)?.chatRouting && t.submittedAt);
      const speakers = exchange.turns.filter(t=>t.reply?.text && items.get(t.workItemId)?.phase==='speak');
      const dispatchMs = replyExpected ? Math.min(...speakers.map(t=>Date.parse(t.submittedAt)))-Date.parse(routing?.submittedAt) : null;
      if (replyExpected) assert.ok(dispatchMs>=0 && dispatchMs<=step.firstPublicMs,'Inconsistent dispatch time');
      const publicRequests = new Set(speakers.map(t=>t.mutationId));
      const textTimes = calls.filter(c=>publicRequests.has(c.requestIds[0]) && Number.isFinite(c.firstTextAt)).map(c=>c.firstTextAt);
      const nativeFirstTextMs = textTimes.length ? Math.min(...textTimes)-Date.parse(exchange.createdAt) : null;
      if (nativeFirstTextMs!==null) assert.ok(nativeFirstTextMs>=0 && nativeFirstTextMs<=step.firstPublicMs,'Inconsistent native stream time');
      steps.push({id:`${spec.id}:${index+1}`,counts:step.counts,calls:calls.length,
        tokens:calls.reduce((n,c)=>n+c.tokens.totalTokens,0),
        silentReads:calls.filter(c=>c.category==='optional-reading').length,
        peerReplies:calls.filter(c=>c.optionalParticipation?.trigger==='publication' && c.optionalParticipation.publicReply).length,
        corrections:step.protocolCorrections,firstPublicMs:step.firstPublicMs??null,dispatchMs,nativeFirstTextMs,
        otherMs:replyExpected?step.firstPublicMs-dispatchMs:null});
    }
  }
  assert.equal(steps.reduce((n,s)=>n+s.calls,0)+(checks?.calls??0),usage.calls,'Unmatched exchanges');
  return {model,steps,calls:usage.calls,tokens:usage.tokens,checks:checks?.calls??0,checkTokens:checks?.tokens.totalTokens??0};
}

export function compareRuns(before,after) {
  assert.deepEqual(before.model,after.model,'Model or effort changed');
  assert.deepEqual(before.steps.map(s=>s.id),after.steps.map(s=>s.id),'Different samples');
  const metrics = {};
  for (const key of ['tokens','firstPublicMs','nativeFirstTextMs','dispatchMs','otherMs']) {
    const values = run=>run.steps.filter(s=>s[key]!==null).map(s=>s[key]);
    assert.deepEqual(before.steps.map(s=>s[key]===null),after.steps.map(s=>s[key]===null),'Unpaired timing');
    const a=median(values(before)), b=median(values(after));
    metrics[key]={samples:values(before).length,before:a,after:b,reductionPct:a ? Math.round((a-b)*1000/a)/10 : null};
  }
  return {medians:metrics,before,after};
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [base,candidate] = process.argv.slice(2);
  assert.ok(base && candidate,'Usage: node scripts/compare-natural-chat.mjs <baseline> <candidate>');
  const cases = JSON.parse(await readFile(new URL('./fixtures/natural-chat-v31.json',import.meta.url),'utf8'));
  console.log(JSON.stringify(compareRuns(await measureRun(base,cases),await measureRun(candidate,cases)),null,2));
}
