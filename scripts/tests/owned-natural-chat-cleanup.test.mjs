import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createOwnedNaturalChatCleanup} from '../owned-natural-chat-cleanup.mjs';

test('teardown retries a real revision race with the same owned activity and idempotency key',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-cleanup-race-'));
  const root=path.join(directory,'project'),evidence=path.join(directory,'evidence');
  await fs.mkdir(root);await fs.mkdir(evidence);
  const room={id:'owned',taskId:'task',root,anchorId:'a',memberIds:[]},actions=[];
  let cancelled=false,purged=false,revision=1,stops=0,starts=0;
  const api=async(route,method='GET',body)=>{
    if(route==='/api/multichat/rooms')return {rooms:purged?[]:[room]};
    if(route.endsWith('/timeline?sessionId=a'))return {entries:[]};
    if(route.endsWith('/sessions'))return {members:[]};
    if(route.endsWith('/activity-action')) {
      actions.push(body);assert.equal(body.activityId,'exchange');assert.equal(body.revision,revision);
      if(actions.length===1){revision++;throw Error('协作内容已更新，请刷新后重试');}
      cancelled=true;return {};
    }
    if(method==='PATCH')return {};
    return {revision,sessions:[],conversation:{exchanges:[{id:'exchange',state:cancelled?'cancelled':'ready',turns:[]}]}};
  };
  const cleanup=createOwnedNaturalChatCleanup({api,rpc:async()=>({items:[]}),stopHost:async()=>{stops++;},startHost:async()=>{starts++;},
    purgeOffline:async({archiveResultFile})=>{purged=true;await fs.rm(root,{recursive:true});await fs.writeFile(archiveResultFile,JSON.stringify({physicalPurge:true,purgeCounts:{rooms:1}}));}});
  try {
    const result=await cleanup({resources:[{state:'created',roomId:room.id,taskId:room.taskId,root,memberIds:[],case:'race'}],evidenceDirectory:evidence});
    assert.equal(result.verified,true);assert.equal(actions.length,2);assert.equal(actions[0].requestId,actions[1].requestId);
    assert.equal(stops,1);assert.equal(starts,1);await fs.stat(path.join(evidence,'race-before-cleanup.json'));
  } finally {await fs.rm(directory,{recursive:true,force:true});}
});
