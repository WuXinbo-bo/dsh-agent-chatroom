import type {MemberRecord} from '../shared/contracts.js';
import type {NativeDeliveryFact,RecoveryView} from '../shared/recovery.js';
import type {InputIntent,Repository} from './repository.js';
import type {DshRuntime} from '../bridge/dsh/runtime.js';
import {classifyRecoveryFailure,recoveryDelay,recoveryMessage,RECOVERY_ATTEMPTS,RECOVERY_WINDOW_MS} from '../bridge/dsh/recovery-policy.js';
import {collaborationExecutions} from '../../vendor/metacode/server/tasks/collaborationExecutions.js';
import type {TaskCollaborationStore} from '../../vendor/metacode/server/tasks/collaboration.js';
import {preflightGuard} from '../../vendor/metacode/server/tasks/memberPreflight.js';
import {syncTeamInstructionReceipts} from '../../vendor/metacode/server/tasks/teamWorkControl.js';
import {recordTeamState,type TeamActivity,type TeamTurn} from '../../vendor/metacode/server/tasks/teamActivity.js';
import {contributionWaitsOnUser} from '../../vendor/metacode/server/tasks/groupContributions.js';

export const deliveryFact=(intent:InputIntent):NativeDeliveryFact=>({state:intent.state,generation:intent.generation,
  attemptedAt:intent.attemptedAt,acceptedAt:intent.acceptedAt,nativeMessageId:intent.nativeMessageId});

type Candidate={member:MemberRecord;activity:TeamActivity;turn:TeamTurn;intent?:InputIntent};

/** Recovery runs from the existing host tick. It never creates a scheduler or
 * interprets chat intent, and never replays an uncertain native operation. */
export class GroupRecovery {
  private readonly jobs=new Map<string,Promise<void>>();
  private readonly scanned=new Map<string,number>();
  private candidates:Candidate[]=[];
  private closing=false;
  constructor(private readonly repo:Repository,private readonly store:TaskCollaborationStore,private readonly runtime:DshRuntime,
    private readonly submit:(member:MemberRecord,intent:InputIntent)=>Promise<void>,private readonly changed:(task:string)=>void,
    private readonly running:(id:string)=>boolean,private readonly now=Date.now,private readonly random=Math.random){}

