import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { DatabaseSync } from "node:sqlite";
import { TaskContextStore } from "../server/tasks/context.ts";
import { TaskCollaborationStore, collaborationWriteScope, renderCollaborationContext } from "../server/tasks/collaboration.ts";
import { registerTaskCollaborationRoutes } from "../server/tasks/collaborationRoutes.ts";
import { collaborationDeliveryId, renderPublicCollaborationContext } from "../server/tasks/collaborationTimeline.ts";
import { SessionSubmissionGate } from "../server/sessionInputs/submissionGate.ts";
import { WorkspaceExecutionCoordinator } from "../server/runtime/workspaceExecutionCoordinator.ts";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "metacode-task-collaboration-"));
const db = new DatabaseSync(":memory:"); db.exec("PRAGMA foreign_keys=ON");
const store = new TaskContextStore(db), collaboration = new TaskCollaborationStore(db);
const sessions = new Map();
function session(id, engine = "codex") { const value = { id, engine, ownerUserId: "owner", workspaceId: "ws", title: id, status: "idle", revision: 1, updatedAt: new Date().toISOString(), messages: [{ id: `${id}-result`, role: "assistant", eventType: "agent_message", text: "Keep the domain API. Replace only the interface." }] }; sessions.set(id, value); return value; }
session("one"); session("two", "claude"); session("foreign"); session("branch");
const task = store.ensure({ kind: "session", id: "one", executionRoot: root }, "owner", "ws", "Project");
store.link(task.id, { kind: "session", id: "two", executionRoot: root }, "owner", "ws");
store.link(task.id, { kind: "session", id: "branch", executionRoot: path.join(root, "branch") }, "owner", "ws");
const running = new Set(), submitted = [], gate = new SessionSubmissionGate();
let failTwo = true, creations = 0;
const app = express(); app.use(express.json());
app.use((req, _res, next) => { req.authUser = { id: req.headers["x-owner"] || "owner", role: "owner" }; next(); });
registerTaskCollaborationRoutes(app, { store, collaboration,
  sessionById: (id, owner) => owner === "owner" ? sessions.get(id) : undefined,
  workflowById: () => null,
  executionRootForSession: (value) => value.id === "branch" ? path.join(root, "branch") : root,
  createConversation: async (input) => { creations++; const value = session(`created-${creations}`, input.engine); store.link(task.id, { kind: "session", id: value.id, executionRoot: root }, "owner", "ws"); return value; },
  publishWorkflowResult() {}, changed() {}, isRunning: (id) => running.has(id),
  submit: async (value, _role, text, mode, id) => gate.run(value.id, async () => {
    if (value.id === "two" && failTwo) throw new Error("Synthetic provider unavailable");
    if (!submitted.some((item) => item.id === id)) submitted.push({ sessionId: value.id, text, mode, id });
  })
});
const server = app.listen(0, "127.0.0.1"); await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}/api/task-contexts/${task.id}/collaboration`;
async function call(suffix = "", body, owner = "owner", method = "POST") {
  const response = await fetch(base + suffix + (body ? "" : "?sessionId=one"), { method: body ? method : "GET", headers: { "content-type": "application/json", "x-owner": owner }, body: body ? JSON.stringify({ sessionId: "one", ...body }) : undefined });
  return { status: response.status, body: await response.json() };
}
try {
  const snapshot = await call(); assert.equal(snapshot.status, 200); assert.equal(snapshot.body.sessions.length, 2);
  assert.equal((await call("", undefined, "other")).status, 409);
  assert.equal((await call("/instructions", { requestId: "foreign-test", text: "No", recipients: ["foreign"] })).status, 409);
  assert.equal((await call("/instructions", { requestId: "branch-test", text: "No", recipients: ["branch"] })).status, 409);
  const reference = (await call("/reference", { reference: { kind: "message", sessionId: "one", messageId: "one-result", excerpt: "Keep the domain API." } })).body;
  assert.ok(reference.version); assert.equal(reference.excerpt, "Keep the domain API.");
  const accepted = await call("/decisions", { revision: 0, requestId: "accept-result", kind: "accepted", text: "Keep the domain API only", references: [reference] });
  assert.equal(accepted.status, 200); assert.equal(accepted.body.decisions.length, 1);
  assert.equal((await call("/decisions", { revision: 0, requestId: "stale-revision", text: "Outdated" })).status, 409);
  assert.match(renderCollaborationContext(collaboration.get(task.id, root), "two"), /Keep the domain API only/);
  assert.equal((await call("/decisions", { revision: 0, requestId: "accept-result", kind: "accepted", text: "Keep the domain API only", references: [reference] })).status, 200, "Duplicate confirmation is idempotent");
  const instruction = { requestId: "instruction-test", text: "Continue with the accepted API", recipients: ["one", "two"], references: [reference] };
  const delivered = await call("/instructions", instruction); assert.equal(delivered.status, 200);
  assert.deepEqual(delivered.body.instructions[0].deliveries.map((item) => item.status), ["delivered", "failed"]);
  failTwo = false;
  await Promise.all([call("/instructions", instruction), call("/instructions", instruction)]);
  assert.equal(submitted.length, 2, "Retry only delivers the previously failed recipient once");
  assert.equal((await call("/instructions", { ...instruction, text: "Different instruction" })).status, 409);
  sessions.get("one").messages[0].text += " changed";
  assert.equal((await call("/decisions", { revision: 5, requestId: "stale-reference", text: "Do not accept", kind: "accepted", references: [reference] })).status, 409);
  assert.equal((await call("/instructions", instruction)).status, 200, "Accepted delivery retries do not depend on later source changes");
  running.add("one");
  assert.equal((await call("/participant", { participantId: "one", label: "Implementer", writeScope: ["src"], revision: 5 }, "owner", "PATCH")).status, 409);
  running.delete("one");
  const current = (await call()).body;
  const creation = { requestId: "create-participant", revision: current.revision, label: "Reviewer", engine: "claude", writeScope: ["review"] };
  await Promise.all([call("/participants", creation), call("/participants", creation)]); assert.equal(creations, 1);
  const added = (await call()).body;
  const createdMember = added.participants.find(p => p.label === "Reviewer");
  assert.equal(createdMember.permission, "approve");
  assert.equal(createdMember.responsibility, undefined, "creating a member does not require persistent responsibility");
  const updatedMember = await call("/participant", { participantId: createdMember.sessionId, label: "Reviewer", permission: "reply", revision: added.revision, responsibility: "obsolete role" }, "owner", "PATCH");
  assert.equal(updatedMember.status, 200);
  assert.equal(updatedMember.body.participants.find(p => p.sessionId === createdMember.sessionId).responsibility, undefined, "obsolete clients cannot reintroduce the removed configuration");
  const legacyState = structuredClone(collaboration.get(task.id, root));
  legacyState.participants.find(p => p.sessionId === createdMember.sessionId).responsibility = "LEGACY_ROLE_SHOULD_NOT_APPEAR";
  assert.doesNotMatch(renderCollaborationContext(legacyState, createdMember.sessionId), /LEGACY_ROLE_SHOULD_NOT_APPEAR/);
  await fs.writeFile(path.join(root, "result.txt"), "Line one\nLine two");
  const file = (await call("/reference", { reference: { kind: "file", path: "result.txt", excerpt: "Line two" } })).body;
  assert.ok(file.version);
  await fs.writeFile(path.join(root, "result.txt"), "Line one\nNew line");
  assert.equal((await call("/instructions", { requestId: "stale-file-test", recipients: ["two"], text: "Inspect", references: [file] })).status, 409);
  assert.equal((await call("/reference", { reference: { kind: "file", path: "../secret.txt" } })).status, 409);
  await fs.symlink(os.tmpdir(), path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => collaborationWriteScope(root, ["escape/new-file"]), /边界/);
  assert.throws(() => collaborationWriteScope(root, ["src/**"]), /通配符/);
  const coordinator = new WorkspaceExecutionCoordinator();
  const first = coordinator.tryAcquire({ root, ownerId: "a", label: "a", access: "write", writeScope: ["frontend"] });
  const second = coordinator.tryAcquire({ root, ownerId: "b", label: "b", access: "write", writeScope: ["backend"] });
  assert.ok(first && second, "Explicit disjoint responsibilities can execute together");
  assert.equal(coordinator.tryAcquire({ root, ownerId: "c", label: "c", access: "write", writeScope: ["frontend/view"] }), null);
  assert.equal(coordinator.tryAcquire({ root, ownerId: "d", label: "d", access: "write" }), null, "Whole-workspace work still conflicts");
  first.release(); second.release();
  let active = 0, maximum = 0;
  await Promise.all(Array.from({ length: 10 }, () => gate.run("same", async () => { active++; maximum = Math.max(maximum, active); await new Promise((resolve) => setTimeout(resolve, 2)); active--; })));
  assert.equal(maximum, 1, "Native admission awaits cannot double-start a session");
  const persisted = new TaskCollaborationStore(db).get(task.id, root); assert.equal(persisted.decisions.length, 1);
  const reviewSnapshot = (await call()).body;
  const result = reviewSnapshot.sessions.find((item) => item.id === "one").latestResult;
  const reviewed = await call("/reviewed", { participantId: "one", messageId: result.messageId, version: result.version });
  assert.equal(reviewed.body.sessions.find((item) => item.id === "one").needsAttention, null);
  // A broadcast is displayed once even though each native session receives its own input.
  const now = new Date().toISOString();
  for (const id of ["one", "two"]) sessions.get(id).messages.push(
    { id: `${id}-group-input`, role: "user", createdAt: now, text: instruction.text, payload: { clientMutationId: collaborationDeliveryId(task.id, instruction.requestId, id) } },
    { id: `${id}-group-answer`, role: "assistant", createdAt: now, text: `Public answer from ${id}`, eventType: id === "one" ? "agent_message" : "assistant" }
  );
  const publicFeed = (await call("/timeline")).body;
  assert.equal(publicFeed.entries.filter((item) => item.instruction?.id === instruction.requestId).length, 1);
  assert.ok(!publicFeed.entries.some((item) => item.message?.id.endsWith("group-input")), "Native copies of a broadcast must not duplicate the user bubble");
  assert.equal(publicFeed.entries.filter((item) => item.message?.id.endsWith("group-answer") && item.visibility === "group").length, 2);
  const unchanged = await fetch(base + `/timeline?sessionId=one&since=${publicFeed.version}`).then((response) => response.json());
  assert.equal(unchanged.unchanged, true);
  const privateInstruction = { requestId: "private-instruction", text: "private-only-marker", recipients: ["one"], visibility: "private" };
  await call("/instructions", privateInstruction);
  sessions.get("one").messages.push(
    { id: "private-input", role: "user", createdAt: now, text: privateInstruction.text, payload: { clientMutationId: collaborationDeliveryId(task.id, privateInstruction.requestId, "one") } },
    { id: "private-answer", role: "assistant", createdAt: now, text: "private-answer-marker" }
  );
  assert.equal((await call("/instructions", { ...privateInstruction, visibility: "group" })).status, 409, "Retry must not change message visibility");
  const context = renderPublicCollaborationContext(collaboration.get(task.id, root), [...sessions.values()].filter((item) => ["one", "two"].includes(item.id)), "two");
  assert.match(context, /Public answer from one/);
  assert.doesNotMatch(context, /private-only-marker|private-answer-marker/);
  assert.ok(context.length < 7_000, "Shared context has a fixed budget");
  const privateFeed = (await call("/timeline")).body;
  assert.equal(privateFeed.entries.find((item) => item.message?.id === "private-answer").visibility, "private");
  assert.equal((await call("/timeline", undefined, "other")).status, 409);
  // Completed instructions remain durable after the snapshot's last-20 window.
  collaboration.update(task.id, root, undefined, (value) => {
    for (let index = 0; index < 35; index++) value.instructions.push({ ...value.instructions[0], id: `history-${index}`, createdAt: new Date(Date.now() + index * 1000).toISOString() });
  });
  assert.ok((await call()).body.instructions.length <= 20);
  const page = await fetch(base + "/timeline?sessionId=one&limit=20").then((response) => response.json());
  assert.equal(page.entries.length, 20); assert.equal(page.hasMore, true);
  const earlier = await fetch(base + `/timeline?sessionId=one&limit=20&before=${encodeURIComponent(page.before)}`).then((response) => response.json());
  assert.ok(earlier.entries.length > 0);
  assert.ok(!earlier.entries.some((entry) => page.entries.some((item) => item.id === entry.id)), "History pages cannot overlap or drop ordering boundaries");
  console.log("Task collaboration API, delivery, provenance, persistence, scope, group timeline, privacy and admission checks passed");
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); db.close(); await fs.rm(root, { recursive: true, force: true }); }
