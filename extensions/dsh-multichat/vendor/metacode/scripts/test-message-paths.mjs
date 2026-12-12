import assert from 'node:assert/strict';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { TaskContextStore } from '../server/tasks/context.ts';
import { TaskCollaborationStore, collaborationVersion } from '../server/tasks/collaboration.ts';
import { registerTaskCollaborationRoutes } from '../server/tasks/collaborationRoutes.ts';
import { registerMessagePathRoutes } from '../server/engines/messagePathRoutes.ts';
import { editConversationInPlace } from '../server/engines/conversationEditService.ts';
import { SessionSubmissionGate } from '../server/sessionInputs/submissionGate.ts';
import { groupPrefix, groupAnchorDraft, branchMaterial } from '../server/tasks/groupBranch.ts';
import { remapGroupHistory, inheritedGroupEntries } from '../server/tasks/conversationHistory.ts';
import { collaborationTimelineEntries } from '../server/tasks/collaborationTimeline.ts';
import { groupPathMembers } from '../server/tasks/groupMessagePath.ts';
import { assertConversationEpoch } from '../server/tasks/conversationRewrite.ts';
import { messagePathContext } from '../server/tasks/messagePaths.ts';
import { projectSessionSummary } from '../server/workbench/sessionSummary.ts';
import { storeAttachment, resolveAttachmentPath, deleteSessionAttachments } from '../server/attachments.ts';

