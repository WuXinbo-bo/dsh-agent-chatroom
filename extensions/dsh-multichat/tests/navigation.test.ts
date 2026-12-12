import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomNavigation } from '../src/host/room-navigation.js';
import { openBranchRoom, openMemberSession } from '../src/client/navigation.js';
import type { MemberRecord, RoomRecord } from '../src/shared/contracts.js';
import type { CollaborationRequest } from '../vendor/metacode/src/collaboration/useTaskCollaboration.js';

test('old and branched rooms get one durable native entry under concurrent opens', async () => {
  const room: RoomRecord = {id:'branch',anchorId:'logical',memberIds:['logical'],root:'/workspace',nativeWorkspaceId:'native-ws',taskId:'task',title:'分支',createdAt:''};
  const rooms = new Map([[room.id, room]]), members = new Map([['logical', {roomId:room.id} as MemberRecord]]);
  let created = 0, saved = 0;
  const navigation = new RoomNavigation(rooms, members, async (id, root, workspaceId) => {
    created++; assert.equal(root, room.root);assert.equal(workspaceId,room.nativeWorkspaceId); await Promise.resolve(); return id;
  }, () => saved++);
  const [a, b] = await Promise.all([navigation.open('branch'), navigation.open('branch')]);
  assert.equal(a, b); assert.notEqual(a, room.anchorId); assert.equal(created, 1); assert.equal(saved, 1);
  assert.equal(navigation.roomForMember('logical'), room);
  assert.equal(await navigation.open('branch'), a);
  assert.equal(created, 1);
  room.archivedAt = 'now'; await assert.rejects(navigation.open('branch'), /归档/);
});

test('native and branch navigation resolve the correct Session domains before opening', async () => {
  const calls: string[] = [], opened: string[] = [];
  const request = (async (path: string) => {
    calls.push(path);
    return {sessionId:path.endsWith('/native')?'native-session':'branch-host'};
  }) as CollaborationRequest;
  await openMemberSession(request, 'logical', id => opened.push(id));
  await openBranchRoom(request, 'branch-member', id => opened.push(id));
  assert.deepEqual(calls, ['/api/multichat/members/logical/native','/api/multichat/members/branch-member/room']);
  assert.deepEqual(opened, ['native-session','branch-host']);
  const failing = (async () => {throw new Error('会话不可用');}) as CollaborationRequest;
  await assert.rejects(openMemberSession(failing,'logical',id=>opened.push(id)),/不可用/);
  assert.equal(opened.length,2);
});

test('an unsaved room entry is retried with the same native identity', async () => {
  const room = {id:'retry',root:'/workspace'} as RoomRecord;
  const created: string[] = [];
  let writes = 0;
  const navigation = new RoomNavigation(new Map([[room.id, room]]), new Map(), async id => {
    created.push(id); return id;
  }, () => { if (++writes === 1) throw new Error('disk unavailable'); });
  await assert.rejects(navigation.open(room.id), /disk unavailable/);
  assert.equal(room.hostSessionId, undefined);
  assert.equal(await navigation.open(room.id), 'multichat-room-retry');
  assert.deepEqual(created, ['multichat-room-retry','multichat-room-retry']);
});
