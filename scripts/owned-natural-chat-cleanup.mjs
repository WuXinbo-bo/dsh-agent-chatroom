import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

/** Environment-neutral suite teardown. Authentication and the installation's
 * stop/start/offline purge commands belong to its local acceptance adapter.
 * No title matching, live database writes or reused-room deletion. */
export function createOwnedNaturalChatCleanup({api,rpc,stopHost,startHost,purgeOffline}) {
  for(const fn of [api,rpc,stopHost,startHost,purgeOffline])assert.equal(typeof fn,'function','Cleanup requires explicit environment operations');
  return async function cleanupOwnedTests({resources,evidenceDirectory}) {
    const save=(name,value)=>fs.writeFile(path.join(evidenceDirectory,name),JSON.stringify(value,null,2)+'\n',{mode:0o600});
    assert.ok(resources.length&&resources.every(r=>r.state==='created'&&r.roomId&&r.taskId&&r.root),'Creation outcome unresolved; preserve ownership manifest');
    assert.equal(new Set(resources.map(r=>r.roomId)).size,resources.length);
    const {rooms}=await api('/api/multichat/rooms'),candidates=[];
    for(const resource of resources) {
      const room=rooms.find(r=>r.id===resource.roomId);
      assert.ok(room&&room.taskId===resource.taskId&&await fs.realpath(room.root)===await fs.realpath(resource.root),'Owned room identity changed');
      assert.ok(!rooms.some(r=>r.id!==room.id&&(r.root===room.root||r.taskId===room.taskId)),'Shared test project/task');
      const evidenceRelative=path.relative(await fs.realpath(room.root),await fs.realpath(evidenceDirectory));
      assert.ok(evidenceRelative.startsWith('..'+path.sep)||path.isAbsolute(evidenceRelative),'Evidence must survive project deletion');
      const base=`/api/task-contexts/${room.taskId}/collaboration`,suffix=`?sessionId=${room.anchorId}`;
      let state=await api(base+suffix);
      await save(`${resource.case}-before-cleanup.json`,{state,timeline:await api(base+'/timeline'+suffix)});
      // Teardown is an explicit cancellation of this run's unfinished test
      // work, never an acceptance result. Collect in-flight outcomes first.
      for(const exchange of [...(state.conversation?.exchanges||[]),...(state.activities||[])]) {
        if(['completed','cancelled'].includes(exchange.state))continue;
        // The official API requires the current room revision, which scheduler
        // receipts can change after a read. Retry only that conflict, with the
        // same exact owned activity and idempotency key, never another action.
        const requestId=crypto.randomUUID();
        for(let attempt=0;;attempt++) {
          state=await api(base+suffix);
          if(['completed','cancelled'].includes(state.conversation?.exchanges?.find(e=>e.id===exchange.id)?.state))break;
          try {
            await api(base+'/activity-action','POST',{sessionId:room.anchorId,revision:state.revision,activityId:exchange.id,action:'finish',requestId});break;
          } catch(error) {
            if(attempt>=3||!/协作内容已更新，请刷新后重试|请刷新协作内容后重试/.test(String(error)))throw error;
            await new Promise(resolve=>setTimeout(resolve,50*(attempt+1)));
          }
        }
        state=await api(base+suffix);
      }
      for(let n=0;n<60&&state.sessions.some(s=>s.status==='running'||s.pendingInputs?.length);n++) {
        await new Promise(resolve=>setTimeout(resolve,500));state=await api(base+suffix);
      }
      assert.ok(!state.sessions.some(s=>s.status==='running'||s.pendingInputs?.length),'Owned test still active');
      assert.ok(![...(state.conversation?.exchanges||[]),...(state.activities||[])].some(e=>e.turns.some(t=>t.nativeOutcome==='unknown'||t.state==='sent')),'Owned native result unresolved');
      const {members}=await api(`/api/multichat/rooms/${room.id}/sessions`);
      assert.ok(members.every(m=>!m.history?.length),'Historical generations need explicit ownership support before purge');
      assert.ok(room.memberIds.every(id=>resource.memberIds.includes(id)),'Unexpected current member');
      candidates.push({roomId:room.id,taskId:room.taskId,root:await fs.realpath(room.root),memberIds:members.map(m=>m.id),
        nativeSessionIds:[...new Set([...members.flatMap(m=>m.sessionId?[m.sessionId]:[]),...(resource.nativeSessionIds||[])])],
        ...(resource.nativeSessionOwnership?{nativeSessionOwnership:resource.nativeSessionOwnership}:{}),evidenceFile:path.join(evidenceDirectory,`${resource.case}-before-cleanup.json`)});
    }
    const native=(await rpc('session/list',{_request:{}})).items;
    assert.ok(!native.some(s=>s.running||Object.values(s.projections?.values?.inbox||{}).some(queue=>Array.isArray(queue)&&queue.length)),'Other host work is active; maintenance deferred');
    const selected=[];
    for(const candidate of candidates) {
      const atRoot=native.filter(s=>s.cwd===candidate.root);
      const known=new Set(candidate.nativeSessionIds);
      for(const session of atRoot) {
        assert.ok(known.has(session.sessionId)||session.sessionId===`multichat-room-${candidate.roomId}`||session.sessionId.startsWith('multichat-check-'),'Unowned native session shares the test root');
        selected.push(session.sessionId);
        // Persist official native records before the installation disappears.
        const throughSeq=session.projections?.asOfSeq;
        assert.ok(Number.isSafeInteger(throughSeq)&&throughSeq>=-1,'Native list has no persisted history cut');
        const pages=[];let beforeSeq;
        for(;;) {
          const page=await rpc('session/page',{request:{address:{kind:'session',sessionId:session.sessionId},throughSeq,maxMessages:100,...(beforeSeq===undefined?{}:{beforeSeq})}});
          pages.push(page);if(!page.hasMore)break;
          const next=Math.min(...page.records.map(r=>r.event.seq));
          assert.ok(Number.isSafeInteger(next)&&next>=0&&(beforeSeq===undefined||next<beforeSeq),'Native history cursor did not advance');beforeSeq=next;
        }
        await save(`native-${encodeURIComponent(session.sessionId)}.json`,{session,pages});
      }
      assert.ok(candidate.nativeSessionIds.every(id=>selected.includes(id)),'Native directory missing a declared member');
    }
    const handoffFile=path.join(evidenceDirectory,'cleanup-handoff.json'),archiveResultFile=path.join(evidenceDirectory,'cleanup-result.json');
    const result={roomIds:candidates.map(c=>c.roomId),nativeSessionIds:[...new Set(selected)],roots:candidates.map(c=>c.root),archivedRooms:[],archivedNative:[]};
    await save('cleanup-handoff.json',{candidates,retain:[]});await save('cleanup-result.json',result);
    for(const candidate of candidates) {
      await api(`/api/multichat/rooms/${candidate.roomId}`,'PATCH',{archived:true});result.archivedRooms.push(candidate.roomId);await save('cleanup-result.json',result);
    }
    for(const sessionId of result.nativeSessionIds) {
      await rpc('workspace/archiveSession',{request:{sessionId}});result.archivedNative.push(sessionId);await save('cleanup-result.json',result);
    }
    try {await stopHost();await purgeOffline({handoffFile,archiveResultFile});}
    finally {await startHost();}
    const purged=JSON.parse(await fs.readFile(archiveResultFile,'utf8'));
    assert.equal(purged.physicalPurge,true,'Archive alone is not physical cleanup');
    const remainingRooms=(await api('/api/multichat/rooms')).rooms.filter(r=>result.roomIds.includes(r.id));
    const remainingNative=(await rpc('session/list',{_request:{}})).items.filter(s=>result.nativeSessionIds.includes(s.sessionId)||result.roots.includes(s.cwd));
    const remainingRoots=[];
    for(const root of result.roots) {try{await fs.stat(root);remainingRoots.push(root);}catch(error){if(error.code!=='ENOENT')throw error;}}
    const residual={rooms:remainingRooms.map(r=>r.id),native:remainingNative.map(s=>s.sessionId),roots:remainingRoots};
    await save('cleanup-verification.json',residual);
    assert.ok(!residual.rooms.length&&!residual.native.length&&!residual.roots.length,'Test resources remain after teardown');
    return {physicalPurge:true,verified:true,counts:purged.purgeCounts,residual};
  };
}
