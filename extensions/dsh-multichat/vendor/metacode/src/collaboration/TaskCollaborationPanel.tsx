import {RemoveMember} from "../../../../src/client/remove-member";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, ChevronUp, Clock3, FilePlus2, LoaderCircle, Pencil, Plus, Users, X } from "lucide-react";
import { ProviderIcon } from "../branding/ProviderIcon";
import type { ProviderControlSnapshot } from "../providers/types";
import type { CollaborationInstruction, CollaborationReference, CollaborationTimelineEntry } from "../../server/tasks/collaborationTypes";
import { useTaskCollaboration, type CollaborationRequest, type CollaborationSource } from "./useTaskCollaboration";
import { TaskGroupTimeline } from "./TaskGroupTimeline";
import { TaskGroupComposer, emptyGroupDraft, type GroupDraft } from "./TaskGroupComposer";
import { deliveryPlan, finishComposer, resetComposer, temporaryComposer } from "../../../../src/client/composer-state";
import { composerContentKey } from "./timelineModel";
import "./collaboration.css";
import { TeamActivityBar } from "./TeamActivityBar";
import type { TeamPermission, TeamCommand } from "../../server/tasks/teamActivity";
import { MemberConfigurationForm, type MemberPresetLibrary, type MemberAvatarOption } from './MemberConfigurationForm';
import { TeamApprovalInbox } from './TeamApprovalInbox';
import { memberGroupState, memberGroupPresentation } from './teamActivityPresentation';
import type { NavigationTransport } from '../conversation/useConversationReading';
import { messagePathRequest, finishMessagePathRequest } from '../chat/pathRequests';
import { RecoveryActions } from "../../../../src/client/recovery-actions";
import type { TeamActivity, TeamTurn } from "../../server/tasks/teamActivity";
import { groupRunState } from '../../server/tasks/groupRunState';

