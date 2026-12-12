import assert from 'node:assert/strict';
import test from 'node:test';
import { presentGroupMessage } from '../src/host/presentation.js';
import { projectDshEvents } from '../src/bridge/dsh/event-projection.js';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import { TaskContextStore } from '../vendor/metacode/server/tasks/context.js';
import { TaskCollaborationStore, collaborationVersion } from '../vendor/metacode/server/tasks/collaboration.js';
import { registerTaskCollaborationRoutes } from '../vendor/metacode/server/tasks/collaborationRoutes.js';

test('group presentation hides control envelopes while native handoff text stays intact', () => {
  const raw = '真实回复。\n<team_update>{"room":{"action":"answer"}}</team_update>';
  const message = projectDshEvents([{seq:1,time:1,type:'assistant/message',data:{message:{content:[{type:'text',text:raw}]}}}], 'native')[0];
  const visible = presentGroupMessage(message);
  assert.equal(visible.text, '真实回复。');
  assert.equal(visible.activity?.summary, '真实回复。');
  assert.equal(message.text, raw, 'the scheduler must still consume the exact native protocol');
  assert.match(message.activity!.summary, /team_update/);
  assert.equal(presentGroupMessage({...message,role:'user'}).text, raw, 'quoted user instructions remain literal');
  assert.equal(presentGroupMessage({...message,role:'event'}).text, raw, 'diagnostic evidence is retained');
});

test('streaming control data and completion markers never become public prose', () => {
  const message = {id:'live',createdAt:'',role:'assistant' as const,text:'结论。\n<team_update>{"requests":['};
  assert.equal(presentGroupMessage(message).text, '结论。');
  assert.equal(presentGroupMessage({...message,text:'结束。<team_finish/>'}).text, '结束。');
  assert.equal(presentGroupMessage({...message,text:'裁判结论。<team_decision>{"action":"finish"}</team_decision>'}).text, '裁判结论。');
});

test('member previews and references use public text while versions track the native result', async () => {
  const db = new DatabaseSync(':memory:');
  const store = new TaskContextStore(db), collaboration = new TaskCollaborationStore(db);
  const root = tmpdir();
  const raw = '实际结论。\n<team_update>{"done":true}</team_update>';
  const session = {id:'member',engine:'codex',ownerUserId:'owner',workspaceId:'workspace',title:'成员',status:'completed',revision:1,
    messages:[{id:'answer',role:'assistant',text:raw}]} as Session;
  const task = store.ensure({kind:'session',id:session.id,executionRoot:root},'owner','workspace','验收');
  const app = express();
  app.use(express.json());
  app.use((req,_res,next)=>{Object.assign(req,{authUser:{id:'owner',role:'owner'}});next();});
  registerTaskCollaborationRoutes(app, {store,collaboration,presentMessage:presentGroupMessage,
    sessionById:id=>id===session.id?session:undefined,workflowById:()=>null,
    executionRootForSession:()=>root,createConversation:async()=>session,
    publishWorkflowResult:()=>{},changed:()=>{},isRunning:()=>false,submit:async()=>{},
  });
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/task-contexts/${task.id}/collaboration`;
  const post = (suffix:string,body:Record<string,unknown>)=>fetch(base+suffix,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:session.id,...body})});
  try {
    const snapshot = await fetch(base+'?sessionId=member').then(r=>r.json());
    const result = snapshot.sessions[0].latestResult;
    assert.equal(result.text,'实际结论。');
    assert.equal(result.version,collaborationVersion(raw));
    const response = await post('/reference',{reference:{kind:'message',sessionId:session.id,messageId:'answer',version:result.version}});
    assert.equal(response.status,200);
    const reference = await response.json();
    assert.equal(reference.excerpt,'实际结论。');
    assert.equal(reference.version,result.version);
    const reviewed = await post('/reviewed',{participantId:session.id,messageId:'answer',version:result.version});
    assert.equal(reviewed.status,200);
    assert.equal((await reviewed.json()).sessions[0].needsAttention,null);
    assert.equal(session.messages[0].text,raw);
    session.messages[0].text = raw.replace('true','false');
    assert.equal((await post('/reference',{reference})).status,409,'native changes still invalidate a displayed excerpt');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    db.close();
  }
});
