/** DSH dialogue domain. Native delivery, dependency scheduling and execution stay in TeamWork. */
import type { Session } from '../workbench/types.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import type { TeamActivity, TeamTurn } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import type { DialogueControl, DialoguePlan, DialogueRequest } from './groupDialogueTypes.js';
import type { MemberResponsibility } from './groupParticipationTypes.js';
import type { ParticipationItem } from './groupParticipationTypes.js';
import { identifyMember } from './teamAgreement.js';
import { normalizeChatUpdate, pendingReceptionRepair, queueChatRepair } from './groupChatProtocol.js';
import { groupExecutionCompletionIssue } from './groupExecutionContract.js';
import { scheduleObligations, synchronizeObligations, retryObligations, prepareResponseExecution, applyResponseExecution, responseExecutionSource, reconcileResponseFeedback } from './groupResponseObligations.js';
import { contributionReady, contributionState, contributionWaitsForUser } from './groupContributions.js';
import { setContributionGate } from './groupContributionControl.js';

const pOf = (a: TeamActivity) => a.work!.conversation!.participation!;
const dOf = (a: TeamActivity) => pOf(a).dialogue!;
const active = (a: TeamActivity, i: TeamWorkItem) => a.turns.some(t => t.workItemId === i.id && (t.state === 'sent' || t.state === 'invited' && t.submittedAt));
const pending = (i: TeamWorkItem) => !i.superseded && (i.state === 'waiting' || i.state === 'running');
type Accept = (a: TeamActivity, t: TeamTurn, raw: string, plan?: boolean) => { text: string; issue?: string };
type ObjectValue = Record<string, unknown>;
function object(v: unknown): ObjectValue { if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('协作安排需要对象'); return v as ObjectValue; }
function names(a: TeamActivity, v: unknown): string[] {
  if (!Array.isArray(v) || v.length > a.members.length) throw Error('请使用真实成员列表');
  return [...new Set(v.map(name => identifyMember(a,name)))];
}
function short(v: unknown, max = 4000) { if (typeof v !== 'string' || !v.trim() || v.length > max) throw Error('请提供明确且适量的约定文字'); return v.trim(); }
function replace<T extends object>(target:T,source:T) { for(const key of Object.keys(target) as Array<keyof T>) if(!(key in source)) delete target[key];return Object.assign(target,source); }

export function initializeDialogue(a: TeamActivity, addressed: string[], epoch: number, busy: (id: string) => boolean) {
  const p = pOf(a), root = a.work!.items.find(i => i.roomMessage)!;
  p.schemaVersion = 3; p.phase = 'speak'; delete p.admission;
  p.dialogue = { initialized:false, cycle:0, cycleItems:[], seenReplies:[], repairs:0, blockedItems:[] };
  const pool = a.members.filter(m => addressed.includes(m.sessionId));
  const receiver = pool.find(m => !busy(m.sessionId)) || pool[0];
  root.sessionId = receiver.sessionId; root.purpose = '理解本条用户消息并直接给出本人的实际回应；按需登记协作。';
  root.participation = { phase:'speak', generation:0, eventId:a.id, reception:true };
  a.work!.coordinatorId = receiver.sessionId; p.epoch = epoch;
  a.work!.items = a.work!.items.filter(i => !i.participation?.admission);
}

export function parseDialoguePlan(a: TeamActivity, raw: unknown): DialoguePlan {
  const v = object(Array.isArray(raw) ? {steps:raw} : raw);
  if (Object.keys(v).some(k => !['steps','repeat'].includes(k)) || !Array.isArray(v.steps) || !v.steps.length || v.steps.length > 8) throw Error('请提供1至8个实际协作步骤');
  const steps = v.steps.map(value => {
    const s = object(value);
    if (typeof s.key !== 'string' || !/^[\w.-]{1,60}$/.test(s.key)) throw Error('协作步骤需要稳定且唯一的短标识');
    if (s.responsibility !== undefined && typeof s.responsibility !== 'boolean') throw Error('步骤的本人责任关联格式无效');
    // The established handoff validator checks permissions, keys, dependencies and execution contracts atomically.
    return { ...s, member:identifyMember(a,s.member), task:short(s.task) } as DialogueRequest;
  });
  if (new Set(steps.map(s=>s.key)).size !== steps.length) throw Error('协作步骤标识不能重复');
  let repeat: DialoguePlan['repeat'];
  if (v.repeat !== undefined) {
    const r = object(v.repeat);
    if (Object.keys(r).some(k => !['policy','count'].includes(k)) || !['exact','minimum','maximum','goal'].includes(String(r.policy))) throw Error('重复条件须对应用户的数量或目标约定');
    if (r.policy !== 'goal' && (!Number.isSafeInteger(r.count) || Number(r.count) < 1 || Number(r.count) > 1000)) throw Error('请提供用户约定的有效次数');
    if (r.policy === 'goal' && r.count !== undefined) throw Error('目标驱动重复不预设次数');
    repeat = { policy:r.policy as NonNullable<DialoguePlan['repeat']>['policy'], ...(r.count === undefined ? {} : {count:Number(r.count)}) };
  }
  return { steps, ...(repeat ? {repeat} : {}) };
}

function cycleRequests(plan: DialoguePlan, cycle: number, revision: number, previous: string[] = []) {
  const mapped = new Map(plan.steps.map((s,index) => [s.key,`plan-${revision}.cycle-${cycle}.step-${index+1}`]));
  return plan.steps.map(s => ({ ...s, key:mapped.get(s.key)!,
    after:[...new Set([...(s.after || []).map(id => mapped.get(id) || id), ...previous])],
    ...(s.verifies ? {verifies:s.verifies.map(id => mapped.get(id) || id)} : {}) }));
}

