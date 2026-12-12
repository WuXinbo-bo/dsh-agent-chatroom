import './rooms.css';
import {lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ArrowUpRight, Ellipsis, Folder, Plus, Search, Users, X} from 'lucide-react';
import type {Context} from '@deepseek-ai/cordis';
import type {SessionId} from '@deepseek-ai/dsh-session/types';
import type {RoomRecord} from '../shared/contracts.js';
import {request} from './transport.js';
import {realtimeCoordinator} from '../../vendor/metacode/src/realtimeCoordinator.js';
import {activateGroupTarget, preferGroupView, selectGroupTab} from './mode-switch.js';
import {rememberRoom} from './room-access.js';
import {openRoomSession} from './navigation.js';
import type {RoomWorkspace} from './room-create-dialog.js';

const RoomDirectory = lazy(() => import('./room-directory.js').then(module => ({default: module.RoomDirectory})));
const RoomCreateDialog = lazy(() => import('./room-create-dialog.js').then(module => ({default: module.RoomCreateDialog})));
type Conflict = {sessionId:string; memberId:string; memberLabel:string; parentRoomId:string; parentTitle:string; hostRoomId:string; hostTitle:string};
type Directory = {rooms:RoomRecord[]; schedulerError?:string; recovery?:{state:string;remaining:number;directoryPending:boolean}; ownershipConflicts?:Conflict[]};
const PAGE_SIZE = 40;
const textKey = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
const roomWorkspaceKey = (room: RoomRecord) => room.nativeWorkspaceId || room.root;
const fallbackWorkspace = (room: RoomRecord) => room.root.split(/[\\/]/).filter(Boolean).at(-1) || '未分配工作区';
let cachedDirectory: Directory | undefined;

function RoomDetails({room, ctx, onClose, onChanged}: {room:RoomRecord; ctx:Context; onClose:()=>void; onChanged:()=>void}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  return <dialog className="dsh-multichat room-details" ref={ref} aria-label={`${room.title}的管理详情`}
    onCancel={event => {event.preventDefault(); onClose();}}>
    <header><div><small>群聊管理</small><h2>{room.title}</h2></div>
      <button type="button" autoFocus aria-label="关闭管理详情" onClick={onClose}><X size={19}/></button>
    </header>
    <div className="room-details-body"><Suspense fallback={<p role="status">正在加载会话管理…</p>}>
      <RoomDirectory key={room.id} room={room} onOpen={id=>ctx.uiWorkspace.openSession(id as SessionId)} onChanged={onChanged}/>
    </Suspense></div>
  </dialog>;
}

