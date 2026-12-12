import './entry.css';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Users } from 'lucide-react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { realtimeCoordinator } from '../../vendor/metacode/src/realtimeCoordinator.js';
import type { RoomRecord } from '../shared/contracts.js';
import {request} from './transport.js';
import { useSessionOwnership } from './room-access.js';
import { activateGroupTarget, conversationHeader, GROUP_VIEW, preferGroupView, selectGroupTab } from './mode-switch.js';
import { GROUP_TARGET } from './group-target.js';
import { openRoomSession } from './navigation.js';
import {registerRoomTree} from './room-tree.js';
const GroupView = lazy(() => import('./group-view.js').then(module => ({default: module.GroupView})));
const RoomCreateDialog = lazy(() => import('./room-create-dialog.js').then(module => ({default:module.RoomCreateDialog})));
const RoomsPage = lazy(() => import('./rooms-page.js').then(module => ({default: module.RoomsPage})));

// Native chunks share one transport, room cache and event connection with this entry.
export {realtimeCoordinator as sharedRealtime};
export * as sharedTransport from './transport.js';
export * as sharedMode from './mode-switch.js';
export * as sharedRoomAccess from './room-access.js';

declare const __MULTICHAT_CSS__: string;
export const inject = ['slots', 'layout', 'uiWorkspace', 'uiConversation', 'conversation'];

/** Panel key of the room archive: a management list, not the primary entry. */
const PANEL = 'dsh-multichat-rooms' as MainPanelId;

/** Standard session hooks every conversation-scope entry receives. */
type ConversationSeatProps = {
  sessionId: SessionId;
  useSessions: (selector: (state: { byId: Record<string, { cwd?: string }> }) => string | undefined) => string | undefined;
  useWorkspaces: <T>(selector: (state: { items: readonly { workspaceId: string; title?: string; path: string; sessionIds: readonly string[] }[] }) => T) => T;
};

/** Directory a room and its members execute in: the Workspace path, else the Session cwd. */
function useSharedRoot({ sessionId, useSessions, useWorkspaces }: ConversationSeatProps): string | undefined {
  const cwd = useSessions(state => state.byId[sessionId]?.cwd);
  const workspaceRoot = useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId))?.path);
  return workspaceRoot || cwd;
}

function RoomLaunch({sessionId, ctx, useSessions, useWorkspaces}: ConversationSeatProps & {ctx: Context}) {
  const {value, loading, error, retry} = useSessionOwnership(sessionId);
  const [creating, setCreating] = useState(false);
  const workspace = useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId)));
  const cwd = useSessions(state => state.byId[sessionId]?.cwd);
  const root = workspace?.path || cwd;
  if (!creating && (value?.kind || loading)) return null;
  return <div className="dsh-multichat dsh-multichat-mode">
    {!value?.kind && (error ? <button type="button" title={error} onClick={retry}>重试检查会话</button> : <button type="button" disabled={!root}
      title={root ? undefined : '请先选择工作区'} onClick={() => setCreating(true)}><Users size={14}/>新建群聊</button>)}
    {creating && root && <Suspense fallback={null}><RoomCreateDialog key={sessionId}
      origin={{sessionId,root,workspace:workspace ? {id:workspace.workspaceId,title:workspace.title || '',path:workspace.path} : undefined}}
      onClose={() => setCreating(false)} onOpen={async room => {
        await openRoomSession(request,room.id,id => {
          preferGroupView(id);
          activateGroupTarget(ctx,id as SessionId);
          selectGroupTab(id);
        });
      }}/></Suspense>}
  </div>;
}

/** The group surface, rendered as one View of the same conversation. */
function GroupConversationView(props: ConversationSeatProps & { ctx: Context }) {
  const { sessionId, ctx } = props;
  const root = useSharedRoot(props);
  // An already-attached room must also be an active target: that is the state
  // the shell requires before it renders this View for a blank conversation.
  const {value} = useSessionOwnership(sessionId);
  const isRoom = value?.kind==='room' && !!value.room && !value.room.archivedAt;
  useEffect(() => { if (isRoom) activateGroupTarget(ctx, sessionId); }, [ctx, sessionId, isRoom]);
  // Do not mutate the slot ledger from a View: it rebuilds the View itself.
  // The public block keeps native keyboard submission inert; scoped CSS hides
  // the resident composer without unmounting its draft or changing other Views.
  useLayoutEffect(() => {
    if (!isRoom) return;
    const store = ctx.conversation.blocks.storeFor(sessionId);
    const previous = store.getSnapshot();
    const block = {reason:'请使用群聊输入框发送给成员'};
    ctx.conversation.blocks.set(sessionId, block);
    return () => { if (store.getSnapshot() === block) ctx.conversation.blocks.set(sessionId, previous); };
  }, [ctx, sessionId, isRoom]);
  const openMember = useCallback((nativeSessionId: string) => ctx.uiWorkspace.openSession(nativeSessionId as SessionId), [ctx]);
  const openBranch = useCallback((hostSessionId: string) => {
    preferGroupView(hostSessionId);
    ctx.uiWorkspace.openSession(hostSessionId as SessionId);
    selectGroupTab(hostSessionId);
  }, [ctx]);
  return <Suspense fallback={<div className="dsh-multichat dsh-multichat-loading" role="status">正在加载群聊…</div>}><GroupView sessionId={sessionId} root={root} onOpenMember={openMember} onOpenBranch={openBranch} /></Suspense>;
}