export function installDialoguePlan(a: TeamActivity, turn: TeamTurn, plan: DialoguePlan, accept: Accept, cycle = 1, previous: string[] = []) {
  const d = dOf(a), revision = cycle === 1 ? (d.planRevision || 0) + 1 : d.planRevision || 1;
  const requests = cycleRequests(plan,cycle,revision,previous);
  const result = accept(a,turn,`[登记用户协作步骤]<team_update>${JSON.stringify({requests,done:true})}</team_update>`,true);
  if (result.issue) throw Error(result.issue);
  d.planRevision = revision; d.planTurnId = turn.id;
  d.plan = plan; d.cycle = cycle; d.planFinished = false; delete d.cycleDecision; delete d.checkpointId;
  d.cycleItems = requests.map(request => a.work!.items.find(i => i.key === request.key)!.id);
  const jobs=d.cycleItems.map(id=>a.work!.items.find(i=>i.id===id)!);
  connectDialogueExecution(a,turn,jobs);
  for (const request of requests.filter(s=>s.responsibility))
    if(!pOf(a).obligations?.some(o=>o.sessionId===request.member))throw Error('步骤关联的本人责任尚未登记，请按用户要求先声明 responsibilities');
  for (const obligation of pOf(a).obligations || []) {
    if(['satisfied','cancelled'].includes(obligation.state))continue;
    if(pOf(a).schemaVersion>=5) {
      const related=requests.filter(r=>r.responsibility&&r.member===obligation.sessionId).map(r=>jobs.find(i=>i.key===r.key)!)
        .filter(job=>!obligation.contributionIds?.some(id=>a.work!.items.find(i=>i.id===id)?.participation?.executionItemIds?.includes(job.id)));
      for(const job of related)job.participation={phase:'speak',generation:pOf(a).generation,eventId:pOf(a).eventId,
        obligationId:obligation.id,contributionKey:job.key,requirements:[job.access==='execute'?'execution':'response']};
      obligation.contributionIds=[...new Set([...(obligation.contributionIds || []),...related.map(i=>i.id)])];
      continue;
    }
    const explicit=requests.find(s=>s.responsibility && s.member===obligation.sessionId);
    const job=explicit ? jobs.find(i=>i.key===explicit.key) : !obligation.itemId ? jobs.find(i=>i.sessionId===obligation.sessionId) : undefined;
    if(!job)continue;
    if(obligation.itemId && obligation.itemId!==turn.workItemId && obligation.itemId!==job.id)throw Error('本人责任已有待办，不重复建立；请依赖实际责任工作项');
    const previous=a.work!.items.find(i=>i.id===obligation.itemId && i.id!==job.id);
    if(previous?.participation?.obligationId===obligation.id)delete previous.participation.obligationId;
    obligation.itemId=job.id;
    job.participation={phase:'speak',generation:pOf(a).generation,eventId:pOf(a).eventId,obligationId:obligation.id};
    if(job.access==='execute')obligation.executionItemIds=[...new Set([...(obligation.executionItemIds || []),job.id,...jobs.filter(i=>i.executionContract?.verifies.includes(job.id)).map(i=>i.id)])];
  }
}

function connectDialogueExecution(a:TeamActivity,turn:TeamTurn,jobs:TeamWorkItem[]) {
  if(pOf(a).schemaVersion<5 || !jobs.length || jobs.some(i=>i.access!=='execute'))return;
  const handoff=a.work!.items.find(i=>i.id===turn.workItemId);
  const source=handoff&&responseExecutionSource(a,handoff,a.work!.items);
  if(!source?.participation?.contributionKey || !source.participation.requirements?.includes('execution') || source.participation.executionItemIds?.length)return;
  const link=prepareResponseExecution(a,handoff!,a.work!.items,jobs);
  if(link)applyResponseExecution(a,link);
}

export function addDialogueReply(a: TeamActivity, member: string, purpose: string, flags: Partial<ParticipationItem> = {}) {
  const p = pOf(a), id = `${a.id}:dialogue:${a.work!.items.length}`;
  const item: TeamWorkItem = { id,key:`dialogue-${a.work!.items.length}`,sessionId:member,instructionId:a.id,purpose,
    kind:'work',access:'reply',scope:[],after:[],state:'waiting',
    participation:{phase:'speak',generation:p.generation,eventId:p.eventId,...flags} };
  a.work!.items.push(item); return item;
}

/** A real semantic problem goes back to a model. Never turn an error code into a fake member message. */
export function dialogueFeedback(a: TeamActivity, member: string, reason: string, itemId?: string) {
  const d = dOf(a);
  const source=a.work!.items.find(i=>i.id===itemId);
  const feedbackFor=source?.participation?.feedbackFor || itemId;
  if (itemId && !d.blockedItems.some(i => i.id === itemId)) d.blockedItems.push({id:itemId,reason});
  if (a.work!.items.some(i => i.sessionId === member && i.participation?.feedback === reason&&i.participation.feedbackFor===feedbackFor)) return;
  d.problem = reason;
  if (a.work!.items.filter(i => i.sessionId === member && i.participation?.feedback).length >= 2) return;
  d.repairs++;
  addDialogueReply(a,member,'依据真实限制调整安排，或向用户说明可行办法。',{feedback:reason,...(feedbackFor?{feedbackFor}:{}),reception:!d.initialized});
}

/** Validate on a copy. Public text is accepted separately; invalid plans acquire no execution authority. */
export function publicDialogueText(raw: string) {
  let text = raw.replace(/<team_update>[\s\S]*?<\/team_update>/g,'').trim();
  // An internal JSON-only response is never a member's public prose. Ordinary
  // user-requested JSON data without protocol keys remains normal content.
  try { const v=JSON.parse(text);if(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).some(k=>['dialogue','room','responsibilities','requests','decision','issues'].includes(k))) text=''; } catch { /* Plain member prose. */ }
  return text;
}

