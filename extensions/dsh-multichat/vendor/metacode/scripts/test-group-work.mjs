import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTestSsrServer } from "./helpers/viteSsr.mjs";
import { collaborationDeliveryId, collaborationTimelineEntries } from "../server/tasks/collaborationTimeline.ts";
import { timelineBlocks } from "../src/collaboration/timelineModel.ts";
import { workActivityLogs, workRecordDisclosure, workRecordSummary } from "../src/collaboration/workPresentation.ts";

const stamp = (n) => new Date(Date.UTC(2026, 11, 4, 9, 0, n)).toISOString();
const message = (id, role, n, extra = {}) => ({ id, role, text: id, createdAt: stamp(n), ...extra });
const instruction = { id: "request", text: "分别检查并回复", createdAt: stamp(0), references: [], mode: "queue", fingerprint: "request", deliveries: ["code", "ui"].map((sessionId) => ({ sessionId, status: "delivered" })) };
const snapshot = { schemaVersion: 1, taskContextId: "task", executionRoot: "/workspace", revision: 1, participants: [{ sessionId: "code", label: "Codex", writeScope: [] }, { sessionId: "ui", label: "Claude", writeScope: [] }], sessions: ["code", "ui"].map((id) => ({ id, engine: id === "code" ? "codex" : "claude", title: id, revision: 1, status: "completed", needsAttention: null })), decisions: [], instructions: [instruction] };
const history = (sessionId, offset) => [
  message(`user-${sessionId}`, "user", 0, { payload: { clientMutationId: collaborationDeliveryId("task", instruction.id, sessionId) } }),
  message(`thinking-${sessionId}`, "event", 1 + offset, { eventType: "reasoning" }),
  message(`progress-${sessionId}`, "assistant", 3 + offset, { text: `${sessionId} 进度原文保留`, sourceId: `${sessionId}:progress`, eventType: "assistant" }),
  message(`tool-${sessionId}`, "event", 5 + offset, { text: "node --test hidden-command.mjs", eventType: "command_execution", activityPhase: "completed" }),
  message(`reply-${sessionId}`, "assistant", 7 + offset, { text: `${sessionId} 正式回复`, sourceId: `${sessionId}:reply`, eventType: "assistant" }),
  message(`done-${sessionId}`, "event", 9 + offset, { eventType: "turn.completed" })
];
const sessions = [{ id: "code", messages: history("code", 0) }, { id: "ui", messages: history("ui", 1) }];
const entries = collaborationTimelineEntries(snapshot, sessions);
const blocks = timelineBlocks(entries, []);
const boards = blocks.filter(b=>b.workEntries?.length);
assert.deepEqual(boards.map(b=>b.sessionId),['code','ui']);
assert.ok(boards.every(b=>b.workEntries.length===3 && b.workEntries.every(e=>e.sessionId===b.sessionId)));
assert.equal(blocks.filter(b=>b.activities).length,0,'completed turns leave no detached thinking rows');
assert.deepEqual(blocks.filter(b=>!b.activities && b.entries[0].message?.role==='assistant').map(b=>b.entries[0].message.id),['reply-code','reply-ui']);
assert.equal(timelineBlocks(entries,['ui']).find(b=>b.workEntries?.length).id,boards[1].id);
assert.equal(workActivityLogs(boards[0].workEntries).filter(l=>l.title==='进度说明').length,1);
const updated=entries.map(e=>e.message?.id==='tool-code'?{...e,message:{...e.message,activityPhase:'failed'}}:e);
const extra={...boards[0].workEntries.at(-1),id:'after-reply',createdAt:stamp(30)};
assert.equal(timelineBlocks([...entries,extra],[]).find(b=>b.sessionId==='code').workEntries.at(-1).id,'after-reply','late work retains its native turn owner');
const privateEntries=entries.map(e=>e.message?.id==='tool-ui'?{...e,visibility:'private'}:e);
assert.equal(timelineBlocks(privateEntries,[]).filter(b=>b.activities).length,1,'unshared work remains separate from a public answer');
const answerWindow=entries.filter(e=>e.message?.id.startsWith('reply-')||e.message?.eventType==='turn.completed');
assert.deepEqual(timelineBlocks(answerWindow,[]).map(b=>b.id),boards.map(b=>b.id),'loading earlier work cannot change published answer identity or order');
const server = await createTestSsrServer();
let TaskGroupTimeline, TaskGroupComposer, emptyGroupDraft;
try {
  ({ TaskGroupTimeline } = await server.ssrLoadModule("/src/collaboration/TaskGroupTimeline.tsx"));
  ({ TaskGroupComposer, emptyGroupDraft } = await server.ssrLoadModule("/src/collaboration/TaskGroupComposer.tsx"));
}
finally { await server.close(); }
globalThis.React = React;
const props = { snapshot, entries, selected: [], providers: [], hasMore: false, historyBusy: false, busy: false, version: "1", onEarlier: async () => {}, onOpenNative() {}, onQuote() {}, onRetry() {}, onWithdraw() {} };
const html = renderToStaticMarkup(React.createElement(TaskGroupTimeline, props));
assert.equal((html.match(/class="message assistant assistant-reply /g) || []).length, 2, "only the two formal replies have chat rows");
assert.doesNotMatch(html,/查看工作过程|hidden-command\.mjs|group-byline/);
assert.match(html,/Codex 的工作记录/);assert.match(html,/Claude 的工作记录/);
assert.match(html, /<header class="assistant-reply-heading">[\s\S]*?<strong[^>]*>Codex<\/strong><button[^>]*class="group-work-toggle"[\s\S]*?<span>工作流程<\/span>[\s\S]*?<\/header>/, 'workflow disclosure sits beside its author inside the heading');
assert.doesNotMatch(html, /思考与进度记录/, 'workflow counts and progress are not rendered as a suffix');
assert.doesNotMatch(html,/group-speaker-row/,'settled answers contain their own work records and only one speaker avatar');
assert.equal((html.match(/class="group-work-record-content" hidden=""/g)||[]).length,2,'each finished native turn starts with its process folded');
assert.ok(html.indexOf('Codex 的工作记录')<html.indexOf('code 正式回复'),'workflow record precedes the settled answer');
assert.ok(html.indexOf('Claude 的工作记录')<html.indexOf('ui 正式回复'),'each author has the same header-record-answer reading order');
assert.match(html,/group-user-content[\s\S]*group-user-bubble[\s\S]*group-user-avatar/,'user text and its right avatar form one message');
assert.match(renderToStaticMarkup(React.createElement(TaskGroupTimeline,{...props,entries:updated})),/未成功/);
const liveSessions = sessions.map((session) => ({ ...session, messages: session.messages.slice(0, -2) }));
const liveEntries = collaborationTimelineEntries(snapshot, liveSessions);
const liveSnapshot = { ...snapshot, sessions: snapshot.sessions.map((session) => ({ ...session, status: "running" })) };
const running = renderToStaticMarkup(React.createElement(TaskGroupTimeline, { ...props, entries: liveEntries, snapshot: liveSnapshot }));
assert.equal((running.match(/group-work-spinner/g) || []).length, 2, "one working indicator per active participant, no duplicate tail presence");
assert.doesNotMatch(running, /hidden-command\.mjs/, "running tool output also starts folded");
assert.equal((running.match(/class="group-work-record-content" hidden=/g)||[]).length,2,'live process stays folded while its current activity type remains visible');
const codeWork=boards[0].workEntries, codeLogs=workActivityLogs(codeWork);
const autoOpen=workRecordDisclosure(codeWork,codeLogs,true,{});
assert.equal(autoOpen.open,true);
assert.equal(workRecordDisclosure(codeWork,codeLogs,false,{}).open,false,'a terminal receipt folds system-opened work');
assert.equal(workRecordDisclosure(codeWork,codeLogs,false,{[autoOpen.key]:true}).open,true,'an explicit process expansion survives completion');
assert.equal(workRecordDisclosure(codeWork,codeLogs,true,{[autoOpen.key]:false}).open,false,'a user can hide live process without losing the current action summary');
const toolOpen={['log:'+codeLogs.at(-1).id]:true};
assert.equal(workRecordDisclosure(codeWork,codeLogs,false,toolOpen).open,true,'an inspected tool stays visible after work attaches to its answer');
assert.equal(workRecordDisclosure(boards[1].workEntries,workActivityLogs(boards[1].workEntries),false,toolOpen).open,false,'another member cannot inherit an open tool');
assert.equal(workRecordDisclosure(codeWork.map(e=>({...e,visibility:'private'})),codeLogs,false,{[autoOpen.key]:true}).open,false,'private and public process use different disclosure identities');
assert.doesNotMatch(workRecordSummary(codeLogs,false),/完成|通过|成功/,'activity counts never assert successful delivery');
assert.equal(workRecordSummary(codeLogs,true,'approval'),'等待你的审批或回答');
const explicitStreaming=liveEntries.concat({...boards[0].entries[0],presentation:{...boards[0].entries[0].presentation,settled:false}});
const streaming=renderToStaticMarkup(React.createElement(TaskGroupTimeline,{...props,entries:explicitStreaming,snapshot:liveSnapshot}));
assert.equal((streaming.match(/class="group-work-record-content" hidden=/g)||[]).length,2,'streaming replies preserve the default folded process without removing its disclosure');
const waiting = renderToStaticMarkup(React.createElement(TaskGroupTimeline, { ...props, snapshot: { ...snapshot, sessions: [{ ...snapshot.sessions[0], status: "running", needsAttention: "input" }] } }));
assert.match(waiting, /等待你的审批或回答/); assert.match(waiting, />处理</, "approvals retain a direct action even when work is folded");
const legacy = [
  { id: "old-tool", sessionId: "code", recipients: ["code"], kind: "message", visibility: "group", createdAt: stamp(1), message: message("old-tool", "event", 1, { eventType: "command_execution", activityPhase: "completed" }) },
  { id: "old-reply", sessionId: "code", recipients: ["code"], kind: "message", visibility: "group", createdAt: stamp(2), message: message("old-reply", "assistant", 2) },
  { id: "new-user", sessionId: "code", recipients: ["code"], kind: "message", visibility: "group", createdAt: stamp(3), message: message("new-user", "user", 3) }
];
const legacyRunning = renderToStaticMarkup(React.createElement(TaskGroupTimeline, { ...props, entries: legacy, snapshot: { ...snapshot, sessions: [{ ...snapshot.sessions[0], status: "running" }] } }));
assert.equal((legacyRunning.match(/group-work-spinner/g) || []).length, 1, "legacy histories show one live tail while a new turn has no work logs");
assert.match(legacyRunning, /Codex · 正在工作/);
console.log('Group stream: native rows, author boundaries, live and failed tools, privacy, filters, approvals and legacy history passed');
