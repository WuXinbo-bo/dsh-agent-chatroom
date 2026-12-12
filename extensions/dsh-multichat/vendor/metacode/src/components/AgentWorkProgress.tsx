import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import "./activity-progress.css";

const WORKING_STATUSES = new Set(["active", "integrating", "planning", "running", "validating"]);

export function agentWorkProgressLabel(status: string, loading = false) {
  const normalized = status.trim().toLowerCase().replace(/[ -]/g, "_");
  if (WORKING_STATUSES.has(normalized)) return "智能体正在工作";
  if (normalized === "queued") return "等待智能体开始";
  if (normalized === "waiting") return "正在等待智能体响应";
  return loading ? "正在读取活动日志…" : "";
}

/** A shared, visible tail indicator for main and child Agent transcripts. */
export function AgentWorkProgress({ status, loading = false, className = "", hidden = false }: { status: string; loading?: boolean; className?: string; hidden?: boolean }) {
  const label = agentWorkProgressLabel(status, loading);
  const previous = useRef(status);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    // Only announce a live transition, never replay completion on history load.
    setAnnouncement(agentWorkProgressLabel(previous.current) && !agentWorkProgressLabel(status) ? ({ completed: "本轮响应已结束", failed: "本轮响应失败", paused: "本轮响应已暂停", cancelled: "本轮响应已取消", canceled: "本轮响应已取消", interrupted: "本轮响应已中断" } as Record<string, string>)[status] || "" : "");
    previous.current = status;
  }, [label, status]);
  if (!label || hidden) return <span className="agent-progress-announcement" role="status" aria-live="polite">{announcement}</span>;
  return <div className={`agent-work-progress ${className}`.trim()} role="status" aria-live="polite" aria-atomic="true">
    <LoaderCircle className="agent-work-progress__spinner" size={15} aria-hidden="true" />
    <span>{label}</span>
    <span className="agent-work-progress__dots" aria-hidden="true"><i /><i /><i /></span>
  </div>;
}