export function consumeDialogueReply(a: TeamActivity, turn: TeamTurn, item: TeamWorkItem, raw: string, accept: Accept) {
  let text = publicDialogueText(raw);
  const markers = [...raw.matchAll(/<team_update>\s*([\s\S]*?)\s*<\/team_update>/g)];
  if (item.access === 'execute') return accept(a,turn,raw);
  try {
    if (markers.length > 1) throw Error('一次回复请合并为一个协作交接');
    let update = markers.length ? object(JSON.parse(markers[0][1])) : {};
    if (pOf(a).schemaVersion >= 4) update = normalizeChatUpdate(update);
    if (Object.keys(update).some(k => !['dialogue','requests','done','question','responsibilities',...(pOf(a).schemaVersion >= 4 ? ['result'] : [])].includes(k))) throw Error('新群聊使用通用 dialogue / requests 协议，不提交场景专用 room 或 agreement');
    const v = {...(update.dialogue === undefined ? {} : object(update.dialogue))};
    // Some providers put a conversational answer inside the optional reply
    // envelope. Recover only that plain text form. Coordination and execution
    // envelopes still have to pass their own validators.
    if (!text && pOf(a).schemaVersion >= 5 && item.participation?.optional && v.participation === 'reply'
      && typeof v.content === 'string' && Object.keys(v).every(key => key === 'participation' || key === 'content')
      && Object.keys(update).every(key => key === 'dialogue')) {
      const content = v.content.trim();
      if (content && !/<\/?team_update\b/iu.test(content)) {
        text = publicDialogueText(content);
        if (text) {
          delete v.content;
          delete v.participation;
        }
      }
    }

    // Normalize the two documented admission envelope shapes. This only moves
    // explicit model data; it never infers intent or permissions from words.
    if(update.responsibilities !== undefined){
      if(v.responsibilities !== undefined && JSON.stringify(v.responsibilities)!==JSON.stringify(update.responsibilities))throw Error('同一次交接的本人责任声明不一致');
      v.responsibilities=update.responsibilities;
    }
    if (Object.keys(v).some(k => !['constraints','scopeMembers','responsibilities','plan','controls','hold','question','invite','participation','blocked','cycleDecision',...(pOf(a).schemaVersion>=5?['quiet','watch']:[])].includes(k))) throw Error('协作交接包含未知字段');
    if (item.participation?.reception && update.dialogue === undefined && update.responsibilities === undefined) throw Error('请附本次语义理解 dialogue；简单交流使用空对象即可');
    const copy = structuredClone(a), t = copy.turns.find(t => t.id === turn.id) || turn;
    const job = copy.work!.items.find(i => i.id === item.id)!, p = pOf(copy), d = dOf(copy);
    job.participation ||= {phase:'speak',generation:p.generation,eventId:p.eventId};
    const reception = Boolean(job.participation?.reception);
    // A later model often echoes admission metadata from its native history.
    // These fields have no user-origin authority here. Ignore the declaration,
    // retain the actual contribution, and keep the saved user constraints.
    if (!reception) for (const key of ['constraints','scopeMembers','responsibilities','controls','hold']) delete v[key];
    // An assigned step is already part of the accepted plan. Echoing that plan
    // in its receipt cannot replace it or invalidate the member's real answer.
    // Explicit user revisions enter through a new reception/control transaction.
    if (!reception && d.plan && !d.planFinished) delete v.plan;
    if (v.constraints !== undefined) d.constraints = short(v.constraints);
    if (v.scopeMembers !== undefined) { p.scope = 'addressed'; p.scopeMembers = names(copy,v.scopeMembers); if (!p.scopeMembers.length) throw Error('限定回应对象不能为空'); }
    if (v.responsibilities !== undefined) {
      if (!Array.isArray(v.responsibilities) || v.responsibilities.length > copy.members.length) throw Error('请按实际用户要求登记成员责任');
      const responsibilities: MemberResponsibility[] = v.responsibilities.map(value => {
        const r = object(value);
        if (Object.keys(r).some(k => !['member','requirements','independent'].includes(k)) || !Array.isArray(r.requirements) || !r.requirements.length
          || r.requirements.some(v => !['response','research','execution'].includes(String(v))) || typeof r.independent !== 'boolean') throw Error('本人责任需声明实际要求与独立性');
        return {sessionId:identifyMember(copy,r.member),requirements:[...new Set(r.requirements)] as MemberResponsibility['requirements'],independent:r.independent};
      });
      if (new Set(responsibilities.map(r => r.sessionId)).size !== responsibilities.length) throw Error('本人责任不能重复登记');
      if (p.scope === 'addressed' && responsibilities.some(r => !p.scopeMembers!.includes(r.sessionId))) throw Error('本人责任不能越过用户限定的成员');
      p.required = responsibilities.map(r => r.sessionId);
      p.admission = {version:1,itemId:job.id,state:'applied',responsibilities};
      const own = synchronizeObligations(copy).find(o => o.sessionId === turn.sessionId);
      // Only an actual response counts; a reception/plan cannot satisfy real investigation.
      if (own && text && own.requirements?.length === 1 && own.requirements[0] === 'response') {
        job.participation!.obligationId = own.id; own.itemId = job.id;
      }
    }
    if (v.controls !== undefined) {
      d.controls = parseDialogueControls(copy,v.controls);
      d.controlsApplied = false;
      delete d.controlEffects;
    }
    let participation = v.participation;
    if (participation !== undefined && !['pass','defer'].includes(String(participation))) throw Error('不参与时使用 pass 或 defer');
    // Public prose is an actual contribution, even when a model also echoes a
    // stale optional-participation flag. Empty required replies still fail.
    if (text) participation = undefined;
    if (participation && (text || job.participation?.obligationId || !job.participation?.optional || v.plan || update.requests)) throw Error('实际责任不能通过沉默免除；有正文时直接发表');
    if (v.cycleDecision !== undefined) {
      if (!job.participation?.checkpoint || !['continue','stop'].includes(String(v.cycleDecision))) throw Error('重复步骤判断仅用于当前协作检查点');
      d.cycleDecision = v.cycleDecision as 'continue'|'stop';
    }
    if (job.participation?.checkpoint && !v.cycleDecision) throw Error('请根据用户目标决定继续或结束重复步骤');
    if (v.plan !== undefined && update.requests !== undefined) throw Error('同一批工作请使用 plan 或 requests 之一');
    if (v.plan !== undefined) {
      if (d.plan && !d.planFinished) throw Error('已有协作计划进行中，请通过用户调整接续，不重复创建');
      const plan = parseDialoguePlan(copy,v.plan);
      // cycleRequests namespaces proposal keys for repetition, but must not
      // hide collisions with contributions already accepted under those keys.
      // Compare identities, never task wording. Legitimate new collaboration
      // and explicit replacements still use the established contract validator.
      const existing = p.schemaVersion >= 5 && !reception ? plan.steps.find(s=>!s.replaces && copy.work!.items.some(i=>
        !i.superseded && i.participation?.contributionKey && (i.key===s.key || i.participation.contributionKey===s.key))) : undefined;
      if (existing) throw Error(`协作步骤标识 ${existing.key} 已对应已登记贡献，不能通过新计划重复创建或改派；后续工作由宿主继续派发，依赖请引用实际工作ID。确需修改时使用明确的替换合同；原交接没有新增工作则返回空对象。`);
      installDialoguePlan(copy,t,plan,accept);
    } else {
      const core = {requests:update.requests || [],done:true,...(update.result ? {result:update.result} : {})};
      const result = accept(copy,t,`${text || '[成员未公开发言]'}<team_update>${JSON.stringify(core)}</team_update>`);
      if (result.issue) throw Error(result.issue);
    }
    if (v.watch !== undefined) {
      const authors=names(copy,v.watch);
      job.participation.watchAuthors=authors.filter(id=>id!==job.sessionId&&p.addressed.includes(id));
      if (v.quiet===undefined) v.quiet=false;
    }
    if (v.quiet !== undefined) {
      if(typeof v.quiet!=='boolean')throw Error('是否暂离自发接话需要布尔值');
      // This member controls only its unsolicited attention in this exchange.
      // Required contributions, tools and peer/user invitations keep their own
      // identities and gates. Prose is still published, unlike a silent pass.
      p.quietMembers=(p.quietMembers || []).filter(id=>id!==job.sessionId);
      if(v.quiet) {
        p.quietMembers.push(job.sessionId);
        for(const pending of copy.work!.items)if(pending.id!==job.id&&pending.sessionId===job.sessionId
          &&pending.state==='waiting'&&pending.participation?.optional)pending.state='cancelled';
      }
    }
    if (v.invite !== undefined) {
      const peers=names(copy,v.invite);
      if(p.schemaVersion>=5) {
        if(text)job.participation.invitedPeers=peers.filter(id=>id!==job.sessionId&&p.addressed.includes(id));
      } else p.nominees=peers;
    }
    if (participation) {
      job.participation!.phase = 'observe'; job.participation!.proposal = {decision:participation as 'pass'|'defer'};
    }
    if (v.blocked !== undefined) {
      if (!text) throw Error('请向用户说明实际阻塞原因');
      job.participation ||= {phase:'speak',generation:p.generation,eventId:p.eventId};
      job.participation.blocked = short(v.blocked);
      const own = p.obligations?.find(o => o.id === job.participation!.obligationId);
      if (own) { own.state = 'failed'; own.reason = job.participation.blocked; }
    }
    const question = v.question ?? update.question;
    if (question !== undefined) {
      if (!text) throw Error('请在公开回复中向用户提出需要补充的问题');
      copy.work!.question = short(question); copy.work!.dispatchState = 'paused'; copy.work!.pauseReason = 'decision'; copy.state = 'paused';
    }
    if (v.hold !== undefined && typeof v.hold !== 'boolean') throw Error('等待条件格式无效');
    if (v.hold) { copy.work!.dispatchState = 'ready'; copy.state = 'ready'; }
    if (!text && !participation && !job.participation?.checkpoint) throw Error('请提供真实回复或明确选择不参与');
    d.initialized = true; delete d.problem;
    job.state = 'done'; job.resultTurnId = turn.id;
    if (job.roomMessage) delete job.roomMessage.muted;
    // The initial addressee list limits spontaneous replies. Accepted plan
    // steps have their own concrete assignees (e.g. a later user starts a plan
    // that A prepared for B); their real results must remain visible.
    const permitted = p.scope !== 'addressed' || p.scopeMembers!.includes(turn.sessionId) || d.cycleItems.includes(job.id);
    if (!permitted) {
      job.participation!.phase='observe'; if(job.roomMessage)job.roomMessage.muted=true;
      if(reception && !d.plan && !p.required.length) for(const id of p.scopeMembers!) addDialogueReply(copy,id,'用户限定由你本人回应本条消息。',{optional:true});
    }
    copy.work!.conversation!.applied = true;
    // Dispatch holds references to work, turns and items while accepting a receipt.
    // Commit atomically without invalidating those references.
    commitDialogueCopy(a,copy);
    return {text:permitted?text:''};
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (pOf(a).schemaVersion >= 4) {
      item.state='done'; item.resultTurnId=turn.id;
      item.participation ||= {phase:'speak',generation:pOf(a).generation,eventId:pOf(a).eventId};
      if (text) queueChatRepair(a,turn,item,raw,reason);
      else { item.participation!.handoffIssue=reason; dOf(a).problem=reason; }
      return {text};
    }
    // Preserve actual prose while refusing the whole invalid execution proposal.
    item.state = 'done'; item.resultTurnId = turn.id;
    item.participation ||= {phase:'speak',generation:pOf(a).generation,eventId:pOf(a).eventId};
    item.participation.handoffIssue = reason;
    if (!text) item.participation.phase = 'observe';
    dialogueFeedback(a,turn.sessionId,reason);
    return {text};
  }
}