  private scan() {
    for(const room of this.repo.rooms.values()){
      if(room.archivedAt)continue;
      const state=this.store.get(room.taskId,room.root);
      if(this.scanned.get(room.id)===state.revision)continue;
      this.scanned.set(room.id,state.revision);
      this.candidates=this.candidates.filter(c=>c.member.roomId!==room.id);
      for(const activity of collaborationExecutions(state)){
        if(!activity.work||activity.state==='completed')continue;
        for(const turn of activity.turns){
          if(turn.state!=='blocked')continue;
          const member=this.repo.members.get(turn.sessionId),item=activity.work.items.find(i=>i.id===turn.workItemId);
          if(!member||member.view.archivedAt||item?.superseded||item?.state==='cancelled'||turn.interruption)continue;
          if(item&&activity.turns.findLast(t=>t.workItemId===item.id)?.id!==turn.id)continue;
          this.candidates.push({member,activity,turn,intent:this.repo.intent(member,turn.mutationId)});
        }
      }
    }
  }
  private current(c:Candidate) {
    const room=this.repo.rooms.get(c.member.roomId);if(!room||room.archivedAt||c.member.view.archivedAt)return;
    const state=this.store.get(room.taskId,room.root),activity=collaborationExecutions(state).find(a=>a.id===c.activity.id),turn=activity?.turns.find(t=>t.id===c.turn.id);
    const item=activity?.work?.items.find(i=>i.id===turn?.workItemId);
    if(!activity||!turn||turn.state!=='blocked'||activity.state==='completed'||turn.interruption||item?.superseded||item?.state==='cancelled'
      ||activity.work?.dispatchState==='paused'||activity.state==='paused'||item&&contributionWaitsOnUser(activity,item)
      ||(turn.inputEpoch??0)!==(c.member.view.conversationEpoch||0))return;
    if(item&&activity.turns.findLast(t=>t.workItemId===item.id)?.id!==turn.id)return;
    return {room,state,activity,turn,item};
  }
  private update(c:Candidate,action:(a:TeamActivity,t:TeamTurn)=>void) {
    const current=this.current(c);if(!current)return false;
    this.store.update(current.room.taskId,current.room.root,undefined,state=>{
      const a=collaborationExecutions(state).find(a=>a.id===c.activity.id)!,t=a.turns.find(t=>t.id===c.turn.id)!;
      action(a,t);a.version++;recordTeamState(a);syncTeamInstructionReceipts(state,a);
    });
    this.changed(current.room.taskId);return true;
  }
  private view(c:Candidate):RecoveryView {
    const current=this.current(c)!,old=current.turn.recovery;
    if(old)return structuredClone(old);
    const previous=current.activity.turns.filter(t=>t.id!==current.turn.id&&t.workItemId===current.turn.workItemId&&t.recovery).at(-1)?.recovery;
    const failure=c.intent?.failure;
    const fresh=Boolean(c.intent?.createdAt&&current.turn.submissionStartedAt);
    return {status:failure&&['configuration','permission'].includes(failure.code)?'configuration':'paused',code:failure?.code || 'unknown',message:recoveryMessage(failure?.code || 'unknown'),actions:failure&&['configuration','permission'].includes(failure.code)?['settings','recover','record']:['recover','record'],
      cycle:previous?.cycle || 1,attempts:previous?.attempts || 0,totalAttempts:previous?.totalAttempts || 0,
      nativeRetries:previous?.nativeRetries || 0,startedAt:previous?.startedAt || new Date(this.now()).toISOString(),
      ...(fresh&&(!failure||failure.retryable)?{nextAttemptAt:new Date(this.now()+recoveryDelay(1,failure,this.random)).toISOString(),status:'scheduled' as const}:{})};
  }
  /** Invoked by the normal host tick, with async work scoped per input. */
  advance() {
    if(this.closing)return;
    this.scan();
    for(const c of [...this.candidates]){
      const current=this.current(c);if(!current||this.jobs.has(c.turn.id))continue;
      c.intent=this.repo.intent(c.member,c.turn.mutationId);
      const view=this.view(c);
      // A followed native attempt may fail again after recovery handed it back
      // to the dispatcher. Re-enter the same bounded cycle, not a dead 'checking'.
      if(view.status==='checking'&&!this.running(c.member.id)){
        if(c.intent?.failure)this.failure(c,view,c.intent);
        else {view.status='scheduled';view.actions=['recover','record'];this.schedule(c,view,c.intent || {state:'unknown'} as InputIntent);}
        continue;
      }
      if(!current.turn.recovery){this.update(c,(_a,t)=>{t.recovery=view;if(c.intent)t.nativeDelivery=deliveryFact(c.intent);});}
      if(!view.requestedAt&&(!view.nextAttemptAt||Date.parse(view.nextAttemptAt)>this.now()))continue;
      if(this.running(c.member.id))continue;
      const job=this.run(c).catch(error=>{
        const failure=classifyRecoveryFailure(error,this.now());
        this.update(c,(_a,t)=>{const r=t.recovery!;r.code=failure.code;r.status='paused';r.message=recoveryMessage(failure.code);r.actions=['recover','record'];delete r.nextAttemptAt;delete r.requestedAt;});
      }).finally(()=>{this.jobs.delete(c.turn.id);});
      this.jobs.set(c.turn.id,job);
    }
  }
  request(member:MemberRecord,turnId:string,expectedVersion?:number) {
    this.scan();const c=this.candidates.find(c=>c.member.id===member.id&&c.turn.id===turnId),current=c&&this.current(c);
    if(!c||!current)throw Error('这项工作已停止、暂停或变化，请刷新后继续');
    if(expectedVersion!==undefined&&expectedVersion!==current.activity.version)throw Error('工作已经更新，请刷新后恢复');
    if(this.jobs.has(turnId))return;
    const view=this.view(c);
    if(!view.actions.includes('recover'))throw Error(view.message);
    view.requestedAt=new Date(this.now()).toISOString();
    this.update(c,(_a,t)=>{t.recovery=view;});
  }
  configurationChanged(memberId?:string){
    if(this.closing)return;this.scan();
    for(const c of this.candidates){const current=this.current(c);if(!current||this.jobs.has(c.turn.id)||memberId&&c.member.id!==memberId)continue;
      if(current.turn.recovery?.status==='configuration'&&current.turn.recovery.code==='configuration')
        this.update(c,(_a,t)=>{t.recovery!.requestedAt=new Date(this.now()).toISOString();});
    }
  }
  private async run(c:Candidate) {
    const initial=this.current(c);if(!initial)return;
    const guard=preflightGuard(initial.state,c.member.id,c.turn.mutationId);
    let view=this.view(c),intent=c.intent;
    if(view.requestedAt){
      view={...view,cycle:view.cycle+1,attempts:0,nativeRetries:0,nativeRetryBaseline:intent?.nativeRetries || 0,startedAt:new Date(this.now()).toISOString()};
      delete view.requestedAt;
    }
    const nativeRetries=Math.max(0,(intent?.nativeRetries || 0)-(view.nativeRetryBaseline || 0));
    const domainWait=intent?.failure?.domain?this.repo.operation<{until:number}>(`recovery:cooldown:${intent.failure.domain}`)?.until || 0:0;
    const notBefore=Math.max(domainWait,intent?.failure?.retryAfterMs?Date.parse(intent.failure.at)+intent.failure.retryAfterMs:0);
    if(notBefore>this.now()){
      view.status='waiting';view.message='服务要求等待，已保留原工作，到期后核对并恢复';view.nextAttemptAt=new Date(notBefore).toISOString();
      view.startedAt=new Date(notBefore).toISOString();this.update(c,(_a,t)=>{t.recovery=view;});return;
    }
    const exhausted=view.attempts+nativeRetries+(view.nativeRetries||0)>=RECOVERY_ATTEMPTS
      ||this.now()-Date.parse(view.startedAt || '')>=RECOVERY_WINDOW_MS;
    if(exhausted){view.status='paused';view.message='本轮自动恢复已暂停，原工作和历史记录已保留，可重新开始恢复';view.actions=['recover','record'];delete view.nextAttemptAt;this.update(c,(_a,t)=>{t.recovery=view;});return;}
    view.status='checking';view.attempts++;view.totalAttempts++;delete view.nextAttemptAt;
    this.update(c,(_a,t)=>{t.recovery=view;});
    try{
      // No outbox is not proof of non-delivery (legacy/preflight records).
      if(!intent){
        view.status='paused';view.message='原请求缺少可核对的投递记录，请查看原生记录后继续；不会重新执行未知操作';view.actions=['continue-work','record'];
        this.update(c,(_a,t)=>{t.recovery=view;});return;
      }
      if(intent.state==='cancelled'){view.status='stopped';view.code='cancelled';view.message=recoveryMessage('cancelled');view.actions=['record'];this.update(c,(_a,t)=>{t.recovery=view;t.nativeDelivery=deliveryFact(intent!);});return;}
      const valid=()=>{const v=this.current(c);return !this.closing&&v&&preflightGuard(v.state,c.member.id,c.turn.mutationId)===guard;};
      if(intent.generation!==c.member.generation||intent.guard&&intent.guard!==guard||intent.permission!==(initial.turn.accessAtSubmit || intent.permission)){
        view.status='configuration';view.code='permission';view.message='这项工作的成员代次或授权已变化，请基于当前设置继续原目标';view.actions=['settings','continue-work','record'];this.update(c,(_a,t)=>{t.recovery=view;});return;
      }
      // Reconcile even prepared inputs before supplementing the original send.
      intent=await this.runtime.reconcileInput(c.member,c.turn.mutationId) || intent;
      if(!valid())return;
      this.update(c,(_a,t)=>{t.nativeDelivery=deliveryFact(intent!);});
      if(intent.state==='prepared'){
        await this.submit(c.member,intent);
        if(!valid())return;
        intent=this.repo.intent(c.member,c.turn.mutationId)!;
        this.update(c,(a,t)=>{t.nativeDelivery=deliveryFact(intent!);t.state='sent';delete t.reason;t.recovery={...view,status:'checking',actions:['record']};a.metrics.calls++;this.restore(a,t);});
        return;
      }
      if(intent.state==='submitting'||intent.state==='unknown'){
        view.status='waiting';view.code='unknown';view.message='正在核对原生接收记录，未确认前不会重复投递';view.actions=['recover','record'];
        this.schedule(c,view,intent);return;
      }
      const latest=this.current(c);if(!latest)return;
      const outcome=latest.turn.nativeOutcome;
      if(!outcome||outcome==='unknown'){
        // A concrete native input can be followed by the original dispatcher.
        const native=c.member.view.messages.some(m=>m.role==='user'&&(m.payload as {clientMutationId?:string})?.clientMutationId===c.turn.mutationId);
        if(native||c.member.view.pendingInputs.some(i=>i.clientMutationId===c.turn.mutationId)||this.runtime.running(c.member)){
          this.update(c,(a,t)=>{t.state='sent';t.recovery={...view,status:'checking',actions:['record']};this.restore(a,t);});return;
        }
        view.status='waiting';view.code='unknown';view.message='原生已接收，但当前结果尚待核对';view.actions=['recover','record'];this.schedule(c,view,intent);return;
      }
      if(outcome==='completed'){
        view.status='execution';view.code='execution';view.message='原生已结束，正在保留原结果并整理交付';view.actions=['continue-work','record'];
        this.update(c,(_a,t)=>{t.recovery=view;});return;
      }
      if(['cancelled','paused','interrupted'].includes(outcome)){
        view.status='stopped';view.code='cancelled';view.message=recoveryMessage('cancelled');view.actions=['record'];this.update(c,(_a,t)=>{t.recovery=view;});return;
      }
      if(latest.item?.access==='execute'||latest.item?.participation?.executionItemIds?.length){
        view.status='execution';view.code='execution';view.message=recoveryMessage('execution');view.actions=['continue-work','record'];
        this.update(c,(_a,t)=>{t.recovery=view;});return;
      }
      // Known terminal reply-only failure: a new native attempt, same work ID.
      // Native retries already consumed this cycle's budget and are not multiplied.
      if(intent.failure&&!intent.failure.retryable){this.failure(c,view,intent);return;}
      if(!intent.failure&&!initial.turn.recovery?.requestedAt){view.status='paused';view.message='原生调用已结束，请查看原因后重新恢复原工作';view.actions=['recover','record'];this.update(c,(_a,t)=>{t.recovery=view;});return;}
      view.nativeRetries=(view.nativeRetries || 0)+nativeRetries;
      this.update(c,(a,t)=>{t.state='rejected';t.recovery={...view,status:'scheduled',nextAttemptAt:new Date(this.now()).toISOString()};this.restore(a,t,false);});
    }catch(error){
      const current=this.current(c);if(!current||preflightGuard(current.state,c.member.id,c.turn.mutationId)!==guard)return;
      intent=this.repo.intent(c.member,c.turn.mutationId) || intent;
      if(intent){intent.failure=classifyRecoveryFailure(error,this.now());this.repo.saveIntent(intent);this.update(c,(_a,t)=>{t.nativeDelivery=deliveryFact(intent!);});this.failure(c,view,intent);}
      else throw error;
    }
  }
  private restore(a:TeamActivity,t:TeamTurn,running=true){
    const item=a.work!.items.find(i=>i.id===t.workItemId);if(item){item.state=running?'running':'waiting';delete item.resultTurnId;if(item.participation){delete item.participation.failure;delete item.participation.handoffIssue;delete item.participation.coordinationIssue;}}
    const p=a.work?.conversation?.participation;
    for(const o of p?.obligations || [])if(o.state!=='satisfied'&&o.state!=='cancelled'&&(o.itemId===item?.id||o.contributionIds?.includes(item?.id || ''))){o.state=running?'running':'pending';delete o.reason;}
    if(p){delete p.completion;if(p.dialogue){delete p.dialogue.problem;p.dialogue.coordinationIssues=p.dialogue.coordinationIssues?.filter(i=>i.itemId!==item?.id);}if(item?.participation?.chatRouting&&p.routing)p.routing.state='pending';}
    a.state='running';delete a.note;delete a.finishedAt;
  }
  private failure(c:Candidate,view:RecoveryView,intent:InputIntent){
    const failure=intent.failure!;view.code=failure.code;view.message=recoveryMessage(failure.code);
    if(['configuration','permission'].includes(failure.code)){view.status='configuration';view.actions=['settings','recover','record'];delete view.nextAttemptAt;this.update(c,(_a,t)=>{t.recovery=view;});}
    else if(failure.retryable){view.status='scheduled';view.actions=['recover','record'];this.schedule(c,view,intent);}
    else {view.status=failure.code==='cancelled'?'stopped':'paused';view.actions=failure.code==='cancelled'?['record']:['recover','record'];delete view.nextAttemptAt;this.update(c,(_a,t)=>{t.recovery=view;});}
  }
  private schedule(c:Candidate,view:RecoveryView,intent:InputIntent){
    const failure=intent.failure,now=this.now();
    let next=now+recoveryDelay(view.attempts,failure,this.random);
    // Provider waiting time starts at its recorded failure, not at every read.
    if(failure?.retryAfterMs)next=Math.max(next,Date.parse(failure.at)+failure.retryAfterMs);
    if(failure?.domain){const key=`recovery:cooldown:${failure.domain}`,prior=this.repo.operation<{until:number;failures?:number}>(key);next=Math.max(next,prior?.until || 0);this.repo.saveOperation(key,{...prior,until:next});}
    view.nextAttemptAt=new Date(next).toISOString();
    if(view.attempts+(view.nativeRetries || 0)+Math.max(0,(intent.nativeRetries || 0)-(view.nativeRetryBaseline || 0))>=RECOVERY_ATTEMPTS||next-Date.parse(view.startedAt || '')>=RECOVERY_WINDOW_MS){view.status='paused';view.message='自动恢复预算已用完或等待时间较长，原工作已保留，可稍后重新恢复';delete view.nextAttemptAt;}
    this.update(c,(_a,t)=>{t.recovery=view;});
  }
  async whenIdle(){await Promise.allSettled([...this.jobs.values()]);}
  async dispose(){this.closing=true;await this.whenIdle();}
}
