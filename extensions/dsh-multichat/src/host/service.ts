import {privateReception} from '../bridge/dsh/turn-reasoning.js';
import type expressType from 'express';
import type { Request as ExpressRequest } from 'express';
import { createRequire } from 'node:module';
import { randomUUID, createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { TaskContextStore } from '../../vendor/metacode/server/tasks/context.js';
import { TaskCollaborationStore } from '../../vendor/metacode/server/tasks/collaboration.js';
import { registerTaskContextRoutes, type TaskContextPorts } from '../../vendor/metacode/server/tasks/routes.js';
import { registerTaskCollaborationRoutes } from '../../vendor/metacode/server/tasks/collaborationRoutes.js';
import { MemberAdmission, type MemberConfiguration, type MemberOptions } from '../../vendor/metacode/server/providers/memberAdmission.js';
import { registerTeamExecutionPolicy, teamCapability } from '../../vendor/metacode/server/providers/teamPolicy.js';
import { teamInputPermission, teamReplyTools } from '../../vendor/metacode/server/tasks/teamPermissions.js';
import { preflightGuard } from '../../vendor/metacode/server/tasks/memberPreflight.js';
import { groupPathMembers } from '../../vendor/metacode/server/tasks/groupMessagePath.js';
import { remapGroupHistory } from '../../vendor/metacode/server/tasks/conversationHistory.js';
import { branchMaterial } from '../../vendor/metacode/server/tasks/groupBranch.js';
import { workspaceExecutionCoordinator } from '../../vendor/metacode/server/runtime/workspaceExecutionCoordinator.js';
import type { Session } from '../../vendor/metacode/server/workbench/types.js';
import type { AgentReasoningControl } from '../../vendor/metacode/server/agents/types.js';
import { OWNER, ENGINE, decodeModel, modelRoute, normalizeModelConfiguration, record, type MemberRecord, type RoomRecord, type Permission } from '../shared/contracts.js';
import { Repository } from './repository.js';
import { registerMemberPresetRoutes } from './member-presets.js';
import { GroupEvents } from './events.js';
import { RoomPersistence } from './room-persistence.js';
import type { TaskCollaboration } from '../../vendor/metacode/server/tasks/collaborationTypes.js';
import { collaborationTimelineEntries } from '../../vendor/metacode/server/tasks/collaborationTimeline.js';
import { freezeGroupEntry } from '../../vendor/metacode/server/tasks/conversationHistory.js';
import { collaborationExecutions } from '../../vendor/metacode/server/tasks/collaborationExecutions.js';
import { DshRuntime } from '../bridge/dsh/runtime.js';
import { turnCapabilities } from '../bridge/dsh/permission-policy.js';
import { Interactions } from '../bridge/dsh/interactions.js';
import { dispatchExpress } from './express-transport.js';
import { RoomNavigation } from './room-navigation.js';
import { presentGroupMessage } from './presentation.js';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace';
import { groupRuntimeContext } from '../bridge/dsh/member-context.js';
import { NativeDirectory } from './native-directory.js';
import { collaborationExecutions as executionsForAccess } from '../../vendor/metacode/server/tasks/collaborationExecutions.js';
import {GroupRecovery,deliveryFact} from './group-recovery.js';
import {classifyRecoveryFailure} from '../bridge/dsh/recovery-policy.js';
import {redactTaskText} from '../../vendor/metacode/server/tasks/context.js';

// Host hot-loading wraps ESM imports. Load this CommonJS dependency through its
// native caller-relative boundary, as the Host does for lazy CommonJS packages.
const express=createRequire(import.meta.url)('express') as typeof expressType;
const identity=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
const requestId=(value:unknown)=>{if(typeof value!=='string'|| !/^[a-zA-Z0-9._:-]{8,100}$/.test(value))throw new Error('请求标识无效');return value;};

export class MultiChatService {
  readonly repo:Repository;
  readonly contexts:TaskContextStore;
  readonly collaboration:TaskCollaborationStore;
  readonly events=new GroupEvents();
  readonly roomPersistence:RoomPersistence;
  readonly interactions:Interactions;
  readonly runtime:DshRuntime;
  readonly admission:MemberAdmission;
  readonly navigation:RoomNavigation;
  readonly native:NativeDirectory;
  readonly groupRecovery:GroupRecovery;
  readonly app=express();
  private readonly scheduler:ReturnType<typeof registerTaskCollaborationRoutes>;
  private timer:ReturnType<typeof setInterval>|undefined;
  private readonly lifetime=new AbortController();
  private readonly editing=new Set<string>();
  private readonly preflights=new Map<string,Promise<void>>();
  private readonly preflightControllers=new Map<string,Map<string,AbortController>>();
  private ticking:Promise<void>|undefined;
  private closing=false;
  private started=false;
  private wakeTimer:ReturnType<typeof setTimeout>|undefined;
  private wakeAgain=false;
  lastSchedulerError:string|undefined;
  readonly recovery={state:'waiting' as 'waiting'|'recovering'|'ready'|'failed',remaining:0,directoryPending:true,error:undefined as string|undefined,directoryError:undefined as string|undefined};
  private maintenance:Promise<void>|undefined;
  private presetTools:readonly string[]|undefined;
  initialize(){this.roomPersistence.recover();}
  constructor(private readonly ctx:Context,directory:string,adaptiveReception=false) {
    this.repo=new Repository(join(directory,'multichat.sqlite'));
    this.contexts=new TaskContextStore(this.repo.db);this.collaboration=new TaskCollaborationStore(this.repo.db);
    this.roomPersistence=new RoomPersistence(this.repo,this.contexts,this.collaboration);
    this.native=new NativeDirectory(ctx,this.repo,member=>{const room=this.repo.rooms.get(member.roomId);return room?this.collaboration.get(room.taskId,room.root).participants.find(p=>p.sessionId===member.id)?.label || member.view.title.split(' · ').at(-1) || member.id:member.id;});
    this.navigation=new RoomNavigation(this.repo.rooms,this.repo.members,async(id,root,workspaceId)=>(await ctx.sessionController.create({sessionId:SessionId(id),...(workspaceId?{workspaceId:workspaceId as WorkspaceId}:{cwd:root})})).sessionId,room=>{this.repo.saveRoom(room);this.events.publish('sessions.changed',{});});
    registerTeamExecutionPolicy(ENGINE,{id:'dsh-scoped-agent-v1',transport:'native',permissions:['reply','approve','full'],workspaceModes:['none','read','write'],
      capabilities:(id,permission,workspaceAccess)=>{
        if(!this.repo.members.has(id))return;
        const tools=this.runtime?.toolsFor(id) || this.presetTools;
        return tools?turnCapabilities({permission,workspaceAccess,replyTools:'web'},tools):undefined;
      }});
    this.interactions=new Interactions(id=>this.changed(this.repo.members.get(id)));
    this.runtime=new DshRuntime(ctx,this.repo,(m,streaming)=>this.changed(m,streaming),this.interactions,(member,requests)=>{
      const room=this.repo.rooms.get(member.roomId);
      if(!room)throw new Error('群成员所属群聊不存在');
      return groupRuntimeContext(this.collaboration.get(room.taskId,room.root),room.memberIds.flatMap(id=>this.repo.members.get(id)?.view || []),member.id,room.title,requests);
    },async member=>{await this.native.member(member);this.events.publish('native.directory.changed',{});},adaptiveReception);
    this.admission=new MemberAdmission({directory:join(directory,'member-checks'),resolve:async(owner,engine,root,permission,configuration)=>{
      if(owner!==OWNER||engine!==ENGINE)throw new Error('群聊运行适配器无效');
      const catalog=await ctx.sessionController.modelCatalog(),selection=decodeModel(configuration,catalog.default);
      const group=catalog.groups.find(p=>p.id===selection.provider),model=group?.models.find(m=>m.id===selection.model);
      if(!model)throw Object.assign(new Error('所选 DSH 模型当前不可用，请检查模型连接'),{code:'MODEL_NOT_FOUND'});
      if(selection.reasoningEffort && !model.reasoning?.efforts.some(e=>e.id===selection.reasoningEffort))throw Object.assign(new Error('所选模型不支持此推理档位'),{code:'INVALID_ARGUMENT'});
      return {ownerUserId:owner,providerId:engine,root,permission,configuration:{model:modelRoute(selection),...(selection.reasoningEffort?{reasoningValue:selection.reasoningEffort}:{})},model:modelRoute(selection),reasoningValue:selection.reasoningEffort,
        identity:identity([selection.provider,selection.model]),policy:'dsh-scoped-agent-v1',runtimeVersion:'dsh-agent-v1',configValues:{}};
    },run:(binding,prompt,signal)=>this.runtime.check(binding,prompt,signal)});
    // The only caller is DSH Connection's authenticated, owner-only exact route.
    this.app.use(express.json({limit:'2mb'}));
    this.app.use((req,_res,next)=>{Object.assign(req,{authUser:{id:OWNER,role:'owner'}});next();});
    registerMemberPresetRoutes(this.app,this.repo.db);
    this.app.use((req,res,next)=>{if(req.method==='POST'&&req.path.endsWith('/instructions'))res.once('finish',()=>{if(res.statusCode<400){const task=req.path.match(/\/api\/task-contexts\/([^/]+)/)?.[1],room=[...this.repo.rooms.values()].find(r=>r.taskId===task);if(room)void this.native.room(room,true).catch(error=>ctx.logger.warn('群聊入口活动更新失败：%s',String(error)));}});next();});
    this.registerRoomRoutes();
    const ports:TaskContextPorts={
      store:this.contexts,sessionById:(id,owner)=>owner===OWNER?this.repo.members.get(id)?.view:undefined,
      workflowById:()=>null,executionRootForSession:session=>this.repo.members.get(session.id)?.root,
      publishWorkflowResult:()=>{throw new Error('群聊未启用 Meta-Code 编排执行器');},
      createConversation:async input=>{
        if(input.engine!==ENGINE||input.ownerUserId!==OWNER)throw new Error('请选择 DSH 模型');
        const room=[...this.repo.rooms.values()].find(r=>r.taskId===input.taskContextId);
        if(!room)throw new Error('群聊不存在');
        const existing=[...this.repo.members.values()].find(m=>m.roomId===room.id && m.view.creationMutationId===input.creationMutationId && input.creationMutationId);
        if(existing)return existing.view;
        const view=this.newView(`member-${randomUUID()}`,input.workspaceId,input.title,input.memberConfiguration || {});
        Object.assign(view,{taskContextId:room.taskId,creationMutationId:input.creationMutationId,memberVerification:input.memberVerification});
        const member=this.member(view,room,input.memberVerification?.permission || 'reply');
        this.repo.saveMember(member);room.memberIds.push(member.id);this.repo.saveRoom(room);this.events.publish('native.directory.changed',{});
        this.contexts.link(room.taskId,{kind:'session',id:member.id,executionRoot:room.root},OWNER,view.workspaceId);
        return view;
      },
    };
    registerTaskContextRoutes(this.app,ports);
    this.scheduler=registerTaskCollaborationRoutes(this.app,{
      ...ports,collaboration:this.collaboration,providerIds:()=>[ENGINE],memberAdmission:this.admission,
      presentMessage:presentGroupMessage,
      memberOptions:(_owner,engine)=>{if(engine!==ENGINE)throw new Error('请选择 DSH');return this.memberOptions();},
      roleForRecovery:owner=>owner===OWNER?'owner':undefined,
      useRoomMessages:()=>true,useNaturalTeam:()=>true,useAutonomousParticipation:()=>true,useDialogueProtocol:()=>true,useGroupChatProtocol:()=>true,
      isRunning:id=>{const m=this.repo.members.get(id);return Boolean(m&&(this.preflights.has(id)||this.runtime.running(m)));},
      needsInput:s=>this.interactions.broker.list(s.id,OWNER).length>0,
      waitingForWrite:id=>workspaceExecutionCoordinator.snapshot().waiting.some(v=>v.ownerId===`session:${id}`),
      cancelParticipationInput:(s,key)=>this.runtime.cancelInput(this.mustMember(s.id),key),
      interruptInput:async(s,key,kind)=>{
        const control=this.preflightControllers.get(s.id)?.get(key),member=this.mustMember(s.id);
        control?.abort();
        const affected=await this.runtime.interruptInput(member,key,kind);
        // Before runtime.submit there is no native input or outbox entry. The
        // aborted preflight cannot cross its signal/ledger checks afterwards.
        return affected==='absent'&&control&&!this.repo.intent(member,key)?'queued':affected;
      },
      stop:async s=>{await this.stopMember(this.mustMember(s.id));},
      save:async sessions=>{
        const members=sessions?sessions.map(s=>this.mustMember(s.id)):[...this.repo.members.values()],changed:string[]=[];
        for(const m of members){const before=JSON.stringify([m.configuration,m.permission]);m.configuration=m.view.memberConfiguration || {};const room=this.repo.rooms.get(m.roomId);if(room)m.permission=this.collaboration.get(room.taskId,room.root).participants.find(p=>p.sessionId===m.id)?.permission || m.permission;if(before!==JSON.stringify([m.configuration,m.permission]))changed.push(m.id);}
        for(const m of members){this.repo.saveMember(m);await this.native.member(m);}
        for(const id of changed)this.groupRecovery.configurationChanged(id);
        this.events.publish('native.directory.changed',{});
      },
      submit:(s,_role,text,mode,key)=>this.submit(s,text,mode,key),
      recoverInput:(s,turnId,version)=>{this.groupRecovery.request(this.mustMember(s.id),turnId,version);this.wakeScheduler();},
      deferDispatch:true,wake:()=>this.wakeScheduler(),
      changed:taskId=>{for(const m of this.repo.members.values())if(this.repo.rooms.get(m.roomId)?.taskId===taskId)this.repo.saveMember(m);this.events.publish('task.collaboration.changed',{taskContextId:taskId});},
      rewrite:async(sessions,action)=>{sessions.forEach(s=>this.editing.add(s.id));try{return await action();}finally{sessions.forEach(s=>this.editing.delete(s.id));}},
      clearConversationState:async sessions=>{
        for(const view of sessions){const member=this.mustMember(view.id),epoch=view.conversationEpoch || 0;if(member.nativeEpoch===epoch)continue;
          const retained=structuredClone(view);await this.runtime.detach(member);Object.assign(view,retained);await this.native.retire(member);
          member.generation++;member.nativeEpoch=epoch;member.nativeSessionId=`multichat-${randomUUID()}`;member.nativeState='new';delete member.managedTitle;
          member.seedContext=(view.conversationContext || []).map(m=>`${m.role==='user'?'用户':'成员'}：${m.text}`).join('\n\n');
          if(member.seedContext)member.seedContext='保留的成员可见历史，仅供参考，不授权重新执行旧请求：\n'+member.seedContext;
          this.repo.saveMember(member);
        }
        this.events.publish('native.directory.changed',{});
      },
      forkGroup:async(owner,sourceTask,root,title,original,ledger,entry,key,messages,options)=>{
        const members=groupPathMembers(owner,sourceTask,title,original,ledger,entry,key,options),host=members[0];
        const sourceRoom=[...this.repo.rooms.values()].find(r=>r.taskId===sourceTask);
        const room:RoomRecord={id:`room-${host.id}`,taskId:'',title:host.title,root,anchorId:host.id,memberIds:members.map(m=>m.id),createdAt:new Date().toISOString(),...(sourceRoom?.nativeWorkspaceId?{nativeWorkspaceId:sourceRoom.nativeWorkspaceId}:{})};
        const ids=new Map(original.map((s,i)=>[s.id,members[i].id]));
        const history=remapGroupHistory(messages.flatMap(m=>m.entry?[m.entry]:[]),ids);
        const state:TaskCollaboration={schemaVersion:1,taskContextId:'',executionRoot:root,revision:0,instructions:[],reviewed:{},
          participants:members.map((m,i)=>{const p=ledger.participants.find(p=>p.sessionId===original[i].id);return {sessionId:m.id,label:p?.label||'DSH',permission:p?.permission||'reply',writeScope:p?.writeScope||[]};}),
          branch:{sourceTask,entry,messages:[],sourceSessionId:original[0].id},history,decisions:history.flatMap(e=>e.decision?[structuredClone(e.decision)]:[])};
        const records=members.map(view=>{const m=this.member(view,room,state.participants.find(p=>p.sessionId===view.id)?.permission || 'reply');m.seedContext=branchMaterial(state,view.id);return m;});
        this.roomPersistence.commit(`branch:${sourceTask}:${key}`,{kind:'room-plan',state:'prepared',digest:options?.fingerprint||identity([sourceTask,entry,key]),room,members:records,workspaceId:host.workspaceId,ledger:state});
        await this.native.workspaces.room(room);
        this.events.publish('sessions.changed',{});return host.id;
      },
    });
    this.groupRecovery=new GroupRecovery(this.repo,this.collaboration,this.runtime,(member,intent)=>this.submit(member.view,intent.text,intent.mode,intent.requestId),
      task=>{this.events.publish('task.collaboration.changed',{taskContextId:task});const room=[...this.repo.rooms.values()].find(r=>r.taskId===task);if(room)this.scheduler.watch(task,OWNER,room.root,'owner');this.wakeScheduler();},
      id=>Boolean(this.preflights.has(id)||this.runtime.running(this.mustMember(id))));
    ctx.on?.('llm/adapters-updated',()=>{this.groupRecovery.configurationChanged();this.wakeScheduler();});
  }
  private changed(member:MemberRecord|undefined,streaming=false){if(!member)return;this.events.publish('session.changed',{sessionId:member.id,...(streaming?{streaming:true}:{})});const room=this.repo.rooms.get(member.roomId);if(room)this.events.publish('task.collaboration.changed',{taskContextId:room.taskId});if(member.view.status!=='running'){if(room)this.scheduler?.watch(room.taskId,OWNER,room.root,'owner');this.wakeScheduler();}}
  private mustMember(id:string){const member=this.repo.members.get(id);if(!member)throw new Error('成员不存在');return member;}
  private async stopMember(member:MemberRecord){for(const control of this.preflightControllers.get(member.id)?.values()||[])control.abort();await this.runtime.stop(member);}
  private newView(id:string,workspaceId:string,title:string,configuration:MemberConfiguration):Session {
    const now=new Date().toISOString();return {id,ownerUserId:OWNER,workspaceId,title,scopeKind:'workspace',engine:ENGINE,engineSessionId:null,codexThreadId:null,createdAt:now,updatedAt:now,usage:{input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0},messages:[],pendingInputs:[],status:'idle',revision:0,memberConfiguration:normalizeModelConfiguration(configuration)};
  }
  private member(view:Session,room:RoomRecord,permission:Permission):MemberRecord{return {id:view.id,roomId:room.id,nativeSessionId:`multichat-${randomUUID()}`,nativeState:'new',root:room.root,permission,configuration:view.memberConfiguration||{},generation:0,nativeEpoch:0,view};}
  async memberOptions():Promise<MemberOptions> {
    const catalog=await this.ctx.sessionController.modelCatalog();
    const scope=await this.ctx.agentPresets.acquireScope();
    let web=false;
    try{this.presetTools=this.ctx.tools.schemas(scope.key).map(tool=>tool.name);web=this.presetTools.some(name=>name==='web_search'||name==='web_fetch');}finally{await scope[Symbol.asyncDispose]();}
    const models=catalog.groups.flatMap(group=>group.models.map(model=>({value:modelRoute({provider:group.id,model:model.id}),label:`${group.name} · ${model.name}`,reasoning:model.reasoning?{type:'enum',options:model.reasoning.efforts.map(e=>({value:e.id,label:e.name})),defaultValue:model.reasoning.defaultEffort} as AgentReasoningControl:{type:'none'} as const})));
    return {providerId:ENGINE,model:modelRoute(catalog.default),reasoningValue:catalog.default.reasoningEffort,models,reasoning:models.find(m=>m.value===modelRoute(catalog.default))?.reasoning || {type:'none'},permissions:['reply','approve','full'],runtimeVersion:'dsh-agent-v1',replyTools:web?['web']:[],...(!web?{replyToolsUnavailableReason:'当前 DSH 智能体预设没有启用网页工具'}:{}),teamCapability:teamCapability(ENGINE)};
  }
  private async submit(view:Session,text:string,mode:'queue'|'steer',key:string) {
    if(this.closing||this.editing.has(view.id))throw new Error('群聊正在重建或停止，暂不接收旧派发');
    const member=this.mustMember(view.id),room=this.repo.rooms.get(member.roomId);if(!room||room.archivedAt)throw new Error('群聊已归档');
    const previous=this.preflights.get(view.id);
    const control=new AbortController(),controls=this.preflightControllers.get(view.id)||new Map<string,AbortController>();
    controls.set(key,control);this.preflightControllers.set(view.id,controls);
    const signal=AbortSignal.any([control.signal,this.lifetime.signal]);
    const work=(async()=>{
      await previous?.catch(()=>undefined);
      signal.throwIfAborted();
      const state=this.collaboration.get(room.taskId,room.root),permission=teamInputPermission(state,view.id,key) || 'reply';
      const guard=preflightGuard(state,view.id,key),epoch=state.conversationEpoch || 0;
      const storedGrant=state.participants.find(p=>p.sessionId===view.id)?.permission || 'reply';
      member.configuration=view.memberConfiguration || {};member.permission=storedGrant;
      const turn=executionsForAccess(state).flatMap(a=>a.turns.map(t=>({a,t}))).find(({t})=>t.sessionId===view.id&&t.mutationId===key);
      const workspaceAccess=permission==='reply'?'none':turn?.a.work?.items.find(i=>i.id===turn.t.workItemId)?.workspaceAccess || 'write';
      const capabilities={replyTools:teamReplyTools(state,view.id,key),workspaceAccess};
      const intent=this.repo.prepare(member,key,text,mode,permission,capabilities);
      if(turn && !intent.guard && privateReception(turn.a,turn.t))intent.privateReception=true;
      intent.guard ||= guard;intent.configurationVersion=identity([member.configuration.model,member.configuration.reasoningValue,storedGrant]);this.repo.saveIntent(intent);
      try {
      // Connection evidence for reply-only dispatch is separate from a standing execution grant.
      const prior=view.memberVerification?.permission===permission?view.memberVerification:undefined;
      const receipt=await this.admission.ensureForTurn(OWNER,ENGINE,room.root,permission,member.configuration,prior,signal,storedGrant);
      signal.throwIfAborted();
      const current=this.collaboration.get(room.taskId,room.root);
      if(this.closing||room.archivedAt||view.archivedAt||this.editing.has(view.id)||epoch!==(current.conversationEpoch||0)||guard!==preflightGuard(current,view.id,key))throw new Error('验证期间群聊状态已变化，本次未投递');
      if(permission===storedGrant)view.memberVerification=receipt;
      await this.runtime.submit(member,text,mode,key,permission,capabilities);
      }catch(error){
        const durable=this.repo.intent(member,key) || intent;
        durable.failure=classifyRecoveryFailure(signal.aborted?Object.assign(new Error('已停止'),{name:'AbortError'}):error);
        durable.error=redactTaskText(error instanceof Error?error.message:String(error));this.repo.saveIntent(durable);
        throw Object.assign(error instanceof Error?error:new Error(String(error)),{nativeDelivery:deliveryFact(durable)});
      }
    })();
    this.preflights.set(view.id,work);try{await work;}finally{if(controls.get(key)===control)controls.delete(key);if(!controls.size)this.preflightControllers.delete(view.id);if(this.preflights.get(view.id)===work)this.preflights.delete(view.id);}
  }
  private registerRoomRoutes() {
    const route=(method:'get'|'post'|'patch',path:string,action:(req:ExpressRequest)=>unknown|Promise<unknown>)=>this.app[method](path,async(req,res)=>{try{res.json(await action(req));}catch(error){res.status(409).json({error:error instanceof Error?error.message:String(error)});}});
    route('get','/api/multichat/rooms',()=>({rooms:[...this.repo.rooms.values()].filter(r=>!r.archivedAt),schedulerError:this.lastSchedulerError || this.recovery.error || this.recovery.directoryError,recovery:this.recovery, ownershipConflicts:this.native.ownershipConflicts()}));
    route('get','/api/multichat/native/tree',()=>this.native.tree());
    route('get','/api/multichat/workspaces',()=>({workspaces:this.ctx.workspaceRegistry.list().map(w=>({id:w.id,title:w.title,path:w.path}))}));
    route('post','/api/multichat/native/organize',async()=>{await this.native.migrate(this.lifetime.signal);this.events.publish('sessions.changed',{});return this.native.tree();});
    route('post','/api/multichat/rooms/:id/open',async req=>{
      const id=String(req.params.id),room=this.repo.rooms.get(id);
      if(room?.hostSessionId && this.native.memberOwnership(room.hostSessionId)) {
        throw Error('群入口同时属于成员会话，请在群聊管理中核对会话归属。');
      }
      const sessionId=await this.navigation.open(id);
      await this.native.room(this.repo.rooms.get(id)!);
      return {sessionId};
    });
    route('post','/api/multichat/members/:id/room',async req=>{const room=this.navigation.roomForMember(String(req.params.id)),sessionId=await this.navigation.open(room.id);await this.native.room(room);return {sessionId};});
    route('get','/api/multichat/native/ownership',req=>this.native.ownership(String(req.query.sessionId||'')) || {room:null});
    route('get','/api/multichat/native/:id/transcript',req=>this.native.transcript(String(req.params.id)));
    route('get','/api/multichat/rooms/:id/sessions',req=>{const room=this.repo.rooms.get(String(req.params.id));if(!room)throw Error('群聊不存在');return {room,members:[...this.repo.members.values()].filter(m=>m.roomId===room.id).map(m=>({id:m.id,title:m.view.title,sessionId:m.nativeState==='persisted'?m.nativeSessionId:null,generation:m.generation,archivedAt:m.view.archivedAt,history:m.nativeHistory||[]}))};});
    route('get','/api/multichat/catalog',async()=>({catalog:await this.ctx.sessionController.modelCatalog(),options:await this.memberOptions()}));
    // Addressed by a native Session's own id: the room attached to that
    // conversation, or null before one exists. The client uses this to decide
    // whether the Hero offers "group chat" and whether to show the View tab.
    route('get','/api/multichat/rooms/by-session',req=>{
      const sessionId=String(req.query.sessionId||'').trim();
      if(!sessionId)throw new Error('缺少会话标识');
      const owner=this.native.ownership(sessionId);
      return {room:owner?.kind==='room'&&!owner.room?.archivedAt ? owner.room : null};
    });
    route('post','/api/multichat/rooms',async req=>{
      const body=record(req.body),key=requestId(body.requestId),title=String(body.title || '新群聊').trim().slice(0,120),rawRoot=String(body.root||'');
      const hostSessionId=typeof body.sessionId==='string'&&body.sessionId.trim()?body.sessionId.trim():undefined;
      const existingRoom = () => {
        if (!hostSessionId) return;
        const owner = this.native.ownership(hostSessionId);
        if (owner && owner.kind !== 'room') throw new Error(owner.room ? `此会话属于「${owner.room.title}」，请从所属群聊继续。` : '成员会话不能用于建群');
        if (owner?.room?.archivedAt) throw new Error('此会话已绑定归档群聊');
        return owner?.room;
      };
      const existing = existingRoom();
      if (existing) return existing;
      if(!isAbsolute(rawRoot))throw new Error('请选择项目的绝对路径');
      const root=await realpath(rawRoot);if(!(await stat(root)).isDirectory())throw new Error('项目目录不可用');
      const nativeWorkspaceId=await this.native.workspaces.creation(root,hostSessionId,typeof body.nativeWorkspaceId==='string'?body.nativeWorkspaceId:undefined);
      // Check again after asynchronous workspace resolution. The commit below is synchronous.
      const attached = existingRoom();
      if (attached) return attached;
      const digest=identity([title,root,body.members,hostSessionId,...(body.nativeWorkspaceId?[body.nativeWorkspaceId]:[])]);
      const inputs=Array.isArray(body.members)&&body.members.length?body.members.map(record):[{label:'成员 A'},{label:'成员 B'}];
      if(inputs.length<2||inputs.length>8)throw new Error('每群需要 2～8 位成员');
      const labels=inputs.map((m,i)=>String(m.label||`成员 ${i+1}`).trim().slice(0,60));
      if(labels.some(label=>!label)||new Set(labels).size!==labels.length)throw new Error('成员称呼不能为空或重复');
      const workspaceId=`workspace-${identity(root)}`,ids=inputs.map((_,i)=>`member-${identity([key,i])}`);
      const room:RoomRecord={id:`room-${identity(key)}`,taskId:'',title,root,anchorId:ids[0],memberIds:ids,createdAt:new Date().toISOString(),...(hostSessionId?{hostSessionId}:{}),...(nativeWorkspaceId?{nativeWorkspaceId}:{})};
      const members=inputs.map((input,i)=>({...this.member(this.newView(ids[i],workspaceId,`${title} · ${labels[i]}`,record(input.configuration) as MemberConfiguration),room,'reply'),directoryLabel:labels[i]}));
      const result=this.roomPersistence.commit(`create:${key}`,{kind:'room-plan',state:'prepared',digest,room,members,workspaceId,ledger:{participants:labels.map((label,i)=>({sessionId:ids[i],label,permission:'reply',writeScope:[]}))}});
      await this.native.room(result,true);
      this.events.publish('sessions.changed',{});return result;
    });
    route('patch','/api/multichat/rooms/:id',async req=>{
      const room=this.repo.rooms.get(String(req.params.id));if(!room)throw new Error('群聊不存在');
      if(typeof req.body.nativeWorkspaceId==='string')room.nativeWorkspaceId=await this.native.workspaces.creation(room.root,room.hostSessionId,req.body.nativeWorkspaceId);
      if(req.body.archived===true){room.archivedAt=new Date().toISOString();this.repo.saveRoom(room);for(const id of room.memberIds)await this.stopMember(this.mustMember(id));}
      if(req.body.archived===false)delete room.archivedAt;
      if(typeof req.body.title==='string'&&req.body.title.trim())room.title=req.body.title.trim().slice(0,120);
      this.repo.saveRoom(room);await this.native.room(room);for(const m of this.repo.members.values())if(m.roomId===room.id)await this.native.member(m);this.events.publish('sessions.changed',{});return room;
    });
    route('get','/api/sessions/:id',req=>this.mustMember(String(req.params.id)).view);
    route('post','/api/multichat/members/:id/remove',async req=>{
      const member=this.mustMember(String(req.params.id)),room=this.repo.rooms.get(member.roomId);
      if(!room)throw new Error('群聊不存在');
      if(member.view.archivedAt)return {ok:true};
      if(room.memberIds.length<2)throw new Error('群聊至少保留一位成员');
      const state=this.collaboration.get(room.taskId,room.root);
      if(collaborationExecutions(state).some(a=>a.state!=='completed'&&a.members.some(m=>m.sessionId===member.id)))throw new Error('请先在活动中替换该成员，或结束活动后再移除');
      if(state.instructions.some(i=>i.deliveries.some(d=>d.sessionId===member.id&&(d.status==='pending'||d.receipt==='queued'||d.receipt==='running'))))throw new Error('该成员仍有待处理的群消息，请先取消投递或等待结束');
      this.editing.add(member.id);
      try {
        await this.stopMember(member);
        const entries=collaborationTimelineEntries(this.collaboration.get(room.taskId,room.root),room.memberIds.map(id=>this.mustMember(id).view)).filter(entry=>entry.sessionId===member.id);
        this.collaboration.update(room.taskId,room.root,undefined,value=>{
          const known=new Set(value.history?.map(e=>e.id));
          (value.history||=[]).push(...entries.filter(e=>!known.has(e.id)).map(freezeGroupEntry));
          value.participants=value.participants.filter(p=>p.sessionId!==member.id);
        });
        member.view.archivedAt=new Date().toISOString();this.repo.saveMember(member);await this.native.member(member);
        room.memberIds=room.memberIds.filter(id=>id!==member.id);if(room.anchorId===member.id)room.anchorId=room.memberIds[0];
        this.repo.saveRoom(room);this.changed(member);this.events.publish('sessions.changed',{});return {ok:true};
      }finally{this.editing.delete(member.id);}
    });
    route('get','/api/multichat/members/:id/native',async req=>{const member=this.mustMember(String(req.params.id));const agent=await this.runtime.open(member);return {sessionId:agent.id,root:member.root};});
    route('post','/api/sessions/:id/stop',async req=>{await this.stopMember(this.mustMember(String(req.params.id)));return {ok:true};});
    route('get','/api/sessions/:id/native/requests',req=>({requests:this.interactions.broker.list(String(req.params.id),OWNER)}));
    route('post','/api/sessions/:id/native/requests/:requestId',req=>{this.interactions.broker.answer(String(req.params.id),OWNER,String(req.params.requestId),req.body);return {ok:true};});
  }
  async start() {
    this.recovery.state='recovering';
    const necessary=[...this.repo.members.values()].filter(member=>{
      const room=this.repo.rooms.get(member.roomId);
      return member.nativeState!=='new'&&!member.view.archivedAt&&!room?.archivedAt && (member.view.status==='running'||member.view.pendingInputs.length>0||this.repo.unresolved(member).length>0);
    });
    this.recovery.remaining=necessary.length;
    // Restore executable state first, with finite concurrency. Idle directory
    // labels never hold the readable entry or wake otherwise idle Agents.
    for(let offset=0;offset<necessary.length;offset+=2){
      if(this.closing)return;
      await Promise.all(necessary.slice(offset,offset+2).map(async member=>{
        try{await this.runtime.refresh(member);}catch(error){member.view.status='interrupted';member.view.lastError=`成员会话核对失败：${String(error)}`;this.repo.saveMember(member);}
        finally{this.recovery.remaining--;}
      }));
    }
    await this.scheduler.recoverEdits();this.scheduler.recover();
    this.started=true;this.recovery.state='ready';
    this.events.publish('sessions.changed',{});
    this.maintenance=this.native.migrate(this.lifetime.signal).catch(error=>{this.recovery.directoryError=`会话目录同步失败：${String(error)}`;}).finally(()=>{this.recovery.directoryPending=false;this.events.publish('sessions.changed',{});});
    this.timer=setInterval(()=>this.runScheduler(),500);this.timer.unref();
    this.wakeScheduler();
  }
  private wakeScheduler(){
    if(!this.started||this.closing)return;
    if(this.ticking){this.wakeAgain=true;return;}
    if(!this.wakeTimer){this.wakeTimer=setTimeout(()=>{this.wakeTimer=undefined;this.runScheduler();},0);this.wakeTimer.unref();}
  }
  private runScheduler(){
    if(this.ticking||this.closing)return;
    this.groupRecovery.advance();
    this.ticking=this.scheduler.tick().then(()=>{if(this.lastSchedulerError){this.lastSchedulerError=undefined;this.events.publish('sessions.changed',{});}})
      .catch(error=>{this.lastSchedulerError=String(error);this.events.publish('sessions.changed',{});})
      .finally(()=>{this.ticking=undefined;if(this.wakeAgain){this.wakeAgain=false;this.wakeScheduler();}});
  }
  async fetch(request:Request,before?:(input:{method?:string;path?:string})=>Promise<void>) {
    if(this.closing)return Response.json({error:'群聊插件正在停止'},{status:503});
    try{
      const input=await request.json();try{await before?.(input);}catch(error){return Response.json({error:`群聊尚未就绪：${String(error)}`},{status:503});}const response=await dispatchExpress(this.app,input,request.signal);
      // A label-only source edit does not call save(). Synchronize its native
      // presentation here after the source transaction has actually committed.
      if(response.ok&&input.method==='PATCH'&&/^\/api\/task-contexts\/[^/]+\/collaboration\/participant$/.test(input.path)) {
        const member=this.repo.members.get(String(input.body?.participantId));
        if(member){await this.native.member(member);this.events.publish('sessions.changed',{});}
      }
      return response;
    }catch(error){return Response.json({error:String(error)},{status:400});}
  }
  async dispose(){this.closing=true;this.events.dispose();clearInterval(this.timer);clearTimeout(this.wakeTimer);this.lifetime.abort();this.interactions.dispose();await Promise.allSettled([...this.preflights.values(),this.ticking,this.maintenance,this.groupRecovery.dispose()]);await this.runtime.dispose();await this.native.dispose();this.repo.saveAll();this.repo.close();}
}