export function dialogueReady(a: TeamActivity, occupied: (id:string)=>boolean) {
  const p = pOf(a), d = dOf(a);
  if (p.phase === 'superseded') return [];
  const used = new Set(a.turns.filter(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt).map(t => t.sessionId));
  const paused = a.work!.dispatchState !== 'running';
  const receivingControl = Boolean(d.controls?.length && !d.controlsApplied) || pendingReceptionRepair(a);
  return a.work!.items.filter(i => {
    // One user message may both amend existing work and add a new question.
    // Apply its control transaction before any public contribution observes it.
    if (receivingControl && !i.participation?.chatRepair) return false;
    if (i.state !== 'waiting' || i.superseded || used.has(i.sessionId) || occupied(i.sessionId) || active(a,i)
      || a.turns.some(t => t.workItemId === i.id && t.state === 'blocked') || d.blockedItems.some(b => b.id === i.id)) return false;
    const preparation = d.holdPlans && a.work!.dispatchState === 'ready' && i.access === 'reply'
      && i.participation?.phase === 'speak' && !d.cycleItems.includes(i.id);
    if (paused && !preparation && !i.participation?.feedback && !i.participation?.chatRepair) return false;
    const assigned=p.admission?.responsibilities.find(r=>r.sessionId===i.sessionId&&i.participation?.obligationId);
    if(p.schemaVersion>=5?contributionWaitsForUser(a,i):d.holdPlans&&assigned?.awaitUser)return false;
    if(p.schemaVersion<5&&assigned?.after?.some(id=>!p.obligations?.some(o=>o.sessionId===id&&o.state==='satisfied')))return false;
    if (!i.after.every(id => p.schemaVersion>=5 && (!i.requestDependencies || i.requestDependencies.includes(id)) ? contributionReady(a,id)
      : a.work!.items.some(dep => dep.id === id && dep.state === 'done' && !dep.participation?.handoffIssue && !dep.participation?.blocked))) return false;
    used.add(i.sessionId); return true;
  });
}

