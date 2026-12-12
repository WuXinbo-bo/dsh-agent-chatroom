import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile);

const adapter=`
import fs from 'node:fs/promises';
const rooms=new Map();let serial=0;
export async function api(route,method='GET',body){
  if(route==='/api/multichat/rooms'&&method==='POST'){
    const room={id:'room-'+(++serial),taskId:'task-'+serial,root:body.root,anchorId:'a',memberIds:['a','b']};rooms.set(room.taskId,{room});return room;
  }
  const task=route.split('/')[3];let state=rooms.get(task);if(!state){state={room:{id:'reused',taskId:task,memberIds:['a','b']}};rooms.set(task,state);}
  if(method==='POST'){
    if(body.text==='THROW_AFTER_ROOM')throw Error('controlled send failure');
    state.instruction={id:body.requestId,text:body.text};return {};
  }
  if(route.includes('/timeline'))return {entries:[]};
  return {revision:1,instructions:state.instruction?[state.instruction]:[],sessions:[],conversation:{exchanges:state.instruction?[{id:state.instruction.id,state:'completed',turns:[],work:{items:[],dispatchState:'running',conversation:{participation:{phase:'quiet',completion:{outcome:'answer_ready'},obligations:[]}}}}]:[]}};
}
export async function cleanupOwnedTests({resources,evidenceDirectory}){
  const summary=JSON.parse(await fs.readFile(evidenceDirectory+'/summary.json','utf8'));
  await fs.writeFile(evidenceDirectory+'/cleanup-called.json',JSON.stringify({resources,completed:summary.completed}));
  for(const r of resources)await fs.rm(r.root,{recursive:true,force:true});
  return {physicalPurge:true,verified:true};
}
`;
async function fixture(cases:unknown[],source=adapter) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-evaluation-lifecycle-'));
  const input=path.join(root,'cases.json'),module=path.join(root,'adapter.mjs'),output=path.join(root,'evidence');
  await fs.writeFile(input,JSON.stringify(cases));await fs.writeFile(module,source);
  return {root,output,args:['scripts/evaluate-natural-chat.mjs','--run','--cases',input,'--adapter',module,'--output',output]};
}
const spec=(id:string,text='background')=>({id,dimensions:['transport-fixture'],labels:['a','b'],steps:[{text,counts:[0,0]}]});

test('evaluation tears down its exact created resources once after success and send failure, preserving external evidence',async()=>{
  const f=await fixture([spec('ok'),spec('failed','THROW_AFTER_ROOM')]);
  try {
    await assert.rejects(execute(process.execPath,f.args));
    const summary=JSON.parse(await fs.readFile(path.join(f.output,'summary.json'),'utf8'));
    const cleanup=JSON.parse(await fs.readFile(path.join(f.output,'cleanup-called.json'),'utf8'));
    assert.equal(summary.teardown.status,'completed');assert.equal(summary.passed,1);
    assert.equal(cleanup.completed,2);assert.equal(cleanup.resources.length,2);
    assert.deepEqual(cleanup.resources.map((r:{roomId:string})=>r.roomId),['room-1','room-2']);
    for(const r of cleanup.resources)await assert.rejects(fs.stat(r.root));
    await fs.stat(path.join(f.output,'ok-1-1.json'));
  } finally {await fs.rm(f.root,{recursive:true,force:true});}
});

test('reused rooms are excluded and archive-only cleanup cannot be reported as physical completion',async()=>{
  const f=await fixture([spec('reused')]);
  try {
    const resume=path.join(f.root,'resume');await fs.mkdir(resume);
    await fs.writeFile(path.join(resume,'reused-1-room.json'),JSON.stringify({id:'existing',taskId:'task-existing',anchorId:'a',memberIds:['a','b']}));
    await execute(process.execPath,[...f.args,'--resume',resume]);
    const summary=JSON.parse(await fs.readFile(path.join(f.output,'summary.json'),'utf8'));
    assert.equal(summary.teardown.status,'not-needed');await assert.rejects(fs.stat(path.join(f.output,'cleanup-called.json')));
  } finally {await fs.rm(f.root,{recursive:true,force:true});}
  const g=await fixture([spec('archive')],adapter.replace('physicalPurge:true,verified:true','physicalPurge:false,verified:true'));
  try {
    await assert.rejects(execute(process.execPath,g.args));
    const summary=JSON.parse(await fs.readFile(path.join(g.output,'summary.json'),'utf8'));
    assert.equal(summary.teardown.status,'incomplete');
  } finally {await fs.rm(g.root,{recursive:true,force:true});}
});

test('natural semantic expectations and alternative paths stay in the evaluator, never in submitted user input',async()=>{
  const hidden='EVALUATOR_ONLY_SENTINEL';
  const source=adapter.replace("if(method==='POST'){",`if(method==='POST'){
    if(JSON.stringify(body).includes('${hidden}')||'waiting' in body||'continueExisting' in body)throw Error('Evaluator expectation leaked into product');`);
  const f=await fixture([{...spec('semantic'),steps:[{text:'先待会儿吧。',expectation:hidden,allowedPaths:[hidden],waiting:'allowed',continueExisting:'when-pending',counts:[0,0]}]}],source);
  try {
    await execute(process.execPath,f.args);
    const review=JSON.parse(await fs.readFile(path.join(f.output,'semantic-review.json'),'utf8'));
    assert.equal(review.sequences[0].steps[0].expectation,hidden);
    assert.deepEqual(review.sequences[0].steps[0].allowedPaths,[hidden]);
    assert.equal(review.sequences[0].review,'pending','a mechanical pass cannot promote semantic quality');
    const summary=JSON.parse(await fs.readFile(path.join(f.output,'summary.json'),'utf8'));
    assert.equal(summary.observations[0].semanticReview,'pending');
    assert.equal(summary.observations[0].steps[0].continuationCheck.accepted,true);
    const evidence=JSON.parse(await fs.readFile(path.join(f.output,'semantic-1-1.json'),'utf8'));
    assert.deepEqual(evidence.before.conversation.exchanges,[],'future reuse retains the actual before-state instead of substituting the final snapshot');
  } finally {await fs.rm(f.root,{recursive:true,force:true});}
});
