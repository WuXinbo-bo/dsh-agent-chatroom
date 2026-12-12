import { turnSelection } from './turn-reasoning.js';
import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { installModelSelection, type Agent, type AgentHandle } from '@deepseek-ai/dsh-agent';
import { BlockAssembler, createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import type {} from '@deepseek-ai/dsh-agent-preset-registry';
import type {} from '@deepseek-ai/dsh-permission-presets';
import type {} from '@deepseek-ai/dsh-user-approval';
import type {} from '@deepseek-ai/dsh-tools';
import { OWNER, decodeModel, record, type DshEvent, type MemberRecord, type Permission } from '../../shared/contracts.js';
import type { Repository, InputIntent } from '../../host/repository.js';
import { DshEventProjector, projectDshEvents, statusFromProjection } from './event-projection.js';
import type { MemberBinding } from '../../../vendor/metacode/server/providers/memberAdmission.js';
import type { Interactions } from './interactions.js';
import { workspaceExecutionCoordinator, type WorkspaceExecutionLease } from '../../../vendor/metacode/server/runtime/workspaceExecutionCoordinator.js';
import { independentlySchedulesAgents, ToolGrants, noTurnAccess, intersectTurnAccess, turnDenial, turnAllowsTool, turnCapabilityContext, type TurnAccess } from './permission-policy.js';
import { AssistantStreamProjection } from './assistant-stream.js';
import { toolEvidenceNote } from './tool-evidence.js';
import { groupPromptAssembly } from './member-context.js';
import { deliverGroupInput, interruptGroupInput } from './input-delivery.js';
import { enforceGroupRetryBudget } from './retry-budget.js';
import { withSessionAccess } from './session-access.js';
import {classifyRecoveryFailure,recoveryDomain} from './recovery-policy.js';
import {RecoveryCooldown} from './recovery-cooldown.js';

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-multichat': {kind:'dsh-multichat'; roomId:string; memberId:string; generation:number; requestId:string; permission:Permission; replyTools?:'none'|'web'; workspaceAccess?:'none'|'read'|'write'; mode?:'queue'|'steer'};
    'dsh-multichat-context': {kind:'dsh-multichat-context'; memberId:string; generation:number};
    'dsh-multichat-evidence': {kind:'dsh-multichat-evidence'; memberId:string; generation:number; callId:string};
  }
}
const nativeSelection=(value:ReturnType<typeof decodeModel>)=>({...value,reasoningEffort:value.reasoningEffort?ReasoningEffortId(value.reasoningEffort):undefined});

/** Public DSH Agent composition. No global model writes, private controller access, or second scheduler. */
export class DshRuntime {
  private readonly handles = new Map<string,AgentHandle>();
  private readonly opening = new Map<string,Promise<Agent>>();
  private readonly projectors=new Map<string,DshEventProjector>();
  private readonly events = new Map<string,DshEvent[]>();
  private readonly activeInputs = new Map<string,Set<string>>();
  private readonly sends = new Map<string,Promise<void>>();
  private readonly selections = new Map<string,import('@deepseek-ai/dsh-agent').ModelSelectionRef>();
  private readonly cancellations = new Map<string,number>();
  private readonly streams = new Map<string,AssistantStreamProjection>();
  private readonly cooldown:RecoveryCooldown;
  private readonly installedTools = new Map<string,string[]>();
  toolsFor(memberId:string):readonly string[]|undefined { return this.installedTools.get(memberId); }
  private closed = false;
  private readonly projectTimers=new Map<string,ReturnType<typeof setTimeout>>();
  constructor(private readonly ctx:Context, private readonly repo:Repository, private readonly changed:(member:MemberRecord,streaming?:boolean)=>void, private readonly interactions:Interactions,
    private readonly memberContext:(member:MemberRecord,requests:readonly string[])=>string,
    private readonly nativeReady:(member:MemberRecord)=>Promise<void> = async()=>{},
    private readonly adaptiveReception=false) {this.cooldown=new RecoveryCooldown(repo);}