export function closeDialogueOptional(a: TeamActivity) {
  const p = pOf(a); p.optionalClosed = true;
  for (const item of a.work!.items) if (item.participation?.optional && pending(item)) {
    item.superseded = true; if (item.state === 'waiting') item.state = 'cancelled';
  }
}

export function resumeDialogue(a: TeamActivity, retry: boolean, selected?: ReadonlySet<string>) {
  const p = pOf(a), d = dOf(a);
  if (p.phase === 'superseded') return false;
  if(p.schemaVersion>=5&&p.completion?.outcome==='budget') {
    const published=a.turns.filter(t=>t.state==='done'&&t.reply?.text&&a.work!.items.find(i=>i.id===t.workItemId)?.participation?.phase!=='observe').length;
    p.limits.replies=Math.max(p.limits.replies,published+12);
    p.limits.calls=Math.max(p.limits.calls,a.metrics.calls+24);
    a.work!.safetyBudget=Math.max(a.work!.safetyBudget || 0,p.limits.calls);
    if(!selected)delete p.optionalClosed;
  }
  if(p.schemaVersion>=5 && d.planTurnId) {
    const owner=a.turns.find(t=>t.id===d.planTurnId);
    if(owner)connectDialogueExecution(a,owner,d.cycleItems.map(id=>a.work!.items.find(i=>i.id===id)!).filter(Boolean));
    synchronizeObligations(a);
  }
  if (retry) retryObligations(a);
  else if(p.schemaVersion>=5) {
    // A user continuing after a resolved planning/capability blocker should
    // reopen the unfinished handoff, not merely toggle a flag and stop again.
    // Execution and uncertain native inputs always retain their replay gates.
    for(const obligation of p.obligations || [])if(obligation.state==='failed'&&!obligation.executionItemIds?.length) {
      const failed=workFailedContributions(a,obligation.contributionIds || []).filter(i=>!selected||selected.has(i.id));
      if(failed.length && failed.every(i=>i.access==='reply'&&!i.participation?.executionItemIds?.length
        && !a.turns.some(t=>t.workItemId===i.id&&(t.state==='sent'||t.state==='invited'&&t.submittedAt
          ||t.state==='blocked'&&t.submittedAt&&(!t.nativeOutcome||t.nativeOutcome==='unknown')))))
        retryObligations(a,obligation.sessionId,selected);
    }
  }
  if (retry && !a.work!.items.some(pending) && !a.turns.some(t=>t.state==='blocked') && (!d.initialized || d.problem))
    addDialogueReply(a,a.work!.coordinatorId,'按用户明确重试要求重新理解并回应，保留已有真实结果。',{reception:!d.initialized,...(d.problem ? {feedback:d.problem} : {})});
  if(selected) {
    const selectedBlocker=d.blockedItems.some(b=>selected.has(b.id));
    d.blockedItems=d.blockedItems.filter(b=>!selected.has(b.id));
    if(selectedBlocker&&!d.blockedItems.length)delete d.problem;
    setContributionGate(a,selected,'released');
  } else {
    d.blockedItems = []; delete d.problem; delete d.holdPlans;
    if(p.schemaVersion>=5)setContributionGate(a,new Set(a.work!.items.map(i=>i.id)),'released');
  }
  d.repairs = 0; delete p.completion;
  p.phase = 'speak'; a.work!.dispatchState = 'running'; delete a.work!.pauseReason; delete a.work!.question;
  a.state = 'running'; delete a.finishedAt; delete a.note;
  if(p.schemaVersion>=5)for(const turn of a.turns.filter(t=>t.state==='blocked'&&t.nativeOutcome==='completed'&&(!selected||selected.has(t.workItemId || '')))) {
    const item=a.work!.items.find(i=>i.id===turn.workItemId);
    if(item?.access==='execute'&&turn.reply?.text)queueChatRepair(a,turn,item,turn.reply.text,turn.reason || '实际执行结果待校验',true);
  }
  return true;
}