const drafts = new Map<string, GroupDraft>();
function savedDraft(key:string){try{return JSON.parse(sessionStorage.getItem(`metacode:group-draft:${key}`)||'null') as GroupDraft|null;}catch{return null;}}
const newId = () => `collab-ui:${crypto.randomUUID()}`;
type Props = {
  toolbar: HTMLElement | null; onTogglePanel: () => void; source: CollaborationSource; cacheKey: string; open: boolean; host: HTMLElement | null;
  request: CollaborationRequest; providers: ProviderControlSnapshot[]; workspaceId?: string;
  currentFilePath?: string; activeSessionId?: string; renderMessage?: (text: string) => ReactNode;
  onBranchCreated?: (id:string)=>Promise<void>; onOpenSession: (id: string) => void; onChanged: () => void; onClose: () => void;
  onGroupVisibilityChange: (title: string) => void;
  keepGroupVisible?: boolean;
  showActivityControls?: boolean;
  memberRail?: HTMLElement | null;
  unifiedMembers?: boolean;
  memberPresets?: MemberPresetLibrary;
  memberAvatarOptions?: MemberAvatarOption[];
  onMemberAppearancesChange?: (values:Record<string,string>)=>void;
  onMemberEditorOpen?: ()=>void;
  renderMemberAvatar?: (id:string,size?:number)=>ReactNode;
  renderUserAvatar?: (size?:number)=>ReactNode;
  onMembersChange?: (ids:string[])=>void;
  onRemoveMember?: (id:string)=>Promise<void>;
};
function memberModelLabel(value?: string) {
  if (!value) return '';
  try { const route: unknown = JSON.parse(value); if (Array.isArray(route) && route.every(item => typeof item === 'string')) return route.at(-1); } catch { /* Plain model IDs are already readable. */ }
  return value;
}
export function TaskCollaborationPanel({ toolbar, onTogglePanel, source, cacheKey, open, host, request, providers, workspaceId, currentFilePath, renderMessage, onBranchCreated, onOpenSession, onChanged, onClose, onGroupVisibilityChange, keepGroupVisible=false, showActivityControls=true, onRemoveMember, memberRail, unifiedMembers=false, memberPresets, memberAvatarOptions, onMemberAppearancesChange, onMemberEditorOpen, renderMemberAvatar, renderUserAvatar, onMembersChange }: Props) {
  const collaboration = useTaskCollaboration(source, request);
  const { snapshot, taskId, entries, error, setError, mutate } = collaboration;
  const memberIds = snapshot?.sessions.map(session => session.id).join('\u0000');
  useEffect(() => {
    if (snapshot) onMembersChange?.(snapshot.sessions.map(session => session.id));
  }, [memberIds, onMembersChange]);
  const appearanceKey=snapshot?.sessions.map(session=>`${session.id}:${session.memberConfiguration?.avatarId || ''}`).join('\u0000');
  useEffect(()=>{
    if(snapshot)onMemberAppearancesChange?.(Object.fromEntries(snapshot.sessions.flatMap(session=>session.memberConfiguration?.avatarId?[[session.id,session.memberConfiguration.avatarId]]:[])));
  },[appearanceKey,onMemberAppearancesChange]);
  const [referencePending, setReferencePending] = useState(false);
  const [followRequest, requestFollow] = useState(0);
  const followScope = useRef(cacheKey); followScope.current = cacheKey;
  const referenceLock = useRef(false);
  const busy = collaboration.busy || referencePending;
  const [draft, setDraft] = useState<GroupDraft>(() => drafts.get(cacheKey) || savedDraft(cacheKey) || emptyGroupDraft());
  const memberOpener = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useEffect(()=>{
    if(!open || unifiedMembers)return;
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const frame=requestAnimationFrame(()=>panelRef.current?.querySelector<HTMLButtonElement>('button')?.focus());
    return ()=>{cancelAnimationFrame(frame);if(opener?.isConnected)opener.focus();};
  },[open,unifiedMembers]);
  const [editing, setEditing] = useState("");
  useEffect(() => { if (!editing && memberOpener.current?.isConnected) memberOpener.current.focus(); }, [editing]);
  const [label, setLabel] = useState(""), [permission, setPermission] = useState<TeamPermission>("approve"), [engine, setEngine] = useState("");
  const retry = useRef<{ id: string; signature: string } | null>(null), participantRequest = useRef<{ id: string; signature: string } | null>(null);
  const draftRef = useRef(draft); draftRef.current = draft;
  function update(patch: Partial<GroupDraft>) { const next = { ...draftRef.current, ...patch }; draftRef.current = next; drafts.set(cacheKey, next); try{sessionStorage.setItem(`metacode:group-draft:${cacheKey}`,JSON.stringify(next));}catch{/* Memory draft remains available. */} if (drafts.size > 40) drafts.delete(drafts.keys().next().value!); setDraft(next); }
  const seeded=useRef(false);
  useEffect(()=>{
    if(!snapshot||seeded.current)return;
    seeded.current=true;
    const seed=snapshot.branch?.draft;
    if(seed&&!draftRef.current.text&&!draftRef.current.editing)update({text:seed.text,refs:seed.references||[],recipients:seed.recipients||null,responsePolicy:seed.responsePolicy,teamMode:seed.teamMode,visibility:seed.visibility||'group'});
  },[snapshot]);
  function editMessage(entry:CollaborationTimelineEntry){
    const item=entry.instruction;if(!item)return;
    if(draft.editing || draft.previous){setError('请先完成或取消当前编辑');return;}
    update({...resetComposer(draft),text:item.text,refs:item.references,recipients:item.deliveries.map(d=>d.sessionId),responsePolicy:item.responsePolicy,teamMode:item.teamMode,visibility:item.visibility||'group',
      editing:{entryId:entry.id,previous:draftRef.current,epoch:snapshot?.conversationEpoch||0,expectedText:item.text}});
    host?.querySelector<HTMLTextAreaElement>('[aria-label="群聊消息"]')?.focus();
  }
  const group = Boolean(host && snapshot && snapshot.sessions.length >= (keepGroupVisible?1:2) && (keepGroupVisible || !draft.native));
  const pendingGroup = Boolean(host && !snapshot && (keepGroupVisible || !draft.native));
  // Resolve the task surface before paint. Native prompts must not flash while
  // a team's participant snapshot is still loading (or its lookup has failed).
  useLayoutEffect(() => { onGroupVisibilityChange(group ? snapshot?.taskTitle || "任务群聊" : pendingGroup ? "正在读取任务协作" : ""); return () => onGroupVisibilityChange(""); }, [group, pendingGroup, snapshot?.taskTitle, onGroupVisibilityChange]);
  const previousOpen = useRef(open);
  useEffect(() => { if (open && !previousOpen.current) update({ native: false }); previousOpen.current = open; }, [open]);
  const availableProviders = providers.filter((item) => item.capabilities.sessions.create && item.lifecycle.runtimeAvailable);
  const activity=snapshot?.activities?.at(-1);
  const exchange=snapshot?.conversation?.exchanges.slice().reverse().find(e=>e.state!=='completed');
  const running=Boolean(snapshot&&groupRunState(snapshot).running);
  const [stopNotice,setStopNotice]=useState(false);
  const stopGroup=async()=>{if(await collaboration.stop())setStopNotice(true);};
  const [dismissedFailure,setDismissedFailure]=useState('');
  const nativeFailures=[...(snapshot?.activities || []),...(snapshot?.conversation?.exchanges || [])].filter(a=>!['completed','paused'].includes(a.state)&&a.work?.dispatchState!=='paused').flatMap(a=>a.turns.filter(t=>t.state==='blocked'&&!t.interruption&&!a.work?.items.find(i=>i.id===t.workItemId)?.superseded&&(!t.workItemId||a.turns.findLast(v=>v.workItemId===t.workItemId)?.id===t.id)).map(t=>({a,t})));
  const currentMemberStates = snapshot?.sessions.map(session=>({id:session.id, ...memberGroupPresentation(snapshot,session)})) || [];
  const liveMemberStates = currentMemberStates.filter(member=>member.state==='running' || (running && member.state==='waiting'));
  const visibleLiveMembers = liveMemberStates.slice(0,4);
  const remainingLiveMembers = liveMemberStates.length - visibleLiveMembers.length;
  const failureKey=nativeFailures.map(({t})=>`${t.id}:${t.recovery?.status || t.reason}`).join('|');
  const exchangeAction=(action:TeamCommand,targetId?:string,replacementId?:string)=>{if(exchange)void mutate('/activity-action',{activityId:exchange.id,activityVersion:exchange.version,action,targetId,replacementId,requestId:newId()});};
  const activityAction=(action:TeamCommand,targetId?:string,replacementId?:string)=>{if(activity)void mutate("/activity-action",{activityId:activity.id,activityVersion:activity.version,action,targetId,replacementId,requestId:newId()});};
  const participantLabel = (id: string) => snapshot?.participants.find((item) => item.sessionId === id)?.label || providers.find((item) => item.providerId === snapshot?.sessions.find((session) => session.id === id)?.engine)?.identity.shortName || "Agent";
  function avatar(id:string,size=28) {
    const session=snapshot?.sessions.find(s=>s.id===id),provider=providers.find(p=>p.providerId===session?.engine);
    return renderMemberAvatar?.(id,size) || <ProviderIcon provider={session?.engine || ''} icon={provider?.identity.icon} accent={provider?.identity.accent} size={size}/>;
  }
  function configureMember(id:string,opener:HTMLButtonElement) {
    memberOpener.current=opener;setError('');setEditing(id);setLabel(participantLabel(id));
    setPermission(snapshot?.participants.find(p=>p.sessionId===id)?.permission || 'approve');
    onMemberEditorOpen?.();
    if(!open && !unifiedMembers)onTogglePanel();
  }
  function addMember(opener:HTMLButtonElement){
    memberOpener.current=opener;setError('');setEditing('new');setLabel('');setPermission('approve');
    setEngine(availableProviders.find(provider=>snapshot?.permissionSupport?.[provider.providerId]?.length)?.providerId || availableProviders[0]?.providerId || '');
    onMemberEditorOpen?.();
  }
  const selected = draft.selected.filter((id) => snapshot?.sessions.some((item) => item.id === id));
  const navigationUrl = (params: Record<string, string>) => `/api/task-contexts/${encodeURIComponent(taskId)}/collaboration/conversation-navigation?${new URLSearchParams(Object.entries({ ...source, members: selected.join(','), ...params }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))}`;
  const navigationTransport: NavigationTransport<CollaborationTimelineEntry> = {
    questions: (params, signal) => request(navigationUrl(params), { signal }),
    page: (params, signal) => request(navigationUrl({ ...params, mode: 'window' }), { signal })
  };
  function toggleView(id: string) { update({ native: false, selected: selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id] }); }
  function native(id: string) { if(!keepGroupVisible)update({ native: true }); onOpenSession(snapshot?.participants.find(m=>m.sessionId===id)?.sourceSessionId || id); }
  function continueWork(a:TeamActivity,t:TeamTurn){
    if(draftRef.current.editing||draftRef.current.previous){setError('输入框已有草稿，请先处理当前草稿，再准备接续请求。');return;}
    const item=a.work?.items.find(i=>i.id===t.workItemId);
    update({...temporaryComposer(draftRef.current),recipients:[t.sessionId],text:`请继续原工作：${a.goal}\n${item?.purpose || ''}\n原工作编号：${item?.id || t.id}。请先核对原生记录、已完成操作与产物，保留已有结果，只接续未完成部分；需要修复时先说明方案，继续遵守当前权限并完成验证。`});
    host?.querySelector<HTMLTextAreaElement>('[aria-label="群聊消息"]')?.focus();
  }
  function recovery(a:TeamActivity,t:TeamTurn){return <RecoveryActions view={t.recovery} busy={busy}
    onRecover={()=>void mutate('/recover-input',{activityId:a.id,activityVersion:a.version,turnId:t.id,requestId:newId()})}
    onSettings={opener=>configureMember(t.sessionId,opener)} onContinue={()=>continueWork(a,t)} onRecord={()=>native(t.sessionId)}/>;}
  const branchRequests=useRef(new Map<string,string>());
  async function branch(entry:CollaborationTimelineEntry){
    if(!taskId||referenceLock.current||!onBranchCreated)return;
    const requestSource=`group:${taskId}`;
    const key=messagePathRequest(requestSource,JSON.stringify(['branch',entry.id]));branchRequests.current.set(entry.id,key);
    referenceLock.current=true;setReferencePending(true);
    try{const result=await request<{sessionId:string}>(`/api/task-contexts/${encodeURIComponent(taskId)}/collaboration/branch`,{method:'POST',body:JSON.stringify({...source,entryId:entry.id,requestId:key})});await onBranchCreated(result.sessionId);finishMessagePathRequest(requestSource);branchRequests.current.delete(entry.id);}
    catch(e){setError(e instanceof Error?e.message:String(e));}finally{referenceLock.current=false;setReferencePending(false);}
  }
  async function reference(raw: Record<string, unknown>, accept = false, recipient?:string) {
    if (!snapshot || !taskId || busy || referenceLock.current) return;
    if ((accept || recipient) && (draft.editing || draft.previous || draft.intent !== 'instruction')) { setError('请先完成或取消当前编辑'); return; }
    if (!accept && !recipient && draft.refs.length >= 3 && !draft.refs.some(ref=>raw.kind==='file' && ref.path===raw.path)) { setError("每次最多引用 3 个来源"); return; }
    const initialContent = composerContentKey(draftRef.current);
    referenceLock.current = true; setReferencePending(true);
    try {
      const ref = await request<CollaborationReference>(`/api/task-contexts/${encodeURIComponent(taskId)}/collaboration/reference`, { method: "POST", body: JSON.stringify({ ...source, reference: raw }) });
      const current = draftRef.current;
      if (composerContentKey(current) !== initialContent) { setError('草稿已变更，请重新引用'); return; }
      if (accept) update({...temporaryComposer(current), refs:[ref], intent:'accepted', text:ref.excerpt.slice(0,2000)});
      else if (recipient) update({...temporaryComposer(current), refs:[ref], recipients:[recipient]});
      else update({refs:[...current.refs.filter(item => item.id !== ref.id && !(ref.kind==='file' && item.path===ref.path)),ref], native:false});
      setError("");
      if(recipient) host?.querySelector<HTMLTextAreaElement>('.group-composer textarea,textarea[aria-label="群聊消息"]')?.focus();
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { referenceLock.current = false; setReferencePending(false); }
  }
  async function send() {
    if (!snapshot || busy || collaboration.stopping || !draft.text.trim()) return;
    const submittedContent = composerContentKey(draft);
    const participants = snapshot.sessions.map((item) => ({ id: item.id, label: participantLabel(item.id), provider: item.engine }));
    const {recipients,error} = deliveryPlan(draft,participants);
    if (error) { setError(error); return; }
    const policy=draft.responsePolicy ?? 'auto';
    const body = { text: draft.text.trim(), references: draft.refs, ...(draft.intent === "instruction" ? { recipients, ...(policy!=='auto' && (!draft.teamMode || draft.teamMode==='auto') ? {responsePolicy:policy} : {}), teamMode: draft.teamMode || "auto", mode: draft.mode, visibility: draft.visibility } : { kind: draft.intent }) };
    if(draft.editing){
      if(!taskId||referenceLock.current)return;
      const requestSource=`group:${taskId}`,requestId=messagePathRequest(requestSource,JSON.stringify(['edit',draft.editing.entryId,body]));
      referenceLock.current=true;setReferencePending(true);
      try{
        const result=await mutate('/edit',{...body,entryId:draft.editing.entryId,requestId,conversationEpoch:draft.editing.epoch,expectedText:draft.editing.expectedText});
        if(!result)return;
        if(composerContentKey(draftRef.current)===submittedContent)update(finishComposer(draft));
        finishMessagePathRequest(requestSource);onChanged();
      }catch(e){setError(e instanceof Error?e.message:String(e));}finally{referenceLock.current=false;setReferencePending(false);}
      return;
    }
    const requestSource=`group-send:${taskId}`;
    const signature = JSON.stringify([draft.intent, body]); if (retry.current?.signature !== signature) retry.current = { id: messagePathRequest(requestSource,signature), signature };
    const result = await mutate(draft.intent === "instruction" ? "/instructions" : "/decisions", { ...body, requestId: retry.current.id });
    if (!result) return;
    if (followScope.current === cacheKey) requestFollow(value => value + 1);
    const delivery = result.instructions.find((item) => item.id === retry.current?.id);
    if (!delivery?.responsePolicy && delivery?.teamMode !== "note" && !delivery?.round && !delivery?.activityId && !delivery?.exchangeId && delivery?.deliveries.some((item) => item.status !== "delivered")) { setError("部分消息未送达，可在对应消息旁重试。"); return; }
    if (composerContentKey(draftRef.current) === submittedContent) update(finishComposer(draft));
    finishMessagePathRequest(requestSource);retry.current = null; onChanged();
  }
  async function saveParticipant(value: {engine:string;label:string;permission:TeamPermission;configuration:import('../../server/providers/memberAdmission').MemberConfiguration;verificationId?:string}) {
    const signature = JSON.stringify([editing, value]); if (participantRequest.current?.signature !== signature) participantRequest.current = { id: newId(), signature };
    const result = await mutate(editing === "new" ? "/participants" : "/participant", { ...(editing === "new" ? { engine:value.engine, requestId: participantRequest.current.id } : { participantId: editing }), label:value.label,permission:value.permission,configuration:value.configuration,verificationId:value.verificationId }, editing === "new" ? "POST" : "PATCH");
    if (result) { setEditing(""); update({ native: false }); participantRequest.current = null; onChanged(); }
    return Boolean(result);
  }

  const retryInstruction = (item: CollaborationInstruction) => { if(item.responsePolicy){void mutate("/retry-connection",{instructionId:item.id});return;} void mutate("/instructions", { requestId: item.id, text: item.text, recipients: item.deliveries.map((delivery) => delivery.sessionId), references: item.references, mode: item.mode, teamMode: item.teamMode, visibility: item.visibility || "group" }); };
  return <>
    {pendingGroup && host && createPortal(<section className="task-group-loading" role="status" aria-live="polite" aria-label="载入任务协作">
      {error ? <><span>{error}</span><button type="button" onClick={() => void collaboration.refresh()}>重试连接</button>{source.sessionId && <button type="button" onClick={() => update({ native: true })}>打开该成员的原生会话</button>}</> : <><LoaderCircle className="spin" size={18} /><span>正在读取任务协作…</span></>}
    </section>, host)}
    {group && snapshot && memberRail && createPortal(<nav className="group-member-list" aria-label="群聊成员与阅读筛选">
      <button type="button" className="group-member-all" title="全部对话" aria-label="显示全部对话" aria-pressed={!selected.length} onClick={()=>update({selected:[],native:false})}><Users size={18}/><span>全部对话</span></button>
      <div className="group-member-rows">{snapshot.sessions.map(session=>{const state=memberGroupPresentation(snapshot,session),participant=snapshot.participants.find(item=>item.sessionId===session.id);return <div className="group-member-row" key={session.id} data-selected={selected.includes(session.id)}>
        <button type="button" className="group-member-filter" title={`${participantLabel(session.id)} · ${state.label}`} aria-label={`只看 ${participantLabel(session.id)}`} aria-pressed={selected.includes(session.id)} onClick={()=>toggleView(session.id)}>
          <span className="group-member-identity">{avatar(session.id,32)}<i className="group-member-status" data-state={state.state} aria-hidden="true"/></span>
          <span className="group-member-label"><strong>{participantLabel(session.id)}</strong><small>{state.label}</small>{unifiedMembers && <small className="group-member-model" title={session.memberConfiguration?.model}>{participant?.permission?({reply:'只回答',approve:'请求批准',full:'完全访问'}[participant.permission]):'保留原有权限'} · {memberModelLabel(session.memberConfiguration?.model) || '默认模型'}</small>}</span>
        </button>
        {unifiedMembers?<div className="group-member-actions">
          <button type="button" aria-label={`打开 ${participantLabel(session.id)} 原生会话`} title="打开原生对话" onClick={()=>native(session.id)}><ArrowUpRight size={14}/></button>
          <button type="button" disabled={busy} title="编辑成员" aria-label={`设置 ${participantLabel(session.id)}`} onClick={event=>configureMember(session.id,event.currentTarget)}><Pencil size={14}/></button>
          {onRemoveMember && <RemoveMember name={participantLabel(session.id)} disabled={busy || snapshot.sessions.length<2} onRemove={()=>onRemoveMember(session.id)}/>}
        </div>:<button type="button" className="group-member-configure" disabled={busy} title={`设置 ${participantLabel(session.id)}`} aria-label={`设置 ${participantLabel(session.id)}`} onClick={event=>configureMember(session.id,event.currentTarget)}><Pencil size={13}/></button>}
      </div>;})}</div>
      {unifiedMembers && <button type="button" className="group-member-add" disabled={busy || !availableProviders.length} aria-label="添加成员" title="添加成员或使用预设" onClick={event=>addMember(event.currentTarget)}><Plus size={16}/><span>添加成员</span></button>}
    </nav>,memberRail)}
    {group && snapshot && toolbar && (showActivityControls || !memberRail) && createPortal(<div className="team-toolbar">
      {showActivityControls && activity && <TeamActivityBar activity={activity} renderRecovery={t=>recovery(activity,t)} sessions={snapshot.sessions} label={participantLabel} busy={busy} onAction={activityAction} onDeliver={()=>update({text:`依据本场讨论结论实现并验证：\n${activity.turns.filter(t=>t.state==='done'&&t.reply).slice(-1).map(t=>t.reply!.text).join('\n')}`,teamMode:"deliver",native:false})}/> }
      {showActivityControls && exchange && <TeamActivityBar activity={exchange} renderRecovery={t=>recovery(exchange,t)} sessions={snapshot.sessions} label={participantLabel} busy={busy} onAction={exchangeAction} onDeliver={()=>{}}/>}
      {!memberRail && <button type="button" className="team-members" aria-label="群聊参与者与消息筛选" aria-controls="task-collaboration-panel" aria-expanded={open} onClick={onTogglePanel}>
        <span className="team-state">{activity ? "参与者" : snapshot.sessions.some(s => s.needsAttention === "input") ? "等待你确认" : snapshot.sessions.some(s => s.status === "running" && !s.waitingForWrite) ? "执行中" : snapshot.sessions.some(s => s.waitingForWrite) ? "等待写入" : "参与者"}</span>
        {snapshot.sessions.slice(0, 3).map(s => <span key={s.id} title={participantLabel(s.id)}><ProviderIcon provider={s.engine} icon={providers.find(p => p.providerId === s.engine)?.identity.icon} size={16} /></span>)}{snapshot.sessions.length > 3 && `+${snapshot.sessions.length - 3}`}</button>}
    </div>, toolbar)}
    {group && snapshot && host && createPortal(<section className="task-group-chat" aria-label="任务群聊">
      {nativeFailures.length>0 && <section className="group-recovery-notice" aria-label="群聊恢复状态">
        <button className="group-recovery-toggle" type="button" aria-expanded={failureKey!==dismissedFailure}
          onClick={()=>setDismissedFailure(failureKey===dismissedFailure?'':failureKey)}>
          <span>{nativeFailures.length} 项工作需要处理</span><small>{failureKey===dismissedFailure?'展开':'收起'}</small>
        </button>
        {failureKey!==dismissedFailure && <div className="group-recovery-items">{nativeFailures.map(({a,t})=><section key={t.id}><strong>{participantLabel(t.sessionId)}</strong>{recovery(a,t)}</section>)}</div>}
      </section>}
      {error && <div className="group-error" role="alert"><span>{error}</span>{collaboration.connectionError ? <button type="button" onClick={() => void collaboration.refresh()}>重试连接</button> : <button type="button" onClick={() => setError("")}>关闭提示</button>}</div>}
      {selected.length > 0 && <button type="button" className="team-read-filter" title="清除阅读筛选" onClick={() => update({ selected: [] })}>只看 {selected.map(participantLabel).join("、")} ×</button>}
      <TaskGroupTimeline followRequest={followRequest} navigationTransport={navigationTransport} onEdit={editMessage} onCancelDelivery={i=>void mutate('/cancel-delivery',{instructionId:i.id})} onBranch={branch} onCopy={async(entry)=>{try{await navigator.clipboard.writeText(entry.instruction?.text || entry.message!.text);}catch{setError('无法复制，请选择回答正文后复制');return false;}}} onContinue={entry=>void reference({kind:'message',sessionId:entry.sessionId,messageId:entry.message!.id},false,entry.sessionId)} onRoundAction={(instructionId, action, evidence) => { void mutate('/round-action', {instructionId,action,evidence}); }} snapshot={snapshot} entries={entries} selected={selected} providers={providers} renderMemberAvatar={renderMemberAvatar} renderUserAvatar={renderUserAvatar} workspaceId={workspaceId} renderMessage={renderMessage} hasMore={collaboration.hasMore} historyCursor={collaboration.before} historyError={collaboration.historyError} historyBusy={collaboration.historyBusy} busy={busy} version={`${snapshot.revision}:${snapshot.sessions.map((item) => item.revision).join(":")}:${entries.length}`} onEarlier={collaboration.loadEarlier} onOpenNative={native} onQuote={(entry: CollaborationTimelineEntry, accept) => { void reference({ kind: "message", sessionId: entry.sessionId, messageId: entry.message!.id }, accept); }} onRetry={retryInstruction} onWithdraw={(decisionId) => { void mutate("/withdraw", { decisionId }); }} />
      {snapshot.sessions.some(s=>s.needsAttention==='input')&&<div className="team-approval-list">{snapshot.sessions.filter(s=>s.needsAttention==='input'&&s.supportedPermissions?.includes('approve')).map(s=><TeamApprovalInbox key={s.id} sessionId={s.id} label={participantLabel(s.id)} request={request} onResolved={()=>void collaboration.refresh()}/>)}</div>}
      {activity?.state!=='completed'&&activity?.work?.question&&<div className="team-user-question" role="status"><strong>需要你决定</strong><span>{activity.work.question}</span></div>}
      {exchange?.work?.question&&<div className="team-user-question" role="status"><strong>本条消息需要补充</strong><span>{exchange.work.question}</span></div>}
      {liveMemberStates.length>0 && <details className="group-live-members" onKeyDown={event=>{
        if(event.key==='Escape' && event.currentTarget.open){
          event.stopPropagation();
          event.currentTarget.open=false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}>
        <summary aria-label={`查看 ${liveMemberStates.length} 位成员的工作状态`}>
          {visibleLiveMembers.map(member=>{
            const StatusIcon = member.state==='running' ? LoaderCircle : Clock3;
            return <span key={member.id} className="group-live-avatar" data-state={member.state}
              title={`${participantLabel(member.id)} · ${member.label}`} aria-hidden="true">
              {avatar(member.id,22)}
              <span className="group-live-badge"><StatusIcon size={9} strokeWidth={2.25}/></span>
            </span>;
          })}
          {remainingLiveMembers>0 && <span className="group-live-overflow" aria-hidden="true">+{remainingLiveMembers}</span>}
          <ChevronUp className="group-live-chevron" size={13} aria-hidden="true"/>
        </summary>
        <ul aria-label="成员工作状态">{liveMemberStates.map(member=><li key={member.id}>
          {avatar(member.id,20)}<strong>{participantLabel(member.id)}</strong><span>{member.label}</span>
        </li>)}</ul>
      </details>}
      {stopNotice&&<p className="group-stop-notice" role="status">{running?'已停止后续派发，正在结束在途请求…':'已停止当前群聊，已有消息和结果已保留。'}</p>}
      <TaskGroupComposer workspace={snapshot.executionRoot} onBranchEdit={draft.editing && draft.visibility==='group' && entries.some(e=>e.id===draft.editing?.entryId && e.visibility==='group') ? ()=>{
        const entry=entries.find(e=>e.id===draft.editing?.entryId);if(entry)void branch(entry);
      }:undefined} running={running} stopping={collaboration.stopping} onStop={()=>void stopGroup()} onCancelEdit={()=>{if(draft.editing || draft.previous)update(finishComposer(draft));}} draft={draft} snapshot={snapshot} providers={providers} renderMemberAvatar={renderMemberAvatar} busy={busy} currentFilePath={currentFilePath} onUpdate={update} onSend={() => {setStopNotice(false);void send();}} onReferenceFile={(path) => { void reference({ kind: "file", path }); }} />
    </section>, host)}
    {open && memberRail && !unifiedMembers && <button type="button" className="dsh-multichat-member-backdrop" tabIndex={-1} aria-label="关闭成员设置" onClick={onClose}/>}
    {open && !unifiedMembers && <aside ref={panelRef} role={memberRail?'dialog':undefined} aria-modal={memberRail?true:undefined} id="task-collaboration-panel" className="task-collaboration-panel" aria-label="任务协作参与者" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); }
        if(memberRail && event.key==='Tab') {
          const items=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]')).filter(item=>item.getClientRects().length);
          const first=items[0],last=items.at(-1);
          if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
          else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
        } }}>
      <header className="collaboration-header"><Users size={16} /><strong>成员设置</strong><button type="button" aria-label="关闭任务协作" onClick={onClose}><X size={16} /></button></header>
      <div className="collaboration-body">
        {!snapshot ? <p role="status">{error || "正在读取参与者…"}</p> : <>
          <div className="collaboration-section-heading"><span>参与者 · {snapshot.sessions.length}</span><button type="button" disabled={busy || !availableProviders.length} aria-label="添加参与者" onClick={e => { memberOpener.current=e.currentTarget;setError("");setEditing("new"); setLabel(""); setPermission("approve"); setEngine(availableProviders.find(p=>snapshot.permissionSupport?.[p.providerId]?.length)?.providerId || ""); }}><Plus size={15} /></button></div>
          <button type="button" className={`collaboration-all ${!selected.length && !draft.native ? "selected" : ""}`} onClick={() => update({ selected: [], native: false })}><Users size={16} />全部对话</button>
          {snapshot.sessions.map((session) => {
            const provider = providers.find((item) => item.providerId === session.engine), participant = snapshot.participants.find((item) => item.sessionId === session.id);
            const currentRole = activity?.state !== 'completed' ? activity?.members.find(m => m.sessionId === session.id)?.role : undefined;
            return <div className={`collaboration-participant ${selected.includes(session.id) ? "selected" : ""}`} key={session.id}>
              <button type="button" className="collaboration-open-agent" aria-label={`只看 ${participantLabel(session.id)}`} aria-pressed={selected.includes(session.id)} onClick={() => toggleView(session.id)}>{avatar(session.id,28)}<span><strong>{participantLabel(session.id)}</strong><small>{memberGroupPresentation(snapshot,session).state === "running" && <LoaderCircle className="spin" size={10} />}{currentRole && `${currentRole} · `}{memberGroupState(snapshot,session)}</small>{selected.includes(session.id) && <><small>{participant?.permission?({reply:'只回答',approve:'请求批准',full:'完全访问'}[participant.permission]):'保留原有权限'}</small>{(session.memberVerification || session.memberConfiguration?.model) && <small className="member-model-summary" title={session.memberVerification?.model || session.memberConfiguration?.model}>{memberModelLabel(session.memberVerification?.model || session.memberConfiguration?.model)}{(session.memberVerification?.reasoningValue ?? session.memberConfiguration?.reasoningValue)!==undefined ? ` · ${session.memberVerification?.reasoningValue ?? session.memberConfiguration?.reasoningValue}` : ''}</small>}</>}</span></button>
              <button type="button" className="collaboration-row-action" aria-label={`打开 ${participantLabel(session.id)} 原生会话`} title="打开完整原生会话" onClick={() => native(session.id)}><ArrowUpRight size={14} /></button>
              <button type="button" className="collaboration-row-action" disabled={busy} aria-label={`设置 ${participantLabel(session.id)}`} onClick={e => configureMember(session.id,e.currentTarget)}><Pencil size={13} /></button>
              {onRemoveMember && <RemoveMember name={participantLabel(session.id)} disabled={busy || snapshot.sessions.length<2} onRemove={()=>onRemoveMember(session.id)}/>}
            </div>;
          })}


          {currentFilePath && <button type="button" className="collaboration-file-current" onClick={() => { void reference({ kind: "file", path: currentFilePath }).then(() => { const id = source.sessionId || snapshot.sessions[0]?.id; if (id) onOpenSession(id); }); }}><FilePlus2 size={14} />引用当前文件</button>}
          {error && <p className="collaboration-error" role="alert">{error}</p>}
        </>}
      </div>
    </aside>}
    {editing && taskId && snapshot && <MemberConfigurationForm key={editing} taskId={taskId} source={source} request={request} providers={availableProviders}
            initial={{isNew:editing==='new',engine:editing==='new'?engine:snapshot.sessions.find(s=>s.id===editing)?.engine || '',label,permission,
              configuration:snapshot.sessions.find(s=>s.id===editing)?.memberConfiguration,participantId:editing==='new'?undefined:editing}}
            presets={memberPresets} avatars={memberAvatarOptions} existingLabels={snapshot.participants.map(participant=>participantLabel(participant.sessionId))}
            saveError={error} busy={busy} onClose={()=>setEditing('')} onSave={saveParticipant}/>}
  </>;
}
