import './room-create.css';
import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Folder, LoaderCircle, Users, X} from 'lucide-react';
import type {RoomRecord} from '../shared/contracts';
import {DEFAULT_MEMBERS, rememberRoom} from './room-access';
import {roomCreateAttempts} from './room-create-attempt';
import {RoomMemberFields, validRoomMembers, type RoomMemberInput} from './room-form';
import {request} from './transport';

export type RoomWorkspace = {id: string; title: string; path: string};
type Props = {
  origin?: {sessionId: string; workspace?: RoomWorkspace; root?: string};
  onClose: () => void;
  onCreated?: (room: RoomRecord) => void;
  onOpen: (room: RoomRecord) => void | Promise<void>;
};

export function RoomCreateDialog({origin, onClose, onCreated, onOpen}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const locked = useRef(false);
  const attempts = useRef(roomCreateAttempts());
  const [workspaces, setWorkspaces] = useState<RoomWorkspace[]>();
  const [workspacesError, setWorkspacesError] = useState('');
  const [workspaceRetry, setWorkspaceRetry] = useState(0);
  const [workspaceId, setWorkspaceId] = useState('');
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<RoomMemberInput[]>(() => DEFAULT_MEMBERS.map(label => ({label})));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<RoomRecord>();
  const validation = validRoomMembers(members);
  const workspace = origin?.workspace ?? workspaces?.find(item => item.id === workspaceId);
  const root = origin?.root ?? workspace?.path;
  const titleText = title.trim() || '新群聊';

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => { if (node.open) node.close(); };
  }, []);
  useEffect(() => {
    if (origin) return;
    const control = new AbortController();
    setWorkspacesError('');
    void request<{workspaces: RoomWorkspace[]}>('/api/multichat/workspaces', {signal: control.signal}).then(result => {
      if (control.signal.aborted) return;
      setWorkspaces(result.workspaces);
      if (result.workspaces.length === 1) setWorkspaceId(result.workspaces[0].id);
    }).catch(failure => {
      if (!control.signal.aborted) setWorkspacesError(failure instanceof Error ? failure.message : String(failure));
    });
    return () => control.abort();
  }, [origin?.sessionId, workspaceRetry]);

  async function submit() {
    if (locked.current || (!created && (!root || validation.error))) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      let room = created;
      if (!room) {
        const payload = {title: titleText, root, sessionId: origin?.sessionId, nativeWorkspaceId: workspace?.id, members: validation.members};
        room = await request<RoomRecord>('/api/multichat/rooms', {method: 'POST', body: JSON.stringify({...payload, requestId: attempts.current.forBody(payload)})});
        setCreated(room);
        rememberRoom(room);
        onCreated?.(room);
      }
      await onOpen(room);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return createPortal(<dialog ref={dialog} className="dsh-multichat room-create-dialog" aria-labelledby="room-create-title"
    onCancel={event => {event.preventDefault(); if (!locked.current) onClose();}}>
    <form onSubmit={event => {event.preventDefault(); void submit();}}>
      <header><span className="room-create-icon"><Users size={21}/></span><h2 id="room-create-title">{created ? '群聊已创建' : '新建群聊'}</h2>
        <button type="button" className="room-create-close" aria-label="关闭" disabled={busy} onClick={onClose}><X size={17}/></button>
      </header>
      <div className="room-create-body">
        {created ? <p>「{created.title}」已保存，可以继续打开。</p> : <>
          {origin ? <div className="room-create-workspace"><Folder size={16}/><span title={root}>{workspace?.title || root?.split(/[\\/]/).filter(Boolean).at(-1) || '请先选择工作区'}</span></div>
            : <label className="room-create-field">工作区<select required value={workspaceId} disabled={busy || !workspaces?.length} onChange={event => setWorkspaceId(event.target.value)}>
              <option value="">{!workspaces && !workspacesError ? '正在读取工作区…' : '选择工作区'}</option>
              {workspaces?.map(item => <option key={item.id} value={item.id}>{item.title || item.path}</option>)}
            </select></label>}
          {workspacesError && <div className="room-create-error" role="alert">{workspacesError}<button type="button" onClick={() => setWorkspaceRetry(value => value + 1)}>重试</button></div>}
          {workspaces?.length === 0 && <p>请先在 DSH 侧栏添加工作区。</p>}
          <label className="room-create-field">群名称<input autoFocus maxLength={120} value={title} placeholder="新群聊" disabled={busy} onChange={event => setTitle(event.target.value)}/></label>
          <RoomMemberFields draft={members} onChange={setMembers} busy={busy}/>
          {origin && <p className="room-create-note">群聊会挂在当前会话下，成员各自使用独立会话。</p>}
        </>}
        {error && <p className="room-create-error" role="alert">{error}</p>}
      </div>
      <footer>
        <button type="button" disabled={busy} onClick={onClose}>{created ? '关闭' : '取消'}</button>
        <button className="primary" type="submit" disabled={busy || (!created && (!root || Boolean(validation.error)))}>
          {busy && <LoaderCircle size={14} className="dsh-multichat-spin" aria-hidden="true"/>}
          {busy ? '正在确认…' : created ? '重新打开群聊' : '创建并进入'}
        </button>
      </footer>
    </form>
  </dialog>, document.getElementById('dsh-multichat-portals') ?? document.body);
}
