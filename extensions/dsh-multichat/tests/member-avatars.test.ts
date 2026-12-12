import assert from 'node:assert/strict';
import test from 'node:test';
import { MEMBER_AVATARS, assignMemberAvatars, memberAvatarKey, parseMemberAvatars } from '../src/client/member-avatars.js';

test('ten members receive distinct avatars even when their initial hashes collide', () => {
  const members = Array.from({ length: 10 }, (_, index) => `member-${index}`);
  const assignments = assignMemberAvatars(members);
  assert.equal(new Set(Object.values(assignments)).size, MEMBER_AVATARS.length);
  assert.deepEqual(assignMemberAvatars(members), assignments);
  assert.equal(Object.keys(assignMemberAvatars([...members, 'eleventh'], assignments)).length, 11);
});

test('saved identities survive reordering, membership changes and rejoining', () => {
  const original = assignMemberAvatars(['alice', 'bob', 'carol']);
  const reordered = assignMemberAvatars(['carol', 'alice', 'bob'], original);
  assert.deepEqual(reordered, original);
  const changed = assignMemberAvatars(['bob', 'diana'], original);
  assert.equal(changed.bob, original.bob);
  assert.equal(changed.alice, original.alice);
  assert.notEqual(changed.diana, changed.bob);
  assert.equal(assignMemberAvatars(['alice', 'bob', 'diana'], changed).alice, original.alice);
  assert.deepEqual(original, reordered, 'assignment does not mutate saved identities');
});

test('browser persistence rejects malformed or unknown avatars and scopes by room', () => {
  for (const raw of [null, 'broken', '[]', '42', 'null']) assert.deepEqual(parseMemberAvatars(raw), {});
  assert.deepEqual(parseMemberAvatars('{"alice":"sprout","bob":"unknown","carol":4}'), { alice: 'sprout' });
  const saved = assignMemberAvatars(['alice', 'bob']);
  assert.deepEqual(parseMemberAvatars(JSON.stringify(saved)), saved);
  assert.notEqual(memberAvatarKey('room-one'), memberAvatarKey('room-two'));
});
