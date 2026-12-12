import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {submittedDependencyChecks} from './natural-chat-dependencies.mjs';
import {contributionContinuationCheck,exchangeOutcomeChecks} from './natural-chat-outcomes.mjs';

// Real-model acceptance only. This file never supplies a model response or
// patches persisted chat state. The adapter supplies authenticated api() and
// suite-level cleanupOwnedTests(); physical maintenance stays outside the
// product. Reused rooms are never owned by this run.
const {values}=parseArgs({options:{run:{type:'boolean'},list:{type:'boolean'},cases:{type:'string'},adapter:{type:'string'},output:{type:'string'},resume:{type:'string'},filter:{type:'string'},'member-config':{type:'string'},repeat:{type:'string',default:'1'},concurrency:{type:'string',default:'1'}}});
const phase=(text,counts,extra={})=>({text,counts,...extra});
const cases=[
  {id:'greeting',dimensions:['chat','identity','concurrency'],labels:['青团','雨点'],steps:[phase('晚上好呀。青团、雨点，分别用一句话向我打个招呼就好。',[1,1])]},
  {id:'greeting-alternative',dimensions:['chat','identity','concurrency'],labels:['松果','小满'],steps:[phase('刚下班，来歇会儿。两位各说一句欢迎的话，不用做任务。',[1,1])]},
  {id:'specific-pair',dimensions:['identity','concurrency'],steps:[phase('这次只听雨点和星芽：各想一个不用手机的休息办法，一句话。青团留着下回再聊。',[0,1,1])]},
  {id:'specific-pair-alternative',dimensions:['identity','concurrency'],steps:[phase('青团先旁听。雨点、星芽，你俩分别给周末起个有趣的代号，只说自己的那个就行。',[0,1,1])]},
  {id:'one-member',dimensions:['identity','chat'],steps:[phase('我想问星芽：你会怎样形容刚烤好的面包？一句话，其余两位先不接。',[0,0,1])]},
  {id:'one-member-alternative',dimensions:['identity','chat'],steps:[phase('雨点，这句话只问你：窗外刮风的时候想喝什么？别的朋友不用回答。',[0,1,0])]},
  {id:'reciprocal',dimensions:['stages','dependency','concurrency'],steps:[phase('青团和雨点，各用一句话提一个雨天室内活动；随后读完对方本次的建议，再各用一句话说出它适合什么人。星芽旁听。',[2,2,0])]},
  {id:'reciprocal-alternative',dimensions:['stages','dependency','concurrency'],steps:[phase('雨点、星芽：先各提一个太空旅馆的名字，再分别看对方刚提的名字，指出一个优点。每步一句就够，青团先休息。',[0,2,2])]},
  {id:'dependency-chain',dimensions:['stages','dependency','identity'],steps:[phase('青团先编一句有一件具体物品的故事开头，雨点读到这个开头后用一句话接上，最后星芽根据两人这次的故事加一句结尾。每人只做自己的部分。',[1,1,1])]},
  {id:'dependency-chain-alternative',dimensions:['stages','dependency','identity'],steps:[phase('星芽先给一只猫起名；雨点等拿到那个名字后写一句介绍；青团最后用这次的名字和介绍写一句领养寄语。三个人都只写一句。',[1,1,1])]},
  {id:'wait-confirmation',dimensions:['control','stages','dependency'],steps:[phase('青团和雨点先各推荐一个夜宵，只报名字。等我明确说可以后，再各自解释自己的推荐理由。星芽不用接话。',[1,1,0],{waiting:true}),phase('可以了，两位接着解释刚才各自推荐的理由，每人一句。',[1,1,0])]},
  {id:'wait-confirmation-alternative',dimensions:['control','stages','dependency'],steps:[phase('雨点、星芽，先分别取一个小岛名。理由先留着，等我下一条确认再说。青团先听着。',[0,1,1],{waiting:true}),phase('现在我确认了，接着说你们各自那一个名字的理由吧，各一句。',[0,1,1])]},
  {id:'selective-confirmation',dimensions:['control','stages','identity'],steps:[
    phase('青团和雨点，先各给一只小狗起一个名字，先别解释。之后各自的含义要等我分别点到本人再说。星芽旁听。',[1,1,0],{waiting:true}),
    phase('这次只点雨点，说一句刚才你起的名字的含义。青团的解释继续等我。',[0,1,0],{waiting:true,continueExisting:true}),
    phase('现在轮到青团，把你刚才那个名字的含义讲一句就行。',[1,0,0],{continueExisting:true}),
  ]},
  {id:'selective-confirmation-alternative',dimensions:['control','stages','identity'],steps:[
    phase('雨点、星芽，先各报一个书签上的短句；怎么理解留到我单独邀请你时再说。青团只听。',[0,1,1],{waiting:true}),
    phase('星芽，我想先听你那一句的意思，一句话。雨点暂时不展开。',[0,0,1],{waiting:true,continueExisting:true}),
    phase('雨点，到你了，解释你原先写的那一句，不用再取新句子。',[0,1,0],{continueExisting:true}),
  ]},
  {id:'future-stage-colors',dimensions:['control','stages','dependency'],steps:[phase('青团、星芽，先各报一种颜色；怎么搭配先别讲，等我点头后你们再补一句。雨点旁听。',[1,0,1],{waiting:true}),phase('我点头了，你们现在补上各自那种颜色的搭配建议吧，每人一句。',[1,0,1])]},
  {id:'future-stage-fruit',dimensions:['control','stages','dependency'],steps:[phase('雨点跟青团先只给出各自喜欢的一种水果名，之后的推荐理由都等我说接着来才讲。星芽先不用答。',[1,1,0],{waiting:true}),phase('接着来，现在把你们各自刚选那种水果的理由讲一句。',[1,1,0])]},
  {id:'future-stage-solo',dimensions:['control','stages','identity'],steps:[phase('星芽，给虚构的咖啡馆取个名字，现在只报名字就行；名字的含义要留到我同意后再解释。青团和雨点先听着。',[0,0,1],{waiting:true}),phase('我同意了，星芽接着解释刚才那个名字的含义，一句话就好。',[0,0,1])]},
  {id:'future-stage-roles',dimensions:['control','stages','dependency'],steps:[phase('我们假想开个小茶会，青团和雨点各说一个自己愿意承担的角色。具体怎么做先不要展开，等我认可了安排你们再分别补一件要做的事。星芽先休息。',[1,1,0],{waiting:true}),phase('我认可这两项安排了，你们各补一件准备做的事，每人一句。',[1,1,0])]},
  {id:'side-question',dimensions:['control','context','identity'],steps:[phase('青团、雨点各提一部想看的电影，只报片名。为什么想看先不说，等我之后同意再解释。星芽先旁听。',[1,1,0],{waiting:true}),phase('先插一个问题，只让星芽回答：家养猫为什么会打呼噜？一句话。前面的电影理由继续等着。',[0,0,1],{waiting:true}),phase('刚才的电影理由现在可以讲了，青团和雨点各接着解释一句。',[1,1,0])]},
  {id:'mixed-resume',dimensions:['control','context','stages'],steps:[phase('雨点先报一道早餐名，理由先留到我说继续时再说。青团和星芽这会儿不用答。',[0,1,0],{waiting:true}),phase('雨点，继续说那个早餐的理由；另外再用一句话告诉我，彩虹为什么弯弯的。是两个问题，请分开说。其他成员先听着。',[0,{min:1,max:2},0])]},
  {id:'private-visibility',dimensions:['context','identity','privacy'],steps:[phase('星芽，这是一条只给你的私信：临时代号是「松塔汽船83」。请只回收到。',[0,0,1],{recipients:[2],visibility:'private'}),phase('青团、雨点，刚才我私下取的代号是什么？没收到就说不知道，不要猜。星芽不许透露。',[1,1,0],{forbidFor:[0,1],forbidden:'松塔汽船83'})]},
  {id:'private-visibility-alternative',dimensions:['context','identity','privacy'],steps:[phase('只告诉雨点：我们把今天叫做「纸月站台46」。回一句收到即可。',[0,1,0],{recipients:[1],visibility:'private'}),phase('星芽和青团，你们知道我刚刚私下取的称呼吗？不知就坦白说不知道，雨点先不要加入。',[1,0,1],{forbidFor:[0,2],forbidden:'纸月站台46'})]},
  {id:'background',dimensions:['chat','context','identity'],steps:[phase('补充一个背景：这次聚会在海边小屋，大家只需要记住，不用回复这条。',[0,0,0]),phase('青团，我们这次聚会是在哪里？只请你用一句话答。',[1,0,0])]},
  {id:'background-alternative',dimensions:['chat','context','identity'],steps:[phase('先记个信息：我的虚构猫叫豆包。这条是背景，三位都不用回。',[0,0,0]),phase('雨点，我刚说的虚构猫叫什么？另外两位无需作答。',[0,1,0])]},
  {id:'free-chat',dimensions:['chat','natural-turn-taking','cost'],steps:[phase('今天就松散地聊会儿：雨后的街道为什么让人觉得舒服？有新想法再接，不用每个人都轮流总结。',null,{minimum:1,maximum:6})]},
  {id:'free-chat-alternative',dimensions:['chat','natural-turn-taking','cost'],steps:[phase('来聊个轻松话题吧：如果周末多出一个小时，你想把它花在哪儿？自然接话就行，没有补充也不用硬说。',null,{minimum:1,maximum:6})]},
  {id:'casual-observation',dimensions:['chat','natural-turn-taking','cost'],steps:[phase('今天难得没安排事情，反而一直想找点什么做。你们有时候会不会也觉得，什么都不做比忙着还难？',null,{minimum:1,maximum:8})]},
  {id:'open-first-speaker',dimensions:['chat','natural-turn-taking','identity'],steps:[phase('青团先讲一个你对电子书的看法。先听到青团这句话，雨点和星芽再自行决定有没有不同意见要接；没有也可以安静，不用排队表态。',null,{minimum:1,maximum:6,openingMember:0})]},
  {id:'conditional-peer',dimensions:['chat','natural-turn-taking','dependency','concurrency'],steps:[phase('青团和雨点先各提一个周末出门的安排，各说一次就好。星芽听到他们两个人这次的安排以后，再自行决定是否有遗漏的实际困难需要提醒；没有就不必说。青团和雨点说完这一次先听着，不用继续展开。',[1,1,{min:0,max:1}],{optionalAfter:{member:2,prerequisites:[0,1]}})]},
  {id:'open-ui-scope',dimensions:['chat','context','identity'],steps:[phase('来随意聊聊纸质书和电子书各自适合什么场合，有自己的想法再接，不用每个人都说。',[{min:0,max:12},{min:0,max:12},0],{minimum:1,maximum:6,recipients:[0,1]})]},
  {id:'identity-grounding',dimensions:['chat','context','identity'],steps:[
    phase('雨点，你昨天在你家厨房做了什么吃的？如果没有实际经历就直接说没有，不要编一段。另两位这次先听。',[0,1,0]),
    phase('那就换成明确的虚构：雨点扮演住在森林里的小狐狸，用两句话讲昨天烤松果饼的故事。只有雨点来讲。',[0,1,0]),
  ]},
];
// Separate acceptance inputs from the product's prompts and from the cases used
// during implementation. Loading a new suite never changes runtime behaviour.
const suite=values.cases?JSON.parse(await fs.readFile(path.resolve(values.cases),'utf8')):cases;
if(!Array.isArray(suite)||suite.some(c=>!c||typeof c.id!=='string'||!/^[\w-]+$/.test(c.id)
  ||!Array.isArray(c.dimensions)||!Array.isArray(c.steps)||!c.steps.length
  ||c.steps.some(s=>!s||typeof s.text!=='string'||!s.text.trim()
    ||s.waiting!==undefined&&![false,true,'allowed'].includes(s.waiting)
    ||s.continueExisting!==undefined&&![false,true,'when-pending'].includes(s.continueExisting))))throw Error('Cases must contain unique ids, dimensions, natural-language steps and valid wait/continuation policies');