// Exercise the actual group creation callback, including all rollback boundaries.
const serverSource=await fs.readFile(new URL('../server/index.ts',import.meta.url),'utf8');
const ast=ts.createSourceFile('server/index.ts',serverSource,ts.ScriptTarget.Latest,true);
let callbackSource;
function visit(n){if(ts.isPropertyAssignment(n)&&n.name.getText(ast)==='forkGroup'&&ts.isArrowFunction(n.initializer))callbackSource=n.initializer.getText(ast);ts.forEachChild(n,visit);}
visit(ast);assert.ok(callbackSource);
const callbackJs=ts.transpileModule(`(${callbackSource})`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
for(const failure of ['link','ledger','save','none']){
  const original=[{id:'source',revision:7,conversationFamilyId:'old-family'}],members=[{id:'new-host',title:'New branch',workspaceId:'ws'}];
  const state={sessions:[...original]},unlinked=[],events=[];
  const callback=vm.runInNewContext(callbackJs,{groupPathMembers:()=>members,sessionById:()=>undefined,state,remapGroupHistory,
    taskContextStore:{ensure:()=>({id:'new-context'}),link(){if(failure==='link')throw Error('link failed');},unlink(v){unlinked.push(v.id);}},
    taskCollaborationStore:{update(){if(failure==='ledger')throw Error('ledger failed');}},
    async saveState(){if(failure==='save'){original[0].revision+=2;throw Error('save failed');}},eventHub:{publish(...args){events.push(args);}}});
  const result=callback('owner','source-task','root','title',original,{},'anchor','key',[],{kind:'branch'});
  if(failure==='none'){assert.equal(await result,'new-host');assert.equal(state.sessions.length,2);assert.equal(events.length,1);assert.equal(original[0].revision,7);}
  else{await assert.rejects(result,new RegExp(`${failure} failed`));assert.equal(original[0].revision,failure==='save'?9:7);assert.deepEqual(state.sessions,original);assert.deepEqual(unlinked,['new-host']);assert.equal(events.length,0);}
  assert.equal(original[0].conversationFamilyId,'old-family','explicit branches never alter legacy version families');
}

const root=await fs.mkdtemp(path.join(os.tmpdir(),'metacode-message-paths-'));
const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
const store=new TaskContextStore(db),collaboration=new TaskCollaborationStore(db),sessions=new Map();
const stamp=n=>new Date(Date.UTC(2026,11,8,10,0,n)).toISOString();
const make=(id,engine='codex')=>({id,engine,ownerUserId:'owner',workspaceId:'ws',scopeKind:'workspace',title:'Path test',status:'failed',revision:1,createdAt:stamp(0),updatedAt:stamp(0),messages:[],pendingInputs:[],engineSessionId:'old-native',codexThreadId:'old-thread',usage:{input_tokens:42},memberConfiguration:{model:'configured'}});
for(const id of ['one','two','three','single'])sessions.set(id,make(id,id==='two'?'claude':'codex'));
const task=store.ensure({kind:'session',id:'one',executionRoot:root},'owner','ws','Group path test');
for(const id of ['two','three'])store.link(task.id,{kind:'session',id,executionRoot:root},'owner','ws');
const reference={id:'frozen-ref',kind:'file',path:'missing.txt',label:'原结论',version:collaborationVersion('original conclusion'),excerpt:'original conclusion'};
const instruction=(id,text,n,recipients=['one','two','three'],visibility='group')=>({id,text,visibility,references:[],mode:'queue',responsePolicy:'each',teamMode:'auto',createdAt:stamp(n),fingerprint:'old',deliveries:recipients.map(sessionId=>({sessionId,status:'failed',receipt:'failed',retryableAdmission:true,error:'preflight failed'}))});
collaboration.update(task.id,root,undefined,s=>{
  s.participants=['one','two','three'].map((sessionId,i)=>({sessionId,label:`${i+1}号`,permission:'reply',writeScope:[]}));
  s.instructions=[instruction('prior','EARLY PUBLIC',1),instruction('private','PRIVATE ONLY TWO',3,['two'],'private'),{...instruction('all-failed','ORIGINAL QUESTION',5),references:[reference]},instruction('later','LATER MUST BE CUT',9)];
  s.decisions=[{id:'prior-decision',text:'KEEP DECISION',kind:'decision',createdAt:stamp(2.5),references:[]},{id:'future-decision',text:'CUT DECISION',kind:'decision',createdAt:stamp(10),references:[]}];
});
sessions.get('one').messages=[{id:'prior-user',role:'user',text:'EARLY PUBLIC',createdAt:stamp(1),payload:{clientMutationId:`collab:${task.id}:prior:one`}},{id:'prior-answer',role:'assistant',text:'EARLY ANSWER',createdAt:stamp(2)},{id:'prior-end',role:'event',text:'Done',eventType:'turn.completed',createdAt:stamp(2.1)},{id:'target',role:'user',text:'ORIGINAL QUESTION',createdAt:stamp(5)},{id:'failed',role:'error',text:'FAILED LOG',createdAt:stamp(6)},{id:'later',role:'assistant',text:'LATER ANSWER',createdAt:stamp(9)}];
const submitted=[];let groupCreates=0,singleCreates=0,stopFailure=false,saveFailure=false,submitFailure=false,cleanupFailure=false,cleanups=0,stops=0;
const gate=new SessionSubmissionGate();
const lock=(_s,fn)=>gate.run('rewrite',fn);
const stop=async()=>{stops++;if(stopFailure)throw Error('stop failed');};
const save=async()=>{if(saveFailure){saveFailure=false;throw Error('save failed');}};
const byId=(id,owner)=>{const s=sessions.get(id);return s?.ownerUserId===owner?s:undefined;};
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.authUser={id:String(req.headers['x-owner']||'owner'),role:'owner'};next();});
const groupApi=registerTaskCollaborationRoutes(app,{store,collaboration,sessionById:byId,workflowById:()=>null,executionRootForSession:()=>root,publishWorkflowResult(){},createConversation:async()=>{throw Error('unused');},changed(){},isRunning:()=>false,useRoomMessages:()=>true,stop,save,rewrite:(_s,fn)=>gate.run('group-rewrite',fn),
  clearConversationState:async()=>{if(cleanupFailure)throw Error('cleanup failed');},
  forkGroup:async(owner,sourceTask,root,title,original,ledger,entry,key,messages,options)=>{
    const members=groupPathMembers(owner,sourceTask,title,original,ledger,entry,key,options),host=members[0],existing=sessions.get(host.id);
    if(existing){if(existing.conversationPath.fingerprint!==options.fingerprint)throw Error('重复请求的内容不一致');return host.id;}
    groupCreates++;
    const ctx=store.ensure({kind:'session',id:host.id,executionRoot:root},owner,'ws',title);
    for(const m of members){m.taskContextId=ctx.id;store.link(ctx.id,{kind:'session',id:m.id,executionRoot:root},owner,'ws');sessions.set(m.id,m);}
    const ids=new Map(original.map((s,i)=>[s.id,members[i].id]));
    collaboration.update(ctx.id,root,undefined,s=>{s.branch={sourceTask,entry,messages:[],sourceSessionId:original[0].id};s.history=remapGroupHistory(messages.map(m=>m.entry),ids);s.decisions=s.history.flatMap(e=>e.decision?[e.decision]:[]);s.participants=members.map((m,i)=>({...ledger.participants[i],sessionId:m.id}));});
    return host.id;
  },submit:async(s,_role,text,_mode,key)=>{if(!submitted.some(m=>m.key===key))submitted.push({id:s.id,text,key});}
});
registerMessagePathRoutes(app,{session:byId,sessions:owner=>[...sessions.values()].filter(s=>s.ownerUserId===owner),workspace:()=>({id:'ws',root}),narrative:m=>['user','assistant'].includes(m.role),present:s=>s,
  create:async(_source,branch)=>{singleCreates++;await new Promise(r=>setTimeout(r,10));sessions.set(branch.id,branch);},submit:async s=>s,
  edit:async(s,entry,draft,key,_role,epoch,expectedText)=>editConversationInPlace({lock,stop,save,narrative:m=>['user','assistant'].includes(m.role),
    committed:async()=>{cleanups++;if(cleanupFailure)throw Error('cleanup failed');},
    submit:(session,draft,inputId,editKey,preparedEpoch)=>gate.run(`submit:${session.id}`,async()=>{
      assertConversationEpoch(session.conversationEpoch,preparedEpoch);assert.equal(session.conversationEdit.requestId,editKey);
      if(submitFailure){submitFailure=false;throw Error('temporary connection failure');}
      if(!session.messages.some(m=>m.payload?.clientMutationId===inputId)){
        submitted.push({id:session.id,key:inputId,text:messagePathContext(session,draft.text)});
        session.messages.find(m=>m.id===session.conversationEdit.entryId).payload={clientMutationId:inputId,skillNames:draft.skillNames};
        delete session.conversationEdit.draft;session.status='completed';
      }
      return session;
    })},s,entry,draft,key,epoch,expectedText)
});
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base=`http://127.0.0.1:${server.address().port}`;
const call=async(url,body,owner='owner')=>{const r=await fetch(base+url,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-owner':owner},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};};
try{
  const ledger=collaboration.get(task.id,root),original=['one','two','three'].map(id=>sessions.get(id)),anchor='instruction:all-failed';
  const prefix=groupPrefix(ledger,original,anchor);
  assert.equal(prefix.at(-1).text,'ORIGINAL QUESTION','user branch anchors are included, not a new draft');
  assert.ok(prefix.some(m=>m.text==='KEEP DECISION'));assert.ok(!JSON.stringify(prefix).includes('PRIVATE ONLY TWO'));
  assert.throws(()=>groupPrefix(ledger,original,'instruction:private'),/公开|选择/);
  assert.equal(groupAnchorDraft(ledger,anchor).references[0].excerpt,'original conclusion');
  const url=`/api/task-contexts/${task.id}/collaboration`,input={sessionId:'one',entryId:anchor,requestId:'branch-from-failure'};
  const fork=await call(url+'/branch',input);assert.equal(fork.status,200,JSON.stringify(fork.body));
  const forkSession=sessions.get(fork.body.sessionId),forkTask=store.forExecution({kind:'session',id:forkSession.id},'owner');
  const forkState=collaboration.get(forkTask.id,root);
  assert.equal(forkSession.conversationPath.draft,undefined);assert.equal(submitted.length,0);assert.equal(forkState.instructions.length,0);
  assert.ok(inheritedGroupEntries(forkState).every(e=>e.historical));
  assert.equal(forkState.participants.every(p=>p.permission==='reply'),true);
  const frozen=JSON.stringify(forkState.history);
  assert.ok((await Promise.all(Array.from({length:4},()=>call(url+'/branch',input)))).every(r=>r.body.sessionId===forkSession.id));assert.equal(groupCreates,1);
  const before=sessions.size,edit={...input,requestId:'edit-all-failed',conversationEpoch:0,expectedText:'ORIGINAL QUESTION',text:'EDITED QUESTION',recipients:['one','two','three'],references:[reference],responsePolicy:'each',teamMode:'auto'};
  stopFailure=true;assert.equal((await call(url+'/edit',edit)).status,409);stopFailure=false;
  assert.equal(collaboration.get(task.id,root).instructions.at(-1).text,'LATER MUST BE CUT','stop failure cannot truncate');
  saveFailure=true;assert.equal((await call(url+'/edit',edit)).status,409);
  assert.equal(collaboration.get(task.id,root).instructions.at(-1).text,'LATER MUST BE CUT','save failure restores a stopped but unmodified transcript');
  const edited=await call(url+'/edit',edit);assert.equal(edited.status,200,JSON.stringify(edited.body));
  assert.equal(sessions.size,before);assert.equal(submitted.length,3);assert.equal(edited.body.taskContextId,task.id);assert.equal(edited.body.history,undefined,'snapshots do not duplicate the paged prefix');
  const updated=collaboration.get(task.id,root);assert.equal(updated.conversationEpoch,1);assert.equal(updated.instructions[0].text,'EDITED QUESTION');
  const repeatedBranch=await call(url+'/branch',input);assert.equal(repeatedBranch.status,200);assert.equal(repeatedBranch.body.sessionId,forkSession.id,'existing group branch survives a retry after editing away the source anchor');
  assert.equal(updated.instructions[0].references[0].excerpt,'original conclusion');assert.equal(updated.decisions.length,1);assert.equal(updated.activities.length,0);
  for(const s of original){assert.equal(s.engineSessionId,null);assert.equal(s.codexThreadId,null);assert.equal(s.pendingInputs.length,0);assert.equal(s.usage.input_tokens,42);assert.equal(s.memberConfiguration.model,'configured');assert.doesNotMatch(JSON.stringify(s.conversationContext),/LATER MUST BE CUT|ORIGINAL QUESTION|LATER ANSWER/);}
  assert.doesNotMatch(messagePathContext(original[0],'new'),/PRIVATE ONLY TWO/);assert.match(messagePathContext(original[1],'new'),/PRIVATE ONLY TWO/);
  assert.doesNotMatch(JSON.stringify(store.exportHistorySnapshot(task.id,'owner')),/PRIVATE ONLY TWO|LATER MUST BE CUT|ORIGINAL QUESTION/);
  assert.equal(JSON.stringify(collaboration.get(forkTask.id,root).history),frozen,'source edit cannot mutate an explicit branch');
  assert.equal((await call(url+'/edit',edit)).status,200);assert.equal(submitted.length,3,'same request never resends accepted edits');
  assert.equal((await call(url+'/edit',{...edit,text:'different'})).status,409);
  assert.equal((await call(url+'/instructions',{...edit,requestId:'stale-normal-input'})).status,409,'old browser tab cannot append into a new epoch');
  const feed=await call(url+'/timeline?sessionId=one');assert.equal(feed.body.conversationEpoch,1);
  assert.ok(!JSON.stringify(feed.body).includes('FAILED LOG'));
  assert.equal((await call(url+`/timeline?sessionId=one&since=${feed.body.version}`)).body.conversationEpoch,1);
  // A persisted cut with pre-cut native state is repaired before scheduler recovery.
  const stale=make('one');Object.assign(original[0],stale);delete original[0].conversationEpoch;
  await groupApi.recoverEdits();assert.equal(original[0].conversationEpoch,1);assert.equal(original[0].engineSessionId,null);
  assert.equal(submitted.length,3,'restart repair does not automatically replay history');
  const inheritedAnchor=forkState.history.find(e=>e.instruction)?.id;
  assert.equal(groupAnchorDraft(forkState,inheritedAnchor).text,'EARLY PUBLIC');
  assert.ok(collaborationTimelineEntries(forkState,forkTask.executions.map(e=>sessions.get(e.id))).filter(e=>e.message?.role==='assistant').every(e=>e.presentation.settled),'inherited replies stay settled after reprojection');
  const legacy={...forkState,history:undefined,branch:{messages:[{id:'legacy',kind:'answer',author:'old author',text:'Legacy answer'}]}};
  assert.equal(inheritedGroupEntries(legacy)[0].unknownTime,true);
  const long={...ledger,instructions:Array.from({length:70},(_,i)=>instruction(`long-${i}`,'LONG '.repeat(1000),i))};
  assert.ok(JSON.stringify(groupPrefix(long,original,'instruction:long-69')).length>85_000,'long history is paginated, not rejected');
  assert.equal((await call(url+'/edit',edit,'other')).status,409);

  const single=sessions.get('single');single.messages=[{id:'first',role:'user',text:'EARLY USER',createdAt:stamp(1)},{id:'answer',role:'assistant',text:'EARLY ANSWER',createdAt:stamp(2)},{id:'edit-me',role:'user',text:'ORIGINAL QUESTION',createdAt:stamp(3),payload:{skillNames:['test-skill']}},{id:'failed',role:'error',text:'FAILED LOG',createdAt:stamp(4)},{id:'later',role:'assistant',text:'LATER ANSWER',createdAt:stamp(6)}];
  single.messages[0].attachments=[await storeAttachment({workspaceRoot:root,sessionId:single.id,originalName:'early.md',data:Buffer.from('EARLY ATTACHMENT')})];
  single.messages[2].attachments=[await storeAttachment({workspaceRoot:root,sessionId:single.id,originalName:'question.md',data:Buffer.from('CURRENT ATTACHMENT')})];
  const native='/api/sessions/single/message-path',nativeInput={messageId:'edit-me',kind:'branch',requestId:'single-user-branch'};
  const concurrent=await Promise.all(Array.from({length:12},()=>call(native,nativeInput)));
  assert.ok(concurrent.every(r=>r.status===201),JSON.stringify(concurrent));assert.equal(singleCreates,1);
  const child=sessions.get(concurrent[0].body.id);
  assert.deepEqual(child.messages.map(m=>m.text),['EARLY USER','EARLY ANSWER','ORIGINAL QUESTION']);assert.equal(child.conversationPath.draft,undefined);
  assert.notEqual(child.messages[0].attachments[0].relativePath,single.messages[0].attachments[0].relativePath);
  assert.match(messagePathContext(child,'NEW INPUT'),/EARLY ANSWER|ORIGINAL QUESTION/);assert.doesNotMatch(messagePathContext(child,'NEW INPUT'),/LATER ANSWER|FAILED LOG/);
  const frozenSingle=JSON.stringify(child.messages),singleCount=sessions.size;
  const editInput={messageId:'edit-me',requestId:'single-user-edit',text:'EDITED QUESTION',conversationEpoch:0,expectedText:'ORIGINAL QUESTION'};
  stopFailure=true;assert.equal((await call('/api/sessions/single/edit',editInput)).status,409);stopFailure=false;
  saveFailure=true;assert.equal((await call('/api/sessions/single/edit',editInput)).status,409);assert.equal(single.messages.at(-1).text,'LATER ANSWER');
  submitFailure=true;assert.equal((await call('/api/sessions/single/edit',editInput)).status,409);
  assert.equal(single.messages.at(-1).text,'EDITED QUESTION','failed admission retains edited text visibly');assert.ok(single.conversationEdit.draft);assert.equal(single.engineSessionId,null);
  const cleaned=cleanups;
  const retried=await call('/api/sessions/single/edit',editInput);assert.equal(retried.status,200,JSON.stringify(retried.body));assert.equal(retried.body.id,'single');assert.equal(sessions.size,singleCount);
  assert.equal(cleanups,cleaned,'retry must not erase newly created delegated work');
  assert.equal(single.conversationEdit.draft,undefined);assert.equal(single.conversationEpoch,1);assert.equal(single.usage.input_tokens,42);
  assert.deepEqual(single.messages.at(-1).payload.skillNames,['test-skill']);assert.equal(single.messages.length,3);
  assert.match(submitted.at(-1).text,/EARLY ANSWER/);assert.doesNotMatch(submitted.at(-1).text,/ORIGINAL QUESTION|LATER ANSWER|FAILED LOG/);
  assert.equal(JSON.stringify(child.messages),frozenSingle);
  const sent=submitted.length;assert.equal((await call(native,{...editInput,kind:'edit'})).status,200);assert.equal(submitted.length,sent);
  assert.equal((await call('/api/sessions/single/edit',{...editInput,text:'another'})).status,409);
  assert.equal((await call(native,nativeInput,'other')).status,409);
  const summary=projectSessionSummary(single,{taskContextId:'ctx',deletionPolicy:{}});assert.equal(summary.conversationContext,undefined);assert.equal(summary.conversationEdit,undefined);
  const assistantFork=await call(native,{messageId:'answer',kind:'branch',requestId:'single-assistant-fork'});assert.equal(assistantFork.status,201);assert.deepEqual(assistantFork.body.messages.map(m=>m.text),['EARLY USER','EARLY ANSWER']);
  single.messages=single.messages.filter(m=>m.id!=='answer');
  const lostResponseRetry=await call(native,{messageId:'answer',kind:'branch',requestId:'single-assistant-fork'});
  assert.equal(lostResponseRetry.status,201);assert.equal(lostResponseRetry.body.id,assistantFork.body.id,'a lost branch response can be retried even after its source anchor was edited away');
  await deleteSessionAttachments(root,single.id);
  assert.equal(await fs.readFile(resolveAttachmentPath(root,child.id,child.messages[0].attachments[0].relativePath),'utf8'),'EARLY ATTACHMENT');
  assert.equal(await fs.readFile(resolveAttachmentPath(root,child.id,child.messages[2].attachments[0].relativePath),'utf8'),'CURRENT ATTACHMENT');
  console.log('Message paths: same-identity edits, safe stop/save, failed admission retry, epoch fences, immutable inclusive branches, private context, long/legacy history, restart repair and independent attachments passed');
}finally{await new Promise(r=>server.close(r));db.close();await fs.rm(root,{recursive:true,force:true});}
