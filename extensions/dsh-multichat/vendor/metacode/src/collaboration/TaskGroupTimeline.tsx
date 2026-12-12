import {replyArrivalKey,useVisibleReplyAuthor} from "../../../../src/client/group-reading";
import { TeamRoundCard, type RoundAction } from './TeamRoundCard';
import { useLayoutEffect, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {ActionMenu} from '../components/ActionMenu';
import {AgentConversation} from '../components/AgentConversation';
import {workActivityLogs} from './workPresentation';
import { useConversationVirtualizer } from "../conversation/useConversationVirtualizer";
import { AutomaticHistory } from "../conversation/AutomaticHistory";
import { ConversationNavigator } from '../conversation/ConversationNavigator';
import { useConversationReading, type NavigationTransport } from '../conversation/useConversationReading';
import { Copy, Pencil, GitBranch, ArrowDown, Check, LoaderCircle, UserRound } from "lucide-react";
import { ProviderIcon } from "../branding/ProviderIcon";
import type { ProviderControlSnapshot } from "../providers/types";
import type { CollaborationInstruction, CollaborationSnapshot, CollaborationTimelineEntry } from "../../server/tasks/collaborationTypes";
import { timelineBlocks, timelineWorkKey } from "./timelineModel";
import { useActivityDisclosures } from "./useActivityDisclosures";
import { GroupWork, GroupReply } from "./GroupWork";
import { useCollaborationScroll } from "./useCollaborationScroll";
import { GroupMessageAudience, GroupMessageMeta, ResumedWorkNotice } from './GroupMessageMeta';
import { createMessageReceiptIndex } from './messageReceiptModel';
import { GroupReplyActions } from './GroupReplyActions';

type Props = {
  snapshot: CollaborationSnapshot; entries: CollaborationTimelineEntry[]; selected: string[];
  navigationTransport?: NavigationTransport<CollaborationTimelineEntry>; followRequest?: number;
  renderMemberAvatar?: (id:string,size?:number)=>ReactNode;
  renderUserAvatar?: (size?:number)=>ReactNode;
  providers: ProviderControlSnapshot[]; workspaceId?: string; renderMessage?: (text: string) => ReactNode;
  historyCursor?: string; historyError?: string; hasMore: boolean; historyBusy: boolean; busy: boolean; version: string;
  onContinue?: (entry:CollaborationTimelineEntry)=>void; onCopy?: (entry:CollaborationTimelineEntry)=>void|boolean|Promise<void|boolean>; onBranch?: (entry:CollaborationTimelineEntry)=>void;
  onRoundAction?: RoundAction;
  onEdit?: (entry:CollaborationTimelineEntry)=>void;
  onEarlier: () => Promise<void>; onOpenNative: (id: string) => void;
  onQuote: (entry: CollaborationTimelineEntry, accept?: boolean) => void;
  onCancelDelivery?: (i:CollaborationInstruction)=>void;
  onRetry: (instruction: CollaborationInstruction) => void; onWithdraw: (id: string) => void;
};
function UserMessageActions({ entry, busy, onCopy, onEdit, onBranch }: Pick<Props, 'busy' | 'onCopy' | 'onEdit' | 'onBranch'> & { entry: CollaborationTimelineEntry }) {
  const buttons = (menu = false) => <>
    <button type="button" role={menu ? 'menuitem' : undefined} title="复制消息" aria-label="复制消息" onClick={() => void onCopy?.(entry)}><Copy size={14} />{menu && <span>复制消息</span>}</button>
    <button type="button" role={menu ? 'menuitem' : undefined} title="编辑消息" aria-label="编辑消息" disabled={busy} onClick={() => onEdit?.(entry)}><Pencil size={14} />{menu && <span>编辑消息</span>}</button>
    {entry.visibility === 'group' && <button type="button" role={menu ? 'menuitem' : undefined} title="从这里新建分支" aria-label="从这里新建分支" disabled={busy} onClick={() => onBranch?.(entry)}><GitBranch size={14} />{menu && <span>从这里新建分支</span>}</button>}
  </>;
  return <div className="message-path-actions group-user-actions" role="group" aria-label="用户消息操作">
    <div className="group-user-action-buttons">{buttons()}</div>
    <div className="group-user-action-menu"><ActionMenu label="用户消息更多操作" className="group-user-action-overflow">{buttons(true)}</ActionMenu></div>
  </div>;
}

export function TaskGroupTimeline({ snapshot, entries: liveEntries, navigationTransport, followRequest, selected, providers, renderMemberAvatar, renderUserAvatar, workspaceId, renderMessage, historyCursor, historyError, hasMore, historyBusy, busy, version, onEdit, onRoundAction, onEarlier, onOpenNative, onContinue, onCopy, onBranch, onQuote, onRetry, onCancelDelivery, onWithdraw }: Props) {
  const identity = `${snapshot.taskContextId}:${snapshot.executionRoot}:${snapshot.conversationEpoch || 0}:${[...selected].sort().join(',')}`;
  const reading = useConversationReading(identity, snapshot.conversationEpoch || 0, liveEntries, navigationTransport);
  const entries = reading.items;
  const revealSession = useRef({identity, boundary:liveEntries.reduce((time,e)=>e.createdAt>time?e.createdAt:time,new Date().toISOString()),played:new Set<string>()});
  if(revealSession.current.identity!==identity)revealSession.current={identity,boundary:liveEntries.reduce((time,e)=>e.createdAt>time?e.createdAt:time,new Date().toISOString()),played:new Set()};
  const claimAnimation = (entry:CollaborationTimelineEntry, key:string) => {
    const scope=revealSession.current;
    if(reading.page || entry.historical || entry.createdAt<=scope.boundary || scope.played.has(key))return false;
    scope.played.add(key);return true;
  };
  const blocks = useMemo(() => timelineBlocks(entries, selected), [entries, selected]);
  const activityState = useActivityDisclosures(snapshot.taskContextId, snapshot.executionRoot);
  const latestBySession = useMemo(() => new Map(entries.filter(e => e.sessionId).map(e => [e.sessionId, e])), [entries]);
  const latestWork = new Map(blocks.filter(b => b.activities || b.workEntries?.length).map(b => [b.sessionId, b.id]));
  const liveBlocks = new Set(blocks.filter(block => {
    if ((!block.activities && !block.workEntries?.length) || latestWork.get(block.sessionId) !== block.id) return false;
    const latest = latestBySession.get(block.sessionId);
    if (!latest || latest.message?.role === 'user' || latest.presentation?.settled || latest.presentation?.kind==='preview') return false;
    if (!snapshot.sessions.some(s => s.id === block.sessionId && s.status === 'running')) return false;
    const turn = block.entries[0].presentation?.turnId;
    return turn ? turn === latest.presentation?.turnId : block.entries.some(e => e.id === latest.id);
  }).map(b => b.id));
  const receiptIndex = useMemo(() => createMessageReceiptIndex(snapshot), [snapshot]);
  const represented = new Set(blocks.filter(b => liveBlocks.has(b.id)).map(b => b.sessionId));
  for(const block of blocks)if(block.entries[0].presentation?.kind==='preview')represented.add(block.sessionId);
  for (const block of blocks) {
    const instruction = block.entries[0].instruction;
    if (instruction) for (const receipt of receiptIndex(instruction, block.entries[0].historical)) if (receipt.state === 'running') represented.add(receipt.sessionId);
  }
  const arrivals=useMemo(()=>liveEntries.filter(entry=>!selected.length||entry.recipients.some(id=>selected.includes(id))).flatMap(entry=>{
    const key=replyArrivalKey(entry);
    return key ? [{entry,key}] : [];
  }),[liveEntries, selected]);
  const arrivalVersion=arrivals.map(item=>item.key).join('|');
  const scroll = useCollaborationScroll(identity, `${version}:${entries[0]?.id}:${entries.length}`, entries.length > 0 || !hasMore, arrivalVersion);
  const baseline=useRef({identity,seen:new Set(arrivals.map(item=>item.key))});
  const newReplies=scroll.following || baseline.current.identity!==identity ? [] : [...new Map(arrivals.filter(item=>!baseline.current.seen.has(item.key)).map(item=>[item.key,item])).values()];
  useLayoutEffect(()=>{
    if(scroll.following || baseline.current.identity!==identity){
      baseline.current={identity,seen:new Set(arrivals.map(item=>item.key))};
    }
  },[arrivals, identity, scroll.following]);
  const visibleAuthor=useVisibleReplyAuthor(scroll.elements.container,scroll.contentRef,identity);
  const { virtualizer, virtual, rows, listRef, margin } = useConversationVirtualizer(scroll, blocks.map(block => block.id), index => blocks[index].activities ? 52 : 140);
  const lastFollowRequest = useRef(followRequest);
  useEffect(() => {
    if (lastFollowRequest.current === followRequest) return;
    lastFollowRequest.current = followRequest;
    reading.latest();
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => scroll.jump()); });
    return () => cancelAnimationFrame(frame);
  }, [followRequest, identity]);
  const label = (id: string) => snapshot.participants.find((item) => item.sessionId === id)?.label || providers.find((provider) => provider.providerId === snapshot.sessions.find((item) => item.id === id)?.engine)?.identity.shortName || "Agent";
  const newAuthors=[...new Set(newReplies.map(({entry})=>entry.presentation?.authorLabel || label(entry.sessionId!)))];
  const [inspection,setInspection]=useState<{session:string;turn:string}|null>(null);
  function actor(id?: string, turn?:string, size=32) {
    const session = snapshot.sessions.find((item) => item.id === id), control = providers.find((item) => item.providerId === session?.engine);
    if(!session)return id&&renderMemberAvatar?renderMemberAvatar(id,size):<UserRound size={16}/>;
    const icon=renderMemberAvatar?.(session.id,size) || <ProviderIcon provider={session.engine} icon={control?.identity.icon} accent={control?.identity.accent} size={18}/>;
    return turn ? <ActionMenu label={`${label(session.id)} 的成员操作`} icon={icon}><button role="menuitem" onClick={()=>onOpenNative(session.id)}>和{label(session.id)}单聊</button><button role="menuitem" onClick={()=>setInspection({session:session.id,turn})}>查看这次工作记录</button></ActionMenu> : icon;
  }
  return <div className="task-group-stream-wrap">
    {visibleAuthor && <button className="group-reading-author" type="button" title="回到该回答的开头" onClick={()=>void scroll.locate(visibleAuthor.id)}>
      <strong>{visibleAuthor.name}</strong><span>回到回答开头</span>
    </button>}
    {inspection&&<aside className="group-turn-inspector" aria-label="这次工作记录" onKeyDown={e=>{if(e.key==='Escape')setInspection(null);}}><header><strong>{label(inspection.session)} · 这次工作记录</strong><button autoFocus onClick={()=>setInspection(null)}>关闭</button></header><AgentConversation logs={workActivityLogs(entries.filter(e=>e.sessionId===inspection.session&&e.presentation?.turnId===inspection.turn&&e.message&&e.presentation.kind!=='reply'))} status={snapshot.sessions.find(s=>s.id===inspection.session)?.status||'completed'} provider={snapshot.sessions.find(s=>s.id===inspection.session)?.engine||''} showProgress={false} showFilters={false} inlineDetails emptyText="这次回复没有工具记录"/></aside>}
    <div className="task-group-stream" ref={scroll.containerRef} onScroll={scroll.onScroll} role="region" aria-label="任务群聊时间线" tabIndex={0}>
      <div className="task-group-stream-content" ref={scroll.contentRef}>
        <AutomaticHistory identity={`${identity}:${reading.page ? 'focused' : 'live'}`} containerRef={scroll.containerRef} cursor={reading.page?.before || historyCursor || entries[0]?.id} hasMore={reading.page ? reading.page.hasBefore : hasMore} busy={reading.page ? reading.earlier.busy : historyBusy} error={reading.page ? reading.earlier.error : historyError} onEarlier={reading.page ? reading.earlier.load : onEarlier} enabled={!scroll.locating && !reading.busy} />
        {!blocks.length && !snapshot.branch && !hasMore && <div className="group-empty"><strong>{selected.length ? "这位参与者还没有消息" : "在同一任务中一起工作"}</strong><p>直接告诉团队目标，或 @ 一位参与者；工作过程会在这里汇合。</p></div>}
        <div ref={listRef} style={virtual ? { height: virtualizer.getTotalSize(), position: "relative" } : undefined}>
          {rows.map((row) => {
            const block = blocks[row.index], entry = block.entries[0], session = snapshot.sessions.find((item) => item.id === block.sessionId), previous = blocks[row.index - 1];
            const continued = entry.message?.role === 'assistant' && previous?.entries[0].message?.role === 'assistant' && !previous.activities && Boolean(timelineWorkKey(entry)) && timelineWorkKey(previous.entries[0]) === timelineWorkKey(entry) && previous.entries[0].presentation?.authorLabel === entry.presentation?.authorLabel;
            const workDisclosure = {values: activityState.values[block.sessionId!] || {}, onChange: (key: string, open: boolean) => activityState.change(block.sessionId!, key, open)};
            const receipts = entry.instruction ? receiptIndex(entry.instruction, entry.historical) : [];
            const time = entry.unknownTime ? '' : new Date(entry.presentation?.publishedAt || entry.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            return <div key={row.key} ref={virtual ? virtualizer.measureElement : undefined} data-index={row.index} data-reading-author={!block.activities && entry.message?.role==='assistant' ? entry.presentation?.authorLabel || label(entry.sessionId!) : undefined} data-history-id={block.id} data-navigation-id={entry.id} data-navigation-position={`${entry.createdAt}|${entry.id}`} data-history-work-key={timelineWorkKey(entry)} data-group-entry-id={block.id} data-group-work-key={timelineWorkKey(entry)} className={`group-entry ${entry.phase ? 'group-entry-phase' : block.activities ? "group-entry-work" : "group-entry-message"} ${continued ? 'group-entry-continuation' : ''}`} style={virtual ? { position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${row.start - margin}px)` } : undefined}>
              {entry.phase ? <div className="group-phase-marker"><span>{entry.phase.text}</span></div> : entry.kind === "instruction" && entry.instruction ? <article className="group-user-message" tabIndex={0} onPointerDown={event=>{if(event.pointerType!=='mouse' && !(event.target as Element).closest('button,summary,a,input'))event.currentTarget.focus({preventScroll:true});}}><div className="group-user-content">
                <header><GroupMessageAudience recipients={entry.recipients} everyone={entry.recipients.length > 1 && snapshot.participants.every(p => entry.recipients.includes(p.sessionId))} label={label} icon={id=>actor(id,undefined,24)} />{entry.visibility === "private" && <small>仅收件人</small>}<time>{time}</time></header>
                <div className="group-user-bubble">
                <p>{entry.instruction.text}</p>
                <ResumedWorkNotice receipts={receipts} label={label} />
                {entry.instruction.round && <TeamRoundCard instruction={entry.instruction} snapshot={snapshot} label={label} action={onRoundAction} busy={busy} />}
                {entry.instruction.responsePolicy && entry.instruction.deliveries.some(d=>d.retryableAdmission) && <button type="button" disabled={busy} onClick={()=>onRetry(entry.instruction!)}>重试连接并继续</button>}
                {entry.instruction.responsePolicy && entry.instruction.deliveries.some(d=>d.receipt==='queued') && <button type="button" onClick={()=>onCancelDelivery?.(entry.instruction!)}>取消待投递</button>}
                {!entry.instruction.responsePolicy && !entry.instruction.effect && !entry.instruction.activityId && !entry.instruction.round && entry.instruction.deliveries.some((item) => item.status !== "delivered") && <div className="group-inline-notice" role="status"><span>{entry.instruction.deliveries.filter((item) => item.status !== "delivered").map((item) => `${label(item.sessionId)}：${item.error || "正在送达"}`).join("；")}</span><button disabled={busy} type="button" onClick={() => onRetry(entry.instruction!)}>重试未送达</button></div>}
                </div><div className="group-user-footer"><UserMessageActions entry={entry} busy={busy} onCopy={onCopy} onEdit={onEdit} onBranch={onBranch} /><GroupMessageMeta instruction={entry.instruction} receipts={receipts} label={label} icon={id=>actor(id,undefined,24)} onOpenNative={onOpenNative} /></div></div><span className="group-user-avatar">{renderUserAvatar?.(32) || <UserRound size={17} />}</span>
              </article> : entry.kind === "decision" && entry.decision ? <details className={`group-decision ${entry.decision.withdrawnAt ? "withdrawn" : ""}`}><summary><Check size={14} /><span>{entry.decision.withdrawnAt ? "已撤回" : entry.decision.kind === "accepted" ? "已采纳" : "共同约定"} · {entry.decision.text}</span></summary><p>{entry.decision.text}</p>{entry.decision.references.map((ref) => <blockquote key={ref.id}><small>{ref.label} · {ref.version.slice(0, 8)}</small>{ref.excerpt}</blockquote>)}{!entry.decision.withdrawnAt && snapshot.decisions.some(d=>d.id===entry.decision!.id) && <button disabled={busy} type="button" onClick={() => onWithdraw(entry.decision!.id)}>撤回</button>}</details>
              : block.activities ? <GroupWork block={block} live={liveBlocks.has(block.id)} session={session} name={entry.presentation?.authorLabel || label(block.sessionId!)} avatar={actor(block.sessionId,entry.presentation?.turnId || entry.id)}
                  disclosureState={workDisclosure}
                  workspaceId={workspaceId} renderMessage={renderMessage} scrollRef={scroll.containerRef} onOpenNative={onOpenNative} />
              : entry.message?.role === "assistant" ? <GroupReply recordProps={{ entries: block.workEntries || [], session, name: entry.presentation?.authorLabel || label(entry.sessionId!), live: liveBlocks.has(block.id) || entry.presentation?.kind==='preview', disclosureState: workDisclosure, workspaceId, renderMessage, scrollRef: scroll.containerRef }} text={entry.message.text} preview={entry.presentation?.kind==='preview'} claimAnimation={()=>claimAnimation(entry,block.id)} avatar={actor(entry.sessionId,entry.presentation?.turnId || entry.id)} continued={continued} privateMessage={entry.visibility === 'private'} actions={<GroupReplyActions entry={entry} name={label(entry.sessionId!)} time={time} busy={busy} running={session?.status === 'running'} onCopy={onCopy} onContinue={onContinue} onBranch={onBranch} onQuote={onQuote} onOpenNative={onOpenNative} />} />
              : <article className="group-user-message native-user"><div className="group-user-content"><header><GroupMessageAudience recipients={[entry.sessionId!]} everyone={false} label={label} icon={id=>actor(id,undefined,20)} /><small>个人会话</small><time>{time}</time></header><div className="group-user-bubble"><p>{entry.message?.text}</p><button type="button" onClick={() => onOpenNative(entry.sessionId!)}>打开完整会话</button></div></div><span className="group-user-avatar">{renderUserAvatar?.(32) || <UserRound size={17} />}</span></article>}
            </div>;
          })}
        </div>
        {reading.page && <AutomaticHistory identity={`${identity}:focused:end`} edge="end" containerRef={scroll.containerRef} cursor={reading.page.after} hasMore={reading.page.hasAfter} busy={reading.later.busy} error={reading.later.error} onEarlier={reading.later.load} enabled={!scroll.locating && !reading.busy} />}
        {!reading.focused && snapshot.sessions.filter((item) => !selected.length || selected.includes(item.id)).filter((item) => item.status === "running" && !represented.has(item.id) || item.needsAttention === "input" || ["failed", "paused", "interrupted"].includes(item.status)).map((item) => <div key={item.id} className="group-agent-presence" role="status"><span className="group-speaker-avatar">{actor(item.id)}</span>{item.status === "running" && <LoaderCircle className="group-work-spinner" size={13} />}<span>{label(item.id)} · {item.needsAttention === "input" ? "等待你的审批或回答" : item.waitingForWrite ? "等待项目写入权限" : item.status === "running" ? "正在工作" : item.status === "paused" ? "已暂停" : "执行未完成"}</span>{(item.status !== "running" || item.needsAttention === "input") && <button type="button" onClick={() => onOpenNative(item.id)}>处理</button>}{item.lastError && <details><summary>查看原因</summary><p>{item.lastError}</p></details>}</div>)}
      </div>
    </div>
    <ConversationNavigator identity={identity} epoch={snapshot.conversationEpoch || 0} revision={liveEntries.filter(entry => entry.instruction || entry.message?.role === 'user').map(entry => entry.id).join('|')} transport={navigationTransport} reading={reading} scroll={scroll}/>
    {!reading.focused && !scroll.following && <div className="group-reading-latest">
      {newReplies.length>0 && <button type="button" onClick={()=>{const first=newReplies[0];void scroll.locate(first.key,0,timelineWorkKey(first.entry));}}>
        {newReplies.length} 条新回复{newAuthors.length ? ` · ${newAuthors.slice(0,2).join('、')}${newAuthors.length>2?'等':''}` : ''}
      </button>}
      <button type="button" onClick={scroll.jump}><ArrowDown size={14} />回到最新消息</button>
    </div>}
  </div>;
}