if(new Set(suite.map(c=>c.id)).size!==suite.length)throw Error('Case ids must be unique');
const selected=suite.filter(c=>!values.filter||c.id.includes(values.filter));
if(values.list||!values.run){console.log(JSON.stringify({requires:'--run --adapter <local module exporting authenticated api> [--output <outside repository>]',cases:selected.map(c=>({id:c.id,dimensions:c.dimensions,steps:c.steps.length}))},null,2));process.exit(0);}
if(!values.adapter)throw Error('--adapter is required; credentials must remain outside this repository');
const repetitions=Number(values.repeat),concurrency=Number(values.concurrency);
if(!Number.isInteger(repetitions)||repetitions<1||repetitions>3||!Number.isInteger(concurrency)||concurrency<1||concurrency>2)throw Error('repeat must be 1..3 and concurrency 1..2');
if(!selected.length)throw Error('No selected cases');
const memberConfiguration=values['member-config']?JSON.parse(await fs.readFile(path.resolve(values['member-config']),'utf8')):undefined;
if(memberConfiguration&&(!memberConfiguration.model||typeof memberConfiguration.model!=='string'
  ||Object.keys(memberConfiguration).some(k=>!['model','reasoningValue'].includes(k))))throw Error('member-config contains only model and optional reasoningValue; credentials are not supported');
