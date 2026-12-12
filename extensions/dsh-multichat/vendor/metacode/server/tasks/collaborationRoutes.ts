import {teamCapability} from '../providers/teamPolicy.js';
import {freezeGroupEntry, pendingGroupEditEntry} from './conversationHistory.js';
import { questionIndex, readingPage, registerSessionNavigationRoutes } from '../conversationNavigation.js';
import { abandonedParticipationInputs, supersedeParticipation } from './groupParticipation.js';
import { pendingGroupInterruptions, requestGroupSteering } from './groupInputControl.js';
import { collaborationExecutions } from './collaborationExecutions.js';
import { createConversationExchange } from './conversationRouting.js';
import { advanceRoomDeliveries, cancelledRoomInputs, deliveryOpen, projectRecovery, retryDeliveryAdmission, roomDeliveryRequestId } from './roomDelivery.js';
import { roomItem } from './roomMessage.js';
import {groupPrefix, groupHistoryPrefix, groupAnchorDraft, branchReferences, branchSessionId} from './groupBranch.js';
import { rewriteGroupConversation } from './groupConversationEdit.js';
import { assertConversationEpoch } from './conversationRewrite.js';
import {pathFingerprint, type GroupPathOptions} from './messagePaths.js';
import { advanceTeamRounds } from './teamDispatch.js';
import { advanceTeamActivities } from './teamActivityDispatch.js';
import { resolveTeamTarget } from './teamIdentity.js';
import { activeTeamActivity, applyTeamCommand, assertUniqueMemberLabel, detectTeamCommand, requireTeamPermission, teamPermission, teamPermissionSupport, type TeamCommand } from './teamActivity.js';
import { planTeamRound, stepMutation } from './teamRound.js';
import { collaborationDeliveryId, collaborationEntryKey, collaborationTimelineEntries, collaborationMessagePreview, collaborationAgentResults } from "./collaborationTimeline.js";
import type { Express } from "express";
import type { Message, Session } from "../workbench/types.js";
import type { TaskContextPorts } from "./routes.js";
import { latestTaskHandoffForRoot, redactTaskText, renderTaskHandoff, taskRootsEqual } from "./context.js";
import { collaborationFile, collaborationVersion, collaborationWriteScope, renderCollaborationReferences, TaskCollaborationStore } from "./collaboration.js";
import type { CollaborationReference, CollaborationSnapshot } from "./collaborationTypes.js";
import { detectTeamWorkCommand, planTeamWork } from './teamWork.js';
import { renderTeamPlanningContext } from './teamHandoff.js';
import { pendingTeamConfirmations, syncTeamInstructionReceipts } from './teamWorkControl.js';
import { ExpiredMemberVerification } from '../providers/memberAdmission.js';
import type { MemberAdmission, MemberConfiguration, MemberOptions } from '../providers/memberAdmission.js';

type Ports = TaskContextPorts & {
  collaboration: TaskCollaborationStore;
  roleForRecovery?: (owner: string) => string | undefined;
  presentMessage?: (message: Message) => Message;
  isRunning: (sessionId: string) => boolean;
  stop?: (session: Session) => Promise<void>;
  providerIds?: () => string[];
  memberAdmission?: MemberAdmission;
  useRoomMessages?: (root: string) => boolean;
  useNaturalTeam?: (root:string)=>boolean;
  useAutonomousParticipation?: (root:string)=>boolean;
  useDialogueProtocol?: (root:string)=>boolean;
  useGroupChatProtocol?: (root:string)=>boolean;
  cancelParticipationInput?: (session:Session,mutationId:string)=>void;
  interruptInput?: (session:Session,mutationId:string,kind:'steer'|'finish')=>Promise<'active'|'queued'|'absent'|void>;
  refreshTeamCapabilities?: (owner:string,providers:string[])=>Promise<void>;
  memberOptions?: (owner: string, providerId: string) => Promise<MemberOptions>;
  save?: (sessions?:readonly Session[]) => Promise<unknown>;
  deferDispatch?:boolean;
  wake?:()=>void;
  clearConversationState?: (sessions:Session[])=>Promise<void>;
  rewrite?: <T>(sessions:Session[], action:()=>Promise<T>)=>Promise<T>;
  forkGroup?: (owner:string,sourceTask:string,root:string,title:string,sessions:Session[],state:import('./collaborationTypes.js').TaskCollaboration, entry:string,key:string,messages:import('./collaborationTypes.js').GroupExcerpt[],options?:GroupPathOptions)=>Promise<string>;
  waitingForWrite?: (id: string) => boolean;
  needsInput?: (session: Session) => boolean;
  submit: (session: Session, role: string, text: string, mode: "queue" | "steer", requestId: string) => Promise<void>;
  recoverInput?: (session:Session,turnId:string,activityVersion?:number)=>void;
  changed: (taskContextId: string, ownerUserId: string) => void;
};

