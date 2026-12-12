import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

// Offline evidence only. No prompt matching, price assumptions or model calls.
// DSH token-meter defines inputTokens as uncached input and optional cache
// buckets as zero when absent. Missing usage is kept separate from zero usage.
const buckets=['uncachedInputTokens','cacheReadTokens','cacheWriteTokens','outputTokens','totalTokens'];
const empty=()=>Object.fromEntries(buckets.map(k=>[k,0]));
function firstTextTime(stream) {
  for (const record of stream || []) {
    if (record.type === 'chunk' && record.chunk.type === 'text-delta' && record.chunk.text.trim()) return record.time;
    if (record.type !== 'text-chunks') continue;
    const first = record.texts.findIndex(text=>text.trim());
    if (first >= 0) return record.time0 + record.dt.slice(0,first).reduce((time,delta)=>time+delta,0);
  }
}
function category(item,turn) {
  const p=item?.participation;
  if(p?.chatRouting)return 'reception';
  if(p?.chatRepair)return 'protocol-repair';
  if(item?.access==='execute')return 'execution';
  if(p?.requirements?.includes('execution'))return 'engineering-handoff';
  // Optional is an invitation policy, not the result of a model call. The same
  // native call can both decide to participate and supply the public answer.
  if(p?.optional) {
    if(turn?.reply?.text?.trim())return 'optional-public-contribution';
    if(turn?.state==='done'&&p.phase==='observe'&&['pass','defer'].includes(p.proposal?.decision))return 'optional-reading';
    return 'optional-unresolved';
  }
  return item?'public-contribution':'unclassified';
}

export function analyzeNaturalUsage(natives,snapshots) {
  const requests=new Map();
  for(const state of snapshots)for(const exchange of [...(state.conversation?.exchanges||[]),...(state.activities||[])]) {
    for(const turn of exchange.turns||[]) {
      const item=exchange.work?.items.find(i=>i.id===turn.workItemId);
      requests.set(turn.mutationId,{category:category(item,turn),exchangeId:exchange.id,contributionId:item?.id,
        ...(item?.participation?.optional?{optionalParticipation:{
          trigger:item.participation.triggerIds?.length?'publication':'initial-invitation',
          turnState:turn.state,publicReply:Boolean(turn.reply?.text?.trim()),
          ...(item.participation.proposal?.decision?{decision:item.participation.proposal.decision}:{}),
        }}:{})});
    }
  }
  const calls=[];
  for(const native of natives) {
    // session/page can overlap. seq is the durable event identity, not page index.
    const events=[...new Map(native.pages.flatMap(p=>p.records).map(r=>[r.event.seq,r.event])).values()].sort((a,b)=>a.seq-b.seq);
    const inputs=new Map(),responses=new Map();let activeTurn,model;
    for(const event of events) {
      const data=event.data||{};
      if(event.type==='turn/start')activeTurn=data.turn;
      if(event.type==='request/header'&&data.header?.config) {
        const c=data.header.config;model={provider:c.provider,model:c.model,reasoningEffort:c.reasoningEffort};
      }
      if(event.type==='user/message'&&data.source?.kind==='dsh-multichat') {
        const input=inputs.get(activeTurn)||[];
        input.push({requestId:data.source.requestId,characters:(data.content||[]).filter(c=>c.type==='text').reduce((n,c)=>n+c.text.length,0)});
        inputs.set(activeTurn,input);
      }
      if(event.type==='assistant/message') {
        // Updated snapshots of one assistant message replace earlier usage.
        const key=data.message?.id ?? `seq:${event.seq}`;
        responses.set(key,{event,turn:data.turn??activeTurn,model});
      }
    }
    for(const {event,turn,model} of responses.values()) {
      const input=inputs.get(turn)||[],ids=[...new Set(input.map(i=>i.requestId))];
      const known=ids.length===1?requests.get(ids[0]):undefined;
      const usage=event.data.usage;
      const reported=usage&&Number.isFinite(usage.inputTokens)&&Number.isFinite(usage.outputTokens);
      const tokens=reported?{uncachedInputTokens:usage.inputTokens,cacheReadTokens:usage.cacheReadTokens??0,cacheWriteTokens:usage.cacheWriteTokens??0,
        outputTokens:usage.outputTokens,totalTokens:usage.totalTokens??usage.inputTokens+usage.outputTokens+(usage.cacheReadTokens??0)+(usage.cacheWriteTokens??0)}:null;
      calls.push({sessionId:native.session.sessionId,turn,seq:event.seq,model,requestIds:ids,...known,
        category:native.session.sessionId.startsWith('multichat-check-')?'connection-check':known?.category||'unclassified',
        currentInputCharacters:input.reduce((n,i)=>n+i.characters,0),firstTextAt:firstTextTime(event.data.stream),tokens});
    }
  }
  const categories={};
  for(const call of calls) {
    const c=categories[call.category]??={calls:0,usageReported:0,currentInputCharacters:0,tokens:empty()};
    c.calls++;c.currentInputCharacters+=call.currentInputCharacters;
    if(call.tokens){c.usageReported++;for(const key of buckets)c.tokens[key]+=call.tokens[key];}
  }
  const totals=empty();for(const c of Object.values(categories))for(const key of buckets)totals[key]+=c.tokens[key];
  return {scope:'Official saved assistant-message usage, exact request attribution. Includes native system/history in reported tokens; input characters are only the current submitted message. No monetary cost or success score inferred.',
    calls:calls.length,usageReported:calls.filter(c=>c.tokens).length,unclassified:calls.filter(c=>c.category==='unclassified').length,categories,tokens:totals,observations:calls};
}

export async function analyzeEvidenceDirectory(directory) {
  const natives=[],snapshots=[];
  for(const name of await fs.readdir(directory)) {
    if(!name.endsWith('.json'))continue;
    const value=JSON.parse(await fs.readFile(path.join(directory,name),'utf8'));
    if(name.startsWith('native-')&&value.session?.sessionId&&Array.isArray(value.pages))natives.push(value);
    const state=value.snapshot||value.state;
    if(state?.conversation||state?.activities)snapshots.push(state);
    else if(value.conversation||value.activities)snapshots.push(value);
  }
  return analyzeNaturalUsage(natives,snapshots);
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const {values}=parseArgs({options:{evidence:{type:'string'},output:{type:'string'}}});
  if(!values.evidence)throw Error('--evidence <external saved evidence directory> required');
  const report=await analyzeEvidenceDirectory(path.resolve(values.evidence));
  if(values.output)await fs.writeFile(path.resolve(values.output),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify({...report,observations:undefined}));
}