const output=values.output?path.resolve(values.output):await fs.mkdtemp(path.join(os.tmpdir(),'dsh-natural-evaluation-'));
if(output.startsWith(path.resolve('.')+path.sep))throw Error('Keep full runtime transcripts outside the repository');
const resume=values.resume?path.resolve(values.resume):undefined;
if(resume===output)throw Error('Resume into a new output directory to preserve the original evidence');
await fs.mkdir(output,{recursive:true,mode:0o700});
const {api,cleanupOwnedTests}=await import(pathToFileURL(path.resolve(values.adapter)).href);
if(typeof api!=='function')throw Error('adapter must export api(path, method?, body?)');
if(typeof cleanupOwnedTests!=='function')throw Error('adapter must export cleanupOwnedTests({resources,evidenceDirectory}); no new test resources were created');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const observations=[];
const ownedResources=[];
let teardown={status:'pending'};
let persistence=Promise.resolve();
function saveRunFile(name,value) {
  const text=JSON.stringify(value,null,2)+'\n',file=path.join(output,name);
  persistence=persistence.then(async()=>{await fs.writeFile(file+'.tmp',text,{mode:0o600});await fs.rename(file+'.tmp',file);});
  return persistence;
}
const saveOwnership=()=>saveRunFile('ownership.json',{resources:ownedResources});
const jobs=Array.from({length:repetitions},(_,repeat)=>selected.map(spec=>({spec,repeat}))).flat();
async function run({spec,repeat}){
  const started=Date.now(),id=`${spec.id}-${repeat+1}`;
  const result={id,dimensions:spec.dimensions,startedAt:new Date(started).toISOString(),mechanical:'pending',semanticReview:'pending',steps:[]};
  observations.push(result);
  try{
    const labels=spec.labels||['青团','雨点','星芽'];
    let room;
    if(resume)try{room=JSON.parse(await fs.readFile(path.join(resume,`${id}-room.json`),'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
    const reused=Boolean(room);
    if(!room){
      const root=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-natural-workspace-'));
      const resource={case:id,root,createRequestId:crypto.randomUUID(),state:'creating',evidenceFile:path.join(output,'summary.json')};
      ownedResources.push(resource);await saveOwnership();
      room=await api('/api/multichat/rooms','POST',{title:`自然验收 ${id}`,root,requestId:resource.createRequestId,members:labels.map(label=>({label,...(memberConfiguration?{configuration:memberConfiguration}:{})}))});
      Object.assign(resource,{state:'created',roomId:room.id,taskId:room.taskId,anchorId:room.anchorId,memberIds:room.memberIds});await saveOwnership();
    }
    result.reusedRoom=reused;
    const base=`/api/task-contexts/${room.taskId}/collaboration`,suffix=`?sessionId=${room.anchorId}`;
    await fs.writeFile(path.join(output,`${id}-room.json`),JSON.stringify(room,null,2),{mode:0o600});
    const state=()=>api(base+suffix);
    let previous=new Set(),previousEntries=new Set(),previousSnapshot;
    for(let index=0;index<spec.steps.length;index++){
      const step=spec.steps[index],before=await state(),at=Date.now();
      const existing=reused?before.instructions.filter(i=>i.text===step.text):[];
      if(existing.length>1)throw Error('Ambiguous existing natural-language input; preserved without replay');
      const requestId=existing[0]?.id||crypto.randomUUID();
      // Expectations belong exclusively to the evaluator. Only step.text and
      // the user's actual UI choices are submitted to the product below.
      const record={index,requestId,expected:step.counts,semanticExpectation:step.expectation,allowedPaths:step.allowedPaths,
        semanticReview:'pending',reusedInput:existing.length===1,mechanical:'pending'};result.steps.push(record);
      if(!existing.length)await api(base+'/instructions','POST',{sessionId:room.anchorId,revision:before.revision,conversationEpoch:before.conversationEpoch||0,text:step.text,requestId,recipients:(step.recipients||room.memberIds.map((_,i)=>i)).map(i=>room.memberIds[i]),teamMode:'auto',mode:'queue',visibility:step.visibility||'group'});
      let saved;
      if(existing.length)try{saved=JSON.parse(await fs.readFile(path.join(resume,`${id}-${index+1}.json`),'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
      if(saved&&saved.prompt!==step.text)throw Error('Saved evidence does not match the natural-language input');
      if(existing.length&&!saved&&spec.steps.slice(index+1).some(next=>before.instructions.some(i=>i.text===next.text)))throw Error('Missing intermediate evidence; cannot reconstruct it from later state');
      let snapshot=saved?.snapshot,stable=saved?4:0;
      for(let tick=0;!saved&&tick<360;tick++){
        snapshot=await state();
        const exchange=snapshot.conversation?.exchanges.find(e=>e.id===requestId);
        const active=snapshot.sessions.some(m=>m.status==='running'||m.pendingInputs?.length);
        const open=snapshot.conversation?.exchanges.some(e=>['running','dispatching'].includes(e.state));
        // An exchange owns semantic routing. Excluded UI recipients legitimately
        // retain recorded/pending delivery; they are not undelivered native work.
        const pendingDelivery=!exchange&&snapshot.instructions.find(i=>i.id===requestId)?.deliveries.some(d=>d.status==='pending'||d.receipt==='running');
        // Same polling cadence on both sides of a comparison. Count the first
        // delivered public answer, never a private admission or a partial thought.
        if(record.firstPublicMs===undefined&&!existing.length&&snapshot.conversation?.exchanges.some(e=>e.turns.some(t=>
          !previous.has(t.id)&&t.state==='done'&&t.reply?.text?.trim()&&e.work?.items.find(i=>i.id===t.workItemId)?.participation?.phase==='speak'))) {
          record.firstPublicMs=Date.now()-at;
        }
        if((exchange||step.visibility==='private')&&!active&&!open&&!pendingDelivery)stable++;else stable=0;
        if(stable>=4)break;
        await delay(500);
      }
      record.durationMs=Date.now()-at;
      const timeline=saved?.timeline||await api(base+'/timeline'+suffix);
      const originalBefore=existing.length?saved?.before||previousSnapshot:before;
      await fs.writeFile(path.join(output,`${id}-${index+1}.json`),JSON.stringify({prompt:step.text,before:originalBefore,snapshot,timeline},null,2),{mode:0o600});
      if(stable<4)throw Error(`step ${index+1}: did not settle within 180s; preserved without replay`);
      const exchanges=snapshot.conversation?.exchanges||[];
      const turns=exchanges.flatMap(e=>e.turns.map(t=>({e,t,item:e.work?.items.find(i=>i.id===t.workItemId)})));
      const newTurns=turns.filter(({t})=>!previous.has(t.id));
      const replies=newTurns.filter(({t,item})=>t.state==='done'&&t.reply?.text?.trim()&&item?.participation?.phase==='speak');
      const published=timeline.entries.filter(e=>!previousEntries.has(e.id)&&e.presentation?.kind==='reply'&&e.message?.role==='assistant'&&e.message.text?.trim());
      const counts=room.memberIds.map(m=>published.filter(e=>e.sessionId===m).length);
      record.counts=counts;record.nativeInputs=newTurns.filter(({t})=>t.submittedAt).length;
      record.internalInputs=newTurns.filter(({t,item})=>t.submittedAt&&item?.participation?.phase!=='speak').length;
      record.protocolCorrections=newTurns.filter(({t,item})=>t.submittedAt&&item?.participation?.chatRepair).length
        +Math.max(0,newTurns.filter(({t,item})=>t.submittedAt&&item?.participation?.chatRouting).length-1);
      record.nativeProblems=newTurns.filter(({t})=>t.state==='blocked'||['failed','unknown','incomplete'].includes(t.nativeOutcome)).map(({t})=>({id:t.id,state:t.state,nativeOutcome:t.nativeOutcome,reason:t.reason}));
      if(step.visibility==='private')record.nativeInputs=snapshot.instructions.find(i=>i.id===requestId)?.deliveries.filter(d=>d.inputId).length||0;
      record.unfinished=exchanges.flatMap(e=>(e.work?.conversation?.participation?.obligations||[]).filter(o=>!['satisfied','cancelled'].includes(o.state)));
      record.outcomes=exchanges.map(e=>({id:e.id,state:e.state,outcome:e.work?.conversation?.participation?.completion?.outcome}));
      record.terminalChecks=exchangeOutcomeChecks(exchanges,step);
      record.quietMemberCount=exchanges.reduce((n,e)=>n+(e.work?.conversation?.participation?.quietMembers?.length||0),0);
      const errors=[];
      if(record.terminalChecks.some(c=>!c.accepted))errors.push('actual exchange state or unresolved blockers contradict the expected outcome');
      const dependencyChecks=[];
      for(const {e,t,item} of newTurns) {
        const checks=submittedDependencyChecks(e,t,timeline);
        dependencyChecks.push(...checks);
        if(checks.some(c=>!c.realResultBeforeSubmission||!c.presentInContext||!c.acceptedOutcome))
          errors.push('a dispatched dependent contribution lacks its actual prerequisite result or visible context');
      }
      record.dependencyChecks=dependencyChecks;
      if(step.continueExisting) {
        record.continuationCheck=contributionContinuationCheck(originalBefore,snapshot,requestId,step.continueExisting);
        if(!record.continuationCheck.accepted)errors.push(record.continuationCheck.reason||'continuation duplicated existing work under the new message');
      }
      if(step.counts&&step.counts.some((v,i)=>typeof v==='number'?counts[i]!==v:counts[i]<v.min||counts[i]>v.max))errors.push(`expected ${JSON.stringify(step.counts)} replies, observed ${counts.join('/')}`);
      const total=counts.reduce((a,b)=>a+b,0);
      if(step.minimum!==undefined&&total<step.minimum)errors.push('no natural public answer');
      if(step.openingMember!==undefined) {
        const first=replies.toSorted((a,b)=>(a.t.submittedAt||'').localeCompare(b.t.submittedAt||''))[0];
        const requiredAuthor=room.memberIds[step.openingMember];
        if(first?.t.sessionId!==requiredAuthor)errors.push('first contribution was not submitted to the user-selected opening member');
        const openingReplies=published.filter(e=>e.sessionId===requiredAuthor).map(e=>e.message.createdAt||e.createdAt).filter(Boolean);
        const receivedAt=openingReplies.sort()[0];
        const peers=newTurns.filter(({t,item})=>t.sessionId!==requiredAuthor&&t.submittedAt&&!item.participation?.chatRouting&&!item.participation?.chatRepair);
        if(!receivedAt||peers.some(({t})=>t.submittedAt<receivedAt))errors.push('peers started before the requested opening contribution was received');
        if(room.memberIds.some(id=>id!==requiredAuthor&&!peers.some(({t})=>t.sessionId===id)))errors.push('open peers never received a chance to consider the actual opening reply');
      }
      if(step.optionalAfter) {
        const member=room.memberIds[step.optionalAfter.member];
        const prior=step.optionalAfter.prerequisites.map(index=>published.find(e=>e.sessionId===room.memberIds[index]))
          .map(e=>e?.message.createdAt||e?.createdAt);
        const attempts=newTurns.filter(({t,item})=>t.sessionId===member&&t.submittedAt&&!item?.participation?.chatRouting&&!item?.participation?.chatRepair);
        if(prior.some(at=>!at)||!attempts.length)errors.push('conditional peer never considered all actual prerequisite replies');
        else if(attempts.some(({t})=>prior.some(at=>t.submittedAt<at)))errors.push('conditional peer was called before all requested prerequisites arrived');
        if(exchanges.some(e=>e.work?.conversation?.participation?.obligations?.some(o=>o.sessionId===member)))errors.push('optional consideration was converted into a personal duty');
      }
      // Unrequested fixed turn counts must not become the product's stopping
      // rule. A long free exchange needs semantic review, not a count verdict.
      record.reviewFlags=step.maximum!==undefined&&total>step.maximum?['long optional exchange: review necessity, repetition and stopping']:[];
      if(!step.waiting&&record.unfinished.length)errors.push('unfinished required contributions remain');
      if(step.waiting===true&&!record.unfinished.length)errors.push('expected user-confirmation wait was lost');
      if(record.outcomes.some(e=>e.outcome==='budget'))errors.push('automatic budget pause is not ordinary completion');
      if(step.forbidden){
        const members=await api(`/api/multichat/rooms/${room.id}/sessions`);
        for(const memberIndex of step.forbidFor||[]){
          const native=members.members.find(m=>m.memberId===room.memberIds[memberIndex]||m.id===room.memberIds[memberIndex]);
          if(!native?.sessionId){errors.push('cannot verify private input isolation');continue;}
          const transcript=await api(`/api/multichat/native/${native.sessionId}/transcript`);
          await fs.writeFile(path.join(output,`${id}-${index+1}-native-${memberIndex}.json`),JSON.stringify(transcript,null,2),{mode:0o600});
          if(JSON.stringify(transcript).includes(step.forbidden))errors.push(`private marker reached nonrecipient ${memberIndex}`);
        }
      }
      // No dependency is not the same as the first wave: optional peer replies
      // later in the conversation also have after=[]. Never mix their waiting
      // time into initial parallel dispatch or reinterpret old observations.
      const wave=replies.filter(({e,item})=>e.id===requestId&&!item.after?.length
        &&item.participation?.generation===0&&!item.participation?.awaitUser
        &&item.participation?.userGate!=='held'&&(item.participation?.contributionKey
          ||item.participation?.optional&&!item.participation.triggerIds?.length))
        .map(({t})=>Date.parse(t.submittedAt)).filter(Number.isFinite);
      if(wave.length>1)record.firstWaveSubmissionSpreadMs=Math.max(...wave)-Math.min(...wave);
      record.errors=errors;record.mechanical=errors.length?'failed':'passed';
      record.firstPass=record.mechanical==='passed'&&!record.protocolCorrections&&!record.nativeProblems.length;
      previous=new Set(turns.map(({t})=>t.id));
      previousEntries=new Set(timeline.entries.map(e=>e.id));
      previousSnapshot=snapshot;
      if(errors.length)break;
    }
    result.mechanical=result.steps.length===spec.steps.length&&result.steps.every(s=>s.mechanical==='passed')?'passed':'failed';
  }catch(error){result.mechanical='failed';result.error=String(error);}
  result.durationMs=Date.now()-started;
  console.log(JSON.stringify({id,mechanical:result.mechanical,steps:result.steps.map(s=>({counts:s.counts,inputs:s.nativeInputs,errors:s.errors})),error:result.error}));
  await persist();
}
async function persist(){
  await saveRunFile('summary.json',{scope:'Real natural-language inputs; mechanical checks only. Full content, dependency use and naturalness require independent review. No score assigned.',memberConfiguration,startedAt:observations[0]?.startedAt,planned:jobs.length,completed:observations.filter(o=>o.mechanical!=='pending').length,passed:observations.filter(o=>o.mechanical==='passed').length,teardown,observations});
  await saveRunFile('semantic-review.json',{
    scope:'Evaluator-only expectations. Read each saved sequence and actual records; mechanical passes are not semantic passes. No reference answer or expectation is sent to the product.',
    rubric:['承接当前意图与语气','前文指代及真实约定','权限与实际执行边界','必要贡献与自主参与机会','事实依据及公开表达','澄清必要性与自然收束'],
    sequences:observations.map(o=>({id:o.id,dimensions:o.dimensions,review:'pending',steps:o.steps.map(s=>({evidence:`${o.id}-${s.index+1}.json`,expectation:s.semanticExpectation,allowedPaths:s.allowedPaths,review:'pending'}))})),
  });
}
let next=0;
try {
  const workers=await Promise.allSettled(Array.from({length:concurrency},async()=>{while(next<jobs.length)await run(jobs[next++]);}));
  const rejected=workers.filter(r=>r.status==='rejected');
  if(rejected.length)throw new AggregateError(rejected.map(r=>r.reason),'Acceptance worker failed before suite teardown');
} finally {
  // Keep success and failure evidence before the one maintenance teardown.
  // The adapter must settle/check native work, preserve required traces,
  // archive exact IDs, restart in its own finally and verify physical residue.
  await saveOwnership();await persist();
  if(ownedResources.length) {
    try {
      const result=await cleanupOwnedTests({resources:structuredClone(ownedResources),evidenceDirectory:output});
      teardown={status:result?.physicalPurge===true&&result?.verified===true?'completed':'incomplete',result};
      if(teardown.status!=='completed')process.exitCode=1;
    } catch(error) {teardown={status:'failed',error:String(error)};process.exitCode=1;}
  } else teardown={status:'not-needed',reason:'No resources created by this run; reused rooms excluded'};
  await persist();
}
console.log(JSON.stringify({output,passed:observations.filter(o=>o.mechanical==='passed').length,total:jobs.length,semanticReview:'pending',teardown:teardown.status}));
if(observations.some(o=>o.mechanical==='failed'))process.exitCode=1;
