import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { TaskContextStore } from '../server/tasks/context.ts';
import { TaskCollaborationStore } from '../server/tasks/collaboration.ts';
import { registerTaskCollaborationRoutes } from '../server/tasks/collaborationRoutes.ts';
import { advanceTeamActivities } from '../server/tasks/teamActivityDispatch.ts';
import { consumeTeamWorkReply, planTeamWork } from '../server/tasks/teamWork.ts';
import { teamInputPermission } from '../server/tasks/teamPermissions.ts';
import { collaborationTimelineEntries } from '../server/tasks/collaborationTimeline.ts';
import { hasCollaborationInvitation } from '../server/tasks/collaborationExecutions.ts';

// Exercise the production HTTP/store/scheduler boundary with controlled native receipts.
// These are offline fixtures; real-provider validation uses the running workbench.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-conversation-activities-'));
const db = new DatabaseSync(':memory:');
const contexts = new TaskContextStore(db), store = new TaskCollaborationStore(db);
const sessions = ['a', 'b', 'c'].map(id => ({ id, title: id, engine: 'codex', ownerUserId: 'owner', workspaceId: 'ws', status: 'idle', revision: 0, messages: [], pendingInputs: [] }));
const members = sessions.map((s, i) => ({ sessionId: s.id, label: `${i + 1}号`, permission: 'full', writeScope: [] }));
const context = contexts.ensure({ kind: 'session', id: 'a', executionRoot: root }, 'owner', 'ws', 'Conversation regression');
for (const s of sessions.slice(1)) contexts.link(context.id, { kind: 'session', id: s.id, executionRoot: root }, 'owner', 'ws');
let calls = [], serial = 0;
const running = new Set();
async function submit(session, prompt, key) {
  assert.ok(!calls.some(c => c.key === key), 'a durable invitation is submitted once');
  assert.ok(!running.has(session.id), 'one native turn per member');
  const ledger = store.get(context.id, root), active = ledger.activities?.slice().reverse().find(a => a.state !== 'completed');
  if (active && ['preparing', 'running'].includes(active.state) && active.members.some(m => m.sessionId === session.id)) {
    assert.ok(hasCollaborationInvitation(ledger, session.id, key), 'native admission recognizes a public side-message invitation during an activity');
    assert.equal(hasCollaborationInvitation(ledger, session.id, 'unscheduled-personal-input'), false);
    assert.equal(hasCollaborationInvitation(ledger, 'outside-member', key), false);
  }
  calls.push({ id: session.id, prompt, key });
  running.add(session.id); session.status = 'running';
  session.messages.push({ id: `input-${++serial}`, role: 'user', text: prompt, payload: { clientMutationId: key }, createdAt: new Date().toISOString() });
}
function finish(id, text, failure = false, tool = false) {
  assert.ok(running.has(id), `member ${id} has an actual invitation`);
  const session = sessions.find(s => s.id === id);
  if (tool) session.messages.push({ id: `tool-${++serial}`, role: 'event', eventType: 'tool.completed', activityCategory: 'command', activityPhase: 'completed', text: 'fixture command receipt', createdAt: new Date().toISOString() });
  if (!failure) session.messages.push({ id: `reply-${++serial}`, role: 'assistant', text, createdAt: new Date().toISOString() });
  session.messages.push({ id: `terminal-${++serial}`, role: 'event', eventType: failure ? 'turn.failed' : 'turn.completed', text: failure ? 'fixture disconnect' : 'done', createdAt: new Date().toISOString() });
  session.status = failure ? 'failed' : 'completed'; running.delete(id);
}
const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.authUser = { id: 'owner', role: 'owner' }; next(); });
const controller = registerTaskCollaborationRoutes(app, {
  useRoomMessages: () => true, useNaturalTeam: () => true, store: contexts, collaboration: store,
  sessionById: id => sessions.find(s => s.id === id), workflowById: () => null, executionRootForSession: () => root,
  createConversation: async () => { throw Error('unused'); }, publishWorkflowResult() {}, changed() {},
  isRunning: id => running.has(id), submit: (s, _role, prompt, _mode, key) => submit(s, prompt, key),
});
const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/task-contexts/${context.id}/collaboration`;
const state = () => store.get(context.id, root);
const activity = () => state().activities.at(-1);
const exchange = () => state().conversation.exchanges.at(-1);
const tick = () => controller.tick();
const marker = value => `<team_update>${JSON.stringify(value)}</team_update>`;
function reset() {
  calls = []; running.clear();
  for (const s of sessions) { s.messages = []; s.status = 'idle'; }
  store.update(context.id, root, undefined, s => { s.activities = []; delete s.conversation; s.instructions = []; s.participants = structuredClone(members); });
}
async function send(text, extra = {}) {
  const id = extra.requestId || `message-${++serial}`;
  const response = await fetch(base + '/instructions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'a', text, requestId: id, recipients: ['a', 'b', 'c'], teamMode: 'auto', ...extra }) });
  const body = await response.json(); assert.equal(response.status, 200, JSON.stringify(body));
  return id;
}
async function interpret(decision, text = '收到这条消息。') {
  const e = exchange(), turn = e.turns.find(t => t.workItemId === e.work.items[0].id && t.state === 'sent');
  assert.ok(turn, 'interpretation has a native receipt boundary');
  assert.equal(teamInputPermission(state(), turn.sessionId, turn.mutationId), 'reply');
  finish(turn.sessionId, text + marker({ room: decision })); await tick(); await tick();
}
const plan = (count = 5, reviewTiming = 'final', policy = 'exact') => ({ goal: '比较两种方案', speakers: [{ member: '1号', role: '正方' }, { member: '2号', role: '反方' }], reviewer: '3号', rounds: { count, policy }, reviewTiming });
async function prepare(count = 5, timing = 'final') {
  await send('按角色先准备，收到后等我通知。');
  await interpret({ action: 'hold', plan: plan(count, timing), confirm: ['1号', '2号', '3号'] });
  for (const id of ['a', 'b', 'c']) finish(id, '本次新规则已收到。');
  await tick(); assert.equal(activity().state, 'ready');
  assert.ok(state().instructions[0].deliveries.every(d => d.receipt === 'replied'), 'confirmations and interpretation share correct message receipts');
}
function reviewEvidence(a = activity()) {
  return a.work.agreement.speakers.map(id => {
    const item = a.work.items.filter(i => i.sessionId === id && i.state === 'done' && i.agreementStep?.generation === a.work.agreement.generation && i.agreementStep.type === 'contribution').at(-1);
    return a.turns.find(t => t.id === item.resultTurnId).reply.id;
  });
}
try {
  reset();
  await send('“开始”这个词是什么意思？最多一次公开调用。', { requestId: 'plain-message' });
  assert.equal(calls.length, 1); assert.equal(state().activities.length, 0);
  assert.equal(exchange().work.openBudget, true, 'text does not turn ordinary chat into a fixed budget activity');
  await interpret({ action: 'answer' }, '这里是在询问词义。');
  await send('“开始”这个词是什么意思？最多一次公开调用。', { requestId: 'plain-message' });
  assert.equal(calls.length, 1, 'HTTP retry does not call the interpreter again');
  assert.equal(exchange().state, 'completed'); assert.equal(state().activities.length, 0);

  // Real-provider compatibility: a repeated confirmation roster is descriptive,
  // never an extra response invitation; conflicting targets must still fail.
  reset(); await send('先准备，大家分别确认。');
  const redundant = structuredClone(exchange()), redundantTurn = redundant.turns.at(-1);
  const conflict = consumeTeamWorkReply(redundant, redundantTurn, '准备。' + marker({ room: { action: 'hold', members: ['2号'], confirm: ['1号'] } }), root, members);
  assert.match(conflict.issue, /删除 members/); assert.equal(redundant.work.conversation.decision, undefined);
  await interpret({ action: 'hold', confirm: ['1号', '2号', '3号'], members: ['1号', '2号', '3号'] });
  assert.equal(exchange().work.conversation.decision.members, undefined);
  assert.equal(activity().turns.filter(t => t.kind === 'ack').length, 3);
  reset();

  await send('请2号回应这个观点。', { recipients: ['b', 'c'] });
  await interpret({ action: 'ask', members: ['3号'] });
  assert.equal(calls.at(-1).id, 'c'); finish('c', '这是我自己的回应。'); await tick();
  assert.equal(state().activities.length, 0, 'addressing multiple people does not create an activity');
  assert.ok(!collaborationTimelineEntries(state(), sessions).some(e => e.message?.role === 'assistant' && e.message.text === '收到这条消息。'), 'routing-only replies are not extra public answers');

  reset(); await prepare(5);
  const readyContract = JSON.stringify(activity().work.agreement);
  await send('正式开辩，我们现在开始交锋吧。'); await interpret({ action: 'start' }, '控制确认：正式开辩。');
  assert.equal(JSON.stringify(activity().work.agreement), readyContract, 'start preserves the prepared contract');
  const controlTurn = exchange().turns.at(-1), controlHidden = [];
  assert.ok(!collaborationTimelineEntries(state(), sessions, controlHidden).some(e => e.message?.text.includes('控制确认：正式开辩。')), 'a control interpretation is not an extra formal contribution');
  assert.ok(controlHidden.includes(`message:${controlTurn.sessionId}:${controlTurn.reply.id}`), 'a control receipt removes any previously cached routing bubble');
  assert.equal(state().instructions.at(-1).effect, '已开始活动');
  for (let round = 1; round <= 5; round++) {
    assert.equal(calls.at(-1).id, 'a'); assert.equal(activity().round, round);
    finish('a', `正方第${round}轮的真实论证。`); await tick();
    assert.equal(calls.at(-1).id, 'b');
    if (round === 1) {
      const before = JSON.stringify(activity().work.agreement);
      await send('3号，你如何理解“现在开始交锋”这句话？', { recipients: ['c'] });
      await interpret({ action: 'answer' }, '这是一个旁问。');
      assert.equal(JSON.stringify(activity().work.agreement), before); assert.ok(running.has('b'));
    }
    finish('b', `反方第${round}轮的真实反驳。`); await tick();
    if (round < 5) assert.ok(!activity().turns.some(t => t.sessionId === 'c' && t.kind !== 'ack'), 'final reviewer waits for all five real rounds');
  }
  assert.equal(calls.at(-1).id, 'c');
  finish('c', '基于双方五轮真实发言收尾。' + marker({ decision: 'finish', evidence: reviewEvidence() })); await tick();
  assert.equal(activity().state, 'completed');
  assert.equal(activity().turns.filter(t => t.kind !== 'ack' && t.state === 'done').length, 11, 'five rounds are ten contributions plus one final review');
  await send('活动结束了，我还有另一个问题。'); await interpret({ action: 'answer' });
  assert.equal(state().activities.length, 1, 'ending an activity leaves the group usable');

  reset(); await prepare(5); await send('请开始。'); await interpret({ action: 'start' });
  finish('a', '第一轮正方论证。'); await tick(); finish('b', '第一轮反方论证。'); await tick();
  const oldTurn = activity().turns.at(-1), oldGeneration = activity().work.agreement.generation;
  assert.equal(oldTurn.sessionId, 'a');
  await send('改成三轮，角色不变，已经完成的发言保留。', { recipients: ['c'] });
  await interpret({ action: 'revise', plan: plan(3) });
  const revised = activity();
  assert.equal(revised.work.agreement.count, 3); assert.equal(revised.round, 2);
  assert.equal(revised.work.items.filter(i => i.state === 'done' && i.agreementStep?.generation === oldGeneration + 1).length, 2);
  finish('a', '这是旧规则下迟到的第二轮回复。'); await tick();
  assert.equal(activity().work.items.find(i => i.id === oldTurn.workItemId).agreementStep.generation, oldGeneration);
  assert.equal(calls.at(-1).id, 'a', 'late old-generation reply cannot satisfy the new invitation');
  for (let round = 2; round <= 3; round++) {
    finish('a', `新约定正方第${round}轮。`); await tick(); finish('b', `新约定反方第${round}轮。`); await tick();
  }
  finish('c', '按新约定收尾。' + marker({ decision: 'finish', evidence: reviewEvidence() })); await tick();
  assert.equal(activity().state, 'completed');

  reset(); await prepare(2, 'each-round'); await send('现在正式交锋。'); await interpret({ action: 'start' });
  finish('a', '第一轮论证。'); await tick(); finish('b', '第一轮反驳。'); await tick();
  assert.equal(calls.at(-1).id, 'c');
  const copy = structuredClone(activity()), reviewTurn = copy.turns.at(-1);
  const early = consumeTeamWorkReply(copy, reviewTurn, '打算提前结束。' + marker({ decision: 'finish', evidence: reviewEvidence(copy) }), root, members);
  assert.match(early.issue, /不能提前收尾/);
  finish('c', '第一轮还需比较成本。' + marker({ decision: 'continue', evidence: reviewEvidence(), focus: '比较成本差异' })); await tick();
  assert.equal(activity().round, 2); assert.equal(calls.at(-1).id, 'a');
  // A user pause invalidates an interpretation that was submitted against older authority.
  await send('继续这个活动。', { recipients: ['c'] });
  const response = await fetch(base + '/activity-action', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'a', activityId: activity().id, revision: state().revision, action: 'pause', requestId: 'pause-during-interpretation' }) });
  assert.equal(response.status, 200, await response.text());
  await interpret({ action: 'resume' }); assert.equal(activity().state, 'paused');
  assert.match(exchange().work.items[0].roomMessage.effect, /规则已更新/);
  finish('a', '暂停前已在途的发言。'); await tick(); assert.equal(activity().state, 'paused');
  await send('解释一下现在的状态。'); await interpret({ action: 'answer' }); assert.equal(activity().state, 'paused');

  reset(); await prepare(1); await send('请正式开始。'); await interpret({ action: 'start' });
  finish('a', '单轮正方论证。'); await tick(); finish('b', '单轮反方论证。'); await tick();
  finish('c', '还缺成本资料。' + marker({ decision: 'insufficient', evidence: reviewEvidence(), focus: '需要用户补充成本数据' })); await tick();
  assert.equal(activity().work.pauseReason, 'decision');
  await send('成本数据为每月十元，请依据这个补充重新收尾，原轮数不变。');
  await interpret({ action: 'revise', plan: plan(1) });
  assert.equal(activity().work.question, undefined); assert.equal(calls.at(-1).id, 'c');
  finish('c', '结合补充成本资料完成收尾。' + marker({ decision: 'finish', evidence: reviewEvidence() })); await tick();
  assert.equal(activity().state, 'completed');
  assert.equal(activity().turns.filter(t => t.sessionId === 'a' && t.kind !== 'ack').length, 1, 'answering a decision does not replay verified contributions');

  reset(); await send('这条消息的解释器会断线。'); const failedId = calls.at(-1).id;
  finish(failedId, '', true); await tick(); assert.equal(exchange().state, 'blocked');
  await send('这是后来的独立问题。'); await interpret({ action: 'answer' }); assert.equal(exchange().state, 'completed');
  reset(); await send('请讨论这个观点。');
  store.update(context.id, root, undefined, s => { s.conversation.exchanges[0].work.safetyBudget = 1; });
  await interpret({ action: 'discuss', members: ['2号'] }); await tick();
  assert.equal(exchange().work.pauseReason, 'budget');
  await send('前一条暂停了，这条请直接回答。'); await interpret({ action: 'answer' }); assert.equal(exchange().state, 'completed');

  reset(); await send('检查持久化恢复。', { requestId: 'restart-message' });
  const beforeRestart = calls.length;
  await advanceTeamActivities(new TaskCollaborationStore(db), context.id, root, sessions, id => running.has(id), submit);
  assert.equal(calls.length, beforeRestart);
  assert.ok(store.pendingActivities().some(t => t.task === context.id), 'restart discovers unfinished exchanges without an activity');
  await interpret({ action: 'answer' }); await tick(); assert.equal(calls.length, beforeRestart);

  reset(); await send('请实际检查文件并由另一人复核。');
  const interpreter = calls.at(-1).id;
  assert.match(calls.at(-1).prompt, /"access":"execute"/);
  finish(interpreter, '交给2号实际检查。' + marker({ done: true, requests: [{ key: 'inspect', member: '2号', task: '实际检查文件', access: 'execute' }, { key: 'verify', member: '3号', task: '依据检查结果复核', after: ['inspect'], access: 'reply' }] })); await tick();
  assert.equal(calls.at(-1).id, 'b'); assert.equal(teamInputPermission(state(), 'b', calls.at(-1).key), 'full');
  finish('b', '已实际检查，结果为有效。', false, true); await tick(); assert.equal(calls.at(-1).id, 'c');
  finish('c', '依据2号的真实检查回执通过复核。'); await tick(); assert.equal(exchange().state, 'completed');

  reset(); await send('private-fixture-DO-NOT-SHARE', { visibility: 'private', responsePolicy: 'each', recipients: ['a'] });
  finish('a', 'private-answer-DO-NOT-SHARE'); await tick();
  await send('现在是公开提问。'); assert.ok(!calls.at(-1).prompt.includes('DO-NOT-SHARE'));
  await interpret({ action: 'answer' });

  reset(); await send('解释不能覆盖后来新建的活动。');
  store.update(context.id, root, undefined, s => {
    const other = planTeamWork('另一活动', ['a', 'b', 'c'], members, 'created-after-submit', '', true, true);
    other.state = 'ready'; other.work.dispatchState = 'ready'; s.activities.push(other);
  });
  await interpret({ action: 'hold', plan: plan(2) });
  assert.equal(state().activities.length, 1); assert.equal(activity().id, 'created-after-submit');
  assert.match(exchange().work.items[0].roomMessage.effect, /规则已更新/);
  console.log('Conversation/activity boundary passed: semantic routing, mentions, exact five rounds, review timing, side questions, revised and late receipts, pause authority, scoped failures/budgets, restart, execution permissions, privacy and idempotency.');
} finally {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close(); fs.rmSync(root, { recursive: true, force: true });
}
