import type {Context} from '@deepseek-ai/cordis';
import {SessionId} from '@deepseek-ai/dsh-session';
import type {WorkspaceId, Workspace} from '@deepseek-ai/dsh-workspace';
import type {MemberRecord, RoomRecord} from '../shared/contracts.js';
import type {Repository} from './repository.js';

/** Only the native registry can establish workspace membership. No agents or new workspaces. */
export class NativeWorkspaces {
  constructor(private readonly ctx:Context,private readonly repo:Repository) {}
  async creation(root:string,hostSessionId?:string,requested?:string):Promise<string|undefined> {
    const registry=this.ctx.workspaceRegistry;
    const inherited=hostSessionId?registry.list().find(w=>w.sessionIds.includes(SessionId(hostSessionId))):undefined;
    const selected=requested?registry.get(requested as WorkspaceId):undefined;
    if(requested&&!selected)throw Error('所选 DSH 工作区不存在，请刷新后重新选择');
    if(inherited&&selected&&inherited.id!==selected.id)throw Error('群聊应继承当前对话的工作区');
    const workspace=inherited||selected||await registry.resolveByPath(root);
    if(workspace&&workspace.path!==root)throw Error('群聊执行目录与 DSH 工作区不一致');
    return workspace?.id;
  }
  private state(room:RoomRecord,state:NonNullable<RoomRecord['workspaceRegistration']>['state'],message?:string) {
    const issues=room.workspaceRegistration?.issues;
    room.workspaceRegistration={state,...(message?{message}:{}),...(issues?.length?{issues}:{})};this.repo.saveRoom(room);
  }
  private async resolve(room:RoomRecord):Promise<Workspace|undefined> {
    const registry=this.ctx.workspaceRegistry;
    const inherited=room.hostSessionId?registry.list().find(w=>w.sessionIds.includes(SessionId(room.hostSessionId!))):undefined;
    const saved=room.nativeWorkspaceId?registry.get(room.nativeWorkspaceId as WorkspaceId):undefined;
    if(inherited&&saved&&inherited.id!==saved.id){this.state(room,'conflict','群入口与已登记工作区不同，请在会话管理中核对');return;}
    const workspace=inherited||saved||await registry.resolveByPath(room.root);
    if(!workspace){delete room.nativeWorkspaceId;this.state(room,'unassigned','该目录尚未登记为 DSH 工作区');return;}
    if(workspace.path!==room.root){this.state(room,'conflict','群聊执行目录与工作区目录不同，未移动会话');return;}
    room.nativeWorkspaceId=workspace.id;
    return workspace;
  }
  async attach(room:RoomRecord,sessionId?:string) {
    try {
      const workspace=await this.resolve(room);
      if(!workspace)return;
      if(sessionId&&!workspace.sessionIds.includes(SessionId(sessionId)))await workspace.attachSession(SessionId(sessionId));
      const issues=room.workspaceRegistration?.issues?.filter(issue=>issue.sessionId!=='workspace'&&issue.sessionId!==sessionId)||[];
      room.workspaceRegistration={state:issues.length?'unavailable':'attached',...(issues.length?{issues,message:issues[0].message}:{})};this.repo.saveRoom(room);
    }catch(error){
      const message=error instanceof Error?error.message:String(error),id=sessionId||'workspace';
      const issues=room.workspaceRegistration?.issues?.filter(issue=>issue.sessionId!==id)||[];
      room.workspaceRegistration={state:'unavailable',message,issues:[...issues,{sessionId:id,message}]};this.repo.saveRoom(room);
    }
  }
  async room(room:RoomRecord){await this.attach(room,room.hostSessionId);}
  async member(member:MemberRecord) {
    const room=this.repo.rooms.get(member.roomId);
    if(room&&!room.archivedAt&&!member.view.archivedAt&&member.nativeState==='persisted')await this.attach(room,member.nativeSessionId);
  }
}
