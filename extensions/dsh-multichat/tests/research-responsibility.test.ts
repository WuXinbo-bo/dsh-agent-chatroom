import assert from 'node:assert/strict';
import test from 'node:test';
import { projectDshEvents } from '../src/bridge/dsh/event-projection.js';
import { observeNativeTurn } from '../vendor/metacode/server/engines/turnLifecycle.js';
import { responseResearchEvidence } from '../vendor/metacode/server/tasks/groupResponseObligations.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import type { DshEvent } from '../src/shared/contracts.js';

test('personal research uses successful DSH web receipts from its own exact input', () => {
  const events: DshEvent[] = [];
  const add = (type: string, data: Record<string, unknown>) => events.push({seq:events.length+1,time:events.length+1,type,data});
  const input = (turn: number, key: string) => {
    add('turn/start',{turn});
    add('user/message',{id:key,source:{kind:'dsh-multichat',requestId:key},content:[{type:'text',text:key}]});
  };
  const web = (id: string, isError: boolean) => {
    add('tool/call',{callId:id,name:'web_fetch',arguments:{url:'https://example.com'}});
    add('tool/result',{message:{toolCallId:id,isError,content:[{type:'text',text:isError?'network failed':'Example Domain'}]}});
  };
  const end = () => {
    add('assistant/message',{message:{content:[{type:'text',text:'成员答复'}]}});
    add('turn/end',{reason:{kind:'completed'}});
  };
  input(1,'previous');web('old-web',false);end();
  input(2,'personal-failed');web('failed-web',true);end();
  input(3,'personal-success');web('current-web',false);end();
  const session = {id:'logical-member',engine:'dsh',status:'completed',messages:projectDshEvents(events,'native-member')} as Session;
  const failed = observeNativeTurn(session,'personal-failed',false);
  assert.equal(failed.outcome,'completed'); // A completed model answer is not completed research.
  assert.deepEqual(responseResearchEvidence(failed.messages),[]);
  const current = observeNativeTurn(session,'personal-success',false);
  const evidence = responseResearchEvidence(current.messages);
  assert.equal(evidence.length,1);
  assert.equal(current.messages.find(m=>m.id===evidence[0])?.sourceId,'current-web');
  assert.ok(!current.messages.some(m=>m.sourceId==='old-web'||m.sourceId==='failed-web'));
});
