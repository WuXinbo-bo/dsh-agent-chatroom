import './group-styles.js';
import { useEffect, useState } from 'react';
import type { NativeGeneration, NativeTranscript, RoomRecord } from '../shared/contracts.js';
import { request } from './transport.js';
import { openMemberSession } from './navigation.js';
import { LazyMarkdownBody } from '../../vendor/metacode/src/components/LazyMarkdownBody.js';
import { ActivityTimeline } from '../../vendor/metacode/src/components/ActivityTimeline.js';
import { eventActivityLog } from '../../vendor/metacode/src/components/messageActivityLog.js';

function NativeHistory({id,onClose}:{id:string;onClose:()=>void}) {
  const [value,setValue]=useState<NativeTranscript>(),[error,setError]=useState('');
  useEffect(()=>{const control=new AbortController();void request<NativeTranscript>(`/api/multichat/native/${encodeURIComponent(id)}/transcript`,{signal:control.signal}).then(setValue).catch(e=>{if(!control.signal.aborted)setError(String(e));});return()=>control.abort();},[id]);
  const activity=value?.messages.filter(m=>m.role!=='user'&&m.role!=='assistant') || [];
  return <section className="dsh-multichat-history" aria-label="原生历史记录（只读）">
    <header><strong>{value?.title || '原生历史记录'}</strong><button type="button" onClick={onClose}>关闭历史</button></header>
    <p>原生历史记录（只读），包含内部任务输入与模型原文。查看不会恢复执行或取消归档。</p>
    {error?<p role="alert">{error}</p>:!value?<p role="status">正在读取历史…</p>:<>
      <div className="dsh-multichat-history-messages">{value.messages.filter(m=>m.role==='user'||m.role==='assistant').map(m=><article key={m.id}>
        <small>{m.role==='user'?'输入':'成员'} · {new Date(m.createdAt).toLocaleString()}</small><LazyMarkdownBody text={m.text}/>
      </article>)}</div>
      {!value.messages.length&&<p>此版本没有对话记录。</p>}
      {!!activity.length&&<details><summary>工作记录（{activity.length}）</summary><ActivityTimeline logs={activity.map(eventActivityLog)} status="completed" provider="dsh" showProvider={false} showFilters={false} inlineDetails renderMessage={text=><LazyMarkdownBody text={text}/>}/></details>}
    </>}
  </section>;
}

type Directory={room:RoomRecord;members:{id:string;title:string;sessionId:string|null;generation:number;archivedAt?:string;history:NativeGeneration[]}[]};
/** The group owns all member sessions, including prior generations retained after edits. */
export function RoomDirectory({room,onOpen,onChanged}:{room:RoomRecord;onOpen:(id:string)=>void;onChanged:()=>void}) {
  const [value,setValue]=useState<Directory>();
  const [title,setTitle]=useState(room.title);
  const [busy,setBusy]=useState(false);
  const [loadingError,setLoadingError]=useState('');
  const [actionError,setActionError]=useState('');
  const [history,setHistory]=useState<string>();
  const [attempt,setAttempt]=useState(0);
  const [opening,setOpening]=useState<string>();
  useEffect(()=>{
    const control=new AbortController();
    setLoadingError('');
    void request<Directory>(`/api/multichat/rooms/${room.id}/sessions`,{signal:control.signal})
      .then(setValue).catch(failure=>{if(!control.signal.aborted)setLoadingError(String(failure));});
    return ()=>control.abort();
  },[room.id,room.title,attempt]);
  async function rename() {
    if(!title.trim()||busy)return;
    setBusy(true);setActionError('');
    try{await request(`/api/multichat/rooms/${room.id}`,{method:'PATCH',body:JSON.stringify({title:title.trim()})});onChanged();}
    catch(failure){setActionError(String(failure));}
    finally{setBusy(false);}
  }
  async function open(id:string) {
    if(opening)return;
    setActionError('');setOpening(id);
    try{await openMemberSession(request,id,onOpen);}
    catch(failure){setActionError(String(failure));}
    finally{setOpening(undefined);}
  }
  const registration=room.workspaceRegistration;
  const registrationLabel=registration?.state==='attached'?'已登记到 DSH 工作区':registration?.state==='conflict'?'工作区归属有冲突':registration?.state==='unavailable'?'工作区暂不可用':'尚未分配工作区';
  const renderMember=(member:Directory['members'][number])=><li key={member.id}>
    <div className="room-detail-member">
      <span><strong>{member.title}</strong><small>{member.archivedAt?'已移除':member.sessionId?`当前会话 · 版本 ${member.generation+1}`:'首次使用时建立会话'}</small></span>
      {!member.archivedAt && <button type="button" disabled={Boolean(opening)} onClick={()=>void open(member.id)}>{opening===member.id?'正在打开…':'打开成员会话'}</button>}
      {member.archivedAt && member.sessionId && <button type="button" onClick={()=>setHistory(member.sessionId!)}>查看已移除成员的会话</button>}
    </div>
    {member.history.length>0 && <details className="rooms-members-history"><summary>历史会话（{member.history.length}）</summary><ul>{member.history.map(item=><li key={item.sessionId}><span>版本 {item.generation+1}</span><button type="button" onClick={()=>setHistory(item.sessionId)}>查看历史</button></li>)}</ul></details>}
  </li>;
  return <section className="dsh-multichat-directory" aria-label={`${room.title}的会话管理`}>
    <form onSubmit={event=>{event.preventDefault();void rename();}}>
      <label>群名称<input maxLength={120} value={title} disabled={busy} onChange={event=>setTitle(event.target.value)}/></label>
      <button disabled={busy || !title.trim() || title.trim()===room.title}>{busy?'正在保存…':'保存名称'}</button>
    </form>
    <p className="rooms-notice">{registrationLabel}{registration?.message&&registration.state!=='attached'?` · ${registration.message}`:''}</p>
    {actionError && <p role="alert">{actionError}</p>}
    {loadingError && <div className="rooms-notice" role="alert">{loadingError}<button type="button" onClick={()=>setAttempt(value=>value+1)}>重试读取</button></div>}
    {!value && !loadingError && <p role="status">正在读取成员会话…</p>}
    {value && <><h3>当前成员</h3><ul className="room-detail-members">{value.members.filter(member=>!member.archivedAt).map(renderMember)}</ul>
      {value.members.some(member=>member.archivedAt) && <details className="rooms-members-history"><summary>已移除成员</summary><ul className="room-detail-members">{value.members.filter(member=>member.archivedAt).map(renderMember)}</ul></details>}
    </>}
    {history && <NativeHistory key={history} id={history} onClose={()=>setHistory(undefined)}/>}
  </section>;
}