export function registerTaskCollaborationRoutes(app: Express, ports: Ports) {
  registerSessionNavigationRoutes(app, ports);
  const pending = new Map<string, Promise<unknown>>();
  async function serial<T>(key: string, action: () => Promise<T>) {
    const previous = pending.get(key);
    const work = (async () => { await previous?.catch(() => undefined); return action(); })();
    pending.set(key, work);
    try { return await work; } finally { if (pending.get(key) === work) pending.delete(key); }
  }
  const base = "/api/task-contexts/:id/collaboration";
  function linkedMember(value:unknown,owner:string,engine:string,ws:string){
    if(!value) return undefined;const session=ports.sessionById(String(value),owner);
    if(!session || session.archivedAt || session.engine!==engine || session.workspaceId!==ws)throw new Error('原对话与当前项目或成员不匹配');return session.id;
  }
  function source(taskId: string, owner: string, input: Record<string, unknown>) {
    const context = ports.store.get(taskId, owner);
    if (!context) throw new Error("任务不存在");
    if (Boolean(input.sessionId) === Boolean(input.workflowId)) throw new Error("请选择一个任务来源");
    const kind = input.sessionId ? "session" : "workflow";
    const id = String(input.sessionId || input.workflowId);
    const execution = context.executions.find((item) => item.kind === kind && item.id === id);
    const session = kind === "session" ? ports.sessionById(id, owner) : undefined;
    const workflow = kind === "workflow" ? ports.workflowById(id, owner) : undefined;
    const root = session ? ports.executionRootForSession(session) : workflow?.executionRoot || workflow?.workDirectory;
    if (!execution || !root || !taskRootsEqual(execution.executionRoot, root)) throw new Error("任务来源或执行目录已变化，请重新打开任务");
    const sessions = () => (ports.store.get(taskId, owner)?.executions || []).filter((item) => item.kind === "session" && taskRootsEqual(item.executionRoot, root))
      .map((item) => ports.sessionById(item.id, owner)).filter((item): item is Session => Boolean(item && !item.archivedAt && taskRootsEqual(ports.executionRootForSession(item), root)));
    return { context, root, sessions };
  }
  function snapshot(taskId: string, owner: string, input: Record<string, unknown>): CollaborationSnapshot {
    const scope = source(taskId, owner, input);
    const value = ports.collaboration.get(taskId, scope.root);
    const nativeSessions=scope.sessions();
    projectRecovery(taskId,value.instructions,nativeSessions);
    const sessions = nativeSessions.map((session) => {
      const result = collaborationAgentResults(value, session).at(-1);
      const version = result ? collaborationVersion(result.text) : "";
      return { id: session.id, engine: session.engine, title: session.title, status: session.status, revision: session.revision, updatedAt: session.updatedAt, supportedPermissions: teamPermissionSupport(session.engine), teamCapability:teamCapability(session.engine), memberConfiguration: session.memberConfiguration, memberVerification: session.memberVerification,
        waitingForWrite: ports.waitingForWrite?.(session.id) || undefined,
        lastError: session.lastError ? redactTaskText(session.lastError).slice(0, 1000) : undefined,
        latestResult: result ? { messageId: result.id, text: redactTaskText((ports.presentMessage?.(result) || result).text).slice(0, 6000), version } : undefined,
        needsAttention: ports.needsInput?.(session) ? "input" as const : session.status === "failed" || session.status === "interrupted" ? "failed" as const : session.status === "paused" ? "paused" as const : session.status !== "running" && result && value.reviewed[session.id] !== `${result.id}:${version}` ? "review" as const : null };
    });
    const {history:_history,conversationEdit:_edit,...summary}=value;
    return { ...summary, ...(value.branch?{branch:{...value.branch,messages:[]}}:{}), teamCapabilities:Object.fromEntries((ports.providerIds?.() || ['codex','claude']).map(id=>[id,teamCapability(id)])), permissionSupport:Object.fromEntries((ports.providerIds?.() || ['codex','claude']).map(id=>[id,teamPermissionSupport(id)])), taskTitle: scope.context.title, instructions: value.instructions.filter((item, index) => index >= value.instructions.length - 20 || item.teamMode !== 'note' && (!item.responsePolicy || deliveryOpen(item)) && item.deliveries.some((delivery) => delivery.status !== "delivered")), sessions, participants: value.participants.filter((item) => sessions.some((session) => session.id === item.sessionId)) };
  }
  const requestId = (value: unknown) => { if (typeof value !== "string" || !/^[a-zA-Z0-9._:-]{8,100}$/.test(value)) throw new Error("请求标识无效"); return value; };
  const revision = (value: unknown) => { if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error("请刷新协作内容后重试"); return Number(value); };
  const content = (value: unknown, max = 2000) => { if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`请输入 1～${max} 字的内容`); return redactTaskText(value.trim()); };
  function reference(taskId: string, owner: string, input: Record<string, unknown>, raw: Record<string, unknown>): CollaborationReference {
    const scope = source(taskId, owner, input);
    const immutable=branchReferences(ports.collaboration.get(taskId,scope.root));
    const historical=raw.kind==='message'&&raw.version===undefined&&raw.excerpt===undefined?immutable.find(r=>r.kind==='message'&&r.sessionId===raw.sessionId&&r.messageId===raw.messageId):undefined;
    if(historical)return {...historical,excerpt:historical.excerpt.slice(0,4000)};
    const frozen = frozenReference(raw, immutable);
    if (frozen) return frozen;
    let text: string, version: string, label: string;
    const identity: Partial<CollaborationReference> = {};
    if (raw.kind === "message") {
      const session = scope.sessions().find((item) => item.id === raw.sessionId);
      const message = session && collaborationAgentResults(ports.collaboration.get(taskId, scope.root), session).find(item => item.id === raw.messageId);
      const settled = collaborationExecutions(ports.collaboration.get(taskId,scope.root)).some(a => a.turns.some(t => t.sessionId === raw.sessionId && t.state === 'done' && t.reply?.id === raw.messageId));
      if (!message || !session || (ports.isRunning(session.id) && !settled)) throw new Error("请等待回复完成后再引用当前任务的结果");
      // Displayed excerpts share the public projection, while the version still
      // identifies the original acknowledged result for stale-reference checks.
      text = (ports.presentMessage?.(message) || message).text; version = collaborationVersion(message.text); label = session.title;
      identity.sessionId = session.id; identity.messageId = message.id;
    } else if (raw.kind === "file") {
      const file = collaborationFile(scope.root, String(raw.path || ""));
      text = file.text; version = file.version; label = file.path; identity.path = file.path;
    } else throw new Error("引用类型无效");
    if (raw.version !== undefined && raw.version !== version) throw new Error("引用来源已变化，请重新选择内容");
    const safeText = redactTaskText(text);
    const excerpt = raw.excerpt === undefined ? safeText.slice(0, 4000) : redactTaskText(String(raw.excerpt));
    if (!excerpt.trim() || excerpt.length > 4000 || !safeText.includes(excerpt)) throw new Error("请选择来源中的有效选段（最多 4000 字）");
    return { id: collaborationVersion(JSON.stringify([raw.kind, identity, version, excerpt])).slice(0, 24), kind: raw.kind, ...identity, label: redactTaskText(label), version, excerpt: redactTaskText(excerpt) };
  }
  function frozenReference(raw: Record<string,unknown>, refs: CollaborationReference[]) {
    const found=refs.find(r=>r.kind===raw.kind && r.version===raw.version && r.sessionId===raw.sessionId && r.messageId===raw.messageId && r.path===raw.path
      && typeof raw.excerpt==='string' && raw.excerpt.trim() && r.excerpt.includes(raw.excerpt));
    return found ? {...found,excerpt:String(raw.excerpt)} : undefined;
  }
  function references(taskId: string, owner: string, input: Record<string, unknown>) {
    const raw = input.references || [];
    if (!Array.isArray(raw) || raw.length > 3 || raw.some((item) => !item || typeof item !== "object")) throw new Error("每次最多引用 3 个来源");
    return raw.map((item) => {
      if (typeof item.version !== "string" || !/^[a-f0-9]{64}$/.test(item.version)) throw new Error("引用缺少来源版本，请重新选择");
      return reference(taskId, owner, input, item);
    });
  }
  function route(method: "get" | "post" | "patch", suffix: string, action: (taskId: string, owner: string, input: Record<string, unknown>, role: string, signal: AbortSignal) => unknown | Promise<unknown>) {
    app[method](base + suffix, async (req, res) => {
      if (suffix === '/conversation-navigation') res.setHeader('Cache-Control', 'no-store');
      const controller = new AbortController();
      const cancel = () => { if (!res.writableEnded) controller.abort(new Error('验证已取消')); };
      res.once('close', cancel);
      try {
        const input = { ...req.query, ...(method === "get" ? {} : req.body) };
        const execute = async () => {
          if (ports.refreshTeamCapabilities && ['', '/participants','/participant','/activity-action','/instructions','/retry-connection','/round-action'].includes(suffix)) {
            const members=source(String(req.params.id),req.authUser!.id,input).sessions().map(s=>s.engine);
            const ids=[...members,...(typeof input.engine==='string'?[input.engine]:[]),...(suffix===''?ports.providerIds?.() || []:[])];
            await ports.refreshTeamCapabilities(req.authUser!.id,[...new Set(ids)]);
            controller.signal.throwIfAborted();
          }
          const value = await action(String(req.params.id), req.authUser!.id, input, req.authUser!.role, controller.signal);
          if (method !== "get" && suffix !== '/verify-member') ports.changed(String(req.params.id), req.authUser!.id);
          return value;
        };
        // A slow connection probe must not block live history, stop, or steering.
        const result = method === 'get' || suffix === '/verify-member' || suffix === '/stop' ? await execute() : await serial(`${req.authUser!.id}:${req.params.id}`, execute);
        res.json(result);
      } catch (error) { res.status(409).json({ error: redactTaskText(error instanceof Error ? error.message : String(error)) }); }
      finally { res.off('close', cancel); }
    });
  }
  const active = new Map<string, { task: string; owner: string; root: string; role: string }>();
  const watch = (task: string, owner: string, root: string, role: string) => active.set(JSON.stringify([task, root]), { task, owner, root, role });
  async function interruptPending(task:string,root:string,sessions:Session[]) {
    const state=ports.collaboration.get(task,root);
    await Promise.all([...pendingGroupInterruptions(state),...cancelledRoomInputs(task,state.instructions)].map(async interruption => {
      const session=sessions.find(s=>s.id===interruption.sessionId);
      if(!session)return;
      const affected=await ports.interruptInput?.(session,interruption.mutationId,interruption.kind);
      if(affected==='queued')ports.collaboration.update(task,root,undefined,state=>{
        for(const a of collaborationExecutions(state)) {
          const turn=a.turns.find(t=>t.sessionId===session.id&&t.mutationId===interruption.mutationId);
          if(!turn||!['sent','invited'].includes(turn.state))continue;
          turn.state='blocked';turn.nativeOutcome='cancelled';turn.reason='用户已撤回尚未开始的原生输入，未执行工具';
          const item=a.work?.items.find(i=>i.id===turn.workItemId);
          if(item?.state==='running'&&a.turns.findLast(t=>t.workItemId===item.id)===turn)item.state='cancelled';
          a.version++;syncTeamInstructionReceipts(state,a);
        }
        for(const i of state.instructions)for(const d of i.deliveries)
          if(d.receipt==='cancelled'&&d.cancelRequestId&&roomDeliveryRequestId(task,i,d)===interruption.mutationId)d.nativeOutcome='cancelled';
      });
    }));
  }
  async function advance(task: string, owner: string, root: string, role: string) {
    const ctx = ports.store.get(task, owner);
    const sessions = (ctx?.executions || []).filter(e => e.kind === "session" && taskRootsEqual(e.executionRoot, root)).map(e => ports.sessionById(e.id, owner)).filter((s): s is Session => Boolean(s && !s.archivedAt && taskRootsEqual(ports.executionRootForSession(s), root)));
    await ports.refreshTeamCapabilities?.(owner,[...new Set(sessions.map(s=>s.engine))]);
    await interruptPending(task,root,sessions);
    const delivered = await advanceRoomDeliveries(ports.collaboration,task,root,sessions,ports.isRunning,(s,text,key,mode)=>ports.submit(s,role,text,mode,key));
    const changed = await advanceTeamRounds(ports.collaboration, task, root, sessions, ports.isRunning, (s, prompt, key) => ports.submit(s, role, prompt, "queue", key));
    // Natural steer applies its durable, exact-input interruption above. Each
    // ensuing contribution is a fresh queued invitation, never a second abort.
    const activityChanged = await advanceTeamActivities(ports.collaboration, task, root, sessions, ports.isRunning, (s,prompt,key)=>ports.submit(s,role,prompt,'queue',key));
    await interruptPending(task,root,sessions);
    for (const abandoned of abandonedParticipationInputs(ports.collaboration.get(task,root))) {
      const session = sessions.find(s=>s.id===abandoned.sessionId);
      if (session && ports.isRunning(session.id)) ports.cancelParticipationInput?.(session,abandoned.mutationId);
    }
    if (delivered || changed || activityChanged) ports.changed(task, owner);
    const state=ports.collaboration.get(task,root);
    const awaitingActivity = collaborationExecutions(state).some(a => {
      if (['preparing', 'running'].includes(a.state) || a.turns.some(t => t.state === 'sent')) return true;
      if (a.kind !== 'work' || a.state === 'completed') return false;
      return pendingTeamConfirmations(a).length > 0
        || a.work?.items.some(i => i.state === 'waiting' && i.kind === 'coordinate' && i.instructionId && (!a.work?.room || i.roomMessage || i.readOnly || a.work.dispatchState === 'running'));
    });
    if (!state.instructions.some(i => deliveryOpen(i) || i.round?.state === 'working') && !awaitingActivity) active.delete(JSON.stringify([task, root]));
  }
  let sweeping = false;
  async function tick() {
    if (sweeping) return;
    sweeping = true;
    try { await Promise.all([...active.values()].map(({task,owner,root,role}) => serial(`${owner}:${task}`, () => advance(task,owner,root,role)))); }
    finally { sweeping = false; }
  }
  route("post", "/round-action", async (id, owner, input, role) => {
    const scope = source(id, owner, input);
    ports.collaboration.update(id, scope.root, revision(input.revision), state => {
      const instruction = state.instructions.find(i => i.id === input.instructionId);
      const round = instruction?.round;
      if (!round) throw new Error("找不到本轮分工");
      if (input.action === 'cancel' && ['working','blocked'].includes(round.state)) round.state = 'cancelled';
      else if (input.action === 'revise' && ['review','working','blocked'].includes(round.state) && instruction) {
        if (state.instructions.some(i=>i !== instruction && i.round?.state === 'working')) throw new Error('另有分工正在执行');
        const note = content(input.evidence, 1000);
        if (round.steps.some(s => (s.attempt || 0) >= 3)) throw new Error('本轮修订已达上限，请发起新一轮');
        for (const step of round.steps) {
          step.previous = [...(step.previous || []), stepMutation(id, instruction.id, step)];
          step.attempt = (step.attempt || 0)+1; step.phase = 'waiting'; delete step.reason; delete step.reply; delete step.checks; delete step.files;
        }
        round.revisionNote = note; round.decisionId = state.decisions.filter(d=>!d.withdrawnAt).at(-1)?.id; round.state='working';
      } else if (input.action === 'retry' && round.state === 'blocked' && instruction) {
        if (state.instructions.some(i=>i !== instruction && i.round?.state === 'working')) throw new Error('另有分工正在执行');
        for (const step of round.steps.filter(s=>s.phase === 'blocked')) {
          if ((step.attempt || 0) >= 3) throw new Error('本步重试已达上限，请重新分配');
          step.previous = [...(step.previous || []), stepMutation(id, instruction.id, step)];
          step.attempt = (step.attempt || 0)+1; step.phase = 'waiting'; delete step.reason; delete step.reply; delete step.checks; delete step.files;
        }
        round.state = 'working';
      } else if (input.action === 'accept' && round.state === 'review') {
        if (state.decisions.filter(d=>!d.withdrawnAt).at(-1)?.id !== round.decisionId) throw new Error('本轮开始后共同约定已更新，请按新要求修订并复验');
        for (const step of round.steps) for (const file of step.files || []) {
          if (collaborationFile(scope.root, file.path).version !== file.version) throw new Error(`交付后文件已变化：${file.path}，请发起新一轮验证`);
        }
        const evidence = content(input.evidence, 1000);
        round.accepted = { at: new Date().toISOString(), evidence }; round.state = 'accepted';
      } else throw new Error('状态已变化，请刷新后重试');
    });
    if (input.action === "retry" || input.action === "revise") { watch(id, owner, scope.root, role); await advance(id, owner, scope.root, role); }
    return snapshot(id, owner, input);
  });
  route("get", "", (id, owner, input) => snapshot(id, owner, input));
  route('post','/stop',async(id,owner,input,role)=>{
    const scope=source(id,owner,input),key=requestId(input.requestId);
    const ids=(value:unknown)=>{
      if(!Array.isArray(value)||value.some(id=>typeof id!=='string'||!id))throw Error('停止操作需要当前群聊的工作标识');
      return new Set(value as string[]);
    };
    const activities=ids(input.activityIds),instructions=ids(input.instructionIds);
    // Cancellation is monotonic. Native streaming revisions may have advanced,
    // but an edit epoch and the selected stable IDs must still match.
    ports.collaboration.update(id,scope.root,undefined,state=>{
      assertConversationEpoch(state.conversationEpoch,input.conversationEpoch);
      for(const a of collaborationExecutions(state))if(activities.has(a.id)) {
        if(a.state!=='completed') {
          a.controlRevision=(a.controlRevision||0)+1;
          applyTeamCommand(a,'finish','',key);
        }
        for(const t of a.turns)if(t.submittedAt&&(['sent','invited'].includes(t.state)||t.state==='blocked'&&(!t.nativeOutcome||t.nativeOutcome==='unknown')))
          if(t.interruption?.kind!=='finish'){t.interruption={sourceId:key,kind:'finish'};a.version++;}
        if(a.work?.room)syncTeamInstructionReceipts(state,a);
      }
      for(const i of state.instructions)if(instructions.has(i.id)&&i.responsePolicy) {
        for(const d of i.deliveries)if(['queued','running'].includes(d.receipt||'')||d.receipt==='failed'&&d.nativeOutcome==='unknown') {
          d.receipt='cancelled';d.cancelRequestId=key;
        }
        i.effect='已停止后续回应，已有结果保留';
      }
    });
    // Persist the fence before aborting preflight/backoff/native work. Do not
    // await a scheduler that may itself be waiting for the failing provider.
    ports.changed(id,owner);watch(id,owner,scope.root,role);
    await interruptPending(id,scope.root,scope.sessions());
    ports.wake?.();
    return snapshot(id,owner,input);
  });
  route('post','/activity-action',async(id,owner,input,role)=>{
    const scope=source(id,owner,input),key=requestId(input.requestId);
    const current=collaborationExecutions(ports.collaboration.get(id,scope.root)).find(a=>a.id===input.activityId);
    if(current?.commands.includes(key))return snapshot(id,owner,input);
    ports.collaboration.update(id,scope.root,revision(input.revision),state=>{
      const a=collaborationExecutions(state).find(a=>a.id===input.activityId);if(!a)throw new Error('活动不存在');
      if(input.activityVersion!==undefined&&input.activityVersion!==a.version)throw new Error('活动已经更新，请刷新后重试');
      if(!['start','pause','resume','steer','finish','retry','replace-member'].includes(String(input.action)))throw new Error('不支持的团队操作');
      const replacement=input.replacementId?scope.sessions().find(s=>s.id===input.replacementId):undefined;
      if(input.action==='replace-member'&&!replacement)throw new Error('替换成员不存在');
      const recoveringAdmission = ['start','resume'].includes(String(input.action)) && a.turns.some(t=>t.state==='blocked' && t.admissionBlocked);
      if (a.work?.room && input.action !== 'retry' && !recoveringAdmission) {
        a.work.room.epoch++;
        delete a.work.room.waitingInstruction;
        delete a.work.room.startGate;
        if (['pause','finish','replace-member'].includes(String(input.action))) a.work.startRequested = false;
        for (const item of a.work.items) if (item.roomMessage && !item.participation && item.state === 'waiting') {
          item.state = 'cancelled'; item.roomMessage.effect = '已由后续操作取代';
        }
      }
      a.controlRevision=(a.controlRevision||0)+1;
      applyTeamCommand(a,input.action as TeamCommand,String(input.text||''),key,input.targetId?String(input.targetId):undefined,replacement?.id);
      if (a.work?.room) syncTeamInstructionReceipts(state,a);
      if(replacement){const m=a.members.find(m=>m.sessionId===replacement.id);if(m)m.label=state.participants.find(p=>p.sessionId===replacement.id)?.label||replacement.title;}
    });
    watch(id,owner,scope.root,role);await advance(id,owner,scope.root,role);
    return snapshot(id,owner,input);
  });
  route('post','/recover-input',async(id,owner,input,role)=>{
    if(!ports.recoverInput)throw Error('当前宿主未提供原请求恢复');
    const key=requestId(input.requestId);
    const scope=source(id,owner,input),a=collaborationExecutions(ports.collaboration.get(id,scope.root)).find(a=>a.id===input.activityId);
    const turn=a?.turns.find(t=>t.id===input.turnId),session=scope.sessions().find(s=>s.id===turn?.sessionId);
    if(!a||!turn||!session)throw Error('原工作不存在，请刷新群聊');
    if(a.commands.includes(key))return snapshot(id,owner,input);
    ports.recoverInput(session,turn.id,input.activityVersion===undefined?undefined:Number(input.activityVersion));
    ports.collaboration.update(id,scope.root,undefined,state=>{const current=collaborationExecutions(state).find(v=>v.id===a.id)!;current.commands.push(key);current.version++;});
    watch(id,owner,scope.root,role);ports.wake?.();return snapshot(id,owner,input);
  });
  function timeline(id:string,owner:string,input:Record<string,unknown>) {
    const scope = source(id, owner, input), sessions = scope.sessions();
    const value = ports.collaboration.get(id, scope.root);
    const version = collaborationVersion(JSON.stringify([value.revision, sessions.map((session) => [session.id, session.revision, session.messages.length])]));
    if (!input.before && input.since === version) return { version, conversationEpoch:value.conversationEpoch || 0, entries: [], hasMore: false, unchanged: true };
    projectRecovery(id,value.instructions,sessions);
    const limit = Math.min(150, Math.max(20, Number(input.limit) || 80));
    const hiddenEntryIds: string[] = [];
    const all = collaborationTimelineEntries(value, sessions, hiddenEntryIds).filter((entry) => !input.before || collaborationEntryKey(entry) < String(input.before));
    let bytes = 0;
    const entries = [];
    for (const entry of all.slice(-limit).reverse()) {
      const preview = entry.message ? { ...entry, message: collaborationMessagePreview(ports.presentMessage?.(entry.message) || entry.message) } : entry;
      const size = Buffer.byteLength(JSON.stringify(preview));
      if (entries.length && bytes + size > 600_000) break;
      entries.unshift(preview); bytes += size;
    }
    const hasMore = all.length > entries.length;
    return { version, conversationEpoch:value.conversationEpoch || 0, entries, hiddenEntryIds, hasMore, before: hasMore && entries.length ? collaborationEntryKey(entries[0]) : undefined };
  }
  route("get", "/timeline", timeline);
  route("get", "/bootstrap", (id,owner,input)=>{
    const value=snapshot(id,owner,input),feed=timeline(id,owner,input);
    // Native streams change independently of the durable collaboration revision.
    // Keep sessions and projected receipts fresh without copying saved execution
    // contexts on every prose batch. Old clients still receive a full snapshot.
    if(input.stateRevision===String(value.revision)&&input.stateEpoch===String(value.conversationEpoch||0)){
      const {conversation:_conversation,activities:_activities,...summary}=value;
      return {snapshot:summary,timeline:feed,retainedState:true};
    }
    return {snapshot:value,timeline:feed};
  });
  route('get', '/conversation-navigation', (id, owner, input) => {
    const scope = source(id, owner, input), value = ports.collaboration.get(id, scope.root);
    const selected = typeof input.members === 'string' ? input.members.split(',').filter(Boolean) : [];
    const entries = collaborationTimelineEntries(value, scope.sessions()).filter(entry => !selected.length || entry.kind === 'decision' || entry.recipients.some(id => selected.includes(id)));
    const epoch = value.conversationEpoch || 0;
    if (input.mode === 'window') return readingPage(entries.map(item => ({ id: item.id, position: collaborationEntryKey(item), item })), input, epoch,
      entry => entry.message ? { ...entry, message: collaborationMessagePreview(ports.presentMessage?.(entry.message) || entry.message) } : entry);
    return questionIndex(entries.filter(entry => entry.instruction || entry.message?.role === 'user').map(entry => ({ id: entry.id, position: collaborationEntryKey(entry), text: entry.instruction?.text || entry.message?.text || '', createdAt: entry.createdAt, recipients: entry.recipients, private: entry.visibility === 'private' })), input, epoch);
  });
  async function finishGroupEdit(id:string,owner:string,root:string,sessions:Session[]) {
    const state=ports.collaboration.get(id,root),edit=state.conversationEdit;
    if(!edit)return;
    const repairing=sessions.some(s=>(s.conversationEpoch || 0)<(state.conversationEpoch || 0));
    if(!edit.cleanupPending&&!repairing)return;
    if(repairing){
      for(const s of sessions){if(ports.stop)await ports.stop(s);else if(ports.isRunning(s.id))throw Error('旧执行尚未停止');}
      const scratch=structuredClone(state);
      rewriteGroupConversation(scratch,sessions,state.history || [],edit);
    }
    await ports.clearConversationState?.(sessions);
    // Private messages remain member-visible context, never shared planner history.
    const host=sessions[0];
    ports.store.rewriteConversationHistory(id,owner,sessions.map(s=>s.id),(state.history || []).flatMap(e=>e.instruction&&e.visibility==='group'?[{sessionId:host.id,messageId:e.instruction.id,text:e.instruction.text,createdAt:e.createdAt}]:[]));
    await ports.save?.(sessions);
    ports.collaboration.update(id,root,undefined,s=>{if(s.conversationEdit?.requestId===edit.requestId)delete s.conversationEdit.cleanupPending;});
  }
  async function editGroup(id:string,owner:string,input:Record<string,unknown>,role:string) {
    const scope=source(id,owner,input),key=requestId(input.requestId),entry=String(input.entryId||''),sessions=scope.sessions();
    if(sessions.length<2)throw Error('请在当前对话中编辑消息');
    if(scope.context.executions.some(e=>e.kind==='workflow'&&['planning','queued','running','integrating'].includes(ports.workflowById(e.id,owner)?.status||'')))throw Error('编排正在运行，请先暂停或结束编排后编辑消息');
    let ledger=ports.collaboration.get(id,scope.root);
    const text=content(input.text,8000),recipients=input.recipients;
    if(!Array.isArray(recipients)||!recipients.length||recipients.length>8||recipients.some(r=>!sessions.some(s=>s.id===r)))throw Error('收件人已变化，请重新选择');
    const refs=input.references || [];
    if(!Array.isArray(refs)||refs.length>3||refs.some(r=>!r||typeof r!=='object'))throw Error('每次最多引用 3 个来源');
    const fingerprint=pathFingerprint([entry,text,recipients,refs,input.visibility||'group',input.responsePolicy||'auto',input.teamMode||'auto']);
    if(ledger.conversationEdit?.requestId===key&&ledger.conversationEdit.fingerprint!==fingerprint)throw Error('重复请求的内容不一致');
    if(ledger.conversationEdit?.requestId!==key){
      assertConversationEpoch(ledger.conversationEpoch,input.conversationEpoch);
      const anchor=groupAnchorDraft(ledger,entry,true);
      if(!anchor||input.expectedText!==undefined&&input.expectedText!==anchor.text)throw Error('原消息已变化，请刷新后重新编辑');
      const draft={text,recipients:[...new Set(recipients.map(String))],
        references:refs.map(raw=>frozenReference(raw,anchor.references||[])||reference(id,owner,input,raw)),
        visibility:input.visibility==='private'?'private' as const:'group' as const,
        responsePolicy:input.responsePolicy==='one'?'one' as const:input.responsePolicy==='each'?'each' as const:'auto' as const,
        teamMode:input.teamMode==='note'?'note' as const:input.teamMode==='deliver'?'deliver' as const:input.teamMode==='discuss'?'discuss' as const:'auto' as const};
      const apply=async()=>{
        for(const s of sessions){if(ports.stop)await ports.stop(s);else if(ports.isRunning(s.id))throw Error('成员仍在执行，暂不能安全编辑');}
        ledger=ports.collaboration.get(id,scope.root);
        assertConversationEpoch(ledger.conversationEpoch,input.conversationEpoch);
        const history=groupHistoryPrefix(ledger,sessions,entry,false,false),stopped=sessions.map(s=>structuredClone(s));
        try{
          ports.collaboration.update(id,scope.root,ledger.revision,s=>rewriteGroupConversation(s,sessions,history,{requestId:key,fingerprint,entryId:entry,inputId:`edit-send:${pathFingerprint(key).slice(0,40)}`,draft,cleanupPending:true}));
          await ports.save?.(sessions);
        }catch(error){
          sessions.forEach((s,index)=>{for(const name of Object.keys(s))delete (s as unknown as Record<string,unknown>)[name];Object.assign(s,stopped[index]);});
          ports.collaboration.update(id,scope.root,undefined,s=>Object.assign(s,{...ledger,revision:s.revision,conversationEdit:ledger.conversationEdit,history:ledger.history,conversationEpoch:ledger.conversationEpoch,conversation:ledger.conversation}));
          throw error;
        }
        await finishGroupEdit(id,owner,scope.root,sessions);
      };
      if(ports.rewrite)await ports.rewrite(sessions,apply);else await apply();
    }
    if(ports.collaboration.get(id,scope.root).conversationEdit?.cleanupPending){
      const repair=()=>finishGroupEdit(id,owner,scope.root,sessions);
      if(ports.rewrite)await ports.rewrite(sessions,repair);else await repair();
    }
    const receipt=ports.collaboration.get(id,scope.root).conversationEdit!;
    if(receipt.draft){
      await submitInstruction(id,owner,{...receipt.draft,...(input.sessionId?{sessionId:input.sessionId}:{workflowId:input.workflowId}),mode:'queue',requestId:receipt.inputId,...(receipt.draft.responsePolicy==='auto'?{responsePolicy:undefined}:{})},role);
      ports.collaboration.update(id,scope.root,undefined,s=>{if(s.conversationEdit?.requestId===key)delete s.conversationEdit.draft;});
    }
    return snapshot(id,owner,input);
  }
  route('post','/edit',editGroup);
  route('post','/branch',async(id,owner,input,role)=>{
    if(input.kind==='edit'){await editGroup(id,owner,input,role);return {sessionId:String(input.sessionId||source(id,owner,input).sessions()[0]?.id)};}
    const scope=source(id,owner,input),key=requestId(input.requestId),entry=String(input.entryId||''),sessions=scope.sessions(),state=ports.collaboration.get(id,scope.root);
    const fingerprint=pathFingerprint([entry,'branch']);
    const existing=ports.sessionById(branchSessionId(owner,id,'message-path',key,0),owner);
    if(existing){
      if(existing.conversationPath?.fingerprint!==fingerprint)throw Error('重复请求的内容不一致');
      return {sessionId:existing.id};
    }
    if(!ports.forkGroup||sessions.length<2)throw Error('此任务不支持群聊分支');
    const messages=groupPrefix(state,sessions,entry);
    const sessionId=await ports.forkGroup(owner,id,scope.root,scope.context.title,sessions,state,entry,key,messages,{kind:'branch',fingerprint});
    return {sessionId};
  });
  route("post", "/reference", (id, owner, input) => reference(id, owner, input, input.reference as Record<string, unknown> || {}));
  route('get', '/member-options', async (id, owner, input) => {
    source(id, owner, input);
    if (!ports.memberOptions) throw new Error('成员配置服务尚未启动');
    return ports.memberOptions(owner, String(input.engine || ''));
  });
  route('post', '/verify-member', async (id, owner, input, _role, signal) => {
    const scope = source(id, owner, input);
    if (!ports.memberAdmission) throw new Error('成员验证服务尚未启动');
    return ports.memberAdmission.verify(owner, String(input.engine || ''), scope.root, teamPermission(input.permission), (input.configuration || {}) as MemberConfiguration, signal, input.refresh === true);
  });
  route('get', '/member-verification', async (id, owner, input) => {
    const scope = source(id, owner, input);
    const session = scope.sessions().find(item => item.id === input.participantId);
    if (!session) throw new Error('参与者不属于当前任务');
    if (!ports.memberAdmission || !session.memberVerification) return {};
    const permission = ports.collaboration.get(id, scope.root).participants.find(p => p.sessionId === session.id)?.permission || 'approve';
    try { return {verification: (await ports.memberAdmission.assert(owner, session.engine, scope.root, permission, session.memberConfiguration || {}, session.memberVerification.id)).receipt}; }
    catch (error) { return error instanceof ExpiredMemberVerification ? {} : {reason: error instanceof Error ? error.message : String(error)}; }
  });
  route("post", "/participants", async (id, owner, input) => {
    const scope = source(id, owner, input);
    const key = requestId(input.requestId);
    const value = ports.collaboration.get(id, scope.root);
    if (value.participants.some((item) => item.creationId === key)) return snapshot(id, owner, input);
    revision(input.revision);
    if (input.revision !== value.revision) throw new Error("协作内容已更新，请刷新后重试");
    if (scope.sessions().length >= 8) throw new Error("同一任务最多 8 个参与者");
    const baseLabel = String(input.engine || 'Agent');
    const label = input.label ? content(input.label,60) : Array.from({length:9},(_,i)=>`${baseLabel} ${i+1}`).find(name=>!value.participants.some(p=>p.label===name))!;
    assertUniqueMemberLabel(label,value.participants);
    const permission=teamPermission(input.permission || 'approve'); requireTeamPermission(String(input.engine),permission);
    const configuration = (input.configuration || {}) as MemberConfiguration;
    const verified = ports.memberAdmission ? await ports.memberAdmission.assert(owner, String(input.engine), scope.root, permission, configuration, input.verificationId) : undefined;
    const sourceSessionId=linkedMember(input.sourceSessionId,owner,String(input.engine),scope.context.workspaceId);
    const writeScope = collaborationWriteScope(scope.root, input.writeScope || []);
    const previous = latestTaskHandoffForRoot(ports.store.get(id, owner), scope.root);
    const latest = previous?.source.kind === "workflow" ? previous : undefined;
    const creationMutationId = `collab-create:${key}`;
    const session = scope.sessions().find((item) => item.creationMutationId === creationMutationId) || await ports.createConversation({ ownerUserId: owner, workspaceId: scope.context.workspaceId, title: `${scope.context.title} · ${label}`, engine: String(input.engine || ""), taskContextId: id, executionRoot: scope.root, creationMutationId,
      memberConfiguration: verified ? configuration : undefined, memberVerification: verified?.receipt,
      handoff: latest ? renderTaskHandoff(latest) : "", handoffSource: latest ? { ...latest.source, sourceRevision: latest.sourceRevision } : undefined });
    ports.collaboration.update(id, scope.root, value.revision, (state) => state.participants.push({ sessionId: session.id, sourceSessionId, label, writeScope, creationId: key, permission }));
    return snapshot(id, owner, input);
  });
  route("patch", "/participant", async (id, owner, input) => {
    const scope = source(id, owner, input);
    const session = scope.sessions().find((item) => item.id === input.participantId);
    if (!session) throw new Error("参与者不属于当前任务");
    const existing=ports.collaboration.get(id,scope.root).participants.find(p=>p.sessionId===session.id);
    if(revision(input.revision)!==ports.collaboration.get(id,scope.root).revision)throw new Error('协作内容已更新，请刷新后重试');
    const label = input.label ? content(input.label, 60) : existing?.label || session.engine, writeScope = input.writeScope === undefined ? existing?.writeScope || [] : collaborationWriteScope(scope.root, input.writeScope);
    assertUniqueMemberLabel(label,ports.collaboration.get(id,scope.root).participants,session.id);
    const permission=input.permission===undefined?existing?.permission:teamPermission(input.permission);
    const sourceSessionId=existing?.sourceSessionId||linkedMember(input.sourceSessionId,owner,session.engine,scope.context.workspaceId);
    if(permission)requireTeamPermission(session.engine,permission);
    const configuration = (input.configuration || session.memberConfiguration || {}) as MemberConfiguration;
    const configChanged = JSON.stringify(configuration) !== JSON.stringify(session.memberConfiguration || {});
    const requiresVerification = Boolean(input.verificationId || configChanged || permission !== existing?.permission);
    const verified = requiresVerification && ports.memberAdmission ? await ports.memberAdmission.assert(owner, session.engine, scope.root, permission || 'approve', configuration, input.verificationId) : undefined;
    const executionChanged = verified ? session.memberVerification?.fingerprint !== verified.receipt.fingerprint
      : configChanged || permission !== existing?.permission;
    if (ports.isRunning(session.id)) {
      if (executionChanged) {
        if (!ports.stop) throw new Error('请先停止此成员，再调整模型、连接或权限');
        await ports.stop(session);
        if (ports.isRunning(session.id)) throw new Error('成员进程仍在结束，请稍后保存设置');
      }
      else if(label!==existing?.label || input.writeScope!==undefined) throw new Error("请先暂停或结束参与者，再调整称呼或写入范围");
    }
    ports.collaboration.update(id, scope.root, revision(input.revision), (state) => {
      state.participants = [...state.participants.filter((item) => item.sessionId !== session.id), { ...state.participants.find((item) => item.sessionId === session.id), sessionId: session.id, sourceSessionId, label, writeScope, permission }];
      for(const a of collaborationExecutions(state))if(a.state!=='completed'){const member=a.members.find(m=>m.sessionId===session.id);if(member){member.label=label;a.version++;}}
    });
    if (verified) {
      session.memberConfiguration = configuration; session.memberVerification = verified.receipt;
      if (executionChanged) { session.engineSessionId = null; session.codexThreadId = null; }
      session.providerConfigValues = verified.binding.configValues; session.revision++; await ports.save?.([session]);
    }
    return snapshot(id, owner, input);
  });
  route("post", "/decisions", (id, owner, input) => {
    const scope = source(id, owner, input), key = requestId(input.requestId);
    assertConversationEpoch(ports.collaboration.get(id,scope.root).conversationEpoch,input.conversationEpoch);
    const text = content(input.text), refs = references(id, owner, input);
    const kind = input.kind === "accepted" ? "accepted" : "decision";
    if (kind === "accepted" && !refs.length) throw new Error("采纳结果需要选择来源");
    const existing = ports.collaboration.get(id, scope.root).decisions.find((item) => item.id === key);
    if (existing) {
      if (existing.text !== text || existing.kind !== kind || JSON.stringify(existing.references) !== JSON.stringify(refs)) throw new Error("重复请求的内容不一致");
      return snapshot(id, owner, input);
    }
    ports.collaboration.update(id, scope.root, revision(input.revision), (state) => {
      if (state.decisions.filter((item) => !item.withdrawnAt).length >= 100) throw new Error("确认记录已达上限，请撤回不再适用的记录");
      state.decisions.push({ id: key, kind, text, references: refs, createdAt: new Date().toISOString() });
    });
    return snapshot(id, owner, input);
  });
  route("post", "/withdraw", (id, owner, input) => {
    const scope = source(id, owner, input);
    ports.collaboration.update(id, scope.root, revision(input.revision), (state) => {
      const decision = state.decisions.find((item) => item.id === input.decisionId);
      if (!decision) throw new Error("确认记录不存在");
      decision.withdrawnAt ||= new Date().toISOString();
    });
    return snapshot(id, owner, input);
  });
  route("post", "/reviewed", (id, owner, input) => {
    const scope = source(id, owner, input);
    const ref = reference(id, owner, input, { kind: "message", sessionId: input.participantId, messageId: input.messageId, version: input.version });
    ports.collaboration.update(id, scope.root, undefined, (state) => { state.reviewed[ref.sessionId!] = `${ref.messageId}:${ref.version}`; });
    return snapshot(id, owner, input);
  });
  route('post','/retry-connection',async(id,owner,input,role)=>{
    const scope=source(id,owner,input);
    const updated=ports.collaboration.update(id,scope.root,revision(input.revision),state=>{
      const instruction=state.instructions.find(i=>i.id===input.instructionId && i.responsePolicy);
      if(!instruction) throw Error('找不到这条消息');
      retryDeliveryAdmission(id,instruction,scope.sessions());
    });
    if(updated.instructions.some(deliveryOpen)){ watch(id,owner,scope.root,role); await advance(id,owner,scope.root,role); }
    return snapshot(id,owner,input);
  });
  route('post','/cancel-delivery',(id,owner,input)=>{
    const scope = source(id,owner,input);
    ports.collaboration.update(id,scope.root,undefined,state=>{
      const i=state.instructions.find(i=>i.id===input.instructionId && i.responsePolicy);
      if(!i) throw Error('找不到该消息');
      for(const d of i.deliveries) if(d.receipt==='queued') d.receipt='cancelled';
    });
    return snapshot(id,owner,input);
  });
  async function submitInstruction(id:string, owner:string, input:Record<string,unknown>, role:string) {
    const scope = source(id, owner, input), key = requestId(input.requestId);
    assertConversationEpoch(ports.collaboration.get(id,scope.root).conversationEpoch,input.conversationEpoch);
    async function consumeBranchDraft() {
      if(ports.collaboration.get(id,scope.root).branch?.draft)
        ports.collaboration.update(id,scope.root,undefined,s=>{if(s.branch)delete s.branch.draft;});
      const host=scope.sessions().find(s=>s.conversationPath?.draft);
      if(host?.conversationPath){
        const draft=host.conversationPath.draft;
        delete host.conversationPath.draft;
        try{await ports.save?.([host]);}catch(error){host.conversationPath.draft=draft;throw error;}
      }
    }
    const text = content(input.text, 8000), mode = input.mode === "steer" ? "steer" : "queue";
    const visibility = input.visibility === "private" ? "private" : "group";
    if (!Array.isArray(input.recipients) || !input.recipients.length || input.recipients.length > 8) throw new Error("请选择 1～8 个参与者");
    const recipients = [...new Set(input.recipients.map(String))].sort();
    const sessions = recipients.map((recipient) => { const session = scope.sessions().find((item) => item.id === recipient); if (!session) throw new Error("收件人不属于当前任务或执行目录"); return session; });
    const activeActivity=activeTeamActivity(ports.collaboration.get(id,scope.root));
    const policy = input.responsePolicy === 'each' || input.responsePolicy === 'one' ? input.responsePolicy : visibility==='private' && mode==='queue' && ports.useRoomMessages?.(scope.root) ? 'each' : undefined;
    if(!policy && activeActivity?.turns.some(t=>t.state==='sent'&&recipients.includes(t.sessionId)) && visibility==='private')throw new Error('成员正在团队回合中发言，请等待后再私信，或暂停团队活动');
    // Fingerprint the submitted references before revalidation: retries of an
    // already accepted delivery remain valid even if its source later changes.
    if (input.references !== undefined && !Array.isArray(input.references)) throw new Error("引用格式无效");
    const submittedReferences = ((input.references || []) as CollaborationReference[]).map((ref) => [ref.kind, ref.sessionId || "", ref.messageId || "", ref.path || "", ref.version, ref.excerpt]);
    const preference = input.teamMode === 'note' ? 'note' : input.teamMode === 'deliver' ? 'deliver' : input.teamMode === 'auto' ? 'auto' : 'discuss';
    const fingerprint = collaborationVersion(JSON.stringify([text, mode, recipients, submittedReferences, ...(input.responsePolicy ? [input.responsePolicy] : []), ...(visibility === "private" ? [visibility] : []), ...(preference === "discuss" ? [] : [preference, recipients])]));
    let instruction = ports.collaboration.get(id, scope.root).instructions.find((item) => item.id === key);
    if (instruction && instruction.fingerprint !== fingerprint) throw new Error("重复请求的内容不一致");
    if (instruction?.responsePolicy || instruction?.teamMode === 'note' || instruction?.activityId || instruction?.exchangeId || instruction?.deliveries.every((item) => item.status === "delivered")) {
      await consumeBranchDraft();
      if(instruction.responsePolicy || instruction.activityId || instruction.exchangeId){watch(id,owner,scope.root,role);if(ports.deferDispatch)ports.wake?.();else await advance(id,owner,scope.root,role);}
      return snapshot(id, owner, input);
    }
    const refs = references(id, owner, input);
    const pendingEdit=pendingGroupEditEntry(ports.collaboration.get(id,scope.root));
    if(pendingEdit && pendingEdit.instruction!.id!==key)ports.collaboration.update(id,scope.root,undefined,s=>{
      (s.history ||= []).push(freezeGroupEntry(pendingEdit));delete s.conversationEdit!.draft;
    });
    if (!instruction) {
      const state = ports.collaboration.update(id, scope.root, undefined, (state) => {
        if (visibility === 'group' && preference !== 'note') supersedeParticipation(state);
        if (preference === 'note') {
          if (visibility !== 'group') throw Error('仅发布适用于群内公开消息');
          state.instructions.push({id:key, text, mode, visibility, references:refs, fingerprint, teamMode:preference,
            createdAt:new Date().toISOString(), effect:'已发布到群内', deliveries:recipients.map(sessionId=>({sessionId,status:'pending',receipt:'recorded'}))});
          return;
        }
        if (state.instructions.filter((item) => item.teamMode !== 'note' && (!item.responsePolicy || deliveryOpen(item)) && !item.activityId && !item.exchangeId && item.deliveries.some((delivery) => delivery.status !== "delivered")).length >= 300) throw new Error("待处理指令过多，请先处理失败投递");
        if (policy) {
          state.instructions.push({id:key,text,mode,visibility,teamMode:preference,responsePolicy:policy,references:refs,fingerprint,createdAt:new Date().toISOString(),deliveries:recipients.map(sessionId=>({sessionId,status:'pending',receipt:'queued'}))});
          return;
        }
        if(visibility==='group' && (preference==='auto' || ports.useDialogueProtocol?.(scope.root)) && ports.useNaturalTeam?.(scope.root) && ports.useRoomMessages?.(scope.root)){
          const exchange=createConversationExchange(state,scope.sessions(),text,[...new Set((input.recipients as string[]).map(String))],key,ports.isRunning,refs,ports.useAutonomousParticipation?.(scope.root) === true,ports.useDialogueProtocol?.(scope.root) === true,ports.useGroupChatProtocol?.(scope.root) === true);
          if(mode==='steer' && (exchange.work!.conversation!.participation?.schemaVersion || 0)>=5)requestGroupSteering(state,key,recipients);
          exchange.work!.conversation!.inputMode=mode;
          const dialogue=exchange.work!.conversation!.participation?.dialogue;
          if(dialogue && (preference==='discuss' || preference==='deliver'))dialogue.mode=preference;
          (state.conversation ||= {schemaVersion:1,exchanges:[]}).exchanges.push(exchange);
          state.instructions.push({exchangeId:exchange.id,teamMode:preference,id:key,text,references:refs,fingerprint,mode,visibility,
            effect:'已收到，正在处理',createdAt:new Date().toISOString(),deliveries:recipients.map(sessionId=>({sessionId,status:'pending',receipt:'recorded'}))});
          return;
        }
        const current=visibility==='group'?activeTeamActivity(state):undefined;
        const command=current && !current.work?.room?(current.kind==='work'?detectTeamWorkCommand(text,current):detectTeamCommand(text)):undefined;
        const planned=visibility==='group' && !current && preference==='auto' ? planTeamWork(text,[...new Set((input.recipients as string[]).map(String))],state.participants,key,renderTeamPlanningContext(state,scope.sessions()), ports.useNaturalTeam?.(scope.root) ?? false, ports.useRoomMessages?.(scope.root) ?? false):undefined;
        const outsideActivity = current?.work?.room && recipients.some(id => !current.members.some(m => m.sessionId === id));
        const directDiscussion = Boolean(current?.work?.room && (preference === 'discuss' || outsideActivity));
        const activity=planned || (current && preference!=='deliver' && !directDiscussion ? current : undefined);
        if(activity){
          if(scope.context.executions.filter(e=>e.kind==='workflow'&&taskRootsEqual(e.executionRoot,scope.root)).some(e=>['planning','queued','running','integrating'].includes(ports.workflowById(e.id,owner)?.status||'')))throw new Error('编排正在运行，请先暂停或结束编排后开启团队活动');
          if(state.instructions.some(i=>i.round?.state==='working'))throw new Error('交付正在执行，请结束交付后开启讨论');
          if(planned){state.activities=[...(state.activities||[]),planned];}
          else if (activity.work?.room) {
            const item = roomItem(activity,key,text,recipients.length === 1 ? recipients[0] : undefined);
            if (!activity.members.some(m => m.sessionId === item.sessionId)) throw Error('收件人不属于当前活动');
            // Shadow classification is diagnostic only. It never authorizes a dispatch.
            item.roomMessage!.legacyCommand = detectTeamWorkCommand(text,activity);
            activity.work.items.push(item); activity.version++;
          }
          else applyTeamCommand(activity,command||'steer',text,key,recipients.length===1?recipients[0]:activity.kind==='work'?undefined:resolveTeamTarget(text,activity.members));
          state.instructions.push({activityId:activity.id,...(activity.work?.room ? {effect:'已收到，正在处理'} : {}),teamMode:preference,id:key,text,references:refs,fingerprint,mode,visibility,createdAt:new Date().toISOString(),deliveries:recipients.map(sessionId=>({sessionId,status:'pending',receipt:'recorded'}))});
          return;
        }
        if(current&&preference==='deliver')throw new Error('请先结束讨论或等待讨论结论，再启动协作交付');
        const round = visibility === 'group' && mode === 'queue' && !directDiscussion ? planTeamRound(text, [...new Set((input.recipients as string[]).map(String))], preference, scope.root, state.participants) : undefined;
        if(round){const restricted=state.participants.filter(p=>p.permission==='reply'&&round.steps.some(s=>s.sessionId===p.sessionId));if(restricted.length)throw new Error(`${restricted.map(p=>p.label).join('、')} 当前只回答，请先在参与者设置中授予请求批准或完全访问，再启动交付`);}
        if (round && scope.context.executions.filter(e=>e.kind==='workflow'&&taskRootsEqual(e.executionRoot,scope.root)).some(e=>['planning','queued','running','integrating'].includes(ports.workflowById(e.id,owner)?.status||'')))throw new Error('编排正在运行，请先结束编排后启动团队交付');
        if (round) round.decisionId = state.decisions.filter(d => !d.withdrawnAt).at(-1)?.id;
        if (round && state.instructions.some(i => i.round?.state === 'working')) throw new Error('本任务还有分工在执行；请先结束后续交接，或直接 @ 参与者');
        state.instructions.push({ ...(round ? {round} : {}), teamMode: preference, id: key, text, references: refs, fingerprint, mode, visibility, createdAt: new Date().toISOString(), deliveries: recipients.map((sessionId) => ({ sessionId, status: "pending" })) });
      });
      instruction = state.instructions.find((item) => item.id === key)!;
    }
    await consumeBranchDraft();
    if(instruction.teamMode==='note')return snapshot(id,owner,input);
    if(instruction.responsePolicy || instruction.activityId || instruction.exchangeId){watch(id,owner,scope.root,role);if(ports.deferDispatch)ports.wake?.();else await advance(id,owner,scope.root,role);return snapshot(id,owner,input);}
    if (instruction.round) {
      if (instruction.round.state === 'working') { watch(id, owner, scope.root, role); if(ports.deferDispatch)ports.wake?.();else await advance(id, owner, scope.root, role); }
      return snapshot(id, owner, input);
    }
    await Promise.all(sessions.map(async (session) => {
      if (instruction!.deliveries.find((item) => item.sessionId === session.id)?.status === "delivered") return;
      let error: string | undefined;
      try { await ports.submit(session, role, `${text}${refs.length ? `\n\n${renderCollaborationReferences(refs)}` : ""}`, mode, collaborationDeliveryId(id, key, session.id)); }
      catch (failure) { error = redactTaskText(failure instanceof Error ? failure.message : String(failure)); }
      ports.collaboration.update(id, scope.root, undefined, (state) => {
        const delivery = state.instructions.find((item) => item.id === key)!.deliveries.find((item) => item.sessionId === session.id)!;
        delivery.status = error ? "failed" : "delivered"; delivery.error = error;
      });
    }));
    return snapshot(id, owner, input);
  }
  route('post','/instructions',submitInstruction);
  return { tick, watch, async recoverEdits() {
    for(const item of ports.collaboration.editedConversations()){
      const context=ports.store.get(item.task,item.owner);
      const sessions=(context?.executions || []).filter(e=>e.kind==='session'&&taskRootsEqual(e.executionRoot,item.root)).map(e=>ports.sessionById(e.id,item.owner)).filter((s):s is Session=>Boolean(s&&!s.archivedAt));
      if(sessions.length)await finishGroupEdit(item.task,item.owner,item.root,sessions);
    }
  }, recover() {
    for (const item of ports.collaboration.pendingRounds()) {
      const role = ports.roleForRecovery?.(item.owner); if (role) watch(item.task, item.owner, item.root, role);
    }
    for (const item of ports.collaboration.pendingActivities()) {
      const role=ports.roleForRecovery?.(item.owner);if(role)watch(item.task,item.owner,item.root,role);
    }
  } };
}