  private setup(member:MemberRecord, check=false) {
    return async (scope:Context, agent:Agent) => {
      const catalog = await this.ctx.sessionController.modelCatalog();
      const selection = nativeSelection(decodeModel(member.configuration, catalog.default));
      const preset = await this.ctx.agentPresets.mount(scope);
      if (preset.broken) throw new Error(preset.broken);
      const installedTools=scope.tools.schemas(agent).map(t=>t.name);
      if(!check)this.installedTools.set(member.id,installedTools);
      const ref={current:selection,assembled:undefined};this.selections.set(member.id,ref);
      const requests = new Set<string>();
      // The outer request listener receives the route snapshotted by DSH.
      // Override that one request only, never the agent's persistent selection.
      if(this.adaptiveReception) scope.on('agent/request',async(payload,next)=>{
        const config=await next();
        if(payload.agent!==agent || requests.size!==1 || member.configuration.reasoningValue!==undefined)return config;
        const intent=this.repo.intent(member,[...requests][0]);
        if(!intent?.privateReception || intent.nativeRetries || intent.permission!=='reply' || intent.capabilities?.replyTools!=='none')return config;
        const current=await this.ctx.sessionController.modelCatalog();
        const model=current.groups.find(g=>g.id===config.provider)?.models.find(m=>m.id===config.model);
        const selection=turnSelection(config,model?.reasoning?.efforts.map(e=>e.id) || [],true,false);
        return selection===config?config:{...config,reasoningEffort:ReasoningEffortId(selection.reasoningEffort!)};
      });
      installModelSelection(scope, ref);
      if(!check)this.activeInputs.set(member.id,requests);
      scope.effect(()=>()=>{if(this.activeInputs.get(member.id)===requests)this.activeInputs.delete(member.id);});
      // Required, scoped runtime facts refresh at admission, including after a
      // resume or rename. They stay in DSH's durable context channel, not chat.
      scope.systemPrompt.context({name:'multichat:member',order:scope.systemPrompt.getContextOrder('TEAM_IDENTITY')+1,required:true,interpolate:false,
        text:()=>this.memberContext(member,[...requests])});
      scope.on('system-prompt/assemble',async(_assembly,_context,next)=>groupPromptAssembly(await next(),access));
      scope.systemPrompt.context({name:'multichat:capabilities',order:scope.systemPrompt.getContextOrder('TEAM_IDENTITY')+2,required:true,interpolate:false,text:()=>turnCapabilityContext(access,installedTools,check?'reply':member.permission,scope.tools.schemas(agent).map(t=>t.name))});
      this.interactions.attach(scope,agent,member);
      const stream=new AssistantStreamProjection(()=>new BlockAssembler());this.streams.set(member.id,stream);
      let streamTimer:ReturnType<typeof setTimeout>|undefined;
      scope.effect(()=>()=>{clearTimeout(streamTimer);if(this.streams.get(member.id)===stream)this.streams.delete(member.id);});
      scope.on('agent/assistant-stream',payload=>{
        if(payload.agent!==agent)return;
        stream.handle(payload.frame);
        if(!streamTimer)streamTimer=setTimeout(()=>{streamTimer=undefined;this.project(member,agent,false);},80);
      });
      // Permission belongs to the ADMITTED input. Future queued work cannot elevate this turn.
      let access:TurnAccess={...noTurnAccess}, admitted = false, turn = -1;
      let restrict:(()=>void)|undefined;
      scope.effect(()=>()=>restrict?.());
      const applyVisibility=()=>{restrict?.();restrict=scope.tools.restrict({allow:scope.tools.schemas(agent).filter(t=>turnAllowsTool(access,t.name)).map(t=>t.name)});};
      let lease:WorkspaceExecutionLease|undefined;
      let probe:((success:boolean)=>void)|undefined;
      scope.effect(()=>()=>{probe?.(false);probe=undefined;});
      const release=()=>{lease?.release();lease=undefined;};
      scope.effect(()=>release);
      scope.on('agent/request',async(payload,next)=>{
        if(payload.agent===agent){
          const route=this.selections.get(member.id)?.current || selection;
          probe=await this.cooldown.acquire(recoveryDomain(route.provider,route.model),payload.signal);
        }
        if(payload.agent===agent && access.permission!=='reply' && access.workspaceAccess!=='none' && !lease) {
          lease=await workspaceExecutionCoordinator.acquire({root:member.root,ownerId:`session:${member.id}`,label:member.view.title,access:access.workspaceAccess==='read'?'read':'write'},{signal:payload.signal});
          this.changed(member);
        }
        try{return await next();}catch(error){probe?.(false);probe=undefined;throw error;}
      });
      scope.on('agent/request-error',async(payload,next)=>{
        if(payload.agent!==agent)return next();
        const failure=classifyRecoveryFailure(payload.failure);
        const domain=recoveryDomain(payload.provider,(this.selections.get(member.id)?.current || selection).model);
        this.cooldown.fail(domain,failure);probe?.(false);probe=undefined;
        for(const request of requests){const intent=this.repo.intent(member,request);if(intent){intent.failure={...failure,domain};this.repo.saveIntent(intent);}}
        // Provider `always` policies must not loop on invalid keys/models or permissions.
        if(['configuration','permission','storage','cancelled'].includes(failure.code))return;
        return next();
      });
      const grants=new ToolGrants();
      scope.on('tools/pre-execute',async(exec,next)=>{
        if(exec.agent===agent){const reason=check?'连接检查不允许执行工具':turnDenial(access,exec.name);if(reason)return {kind:'deny',reason};}
        const decision=await next();
        if(exec.agent!==agent || decision.kind==='deny' || decision.kind==='cancel')return decision;
        if(access.permission!=='approve')return decision;
        const outcome=await this.interactions.approveTool(agent,member,exec);
        if(outcome==='allowed-once'){grants.approve(exec);return {kind:'allow'};}
        return outcome==='cancelled'?{kind:'cancel'}:{kind:'deny',reason:outcome==='rejected'?'你已拒绝本次工具操作':'本次工具操作无法获得批准'};
      });
      scope.tools.guard(exec => check?'连接检查不允许执行工具':grants.denial(access.permission,exec,access));
      scope.on('tools/post-execute',async(exec,result,next)=>{
        const decision=await next();
        if(exec.agent!==agent || check || access.permission==='reply' || decision.kind!=='accept')return decision;
        // Keep the actual output untouched. DSH logs this separate context after
        // the final result, and the source validator still checks actual success.
        return {...decision,additionalContexts:[...(decision.additionalContexts || []),createUserMessage({
          content:[{type:'text',text:toolEvidenceNote(exec.callId)}],
          source:{kind:'dsh-multichat-evidence',memberId:member.id,generation:member.generation,callId:exec.callId},
        })]};
      });
      scope.on('agent/inbox/claimed', payload => {
        if (payload.agent !== agent) return;
        if (payload.turn !== turn) {turn=payload.turn;admitted=false;access={...noTurnAccess};requests.clear();}
        const source = payload.message.source;
        if(source.kind==='dsh-multichat' && source.memberId===member.id && source.generation===member.generation){
          requests.add(source.requestId);
          const intent=this.repo.intent(member,source.requestId);if(intent?.failure){delete intent.failure;this.repo.saveIntent(intent);}
        }
        if (source.kind==='dsh-multichat-evidence' && source.memberId===member.id && source.generation===member.generation) return;
        const grant:TurnAccess = source.kind==='dsh-multichat' && source.memberId===member.id && source.generation===member.generation
          ? {permission:source.permission,replyTools:source.replyTools||'none',workspaceAccess:source.permission==='reply'?'none':source.workspaceAccess||'write'} : {...noTurnAccess};
        access = admitted ? intersectTurnAccess(access,grant) : grant;
        admitted = true;
        // Fail closed if the host does not offer the requested confining preset.
        try { this.ctx.permissionPresets.set(agent.session, access.permission==='full'?'danger-full-access':'workspace-write'); }
        catch (error) { access={...noTurnAccess}; member.view.lastError=String(error); }
        applyVisibility();
      });
      scope.on('session/event', (session,event) => {
        if (session.id !== agent.id || member.nativeSessionId !== agent.id) return;
        if(event.type==='assistant/message'&&record(event.data).interrupted!==true){probe?.(true);probe=undefined;}
        else if(event.type==='turn/end'){probe?.(false);probe=undefined;}
        enforceGroupRetryBudget(agent, event as DshEvent);
        if(event.type==='llm/retry-started')for(const request of requests){const intent=this.repo.intent(member,request);if(intent){intent.nativeRetries=(intent.nativeRetries || 0)+1;this.repo.saveIntent(intent);}}
        stream.settle(event as DshEvent);
        if(event.type==='turn/end'){
          const reason=record(record(event.data).reason);
          if(reason.kind==='error')for(const request of requests){const intent=this.repo.intent(member,request);if(intent){const failure=classifyRecoveryFailure(reason.error);if(failure.code!=='unknown'||!intent.failure)intent.failure=failure;this.repo.saveIntent(intent);}}
          requests.clear();release();this.interactions.cancel(member);
        }
        const events = this.events.get(member.id) || [];
        // Setup-time events are reconciled with inspect() after publication.
        if(!events.length||event.seq>events[events.length-1].seq)events.push(event as DshEvent);
        else if(!events.some(e=>e.seq===event.seq)){events.push(event as DshEvent);events.sort((a,b)=>a.seq-b.seq);}
        this.events.set(member.id,events);
        if(event.type==='turn/end')this.project(member,agent);
        else if(!this.projectTimers.has(member.id))this.projectTimers.set(member.id,setTimeout(()=>{this.projectTimers.delete(member.id);this.project(member,agent);},80));
      });
      scope.on('agent/status', ({agent:subject}) => { if (subject===agent) this.project(member,agent); });
    };
  }