function workFailedContributions(a:TeamActivity,ids:string[]) {
  return ids.map(id=>a.work!.items.find(i=>i.id===id)).filter((i):i is TeamWorkItem=>Boolean(i&&!i.superseded&&contributionState(a,i)==='failed'));
}

export function reconcileDialogue(a: TeamActivity, sessions: Session[], root: string, accept: Accept) {
  const p = pOf(a), d = dOf(a), work = a.work!;
  if (p.phase === 'superseded') return;
  // Keep terminal native failures inspectable/retryable; they are not a vote to remain silent.
  for (const t of a.turns.filter(t => t.state === 'blocked')) {
    const item = work.items.find(i => i.id === t.workItemId);
    // Native execution has ended even if its result envelope was rejected.
    // Keep the blocked receipt and missing result: done here is not acceptance.
    // This also reconciles persisted V5 work created before this distinction.
    if (p.schemaVersion>=5 && item?.access==='execute' && t.nativeOutcome==='completed') {
      item.state='done';item.resultTurnId=t.id;
    }
    if (item?.participation) item.participation.failure = t.reason || '成员调用未完成';
  }
  const obligations = synchronizeObligations(a);
  const resolvedFeedback=reconcileResponseFeedback(a);
  if (d.initialized) scheduleObligations(a);
  for (const obligation of obligations.filter(o=>o.state==='failed' && !o.executionItemIds?.length)) {
    const source = p.schemaVersion>=5 ? work.items.find(i=>obligation.contributionIds?.includes(i.id)&&contributionState(a,i)==='failed')
      : work.items.find(i=>i.id===obligation.itemId);
    if (source?.state==='done' && !source.participation?.blocked && !source.participation?.handoffIssue
      && !work.items.some(i=>i.participation?.chatRepair?.itemId===source.id&&pending(i))
      && !source.participation?.executionItemIds?.length
      && !a.turns.some(t=>t.workItemId===source.id&&t.state==='blocked')
      && !d.blockedItems.some(b=>b.id===source.id))
      dialogueFeedback(a,obligation.sessionId,obligation.reason || '本人责任尚未完成，请说明缺少什么材料或能力，不能声称已经完成。',source.id);
  }
  const inflight = a.turns.some(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt);
  const incompleteJobs=work.items.filter(i=>!i.superseded&&i.state==='done'&&i.executionResult?.status&&i.executionResult.status!=='passed');
  const blockedIds = new Set([...d.blockedItems.map(b=>b.id),...a.turns.filter(t=>t.state==='blocked').map(t=>t.workItemId),...work.items.filter(i=>!i.superseded&&(i.participation?.handoffIssue || i.participation?.blocked || p.schemaVersion>=5&&i.participation?.contributionKey&&contributionState(a,i)==='failed')).map(i=>i.id),...incompleteJobs.map(i=>i.id)]);
  let grew = true;
  while (grew) { grew=false;for (const i of work.items) if (!blockedIds.has(i.id) && i.after.some(id=>blockedIds.has(id)&&!(p.schemaVersion>=5&&contributionReady(a,id)))) {blockedIds.add(i.id);grew=true;} }
  const current = work.items.filter(i=>pending(i)&&!blockedIds.has(i.id));
  const newReplies = a.turns.filter(t => t.state === 'done' && t.reply?.text && !d.seenReplies.includes(t.id)
    && !work.items.find(i => i.id === t.workItemId)?.superseded && work.items.find(i => i.id === t.workItemId)?.participation?.phase !== 'observe');
  // Withdrawn work is a disposition, not an outstanding failure or a success.
  // Reconcile this even after a prior interruption paused business dispatch.
  // Unknown native outcomes and unrelated engineering blockers still remain.
  const relevant=(id:string|undefined)=>!work.items.some(i=>i.id===id&&(i.superseded||i.state==='cancelled'));
  if(p.schemaVersion>=5 && obligations.some(o=>o.state==='cancelled') && obligations.every(o=>['cancelled','satisfied'].includes(o.state))
    && !work.items.some(pending) && !inflight && !a.turns.some(t=>t.state==='blocked'&&(!t.nativeOutcome||t.nativeOutcome==='unknown'))
    && !a.turns.some(t=>t.state==='blocked'&&relevant(t.workItemId)) && !d.problem
    && !d.blockedItems.some(b=>relevant(b.id)) && !d.coordinationIssues?.some(b=>relevant(b.itemId)) && !groupExecutionCompletionIssue(a,root)) {
    p.phase='quiet';a.state='completed';a.finishedAt ||= new Date().toISOString();
    p.completion={outcome:'cancelled',reason:'用户撤回的责任已结束；其余已完成结果保留，撤回项不计为成功'};
    a.note=p.completion.reason;return;
  }
  // A prohibition on starting project work is not itself an unfinished task.
  // Once discussion is done, a V5 preparation-only exchange can settle while
  // retaining that prohibition. Actual waiting contributions, plans, questions
  // and paused execution keep their existing gates; nothing is released here.
  const preparationFinished = p.schemaVersion>=5 && d.holdVersion===1 && work.dispatchState==='ready' && d.holdPlans
    && d.initialized && !d.plan && !work.question && !work.items.some(pending) && !inflight
    && obligations.every(o=>o.state==='satisfied'||o.state==='cancelled');
  // Recovered persisted feedback may have already paused the exchange. Allow
  // terminal reconciliation only: no pending work is resumed, no user hold,
  // question, budget or unrelated failure can be discharged by this success.
  const feedbackFinished=resolvedFeedback.has(p.completion?.reason || '')&&p.completion?.outcome==='incomplete'
    && work.dispatchState==='paused'&&work.pauseReason==='decision'&&!work.question&&!d.holdPlans
    && !d.problem&&!d.blockedItems.length&&!d.coordinationIssues?.length&&!work.items.some(pending)&&!inflight
    && !incompleteJobs.length&&!a.turns.some(t=>t.state==='blocked')
    && obligations.every(o=>o.state==='satisfied'||o.state==='cancelled');
  if (work.dispatchState !== 'running' && !preparationFinished && !feedbackFinished || d.controls?.length && !d.controlsApplied) return;
  if (a.state==='completed') return;
  if (current.length || inflight) return;
  if (d.problem) { a.state = 'blocked'; work.dispatchState = 'paused'; work.pauseReason = 'decision'; p.completion = {outcome:'incomplete',reason:d.problem}; a.note = d.problem; return; }
  const failure = a.turns.some(t => t.state === 'blocked' && !work.items.find(i=>i.id===t.workItemId)?.superseded) || obligations.some(o => o.state === 'failed') || d.blockedItems.length || incompleteJobs.length;
  if (failure) {
    a.state = 'blocked'; work.dispatchState = 'paused'; work.pauseReason = 'decision';
    a.note = d.blockedItems[0]?.reason || incompleteJobs[0]?.executionResult?.summary || obligations.find(o => o.state === 'failed')?.reason || a.turns.find(t => t.state === 'blocked')?.reason;
    p.completion = {outcome:'incomplete',reason:a.note || '部分工作尚未完成'}; return;
  }
  // A late valid answer cannot erase a previously reached safety budget. It
  // remains real public content, while the conversation waits for user choice.
  if(p.schemaVersion>=5&&p.completion?.outcome==='budget') {
    a.state='paused';work.dispatchState='paused';work.pauseReason='budget';
    a.note=p.completion.reason;delete a.finishedAt;return;
  }
  if (!d.initialized) { a.state='blocked';work.dispatchState='paused';work.pauseReason='decision';p.completion={outcome:'incomplete',reason:'成员尚未完成本次消息的理解与回应'};a.note=p.completion.reason;return; }
  if (d.plan && !d.planFinished && d.cycleItems.every(id => work.items.some(i => i.id === id && i.state === 'done'))) {
    const repeat = d.plan.repeat;
    const fixed = repeat?.policy === 'exact' || repeat?.policy === 'minimum' && d.cycle < repeat.count!;
    const upperReached = repeat && ['exact','maximum'].includes(repeat.policy) && d.cycle >= repeat.count!;
    if (repeat && !upperReached && (fixed || d.cycleDecision === 'continue')) {
      const turn = a.turns.find(t => t.id === d.planTurnId)!;
      try { installDialoguePlan(a,turn,d.plan,accept,d.cycle+1,d.cycleItems); }
      catch (error) { dialogueFeedback(a,turn.sessionId,error instanceof Error ? error.message : String(error)); }
      return;
    }
    if (repeat && !upperReached && !d.cycleDecision) {
      const member = sessions.some(s => s.id === work.coordinatorId) ? work.coordinatorId : a.members[0].sessionId;
      d.checkpointId = addDialogueReply(a,member,'根据本次用户约定判断是否继续重复已完成的协作步骤。',{checkpoint:true}).id; return;
    }
    d.planFinished = true;
  }
  // Coalesce actual publications. Each peer directly answers or passes once for
  // the new batch; there is no winner ranking, proposal call or mandatory review.
  if (newReplies.length && !p.optionalClosed && !d.plan && !obligations.length) {
    const authors = new Set(newReplies.map(t => t.sessionId));
    d.seenReplies.push(...newReplies.map(t => t.id)); p.generation++; p.eventId = newReplies.at(-1)!.reply!.id;
    const allowed = p.nominees.length ? p.nominees : p.scope === 'addressed' ? p.scopeMembers || [] : a.members.map(m => m.sessionId);
    p.nominees = [];
    for (const id of allowed) if (!authors.has(id) && sessions.some(s => s.id === id))
      addDialogueReply(a,id,'阅读本批真实公开消息；有具体必要贡献则直接回应，否则选择不参与。',{optional:true});
    if (work.items.some(pending)) return;
  }
  d.seenReplies.push(...newReplies.filter(t => !d.seenReplies.includes(t.id)).map(t => t.id));
  const issue = groupExecutionCompletionIssue(a,root);
  if (issue) { a.state='blocked';work.dispatchState='paused';work.pauseReason='decision';a.note=issue;p.completion={outcome:'incomplete',reason:issue};return; }
  p.replies = a.turns.filter(t => t.state === 'done' && t.reply?.text && work.items.find(i => i.id === t.workItemId)?.participation?.phase !== 'observe').length;
  p.phase='quiet'; a.state='completed';a.finishedAt=new Date().toISOString();
  const executed=work.items.some(i=>i.access==='execute'&&!i.superseded&&i.state==='done');
  const controlled = !p.replies && !obligations.length && Boolean(d.controlEffects?.length);
  p.completion = controlled
    ? {outcome:'control_applied', reason:'已更新原任务，请查看原任务进度'}
    : {outcome:executed?'execution_verified':obligations.length?'responses_collected':'answer_ready',reason:'本次交流已收束，等待新消息'};
  a.note=p.completion.reason;
}