/** Restore the native views when an old saved selection points to an unavailable group. */
function SessionGroupHeader({sessionId,ctx}:ConversationSeatProps & {ctx:Context}) {
  const marker = useRef<HTMLDivElement>(null);
  const {value, loading, error, retry} = useSessionOwnership(sessionId);
  const [openError,setOpenError] = useState('');
  const isRoom = value?.kind==='room' && !!value.room && !value.room.archivedAt;
  useLayoutEffect(() => {
    const header = conversationHeader(marker.current);
    if (!header || isRoom) return;
    const hidden = new Set<HTMLButtonElement>();
    const sync = () => {
      const tabs = [...header.querySelectorAll<HTMLButtonElement>('[data-conversation-tabs] button[role="tab"]')];
      const group = tabs.find(tab=>tab.textContent?.trim()==='群聊');
      if (!group) return;
      group.dataset.multichatHiddenTab = '';
      hidden.add(group);
      if (!loading && group.getAttribute('aria-selected')==='true') {
        preferGroupView(sessionId,'chat');
        tabs[0]?.click();
      }
    };
    const observer = new MutationObserver(sync);
    observer.observe(header,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-selected']});
    sync();
    return () => { observer.disconnect(); for (const tab of hidden) delete tab.dataset.multichatHiddenTab; };
  },[sessionId,isRoom,loading]);
  const parent = value?.kind!=='room' && !value?.room?.archivedAt ? value?.room : undefined;
  return <div ref={marker} data-multichat-session={sessionId} className="dsh-multichat dsh-multichat-native-link">
    {parent && <button type="button" title={`返回「${parent.title}」`} onClick={() => {
      setOpenError('');
      void openRoomSession(request,parent.id,id=>{
        preferGroupView(id);
        ctx.uiWorkspace.openSession(id as SessionId);
        selectGroupTab(id);
      }).catch(failure=>setOpenError(String(failure)));
    }}><ArrowLeft size={14}/>返回群聊</button>}
    {error && !parent && <button type="button" title={error} onClick={retry}>重试群聊归属</button>}
    {openError && <span role="alert">{openError}</span>}
  </div>;
}

export function apply(ctx: Context) {
  ctx.effect(()=>registerRoomTree(ctx));
  const style = document.createElement('style');
  style.dataset.dshMultichat = '';
  style.textContent = __MULTICHAT_CSS__;
  document.head.append(style);
  const portals = document.createElement('div');
  portals.id = 'dsh-multichat-portals';
  portals.className = 'dsh-multichat';
  document.body.append(portals);
  // The Conversation target must exist before the shell resolves View targets:
  // without it, activating the group View for a blank conversation does
  // nothing and the shell renders no View area at all.
  ctx.effect(() => ctx.uiConversation.views.register(GROUP_TARGET));
  ctx.effect(() => () => { style.remove(); portals.remove(); });
  const face = () => ({ ctx });
  ctx.slots.inject('conversation.session.header.actions',()=>ctx.slots.register({name:'conversation.session.header.actions',id:'dsh-multichat-return',order:5,inject:face},(props)=><SessionGroupHeader key={props.sessionId} {...props}/>));
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL, inject: face }, (props) => <Suspense fallback={<div className="dsh-multichat dsh-multichat-loading" role="status">正在加载群聊…</div>}><RoomsPage {...props} /></Suspense>));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL, order: 35, label: () => '群聊' }, () => <Users size={19} />));
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view', id: GROUP_VIEW, order: 5, label: () => '群聊', inject: face,
  }, (props)=><GroupConversationView key={props.sessionId} {...props}/>));
  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options', id: 'dsh-multichat-mode', order: 10, inject: face,
  }, (props)=><RoomLaunch key={props.sessionId} {...props}/>));
}