  async open(member:MemberRecord):Promise<Agent> {
    if (this.closed) throw new Error('群聊插件正在停止');
    const current = this.handles.get(member.id)?.agent;
    if (current && current.id===member.nativeSessionId) {
      const ref=this.selections.get(member.id);if(ref)ref.current=nativeSelection(decodeModel(member.configuration,(await this.ctx.sessionController.modelCatalog()).default));
      return current;
    }
    const pending = this.opening.get(member.id); if (pending) return pending;
    const work = (async () => {
      const catalog = await this.ctx.sessionController.modelCatalog();
      const selection = nativeSelection(decodeModel(member.configuration,catalog.default));
      const options = {agentOptions:selection,setup:this.setup(member)};
      const handle = await withSessionAccess(this.ctx.sessionPersistence,member.nativeSessionId,'群聊成员运行',async()=>{
      if(this.closed)throw new Error('群聊插件正在停止');
      let handle: AgentHandle;
      if (member.nativeState==='new') {
        // A crash after native creation but before recording it must reconcile the existing id.
        let exists=false;
        try { await this.ctx.sessionController.inspect(SessionId(member.nativeSessionId)); exists=true; }
        catch (error) { if (!/not found|不存在|NOT_FOUND|ENOENT|SESSION_NOT_FOUND/i.test(String(error))) throw error; }
        handle=exists ? await this.ctx.agents.resume({...options,resumeSessionId:SessionId(member.nativeSessionId)})
          : await this.ctx.agents.create({...options,sessionId:SessionId(member.nativeSessionId),meta:{cwd:member.root}});
      } else {
        // Missing/deleted persisted sessions surface an error; they are never silently recreated.
        handle=await this.ctx.agents.resume({...options,resumeSessionId:SessionId(member.nativeSessionId)});
      }
      this.handles.set(member.id,handle);
      try {
        if (!await this.ctx.sessions.flush(handle.agent.session)) throw new Error('DSH 会话未能落盘');
        if(this.closed)throw new Error('群聊插件正在停止');
        member.nativeState='persisted'; this.repo.saveMember(member);
        return handle;
      }catch(error){await handle.dispose();if(this.handles.get(member.id)===handle)this.handles.delete(member.id);throw error;}
      });
      try {
        await this.nativeReady(member);
        await this.refresh(member);
        if (member.seedContext && !this.events.get(member.id)?.some(e=>e.type==='user/message' && record(record(e.data).source).kind==='dsh-multichat-context') && ![...handle.agent.inbox.nextStep,...handle.agent.inbox.nextTurn].some(m=>m.source.kind==='dsh-multichat-context')) {
          handle.agent.inject(createUserMessage({content:[{type:'text',text:member.seedContext}],source:{kind:'dsh-multichat-context',memberId:member.id,generation:member.generation}}));
          if (!await this.ctx.sessions.flush(handle.agent.session)) throw new Error('DSH 分支上下文未能落盘');
        }
        return handle.agent;
      } catch (error) { await withSessionAccess(this.ctx.sessionPersistence,member.nativeSessionId,'群聊成员释放',()=>handle.dispose());if(this.handles.get(member.id)===handle)this.handles.delete(member.id);throw error; }
    })();
    this.opening.set(member.id,work);
    try { return await work; } finally {this.opening.delete(member.id);}
  }