/** Compact model context for cross-message control; history is never executable authority. */
export function dialogueContext(state: TaskCollaboration, except: string) {
  return (state.conversation?.exchanges || []).filter(a => a.id !== except && dOfSafe(a) && a.state !== 'completed')
    .map(a => ({id:a.id,goal:a.goal,state:a.state,revision:a.controlRevision || 0,constraints:dOf(a).constraints,plan:dOf(a).plan,cycle:dOf(a).cycle,question:a.work!.question,responses:pOf(a).obligations?.filter(o=>!['satisfied','cancelled'].includes(o.state)).map(o=>({id:o.id,member:o.sessionId,state:o.state,requirements:o.requirements,contributions:o.contributionIds,execution:o.executionItemIds,reason:o.reason})),
      work:a.work!.items.filter(i=>!i.superseded&&!i.participation?.chatRouting&&!i.participation?.chatRepair).slice(-16).map(i=>{
        const turn=a.turns.findLast(t=>t.workItemId===i.id);
        return {id:i.id,key:i.key,member:i.sessionId,task:i.purpose,state:i.state,after:i.after,access:i.access,obligation:i.participation?.obligationId,awaitUser:contributionWaitsForUser(a,i),execution:i.participation?.executionItemIds,workspaceAccess:i.workspaceAccess,executionContract:i.executionContract,result:i.executionResult,
          ...(i.participation?.coordinationIssue?{issue:i.participation.coordinationIssue}:{}),
          ...(turn?.nativeOutcome?{nativeOutcome:turn.nativeOutcome}:{}),
          ...(turn?.interruption?{interruption:turn.interruption}:{}),
          ...(i.access==='execute'&&turn?.nativeOutcome==='completed'&&!i.executionResult?{resultPending:true,issue:i.participation?.coordinationIssue || turn.reason}:{} )};
      })}));
}
const dOfSafe = (a: TeamActivity) => a.work?.conversation?.participation?.dialogue;

