import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskContextStore } from '../vendor/metacode/server/tasks/context.js';
import { TaskCollaborationStore } from '../vendor/metacode/server/tasks/collaboration.js';
import { createConversationExchange } from '../vendor/metacode/server/tasks/conversationRouting.js';
import { consumeGroupChatRouting } from '../vendor/metacode/server/tasks/groupChat.js';
import { advanceTeamWork } from '../vendor/metacode/server/tasks/teamWorkDispatch.js';
import { registerTaskCollaborationRoutes } from '../vendor/metacode/server/tasks/collaborationRoutes.js';
import { groupRunState } from '../vendor/metacode/server/tasks/groupRunState.js';
import { dispatchExpress } from '../src/host/express-transport.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import type { TeamTurn } from '../vendor/metacode/server/tasks/teamActivity.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'multichat-parallel-')), db = new DatabaseSync(':memory:');
  const contexts = new TaskContextStore(db), store = new TaskCollaborationStore(db);
  const sessions = ['a', 'b', 'c'].map(id => ({ id, title: id, engine: 'codex', ownerUserId: 'owner', workspaceId: 'ws',
    status: 'idle', revision: 1, messages: [], pendingInputs: [] }) as unknown as Session);
  const task = contexts.ensure({ kind: 'session', id: 'a', executionRoot: root }, 'owner', 'ws', 'Parallel admission');
  for (const s of sessions.slice(1)) contexts.link(task.id, { kind: 'session', id: s.id, executionRoot: root }, 'owner', 'ws');
  store.update(task.id, root, undefined, state => {
    state.participants = sessions.map(s => ({ sessionId: s.id, label: s.id, permission: 'reply', writeScope: [] }));
    state.instructions.push({ id: 'message', text: '两人分别回答，然后由第三人综合。', mode: 'queue', visibility: 'group', responsePolicy: 'each',
      references: [], fingerprint: 'message', createdAt: new Date().toISOString(), deliveries: [], exchangeId: 'message' });
    const a = createConversationExchange(state, sessions, state.instructions[0].text, ['a', 'b', 'c'], 'message', () => false, [], true, true, true);
    state.conversation = { schemaVersion: 1, exchanges: [a] };
    const first = a.work!.items[0];
    const routing = { id: 'routing', sessionId: first.sessionId, workItemId: first.id, state: 'done', nativeOutcome: 'completed' } as TeamTurn;
    a.turns.push(routing);
    const parsed = consumeGroupChatRouting(a, routing, first, JSON.stringify({ members: ['a', 'b', 'c'], exclusive: true, followup: false,
      responsibilities: sessions.map(s => ({ member: s.id, requirements: ['response'], stages: [{ key: s.id, task: `提交${s.id}的真实贡献`,
        requirements: ['response'], after: s.id === 'c' ? ['a', 'b'] : [] }] })) }));
    assert.equal(parsed.issue, undefined);
  });
  const state = () => store.get(task.id, root);
  const advance = (submit: (s: Session, prompt: string, key: string) => Promise<void>) =>
    advanceTeamWork(store, task.id, root, state().conversation!.exchanges[0], sessions, () => false, submit);
  return { root, db, contexts, store, sessions, task, state, advance,
    dispose() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('slow native admission does not hold an independent member or release dependent work', async () => {
  const f = fixture(), gate = deferred(), calls: Array<{ session: Session; prompt: string; key: string }> = [];
  const submit = async (session: Session, prompt: string, key: string) => {
    calls.push({ session, prompt, key });
    assert.ok(f.state().conversation!.exchanges[0].turns.some(t => t.mutationId === key && t.submittedAt), 'native submission has a durable owner');
    if (session.id === 'a') await gate.promise;
  };
  const pending = f.advance(submit);
  try {
    assert.deepEqual(calls.map(c => c.session.id), ['a', 'b'], 'b starts while a is still awaiting native admission');
    gate.resolve(); await pending;
    assert.equal(f.state().conversation!.exchanges[0].turns.filter(t => t.state === 'sent').length, 2);
    for (const { session, prompt, key } of calls) {
      session.status = 'completed';
      session.messages.push(
      { id: `input-${session.id}`, role: 'user', text: prompt, payload: { clientMutationId: key }, createdAt: new Date().toISOString() },
      { id: `answer-${session.id}`, role: 'assistant', text: `${session.id}的真实回答`, createdAt: new Date().toISOString() },
      { id: `end-${session.id}`, role: 'event', eventType: 'turn.completed', text: 'done', createdAt: new Date().toISOString() });
    }
    await f.advance(submit);
    assert.deepEqual(calls.map(c => c.session.id), ['a', 'b', 'c'], 'c starts only after both real answers are collected');
    assert.match(calls[2].prompt, /a的真实回答/); assert.match(calls[2].prompt, /b的真实回答/);
  } finally { gate.resolve(); await pending; f.dispose(); }
});

test('one rejected admission preserves its peer input and keeps dependent work waiting', async () => {
  const f = fixture(), gate = deferred(), calls: string[] = [];
  const pending = f.advance(async session => { calls.push(session.id); if (session.id === 'a') { await gate.promise; throw Error('provider admission failed'); } });
  try {
    assert.deepEqual(calls, ['a', 'b']); gate.resolve(); await pending;
    const turns = f.state().conversation!.exchanges[0].turns;
    assert.equal(turns.find(t => t.sessionId === 'a' && t.id !== 'routing')!.state, 'blocked');
    assert.equal(turns.find(t => t.sessionId === 'b')!.state, 'sent');
    assert.ok(!turns.some(t => t.sessionId === 'c'));
  } finally { gate.resolve(); await pending; f.dispose(); }
});

test('urgent stop owns every parallel pending input and late acknowledgements cannot restart them', async () => {
  const f = fixture(), gate = deferred(), keys: string[] = [], interrupted: string[] = [];
  const app = express(); app.use(express.json()); app.use((req, _res, next) => { Object.assign(req, { authUser: { id: 'owner', role: 'owner' } }); next(); });
  registerTaskCollaborationRoutes(app, { store: f.contexts, collaboration: f.store, sessionById: id => f.sessions.find(s => s.id === id),
    workflowById: () => null, executionRootForSession: () => f.root, createConversation: async () => { throw Error('unused'); },
    publishWorkflowResult() {}, changed() {}, isRunning: () => false, submit: async () => {}, deferDispatch: true, wake() {},
    interruptInput: async (_s, key) => { interrupted.push(key); gate.resolve(); return 'queued'; },
    useRoomMessages: () => true, useNaturalTeam: () => true, useAutonomousParticipation: () => true, useDialogueProtocol: () => true, useGroupChatProtocol: () => true });
  const pending = f.advance(async (_session, _prompt, key) => { keys.push(key); await gate.promise; });
  try {
    assert.equal(keys.length, 2);
    const scope = groupRunState({ ...f.state(), sessions: f.sessions.map(s => ({ ...s, needsAttention: null })) });
    const response = await dispatchExpress(app, { path: `/api/task-contexts/${f.task.id}/collaboration/stop`, method: 'POST',
      body: { sessionId: 'a', requestId: 'stop-parallel', conversationEpoch: 0, activityIds: scope.activityIds, instructionIds: scope.instructionIds } });
    assert.equal(response.status, 200, JSON.stringify(await response.json())); await pending;
    assert.deepEqual([...interrupted].sort(), [...keys].sort());
    const a = f.state().conversation!.exchanges[0];
    assert.equal(a.state, 'completed'); assert.equal(a.work!.conversation!.participation!.completion!.outcome, 'cancelled');
    assert.ok(a.work!.items.every(i => !['waiting', 'running'].includes(i.state)));
    assert.ok(a.turns.filter(t => keys.includes(t.mutationId)).every(t => t.nativeOutcome === 'cancelled'));
  } finally { gate.resolve(); await pending; f.dispose(); }
});
