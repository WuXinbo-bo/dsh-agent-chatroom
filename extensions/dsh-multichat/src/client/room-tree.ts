import type {Context} from '@deepseek-ai/cordis';
import type {HierarchyDirectory,SessionHierarchyRegistry} from '../../../dsh-session-presence/src/session-hierarchy.js';
import {request} from './transport.js';
import {realtimeCoordinator} from '../../vendor/metacode/src/realtimeCoordinator.js';
import {activateGroupTarget,preferGroupView,selectGroupTab} from './mode-switch.js';
import {roomForSession} from './room-access.js';
import type {SessionId} from '@deepseek-ai/dsh-session/types';

/** One directory read on ownership changes, never a request for every token or member. */
export function registerRoomTree(ctx:Context) {
  const registry=(ctx.uiWorkspace as typeof ctx.uiWorkspace&{sessionHierarchy?:SessionHierarchyRegistry}).sessionHierarchy;
  if(!registry){ctx.logger.warn('群聊侧栏层级接口尚未加载；仍可从群聊管理打开会话');return()=>{};}
  let snapshot:HierarchyDirectory={groups:[],hiddenSessionIds:[]},signature='',pending=false,dirty=false,disposed=false;
  const listeners=new Set<()=>void>(),controller=new AbortController();
  const refresh=async()=>{
    if(pending){dirty=true;return;}pending=true;
    try {
      const value=await request<HierarchyDirectory>('/api/multichat/native/tree',{signal:controller.signal});
      if(disposed)return;
      const next=JSON.stringify(value);
      if(signature!==next){signature=next;snapshot=value;for(const fn of listeners)fn();}
    }catch(error){if(!disposed)ctx.logger.warn('群聊侧栏目录读取失败：%s',String(error));}
    finally{pending=false;if(dirty&&!disposed){dirty=false;void refresh();}}
  };
  const unregister=registry.register('dsh-multichat',{
    getSnapshot:()=>snapshot,subscribe:fn=>{listeners.add(fn);return()=>{listeners.delete(fn);};},
    openGroup:async id=>{
      const {sessionId}=await request<{sessionId:string}>(`/api/multichat/rooms/${encodeURIComponent(id)}/open`,{method:'POST',signal:controller.signal});
      await roomForSession(sessionId,controller.signal);
      preferGroupView(sessionId);activateGroupTarget(ctx,sessionId as SessionId);return sessionId;
    },
    afterOpenGroup:selectGroupTab,
  });
  const changed=realtimeCoordinator.subscribe('sessions.changed',()=>void refresh());
  const directory=realtimeCoordinator.subscribe('native.directory.changed',()=>void refresh());
  const reconcile=realtimeCoordinator.subscribeReconcile(()=>void refresh());
  void refresh();
  return()=>{disposed=true;controller.abort();changed();directory();reconcile();unregister();listeners.clear();};
}