/** A rejected reference is an internal protocol issue, not a business outcome. */
export class DialogueReferenceError extends Error {}

export function dialogueControlReference(history:ReturnType<typeof dialogueContext>,reference:string) {
  const exchange=history.find(d=>d.id===reference);
  if(exchange)return {dialogue:exchange,kind:'exchange' as const};
  const response=history.find(d=>d.responses?.some(o=>o.id===reference));
  if(response)return {dialogue:response,kind:'response' as const};
  const contribution=history.find(d=>d.work.some(i=>i.id===reference)||d.responses?.some(o=>o.contributions?.includes(reference)));
  if(contribution)return {dialogue:contribution,kind:'contribution' as const};
  throw new DialogueReferenceError('控制目标不在本次历史协作快照中，请核对实际协作、本人责任或贡献ID；引用未解析不表示原工作已结束');
}

export function parseDialogueControls(a: TeamActivity, raw: unknown): DialogueControl[] {
      if (!Array.isArray(raw) || raw.length > 16) throw Error('协作控制列表无效');
      return raw.map(value => {
        const c = object(value);
        if (Object.keys(c).some(k => !['target','action','plan','constraints','responses','changes'].includes(k)) || !['pause','resume','finish','retry','revise','cancel-responses'].includes(String(c.action))) throw Error('协作控制无效');
        if ((c.plan !== undefined || c.constraints !== undefined) && c.action !== 'revise') throw Error('仅调整协作可提交新约定');
        if (c.responses !== undefined && (c.action !== 'cancel-responses' || !Array.isArray(c.responses) || !c.responses.length || c.responses.some(id => typeof id !== 'string'))) throw Error('撤回本人回应需要实际责任ID列表');
        let changes:DialogueControl['changes'];
        if(c.changes!==undefined){
          if(c.action!=='revise'||c.plan!==undefined||!Array.isArray(c.changes)||!c.changes.length||c.changes.length>16)throw Error('贡献调整须使用 revise.changes，不同时重建计划');
          changes=c.changes.map(raw=>{const edit=object(raw);
            if(Object.keys(edit).some(k=>!['item','member','task','cancel'].includes(k))||edit.cancel!==undefined&&typeof edit.cancel!=='boolean'
              ||edit.cancel===true&&(edit.member!==undefined||edit.task!==undefined)||edit.cancel!==true&&edit.member===undefined&&edit.task===undefined)throw Error('调整需引用实际贡献并明确改派、任务或撤回');
            return {item:short(edit.item,500),...(edit.member!==undefined?{member:identifyMember(a,edit.member)}:{}),...(edit.task!==undefined?{task:short(edit.task)}:{}),...(edit.cancel===true?{cancel:true}:{})};
          });
        }
        let target=short(c.target,300);
        if((a.work?.conversation?.participation?.schemaVersion || 0)>=5) {
          const history=a.work!.conversation!.dialogues || [];
          const reference=dialogueControlReference(history,target);
          if (reference.kind !== 'exchange' && c.action !== 'pause' && c.action !== 'resume') {
            const edit = changes?.length === 1 ? changes[0] : undefined;
            const item = reference.dialogue.work.find(work => work.id === target);
            // An exact text amendment has the same scope whether the model
            // names the parent exchange or that contribution as its target.
            if (reference.kind !== 'contribution' || c.action !== 'revise' || !edit?.task || edit.member || edit.cancel
              || c.constraints !== undefined || (edit.item !== target && edit.item !== item?.key)) {
              throw new DialogueReferenceError('仅可用贡献目标调整该贡献的文字或局部暂停、继续；其他控制须引用所属协作并声明调整范围');
            }
            edit.item = target;
            target = reference.dialogue.id;
          }
        }
        return {target,action:c.action as DialogueControl['action'],...(c.plan ? {plan:parseDialoguePlan(a,c.plan)} : {}),...(c.constraints ? {constraints:short(c.constraints)} : {}),...(c.responses ? {responses:c.responses as string[]} : {}),...(changes?{changes}:{})};
      });
}

export function commitDialogueCopy(a: TeamActivity, copy: TeamActivity) {
  const p=pOf(copy), d=dOf(copy);
    const oldWork = a.work!, oldP = pOf(a), oldD = dOf(a), oldItems = oldWork.items, oldTurns = a.turns;
    replace(oldD,d); replace(oldP,p); oldP.dialogue=oldD;
    replace(oldWork,copy.work!); oldWork.conversation!.participation=oldP;
    oldWork.items = copy.work!.items.map(value => { const old=oldItems.find(i=>i.id===value.id); return old ? replace(old,value) : value; });
    replace(a,copy); a.work=oldWork;
    a.turns=copy.turns.map(value => { const old=oldTurns.find(t=>t.id===value.id);return old?replace(old,value):value; });
}