export function RoomsPage({ctx}: {ctx:Context}) {
  const [directory, setDirectory] = useState(cachedDirectory);
  const [workspaces, setWorkspaces] = useState<RoomWorkspace[]>([]);
  const [listError, setListError] = useState('');
  const [actionError, setActionError] = useState('');
  const [openFailure, setOpenFailure] = useState<{id:string; message:string}>();
  const [opening, setOpening] = useState<string>();
  const [managing, setManaging] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [query, setQuery] = useState('');
  const [workspaceFilter, setWorkspaceFilter] = useState('');
  const [sort, setSort] = useState('recent');
  const [unsortedOnly, setUnsortedOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const revision = useRef(0);
  const openLock = useRef(false);
  const rooms = directory?.rooms;
  const workspaceOptions = useMemo(() => {
    const names = new Map(workspaces.map(item => [item.id, item.title || item.path]));
    return new Map((rooms || []).map(room => [roomWorkspaceKey(room), names.get(roomWorkspaceKey(room)) || fallbackWorkspace(room)]));
  }, [rooms, workspaces]);
  const visible = useMemo(() => {
    const search = textKey(query.trim());
    return (rooms || []).filter(room => {
      const id = roomWorkspaceKey(room);
      return (!workspaceFilter || id === workspaceFilter)
        && (!unsortedOnly || room.workspaceRegistration?.state !== 'attached')
        && textKey(`${room.title} ${workspaceOptions.get(id) || ''} ${room.root}`).includes(search);
    }).sort((a,b) => sort === 'name' ? a.title.localeCompare(b.title) : (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  }, [rooms, query, workspaceFilter, unsortedOnly, sort, workspaceOptions]);
  const managedRoom = rooms?.find(room => room.id === managing);
  const conflicts = directory?.ownershipConflicts || [];

  const refresh = useCallback(async () => {
    const currentRevision = ++revision.current;
    try {
      const value = await request<Directory>('/api/multichat/rooms');
      if (currentRevision !== revision.current) return;
      value.rooms.forEach(rememberRoom);
      cachedDirectory = value;
      setDirectory(value);
      setListError('');
    } catch (failure) {
      if (currentRevision === revision.current) setListError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);
  useEffect(() => {
    const control = new AbortController();
    const refreshWorkspaces = () => {
      void request<{workspaces:RoomWorkspace[]}>('/api/multichat/workspaces',{signal:control.signal}).then(result=>setWorkspaces(result.workspaces)).catch(()=>{});
    };
    void refresh();
    refreshWorkspaces();
    const changed = realtimeCoordinator.subscribe('sessions.changed',()=>void refresh());
    const workspaceChanged = realtimeCoordinator.subscribe('workspaces.changed',refreshWorkspaces);
    const reconcile = realtimeCoordinator.subscribeReconcile(()=>void refresh());
    return () => {revision.current++;control.abort();changed();workspaceChanged();reconcile();};
  }, [refresh]);

  const enter = useCallback(async (room:RoomRecord) => {
    await openRoomSession(request,room.id,id=>{
      rememberRoom({...room,hostSessionId:id});
      preferGroupView(id);
      ctx.uiWorkspace.openSession(id as SessionId);
      activateGroupTarget(ctx,id as SessionId);
      selectGroupTab(id);
    });
  }, [ctx]);
  async function openRoom(room:RoomRecord) {
    if (openLock.current) return;
    openLock.current = true;
    setOpening(room.id);
    setOpenFailure(undefined);
    try { await enter(room); }
    catch (failure) {setOpenFailure({id:room.id,message:failure instanceof Error ? failure.message : String(failure)});}
    finally {openLock.current = false;setOpening(undefined);}
  }
  async function organize() {
    if (organizing) return;
    setOrganizing(true);
    setActionError('');
    try {await request('/api/multichat/native/organize',{method:'POST'});await refresh();}
    catch (failure) {setActionError(failure instanceof Error ? failure.message : String(failure));}
    finally {setOrganizing(false);}
  }

  return <div className="dsh-multichat dsh-multichat-rooms">
    <div className="rooms-content">
      <header className="rooms-heading"><div><h1>群聊</h1>{rooms && <span>{rooms.length} 个群聊</span>}</div>
        <button type="button" className="primary" onClick={()=>setCreating(true)}><Plus size={16}/>新建群聊</button>
        <details className="rooms-options"><summary aria-label="目录操作" title="目录操作"><Ellipsis size={18}/></summary>
          <button type="button" disabled={organizing} onClick={event=>{event.currentTarget.closest('details')!.open=false;void organize();}}>{organizing?'正在整理…':'整理会话归属'}</button>
        </details>
      </header>
      <div className="rooms-filters" role="search" aria-label="筛选群聊">
        <label className="rooms-search"><Search size={16} aria-hidden="true"/><input type="search" aria-label="搜索群名称或工作区" placeholder="搜索群名称或工作区" value={query} onChange={event=>{setQuery(event.target.value);setLimit(PAGE_SIZE);}}/></label>
        <select aria-label="群聊工作区筛选" value={workspaceFilter} onChange={event=>{setWorkspaceFilter(event.target.value);setLimit(PAGE_SIZE);}}>
          <option value="">所有工作区</option>{[...workspaceOptions].map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label="群聊排序" value={sort} onChange={event=>{setSort(event.target.value);setLimit(PAGE_SIZE);}}>
          <option value="recent">最近更新</option><option value="name">按名称</option>
        </select>
        <label className="rooms-unsorted"><input type="checkbox" checked={unsortedOnly} onChange={event=>{setUnsortedOnly(event.target.checked);setLimit(PAGE_SIZE);}}/>待整理</label>
      </div>
      {directory?.recovery && (directory.recovery.state==='recovering' || directory.recovery.directoryPending) && <p className="rooms-notice" role="status">正在同步群聊目录…</p>}
      {organizing && <p className="rooms-notice" role="status">正在整理会话归属…</p>}
      {(listError || actionError || directory?.schedulerError) && <div className="rooms-notice rooms-warning" role="alert">
        <span>{listError || actionError || directory?.schedulerError}</span>{listError && <button type="button" onClick={()=>void refresh()}>重试读取</button>}
      </div>}
      {conflicts.length>0 && <details className="rooms-notice rooms-warning"><summary>{conflicts.length} 条会话归属需要核对</summary>
        <ul>{conflicts.map(item=><li key={`${item.sessionId}:${item.memberId}`}>{item.memberLabel} · 「{item.parentTitle}」的成员会话同时关联「{item.hostTitle}」的入口</li>)}</ul>
      </details>}
      {!rooms ? (!listError && <p className="rooms-empty" role="status">正在读取群聊…</p>)
        : visible.length===0 ? <div className="rooms-empty"><Users size={24}/><strong>{rooms.length?'没有符合条件的群聊':'还没有群聊'}</strong>
          {rooms.length>0 && <button type="button" onClick={()=>{setQuery('');setWorkspaceFilter('');setUnsortedOnly(false);}}>清除筛选</button>}
        </div> : <ul className="rooms-list">{visible.slice(0,limit).map(room=><li key={room.id}>
          <div className="room-row">
            <button type="button" className="room-row-open" onClick={()=>void openRoom(room)} disabled={opening===room.id}>
              <span className="room-row-icon"><Users size={17} aria-hidden="true"/></span>
              <span className="room-row-copy"><strong>{room.title}</strong><small title={room.root}><Folder size={12} aria-hidden="true"/>{workspaceOptions.get(roomWorkspaceKey(room))}</small></span>
              {room.workspaceRegistration?.state!=='attached' && <small className="room-row-issue">待整理</small>}
              <small className="room-row-members">{room.memberIds.length} 位成员</small>
              <ArrowUpRight size={14} className="room-row-arrow" aria-hidden="true"/>
            </button>
            <button type="button" className="room-row-manage" aria-label={`管理 ${room.title}`} title="管理群聊" onClick={()=>setManaging(room.id)}><Ellipsis size={18}/></button>
          </div>
          {openFailure?.id===room.id && <div className="rooms-notice rooms-warning" role="alert">{openFailure.message}<button type="button" onClick={()=>void openRoom(room)}>重新打开</button></div>}
        </li>)}</ul>}
      {visible.length>limit && <button className="rooms-load-more" type="button" onClick={()=>setLimit(value=>value+PAGE_SIZE)}>显示更多 · 还有 {visible.length-limit} 个</button>}
    </div>
    {creating && <Suspense fallback={<span role="status">正在加载建群卡片…</span>}>
      <RoomCreateDialog onClose={()=>setCreating(false)} onCreated={()=>void refresh()} onOpen={enter}/>
    </Suspense>}
    {managedRoom && <RoomDetails room={managedRoom} ctx={ctx} onClose={()=>setManaging(undefined)} onChanged={()=>void refresh()}/>}
  </div>;
}
