import { ChevronRight, LoaderCircle } from "lucide-react";
import { useId, useMemo, useState, type ReactNode, type RefObject } from "react";
import { AgentConversation } from "../components/AgentConversation";
import type { ActivityDisclosureState } from "../components/ActivityTimeline";
import type { CollaborationSession } from "../../server/tasks/collaborationTypes";
import type { TimelineBlock } from "./timelineModel";
import { workActivityLogs, workRecordDisclosure, workRecordSummary } from "./workPresentation";
import type { CollaborationTimelineEntry } from "../../server/tasks/collaborationTypes";
import { hasPresentableActivity } from "../components/activityPresentation";
import { AssistantReply } from "../components/AssistantReply";
import { useReplyReveal } from './useReplyReveal';

type Props = {
  block: TimelineBlock; session?: CollaborationSession; name: string; avatar: ReactNode; live: boolean;
  disclosureState: ActivityDisclosureState; workspaceId?: string; renderMessage?: (text: string) => ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>; onOpenNative: (id: string) => void;
};
export function GroupWork({ block, session, name, avatar, live, disclosureState, workspaceId, renderMessage, scrollRef, onOpenNative }: Props) {
  const record = useGroupWorkRecord({ entries: block.entries, session, name, live, disclosureState, workspaceId, renderMessage, scrollRef });
  if (!live && !record.toggle) return null;
  return <section className="group-speaker-row group-stream-work" aria-label={`${name} 的活动日志`}>
    <span className="group-speaker-avatar">{avatar}</span>
    <div className="group-speaker-content">
      <div className="group-speaker-name"><strong title={name}>{name}</strong>{record.toggle}{block.entries[0].visibility === 'private' && <small>未共享</small>}
        {!live && block.entries.some(entry => entry.presentation?.settled) && <small>未形成公开回复</small>}
        {live && !record.toggle && session?.needsAttention !== 'input' && <small role="status">{session?.waitingForWrite ? '等待写入权限' : <><LoaderCircle className="group-work-spinner" size={12} /> 工作中</>}</small>}
      </div>
      {record.content}
    </div>
  </section>;
}

type RecordProps = {
  entries: CollaborationTimelineEntry[]; session?: CollaborationSession; name: string; live: boolean;
  disclosureState: ActivityDisclosureState; workspaceId?: string; renderMessage?: (text: string) => ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
};

/** The header owns the disclosure; the original record stays above the answer. */
export function useGroupWorkRecord({ entries, session, name, live, disclosureState, workspaceId, renderMessage, scrollRef }: RecordProps) {
  const logs = useMemo(() => workActivityLogs(entries), [entries]);
  const contentId = useId();
  const { key, open } = entries.length ? workRecordDisclosure(entries, logs, live, disclosureState.values, false) : { key: '', open: false };
  const waiting = live && session?.needsAttention === "input" ? "approval" : live && session?.waitingForWrite ? "write" : undefined;
  const summary = workRecordSummary(logs, live, waiting);
  if (!hasPresentableActivity(logs, live ? "running" : "completed")) return { toggle: null, content: null };
  return {
    toggle: <button type="button" className="group-work-toggle" data-group-disclosure aria-expanded={open} aria-controls={contentId}
      title={summary} aria-label={`${open ? "收起" : "展开"}${name} 的工作流程`} onClick={() => disclosureState.onChange(key, !open)}>
      <ChevronRight size={12} /><span>{live ? summary : '工作流程'}</span>{live && !waiting && <LoaderCircle className="group-work-spinner" size={12} aria-hidden="true" />}
    </button>,
    content: <div className="group-work-record" role="group" aria-label={`${name} 的工作记录`}>
    <div id={contentId} className="group-work-record-content" hidden={!open}>
      {!live && logs.some(log=>log.kind==='error') && <p className="group-record-summary">这次工作有错误记录</p>}
      <AgentConversation logs={logs} provider={session?.engine || 'unknown'} status={live ? 'running' : 'completed'}
      inlineDetails compactActivities showProvider={false} showFilters={false} showProgress={false} workspaceId={workspaceId}
      renderMessage={renderMessage} scrollRef={scrollRef} disclosureState={disclosureState} />
    </div>
  </div> };
}

export function GroupReply({ recordProps, text, avatar, continued, privateMessage, actions, preview = false, claimAnimation }: {
  recordProps: RecordProps; text: string; avatar: ReactNode; continued: boolean; privateMessage: boolean; actions: ReactNode;
  preview?: boolean; claimAnimation?: () => boolean;
}) {
  const record = useGroupWorkRecord(recordProps);
  const [collapsed,setCollapsed]=useState(false);
  const reveal = useReplyReveal(text, preview, claimAnimation);
  const hideHeading = continued && !record.toggle;
  const canCollapse = !preview && !reveal.revealing && text.length>1600;
  const renderBody=canCollapse ? (value:string) => <div className="group-long-reply">
    <div className={collapsed?'group-reply-excerpt':undefined}>
      {collapsed ? <p>{value.slice(0,350)}…</p> : recordProps.renderMessage?.(value) ?? value}
    </div>
    <button type="button" className="group-reply-collapse" aria-expanded={!collapsed} onClick={()=>setCollapsed(!collapsed)}>{collapsed?'展开完整回答':'折叠长回复'}</button>
  </div> : recordProps.renderMessage;
  return <AssistantReply className={`group-assistant-reply ${hideHeading ? 'is-continuation' : ''}`} aria-label={`${recordProps.name} 的回复`}
    aria-busy={preview || reveal.revealing} data-streaming={preview || undefined} data-revealing={reveal.revealing || undefined}
    text={reveal.text || '\u200b'} avatar={hideHeading ? null : avatar}
    heading={hideHeading ? undefined : <><strong title={recordProps.name}>{recordProps.name}</strong>{record.toggle}{privateMessage && <small>未共享</small>}</>}
    beforeContent={record.content} renderMessage={renderBody} actions={preview || reveal.revealing ? undefined : actions} />;
}