  private project(member:MemberRecord,agent?:Agent,persist=true) {
    clearTimeout(this.projectTimers.get(member.id));this.projectTimers.delete(member.id);
    const events=this.events.get(member.id) || [];
    const live=this.streams.get(member.id)?.event(member.nativeSessionId);
    let projector=this.projectors.get(member.id);
    if(!projector){projector=new DshEventProjector(member.nativeSessionId);this.projectors.set(member.id,projector);}
    const previousRevision=projector.revision;
    const messages=projector.update(events,live);
    const pending=(agent?[...agent.inbox.nextTurn,...agent.inbox.nextStep]:[]).filter(m=>m.source.kind==='dsh-multichat');
    const previous=new Map(member.view.pendingInputs.map(input=>[input.id,input]));
    const inputs=pending.map(m=>{const old=previous.get(m.id),now=old?.createdAt || new Date().toISOString(),mode=record(m.source).mode==='steer'||agent?.inbox.nextStep.includes(m)?'steer' as const:'queue' as const;return {schemaVersion:1 as const,id:m.id,text:m.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'),mode,status:mode==='steer'?'steering' as const:'queued' as const,createdAt:now,updatedAt:old?.updatedAt || now,revision:old?.revision || 0,clientMutationId:typeof record(m.source).requestId==='string'?String(record(m.source).requestId):undefined};});
    const status=statusFromProjection(messages,agent?.status==='running');
    const changed=previousRevision!==projector.revision || member.view.messages!==messages || status!==member.view.status || JSON.stringify(inputs)!==JSON.stringify(member.view.pendingInputs);
    if(!changed)return;
    const streaming=[member.view.messages.at(-1),messages.at(-1)].some(message=>message?.role==='assistant'&&record(message.payload).transient===true);
    member.view.messages=messages;member.view.pendingInputs=inputs;member.view.status=status;
    member.view.updatedAt=new Date().toISOString();member.view.revision++;
    if(persist)this.repo.saveMember(member);
    this.changed(member,streaming);
  }
  async refresh(member:MemberRecord) {
    const inspected=await this.ctx.sessionController.inspect(SessionId(member.nativeSessionId));
    this.events.set(member.id,[...inspected.events] as DshEvent[]);
    this.project(member,this.handles.get(member.id)?.agent);
  }
  private accepted(agent:Agent,requestId:string,member:MemberRecord) {
    const matches=(m:unknown)=>record(record(m).source).kind==='dsh-multichat' && record(record(m).source).requestId===requestId;
    const event=(this.events.get(member.id) || []).find(e=>e.type==='user/message' && matches(e.data));
    const message=event?.data || [...agent.inbox.nextStep,...agent.inbox.nextTurn].find(matches);
    if(!message)return;
    const data=record(message),source=record(data.source),intent=this.repo.intent(member,requestId);
    const text=Array.isArray(data.content)?data.content.filter(c=>record(c).type==='text').map(c=>String(record(c).text || '')).join('\n'):'';
    if(!intent||source.memberId!==member.id||source.generation!==member.generation||source.permission!==intent.permission||text!==intent.text
      ||intent.capabilities&&(source.replyTools!==intent.capabilities.replyTools||source.workspaceAccess!==intent.capabilities.workspaceAccess))
      throw Object.assign(new Error('原生接收记录与本次成员、内容或权限不一致，请核对后继续'),{code:'INPUT_CONFLICT'});
    return String(data.id);
  }
  /** Reopen only through our own owner scope. Unknown inputs never become
   * prepared merely because one inspection did not find them. */
  async reconcileInput(member:MemberRecord,requestId:string) {
    const intent=this.repo.intent(member,requestId);if(!intent)return;
    const agent=await this.open(member);await this.refresh(member);
    const accepted=this.accepted(agent,requestId,member);
    if(accepted&&intent.state!=='cancelled'){
      if(!await this.ctx.sessions.flush(agent.session))throw new Error('原生输入持久化未确认');
      intent.state='accepted';intent.nativeMessageId=accepted;intent.acceptedAt ||= new Date().toISOString();this.repo.saveIntent(intent);
    }
    return intent;
  }
  async submit(member:MemberRecord,text:string,mode:InputIntent['mode'],requestId:string,permission:Permission,capabilities:Omit<TurnAccess,'permission'>={replyTools:'none',workspaceAccess:permission==='reply'?'none':'write'}) {
    const key=member.id;
    const cancellation=this.cancellations.get(key)||0,generation=member.generation;
    const assertCurrent=()=>{if(this.closed||generation!==member.generation||cancellation!==(this.cancellations.get(key)||0)||this.repo.intent(member,requestId)?.state==='cancelled')throw new Error('本次投递已停止或已被新的对话版本取代');};
    const previous=this.sends.get(key);
    assertCurrent();
    const intent=this.repo.prepare(member,requestId,text,mode,permission,capabilities);
    const work=(async()=>{
      await previous?.catch(()=>undefined);
      assertCurrent();
      const agent=await this.open(member);
      assertCurrent();
      await this.refresh(member);
      assertCurrent();
      const accepted=this.accepted(agent,requestId,member);
      if (accepted) {intent.state='accepted';intent.nativeMessageId=accepted;this.repo.saveIntent(intent);return;}
      if (intent.state!=='prepared') throw new Error(`此投递${intent.state==='accepted'?'已接收但原生记录缺失':'结果尚待核对'}，不会自动重复执行`);
      const message=createUserMessage({content:[{type:'text',text}],source:{kind:'dsh-multichat',roomId:member.roomId,memberId:member.id,generation:member.generation,requestId,permission,...capabilities,mode}});
      intent.state='submitting';intent.attemptedAt=new Date().toISOString();intent.nativeMessageId=message.id;this.repo.saveIntent(intent);
      try {
        deliverGroupInput(agent,message,mode);
        if (!await this.ctx.sessions.flush(agent.session)) throw new Error('原生输入持久化未确认');
        intent.state='accepted';intent.acceptedAt=new Date().toISOString();delete intent.error;this.repo.saveIntent(intent);this.project(member,agent);
      } catch (error) {intent.state='unknown';intent.error=String(error);this.repo.saveIntent(intent);throw error;}
    })();
    this.sends.set(key,work);try {await work;} finally {if(this.sends.get(key)===work)this.sends.delete(key);}
  }
  running(member:MemberRecord) {return this.handles.get(member.id)?.agent.status==='running';}
  async interruptInput(member:MemberRecord,requestId:string,kind:'steer'|'finish') {
    // A prepared outbox entry has not reached followup(). Retire it before any
    // pending open/refresh can return and submit it after the user's stop.
    const intent=this.repo.intent(member,requestId);
    const unsubmitted=intent?.state==='prepared'||intent?.state==='cancelled';
    if(intent?.state==='prepared'){intent.state='cancelled';this.repo.saveIntent(intent);}
    const agent=this.handles.get(member.id)?.agent;if(!agent)return unsubmitted?'queued' as const:'absent' as const;
    const affected=interruptGroupInput(agent,requestId,this.activeInputs.get(member.id) || new Set(),kind);
    if(affected==='active')this.interactions.cancel(member);
    if(affected!=='absent'&&!await this.ctx.sessions.flush(agent.session))throw new Error('中断输入的原生持久化尚未确认');
    await this.refresh(member);
    if(affected==='queued'&&intent){intent.state='cancelled';this.repo.saveIntent(intent);}
    return affected==='absent'&&unsubmitted?'queued' as const:affected;
  }
  async stop(member:MemberRecord) {
    clearTimeout(this.projectTimers.get(member.id));this.projectTimers.delete(member.id);
    this.cancellations.set(member.id,(this.cancellations.get(member.id)||0)+1);
    this.interactions.cancel(member);
    await Promise.allSettled([this.opening.get(member.id),this.sends.get(member.id)]);
    const agent=this.handles.get(member.id)?.agent;
    if(agent){agent.cancel({kind:'user'});agent.inbox.clear();await agent.whenIdle();await this.ctx.sessions.flush(agent.session);await this.refresh(member);}
  }
  cancelInput(member:MemberRecord,requestId:string) {
    const agent=this.handles.get(member.id)?.agent;if(!agent)return;
    for(const message of [...agent.inbox.nextStep,...agent.inbox.nextTurn]) if(record(message.source).requestId===requestId)agent.inbox.remove(message.id);
  }
  async detach(member:MemberRecord) {
    await this.stop(member); const handle=this.handles.get(member.id);if(handle)await withSessionAccess(this.ctx.sessionPersistence,member.nativeSessionId,'群聊成员释放',()=>handle.dispose());this.handles.delete(member.id);this.events.delete(member.id);this.projectors.delete(member.id);
  }
  async check(binding:MemberBinding,prompt:string,signal:AbortSignal) {
    const id=`multichat-check-${randomUUID()}`;
    const selection=nativeSelection(decodeModel(binding.configuration,(await this.ctx.sessionController.modelCatalog()).default));
    const handle=await this.ctx.agents.create({sessionId:SessionId(id),meta:{cwd:binding.root},agentOptions:selection,signal,
      setup:(scope,agent)=>{installModelSelection(scope,{current:selection,assembled:undefined});scope.tools.restrict({allow:[]});scope.tools.guard(()=> '连接检查不允许执行工具');
        scope.on('session/event',(session,event)=>{if(session.id===agent.id)enforceGroupRetryBudget(agent,event as DshEvent);});}});
    const abort=()=>handle.agent.cancel({kind:'user'});
    signal.addEventListener('abort',abort,{once:true});
    try {
      signal.throwIfAborted();
      handle.agent.followup(createUserMessage({content:[{type:'text',text:prompt}],source:{kind:'user'}}));
      await handle.agent.whenIdle();signal.throwIfAborted();
      const inspection=await this.ctx.sessionController.inspect(handle.agent.id);
      const messages=projectDshEvents(inspection.events,id);
      const terminal=messages.findLast(m=>m.eventType?.startsWith('turn.'));
      if(terminal?.eventType!=='turn.completed')throw new Error(terminal?.text || '连接检查未完成');
      return messages.filter(m=>m.role==='assistant').map(m=>m.text).join('\n');
    } finally {signal.removeEventListener('abort',abort);this.ctx.sessionTitle.rename(handle.agent.session,'群聊 · 模型连接检查');await this.ctx.sessions.flush(handle.agent.session);await handle.dispose();await this.ctx.workspaceRegistry.archiveSession(SessionId(id));}
  }
  async dispose() {this.closed=true;await Promise.allSettled([...this.opening.values()]);for(const member of this.repo.members.values())await this.detach(member);}
}
