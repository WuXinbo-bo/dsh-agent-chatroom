import type { Context } from '@deepseek-ai/cordis';
import { Session, SessionId, appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session';
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title';
import type {} from '@deepseek-ai/dsh-session-query';
import type {} from '@deepseek-ai/dsh-session-projection-cache';
import type {} from '@deepseek-ai/dsh-workspace';
import { PRESENCE_RECORD, type SessionPresence } from '../../../dsh-session-presence/src/presence.js';
import type { MemberRecord, NativeGeneration, RoomRecord } from '../shared/contracts.js';
import type { Repository } from './repository.js';
import { projectDshEvents } from '../bridge/dsh/event-projection.js';
import type { NativeTranscript } from '../shared/contracts.js';
import {NativeWorkspaces} from './native-workspaces.js';
import { withSessionAccess } from '../bridge/dsh/session-access.js';

export function managedNativeTitle(current:string|undefined,previous:string|undefined,desired:string):string|undefined {
  return !current || current===previous ? desired : undefined;
}
export function rememberGeneration(member:MemberRecord):NativeGeneration {
  const history=member.nativeHistory ||= [];
  let value=history.find(v=>v.sessionId===member.nativeSessionId);
  if(!value){value={sessionId:member.nativeSessionId,generation:member.generation,createdAt:member.view.createdAt,managedTitle:member.managedTitle};history.push(value);}
  value.retiredAt ||= new Date().toISOString();
  return value;
}

/** A directory of logical members and native generations, without activating models. */
export class NativeDirectory {
  private readonly writes=new Map<string,Promise<void>>();
  private readonly metadata=new Map<string,{signature:string;title:string|undefined}>();
  readonly workspaces:NativeWorkspaces;
  constructor(private readonly ctx:Context,private readonly repo:Repository,private readonly label:(member:MemberRecord)=>string) {this.workspaces=new NativeWorkspaces(ctx,repo);}
  private async update(id:string,presence:SessionPresence,title:string,previous?:string):Promise<string|undefined> {
    let accepted=previous;
    const prior=this.writes.get(id);
    const work=(async()=>{
      await prior?.catch(()=>undefined);
      const signature=JSON.stringify([presence,title,previous]);
      const cached=this.metadata.get(id);
      if(cached?.signature===signature){accepted=cached.title;return;}
      const apply=(session:Session,live:boolean)=>{
        const events=session.snapshotEvents(),current=foldSessionTitle(events)?.title;
        const desired=managedNativeTitle(current,previous,title);
        if(desired!==undefined&&desired!==current){
          if(live)this.ctx.sessionTitle.rename(session,desired);
          else session.append('session/title',{title:desired,messageSeqs:[],source:{kind:'user'}});
        }
        if(desired!==undefined)accepted=desired;
        const existing=events.map(pluginRecordOf).findLast(e=>e?.type===PRESENCE_RECORD);
        const previousPresence=existing?.data as SessionPresence|undefined;
        if(!previousPresence||Object.keys(presence).some(key=>previousPresence[key as keyof SessionPresence]!==presence[key as keyof SessionPresence]))appendPluginRecord(session,PRESENCE_RECORD,presence);
      };
      await withSessionAccess(this.ctx.sessionPersistence,id,'群聊目录元数据',async()=>{
      const live=this.ctx.sessions.get(SessionId(id));
      if(live){apply(live,true);if(!await this.ctx.sessions.flush(live))throw Error('会话元数据未能落盘');this.metadata.set(id,{signature:JSON.stringify([presence,title,accepted]),title:accepted});return;}
      const handle=await this.ctx.sessionPersistence.open(SessionId(id),'write');
      try {
        const stored=await handle.read();
        const session=Session.fromRestore(handle.id,stored.events,handle.header,handle.inheritedEventCount,stored.eventState,this.ctx.sessions.messageProjections);
        const preparedCount=session.snapshotEvents().length;
        apply(session,false);
        const added=session.snapshotEvents().length>preparedCount?session.snapshotEvents().slice(stored.events.length):[];
        if(added.length){await handle.append(added);await handle.flush();}
        this.ctx.get('sessionProjectionCache')?.coldSnapshot(handle.header,handle.inheritedEventCount,added.length?session.snapshotEvents():stored.events);
      }finally{await handle.close();}
      });
      // Refresh the native projection cache at the new durable cut. No Agent is created.
      const observed=await this.ctx.sessionQuery.observeSession(SessionId(id),{projectionMode:'all'});
      observed[Symbol.dispose]();
      this.metadata.set(id,{signature:JSON.stringify([presence,title,accepted]),title:accepted});
    })();
    this.writes.set(id,work);try{await work;return accepted;}finally{if(this.writes.get(id)===work)this.writes.delete(id);}
  }
  async room(room:RoomRecord,touch=false) {
    await this.workspaces.room(room);
    if(!room.hostSessionId)return;
    if(touch)room.updatedAt=new Date().toISOString();
    room.managedTitle=await this.update(room.hostSessionId,{owner:'dsh-multichat',kind:'room',roomId:room.id,active:!room.archivedAt,updatedAt:Date.parse(room.updatedAt||room.createdAt)},room.title,room.managedTitle);
    this.repo.saveRoom(room);
  }
  async member(member:MemberRecord) {
    const room=this.repo.rooms.get(member.roomId);if(!room)return;
    await this.workspaces.member(member);
    member.directoryLabel=this.label(member);
    const title=`${room.title} · ${member.directoryLabel}`;
    member.view.title=title;
    if(member.nativeState==='persisted')member.managedTitle=await this.update(member.nativeSessionId,{owner:'dsh-multichat',kind:'member',roomId:room.id,memberId:member.id,generation:member.generation,active:!room.archivedAt&&!member.view.archivedAt,updatedAt:Date.parse(member.view.createdAt)},title,member.managedTitle);
    for(const old of member.nativeHistory||[]) {
      const desired=`${title} · 历史 ${old.generation+1}`;
      old.managedTitle=await this.update(old.sessionId,{owner:'dsh-multichat',kind:'history',roomId:room.id,memberId:member.id,generation:old.generation,active:false,updatedAt:Date.parse(old.retiredAt||old.createdAt)},desired,old.managedTitle);
      await this.ctx.workspaceRegistry.archiveSession(SessionId(old.sessionId));
    }
    if(member.view.archivedAt&&member.nativeState==='persisted')await this.ctx.workspaceRegistry.archiveSession(SessionId(member.nativeSessionId));
    this.repo.saveMember(member);
  }
  async retire(member:MemberRecord) {
    if(member.nativeState==='new')return;
    const old=rememberGeneration(member);this.repo.saveMember(member);
    const room=this.repo.rooms.get(member.roomId);if(!room)return;
    old.managedTitle=await this.update(old.sessionId,{owner:'dsh-multichat',kind:'history',roomId:room.id,memberId:member.id,generation:old.generation,active:false,updatedAt:Date.parse(old.retiredAt!)},`${room.title} · ${this.label(member)} · 历史 ${old.generation+1}`,old.managedTitle);
    await this.ctx.workspaceRegistry.archiveSession(SessionId(old.sessionId));
    this.repo.saveMember(member);
  }
  memberOwnership(id: string) {
    for (const member of this.repo.members.values()) {
      const historical = member.nativeHistory?.find(version => version.sessionId === id);
      if (member.nativeSessionId === id || historical) {
        return {
          room: this.repo.rooms.get(member.roomId), memberId: member.id,
          kind: historical ? 'history' as const : 'member' as const,
          generation: historical?.generation ?? member.generation,
        };
      }
    }
  }
  ownership(id: string) {
    const member = this.memberOwnership(id);
    if (member) return member;
    const host = [...this.repo.rooms.values()].find(room => room.hostSessionId === id);
    if (host) return {room: host, kind: 'room' as const};
  }
  ownershipConflicts() {
    const hostIds = new Map([...this.repo.rooms.values()].flatMap(room => room.hostSessionId ? [[room.hostSessionId, room] as const] : []));
    return [...this.repo.members.values()].flatMap(member => {
      const parent = this.repo.rooms.get(member.roomId);
      return [member.nativeSessionId, ...(member.nativeHistory || []).map(version => version.sessionId)].flatMap(sessionId => {
        const host = hostIds.get(sessionId);
        return host ? [{sessionId, memberId:member.id, memberLabel:member.directoryLabel || this.label(member),
          parentRoomId:member.roomId, parentTitle:parent?.title || member.roomId, hostRoomId:host.id, hostTitle:host.title}] : [];
      });
    });
  }
  /** One metadata-only snapshot for navigation; never opens a member runtime. */
  tree() {
    const hiddenSessionIds:string[]=[];
    for(const member of this.repo.members.values()) {
      hiddenSessionIds.push(...(member.nativeHistory||[]).map(h=>h.sessionId));
      if(member.view.archivedAt||this.repo.rooms.get(member.roomId)?.archivedAt)hiddenSessionIds.push(member.nativeSessionId);
    }
    return {groups:[...this.repo.rooms.values()].filter(room=>!room.archivedAt).map(room=>({
      id:room.id,title:room.title,workspaceId:room.nativeWorkspaceId,sessionId:room.hostSessionId,
      updatedAt:Date.parse(room.updatedAt||room.createdAt),registration:room.workspaceRegistration,
      children:room.memberIds.flatMap(id=>{const m=this.repo.members.get(id);return !m||m.view.archivedAt?[]:[{
        id:m.id,title:m.directoryLabel||this.label(m),sessionId:m.nativeState==='persisted'?m.nativeSessionId:undefined,
      }];}),
    })),hiddenSessionIds};
  }
  async transcript(id:string):Promise<NativeTranscript> {
    const owner=this.ownership(id);
    if(!owner || owner.kind==='room')throw Error('该记录不是本插件管理的成员会话');
    const inspected=await this.ctx.sessionController.inspect(SessionId(id));
    return {sessionId:id,title:foldSessionTitle(inspected.events)?.title || '成员历史会话',generation:owner.generation,messages:projectDshEvents(inspected.events,id)};
  }
  async migrate(signal?:AbortSignal) {
    // Discover pre-directory generations by their durable source, once. Never delete conversations.
    if(!this.repo.operation('native-directory-v1')) {
      const known=new Set([...this.repo.members.values()].flatMap(m=>[m.nativeSessionId,...(m.nativeHistory||[]).map(h=>h.sessionId)]));
      const {items}=await this.ctx.sessionController.list({},new AbortController().signal);
      for(const item of items) {
        if(signal?.aborted)return;
        if(!item.sessionId.startsWith('multichat-')||known.has(item.sessionId)||item.sessionId.startsWith('multichat-room-'))continue;
        const inspected=await this.ctx.sessionController.inspect(item.sessionId);
        if(item.sessionId.startsWith('multichat-check-')) {
          await this.update(item.sessionId,{owner:'dsh-multichat',kind:'check',active:false,updatedAt:inspected.meta.createdAt},'群聊 · 模型连接检查');
          await this.ctx.workspaceRegistry.archiveSession(item.sessionId);continue;
        }
        const source=inspected.events.find(e=>e.type==='user/message'&&e.data.source.kind==='dsh-multichat');
        if(source?.type!=='user/message'||source.data.source.kind!=='dsh-multichat')continue;
        const member=this.repo.members.get(source.data.source.memberId);if(!member||member.nativeSessionId===item.sessionId||member.nativeHistory?.some(h=>h.sessionId===item.sessionId))continue;
        (member.nativeHistory||=[]).push({sessionId:item.sessionId,generation:source.data.source.generation,createdAt:new Date(inspected.meta.createdAt).toISOString(),retiredAt:new Date().toISOString()});
        this.repo.saveMember(member);
      }
      this.repo.saveOperation('native-directory-v1',{completedAt:new Date().toISOString()});
    }
    for(const room of this.repo.rooms.values()){if(signal?.aborted)return;if(!room.archivedAt)await this.room(room);await new Promise<void>(resolve=>setImmediate(resolve));}
    for(const member of this.repo.members.values()){if(signal?.aborted)return;await this.member(member);await new Promise<void>(resolve=>setImmediate(resolve));}
  }
  async dispose(){await Promise.allSettled(this.writes.values());}
}
