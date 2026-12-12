import type { CollaborationTimelineEntry } from "../../server/tasks/collaborationTypes";
import { eventActivityLog } from "../components/messageActivityLog";
import type { SharedAgentLog } from "../components/activityModel";
import { projectActivityLogs } from "../components/activityPresentation";
import { normalizeActivityLogs } from "../components/activityModel";
import { timelineWorkKey } from "./timelineModel";

/** Progress is retained as an inspectable note, never another chat bubble or a generated summary. */
export function workActivityLogs(entries: CollaborationTimelineEntry[]): SharedAgentLog[] {
  return entries.filter((entry) => entry.message).map((entry) => entry.presentation?.kind === "progress"
    ? { id: entry.message!.id, createdAt: entry.createdAt, kind: "status", category: "unknown", phase: "completed", title: "进度说明", text: entry.message!.text }
    : eventActivityLog(entry.message!));
}

/** Count recorded actions, never infer a successful task from tool completion. */
export function workRecordSummary(logs: SharedAgentLog[], live: boolean, waiting?: "approval" | "write") {
  const normalized = projectActivityLogs(logs, live ? "running" : "completed");
  if (waiting === "approval") return "等待你的审批或回答";
  if (waiting === "write") return "等待写入权限";
  if (live) {
    const category = normalized.at(-1)?.category;
    return ({ command: "正在运行命令", file: "正在修改文件", read: "正在查看资料", search: "正在搜索", reasoning: "正在思考", mcp: "正在调用工具", tool: "正在调用工具" } as Record<string, string>)[category || ""] || "正在工作";
  }
  const counts = new Map<string, number>();
  for (const log of normalized) counts.set(log.category, (counts.get(log.category) || 0) + 1);
  const actions = [
    counts.has("file") && `修改 ${counts.get("file")} 项文件`,
    counts.has("read") && `查看 ${counts.get("read")} 项资料`,
    counts.has("command") && `运行 ${counts.get("command")} 个命令`,
    counts.has("search") && `搜索 ${counts.get("search")} 次`,
    (counts.has("tool") || counts.has("mcp")) && `调用 ${(counts.get("tool") || 0) + (counts.get("mcp") || 0)} 个工具`
  ].filter(Boolean).slice(0, 2);
  if (normalized.some(log => log.phase === "failed" || log.kind === "error")) actions.push("含未成功活动");
  return actions.join(" · ") || "工作流程";
}

export function workRecordDisclosure(entries: CollaborationTimelineEntry[], logs: SharedAgentLog[], live: boolean, values: Record<string, boolean>, autoOpen = live) {
  const key = `work:${timelineWorkKey(entries[0]) || entries[0].id}`;
  // Keep a deliberately opened tool visible when the native turn settles or
  // its temporary work row is attached to the published answer.
  const inspected = normalizeActivityLogs(logs).some(log => Object.entries(values).some(([id, open]) => open && id !== key && id.endsWith(`:${log.id}`)));
  return { key, open: values[key] ?? (autoOpen || inspected) };
}
