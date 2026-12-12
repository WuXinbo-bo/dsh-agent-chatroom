import { compactSharedReplyEvidence } from '../server/tasks/sharedReplyEvidence.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { DatabaseSync } from 'node:sqlite';
import { WorkbenchStateStore } from '../server/stateStore.ts';
import { TaskContextStore, sessionHandoff } from '../server/tasks/context.ts';
import { TaskCollaborationStore } from '../server/tasks/collaboration.ts';
import { FrozenConversationText } from '../server/tasks/frozenConversationText.ts';
import { editConversationInPlace } from '../server/engines/conversationEditService.ts';
import { prepareConversationEdit, assertConversationEpoch } from '../server/tasks/conversationRewrite.ts';
import { groupSidebarTasks } from '../src/tasks/sidebarTaskGroups.ts';
import { SessionSubmissionGate } from '../server/sessionInputs/submissionGate.ts';
import { collaborationTimelineEntries } from '../server/tasks/collaborationTimeline.ts';

// Exercise the startup compactor itself, not just SQLite serialization. Frozen
// assistant/terminal records must retain their application history markers.
const serverSource=fs.readFileSync(new URL('../server/index.ts',import.meta.url),'utf8');
const ast=ts.createSourceFile('server/index.ts',serverSource,ts.ScriptTarget.Latest,true);
const compactNode=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='compactStoredMessage');
assert.ok(compactNode);
const compact=vm.runInNewContext(ts.transpileModule(`(${compactNode.getText(ast)})`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{
  compactSharedReplyEvidence, isNarrativeMessage:m=>['user','assistant'].includes(m.role),compactStoredActivityDetails:()=>false,recordOf:v=>v&&typeof v==='object'?v:null
});
for(const kind of ['assistant','reasoning','turn.completed']){
  const m={id:'frozen-message',role:kind==='assistant'?'assistant':'event',eventType:kind,text:'retained',payload:{conversationHistory:true,historyArchiveSkip:true}};
  compact(m);assert.equal(m.payload.conversationHistory,true);assert.equal(m.payload.historyArchiveSkip,true);
}
const ordinary={role:'assistant',text:'normal',payload:{providerRaw:'discard'}};compact(ordinary);assert.equal(ordinary.payload,undefined);
for(const kind of ['assistant','turn.completed']) {
  const message={role:kind==='assistant'?'assistant':'event',eventType:kind,text:'research answer',payload:{replyEvidenceVersion:1,replyTools:'web',nativeSessionId:'native-proof',researchReceipts:[{id:'shared:query',tool:'web_search',secret:'discard'},{id:'invalid',tool:'Bash'}],researchUnavailableReason:'optional reason',rawProvider:{apiKey:'discard'}}};
  assert.equal(compact(message),true);
  assert.deepEqual(Array.from(message.payload.researchReceipts,r=>({...r})),[{id:'shared:query',tool:'web_search'}]);
  assert.equal(message.payload.sharedContentOnly,false);assert.equal(message.payload.nativeSessionId,'native-proof');
  assert.equal(message.payload.rawProvider,undefined);assert.equal(compact(message),false,'reply evidence compaction is idempotent');
}
const oldMessage={id:'old-answer',role:'assistant',text:'old public reply',createdAt:'2026-12-09T00:00:00Z'};
const historical={id:'message:member:old-answer',kind:'message',sessionId:'member',message:oldMessage,createdAt:oldMessage.createdAt,visibility:'group',recipients:['member'],historical:true,presentation:{kind:'reply',settled:true,turnId:'frozen-turn',workGroupId:'frozen-turn'}};
const repaired=collaborationTimelineEntries({taskContextId:'task',instructions:[],decisions:[],participants:[],history:[historical]},[{id:'member',messages:[oldMessage]}]);
assert.equal(repaired.length,1,'old native copy without its marker cannot duplicate an immutable prefix');assert.equal(repaired[0].visibility,'group');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'metacode-rewrite-'));
const now=new Date().toISOString(),text='immutable retained history '.repeat(1000);
const make=id=>({id,ownerUserId:'owner',workspaceId:'ws',title:'Edit test',engine:'codex',status:'completed',revision:1,updatedAt:now,createdAt:now,engineSessionId:'discard-thread',codexThreadId:'discard-thread',pendingInputs:[{id:'stale-queue'}],usage:{input_tokens:42},messages:[{id:'prior',role:'user',text,createdAt:now},{id:'target',role:'user',text:'old',createdAt:now},{id:'discard',role:'assistant',text:'discarded answer',createdAt:now}]});
let store=new WorkbenchStateStore(root);
const initial={settings:{},workspaces:[],sessions:[make('source')],delegatedTasks:[],mcpServers:[],skillFolders:[],skillOrganizations:[],capabilityProfiles:[],providerConnections:[]};
try{
  const source=initial.sessions[0];
  store.save(initial);
  prepareConversationEdit(source,'target',{text:'new'},{requestId:'edit-request',entryId:'target',inputId:'input-request',fingerprint:'test'},m=>['user','assistant'].includes(m.role));
  assert.equal(source.id,'source');assert.equal(source.messages.length,2);assert.equal(source.messages[1].id,'target');assert.equal(source.messages[1].text,'new');assert.equal(source.engineSessionId,null);assert.equal(source.usage.input_tokens,42);
  const branch=structuredClone(source);branch.id='branch';branch.messages[0].payload={conversationHistory:true};branch.messages[1].payload={conversationHistory:true};branch.conversationPath={context:source.conversationContext};
  initial.sessions.push(branch);store.save(initial);
  let contexts=new TaskContextStore(store.db),collaboration=new TaskCollaborationStore(store.db);
  const task=contexts.ensure({kind:'session',id:'source',executionRoot:root},'owner','ws','test');
  const other=contexts.ensure({kind:'session',id:'branch',executionRoot:root},'owner','ws','branch');
  const entry={id:'frozen',kind:'instruction',createdAt:now,visibility:'group',recipients:['source'],historical:true,instruction:{id:'frozen',text,createdAt:now,references:[],mode:'queue',deliveries:[],fingerprint:'x'}};
  collaboration.update(task.id,root,undefined,s=>{s.history=[entry];});
  collaboration.update(other.id,root,undefined,s=>{s.history=[entry];});
  const count=()=>Number(store.db.prepare('SELECT count(*) AS n FROM conversation_text').get().n);
  assert.equal(count(),1,'large frozen text shared between sessions and group prefixes');
  assert.match(store.db.prepare('SELECT json FROM sessions WHERE id=?').get('source').json,/\$conversationText/);
  assert.match(store.db.prepare('SELECT json FROM session_messages WHERE session_id=? AND id=?').get('branch','prior').json,/\$conversationText/);
  assert.equal(collaboration.get(task.id,root).history[0].instruction.text,text);
  // Ordinary native message storage remains backward-readable and searchable.
  assert.match(store.db.prepare('SELECT json FROM session_messages WHERE session_id=? AND id=?').get('source','prior').json,/immutable retained history/);
  store.close();store=new WorkbenchStateStore(root);const loaded=store.load();
  assert.deepEqual(loaded.sessions[0].conversationContext,JSON.parse(JSON.stringify(source.conversationContext)));
  assert.deepEqual(loaded.sessions[1].messages,JSON.parse(JSON.stringify(branch.messages)));
  assert.deepEqual(store.save(loaded).sessionIds,[],'reload cache must not rewrite hydrated histories');
  contexts=new TaskContextStore(store.db);collaboration=new TaskCollaborationStore(store.db);
  loaded.sessions=loaded.sessions.filter(s=>s.id==='branch');store.save(loaded);
  contexts.unlink({kind:'session',id:'source'},'owner');
  new FrozenConversationText(store.db).collectGarbage();assert.equal(count(),1,'branch lifetime independent of deleted source');
  assert.equal(collaboration.get(other.id,root).history[0].instruction.text,text);
  // Changing a retained prefix drops references to the old prefix rather than keeping hidden versions.
  collaboration.update(other.id,root,undefined,s=>{s.history=[];});loaded.sessions=[];store.save(loaded);assert.equal(count(),0);
  collaboration.update(other.id,root,undefined,s=>{s.history=[entry];});
  const serialized=store.db.prepare('SELECT json FROM task_collaboration WHERE task_id=?').get(other.id).json;
  store.db.exec("CREATE TRIGGER fail_history BEFORE UPDATE ON task_collaboration BEGIN SELECT RAISE(ABORT,'persist failed'); END");
  assert.throws(()=>collaboration.update(other.id,root,undefined,s=>{s.history[0].instruction.text='uncommitted history '.repeat(300);}),/persist failed/);
  assert.equal(store.db.prepare('SELECT json FROM task_collaboration WHERE task_id=?').get(other.id).json,serialized);assert.equal(count(),1,'failed transaction cannot leak orphan history blobs');
  store.db.exec('DROP TRIGGER fail_history');
  contexts.handoff(other.id,'owner',sessionHandoff({...make('branch'),messages:[{id:'m1',role:'user',text:'OLD QUESTION',createdAt:now},{id:'m2',role:'user',text:'CUT LATER',createdAt:now}]}));
  contexts.rewriteConversationHistory(other.id,'owner',['branch'],[{sessionId:'branch',messageId:'m1',text:'NEW QUESTION',createdAt:now}]);
  assert.deepEqual(contexts.exportHistorySnapshot(other.id,'owner').entries.map(e=>e.text),['NEW QUESTION']);
  assert.equal(sessionHandoff({...make('branch'),messages:[{id:'private',role:'user',text:'PRIVATE',createdAt:now,payload:{historyArchiveSkip:true}}]}).userRequests.length,0);

  const session=make('race'),gate=new SessionSubmissionGate();let cleanup=0,send=0,failCleanup=true;
  const host={lock:(s,action)=>gate.run(s.id,action),stop:async()=>{},save:async()=>{},narrative:m=>m.role==='user',committed:async()=>{cleanup++;if(failCleanup)throw Error('cleanup failure');},
    submit:(s,draft,_input,key,epoch)=>gate.run(`send:${s.id}`,async()=>{assertConversationEpoch(s.conversationEpoch,epoch);if(s.conversationEdit.requestId!==key)throw Error('superseded');if(s.conversationEdit.draft){send++;delete s.conversationEdit.draft;}return s;})};
  await assert.rejects(editConversationInPlace(host,session,'target',{text:'new'},'race-request',0,'old'),/cleanup failure/);
  assert.ok(session.conversationEdit.cleanupPending);failCleanup=false;
  await Promise.all(Array.from({length:6},()=>editConversationInPlace(host,session,'target',{text:'new'},'race-request',0,'old')));
  assert.equal(send,1);assert.equal(cleanup,2);assert.equal(session.conversationEpoch,1);
  // Hold a prepared request before submission, then supersede it: stale generation must never run.
  let released,entered;const enteredPromise=new Promise(r=>{entered=r;}),release=new Promise(r=>{released=r;});
  const raceHost={...host,committed:async()=>{},submit:async(...args)=>{if(args[3]==='first-edit'){entered();await release;}return host.submit(...args);}};
  const first=editConversationInPlace(raceHost,session,'target',{text:'first'},'first-edit',1,'new');await enteredPromise;
  await editConversationInPlace(raceHost,session,'target',{text:'second'},'second-edit',2,'first');released();await assert.rejects(first,/已被编辑/);assert.equal(session.messages.at(-1).text,'second');
  assert.equal(groupSidebarTasks([{kind:'chat',task:{...make('legacy-1'),conversationFamilyId:'legacy'}},{kind:'chat',task:{...make('legacy-2'),conversationFamilyId:'legacy'}}]).length,2,'legacy paths remain accessible as independent chats without a version selector');
  console.log('Conversation rewrite: frozen-text dedup/GC, roundtrip, transaction rollback, MCP history replacement, private archive isolation, retry cleanup and superseded-submit fences passed');
}finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
