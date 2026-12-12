import type { Message } from "../../server/workbench/types";
import type { SharedAgentLog } from "./activityModel";

export function eventActivityLog(message: Pick<Message, "id" | "role" | "text" | "createdAt" | "eventType" | "eventPhase" | "activityCategory" | "activityPhase" | "activityDetail" | "payload"> & { activity?: SharedAgentLog["activity"] }): SharedAgentLog {
  const eventType = message.eventType || "engine_status";
  const title = eventType === "command_execution" ? "命令执行"
    : eventType === "file_change" ? "文件修改"
    : eventType === "file_read" ? "读取文件"
    : eventType === "reasoning" ? "分析与推理"
    : eventType === "web_search" ? "网络搜索"
    : eventType === "mcp_tool_call" ? "MCP 调用"
    : eventType === "skill_call" ? "Skill 调用"
    : eventType === "tool_call" ? "工具调用"
    : eventType === "todo_list" ? "计划更新"
    : eventType === "error" || message.role === "error" ? "任务失败"
    : eventType.startsWith("turn.") ? "运行轮次"
    : eventType.startsWith("thread.") ? "任务状态"
    : eventType.startsWith("session.") ? "会话状态"
    : "运行状态";
  const failed = message.role === "error" || eventType === "error" || message.activityPhase === "failed";
  const kind: SharedAgentLog["kind"] = failed ? "error"
    : eventType === "reasoning" ? "reasoning"
    : eventType === "engine_status" || eventType.startsWith("turn.") || eventType.startsWith("thread.") || eventType.startsWith("session.") ? "status"
    : "tool";
  const text = eventType === "reasoning"
    ? String((message.payload as { thinking?: unknown } | undefined)?.thinking || message.text || title)
    : message.text || title;
  const category = message.activityCategory || (eventType === "command_execution" ? "command"
    : eventType === "file_change" ? "file"
    : eventType === "file_read" ? "read"
    : eventType === "web_search" ? "search"
    : eventType === "mcp_tool_call" ? "mcp"
    : eventType === "todo_list" ? "todo"
    : eventType === "reasoning" ? "reasoning"
    : failed ? "error"
    : eventType === "tool_call" || eventType === "skill_call" ? "tool"
    : "status");
  const phase = failed ? "failed" : message.activityPhase || (message.eventPhase === "completed" ? "completed" : message.eventPhase === "updated" ? "running" : "started");
  const payload = message.payload && typeof message.payload === "object" ? message.payload as Record<string, unknown> : undefined;
  const provider = message.activity?.provider
    || (typeof payload?.provider === "string" ? payload.provider : undefined);
  return { id: message.id, createdAt: message.createdAt, kind, title, text, category, phase, rawType: eventType, detail: message.activityDetail ?? message.payload, provider, activity: message.activity };
}

