/** Third product iteration. Private semantic reception, independent member voices,
 * and the existing TeamWork execution engine share one durable ledger. */
import type { Session } from '../workbench/types.js';
import type { TeamActivity, TeamTurn } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import type { MemberResponsibility } from './groupParticipationTypes.js';
import { identifyMember } from './teamAgreement.js';
import { addDialogueReply, commitDialogueCopy, consumeDialogueReply, initializeDialogue, parseDialogueControls, reconcileDialogue } from './groupDialogue.js';
import { chatConstraints, chatJson, chatObject, queueChatRepair, privateChatDeliveryGuidance } from './groupChatProtocol.js';
import { synchronizeObligations, scheduleObligations } from './groupResponseObligations.js';
import { groupExecutionGuidance, groupExecutionHandoffGuidance } from './groupExecutionContract.js';
import { contributionGraph, parseContributionStages } from './groupContributions.js';
import { dialogueControlGuidance } from './groupDialoguePrompt.js';
import { groupChatAudience, publicationAttention, nextOpeningReader } from './groupChatAudience.js';
import { groupMemberPrompt } from './groupMemberPrompt.js';
import { groupReceptionPrompt } from './groupReceptionPrompt.js';

type Accept = Parameters<typeof consumeDialogueReply>[4];
const pOf = (a: TeamActivity) => a.work!.conversation!.participation!;
const pending = (i: TeamWorkItem) => !i.superseded && ['waiting','running'].includes(i.state);

export function initializeGroupChat(a: TeamActivity, addressed: string[], epoch: number, busy: (id:string)=>boolean, sequence: number) {
  initializeDialogue(a,addressed,epoch,busy);
  const p=pOf(a), root=a.work!.items.find(i=>i.roomMessage)!;
  const addressedMembers=a.members.filter(m=>addressed.includes(m.sessionId));
  const idle=addressedMembers.filter(m=>!busy(m.sessionId)), pool=idle.length?idle:addressedMembers;
  root.sessionId=pool[sequence % pool.length].sessionId;
  root.purpose='私有理解本条消息的真实收件范围与用户要求，不公开发言。';
  root.participation={phase:'observe',generation:0,eventId:a.id,chatRouting:true};
  p.schemaVersion=5; p.phase='admission';
  p.routing={members:[],exclusive:false,state:'pending'};
  p.admission={version:1,itemId:root.id,state:'pending',responsibilities:[]};
  a.work!.coordinatorId=root.sessionId;
}

function memberList(a:TeamActivity, value:unknown) {
  if(!Array.isArray(value) || value.length>a.members.length)throw Error('members 必须是当前真实成员列表');
  return [...new Set(value.map(v=>identifyMember(a,v)))];
}

function chatControls(a:TeamActivity,value:unknown) {
  // A model may echo descriptive constraints on a resume. They do not amend
  // the saved contract and must not invalidate an otherwise valid control.
  const normalized=Array.isArray(value)?value.map(raw=>{
    const c={...chatObject(raw)};
    if(c.action!=='revise')delete c.constraints;
    else if(c.constraints!==undefined)c.constraints=chatConstraints(c.constraints);
    return c;
  }):value;
  return parseDialogueControls(a,normalized);
}

export function consumeGroupChatRouting(a:TeamActivity,turn:TeamTurn,item:TeamWorkItem,raw:string):{text:string;issue?:string} {
  try {
    const envelope=chatJson(raw), v=envelope.dialogue===undefined?envelope:{...chatObject(envelope.dialogue),...envelope};
    const members=memberList(a,v.members ?? v.scopeMembers);
    const {addressed,schemaVersion}=pOf(a);
    if(members.some(id=>!addressed.includes(id)))throw Error('收件人不能超出用户在界面选择的成员范围');
    if(v.exclusive!==undefined && typeof v.exclusive!=='boolean')throw Error('exclusive 必须是布尔值');
    const exclusive=v.exclusive===true || v.scopeMembers!==undefined;
    // V5 can explicitly select nobody to answer. Public visibility and the
    // response audience are different facts; a background note still persists.
    if(exclusive&&!members.length&&pOf(a).schemaVersion<5)throw Error('限定收件人不能为空');
    if(v.hold!==undefined && typeof v.hold!=='boolean')throw Error('hold 必须是布尔值');
    const declared=v.responsibilities ?? [];
    if(!Array.isArray(declared)||declared.length>a.members.length)throw Error('responsibilities 必须对应实际用户要求');
    const deferredRecipients: string[] = [];
    const responsibilities:MemberResponsibility[]=declared.map(value=>{
      const r=typeof value==='string'?{member:value}:chatObject(value);
      const sessionId=identifyMember(a,r.member);
      const requirements=r.requirements ?? ['response'];
      if(!addressed.includes(sessionId)||!Array.isArray(requirements)||!requirements.length||requirements.some(x=>!['response','research','execution'].includes(String(x)))
        ||r.independent!==undefined&&typeof r.independent!=='boolean')throw Error('本人责任必须属于收件成员并声明实际工作要求');
      if(r.task!==undefined&&(typeof r.task!=='string'||!r.task.trim()||r.task.length>4000))throw Error('本人任务需要简明真实的文字');
      if(r.awaitUser!==undefined&&typeof r.awaitUser!=='boolean')throw Error('等待用户开始的状态需要布尔值');
      const after=r.after===undefined?[]:memberList(a,r.after);
      const stages=schemaVersion>=5?parseContributionStages(r.stages):undefined;
      if(!members.includes(sessionId)) {
        // A validated later reply can be absent from the initial wake-up list.
        // An explicit audience, a duty with tools, and an implicit role still require agreement.
        if(exclusive||!Array.isArray(r.requirements)||!requirements.every(kind=>kind==='response')
          ||!stages?.every(stage=>stage.requirements?.every(kind=>kind==='response')))
          throw Error('本人责任必须属于收件成员并声明实际工作要求');
        deferredRecipients.push(sessionId);
      }
      return {sessionId,requirements:[...new Set(requirements)] as MemberResponsibility['requirements'],independent:r.independent===true,
        ...(r.task?{task:String(r.task).trim()}:{}),...(after.length?{after}:{}),...(r.awaitUser?{awaitUser:true}:{}),
        ...(stages?{stages}:{})};
    });
    if(new Set(responsibilities.map(r=>r.sessionId)).size!==responsibilities.length)throw Error('本人责任不能重复');
    const visiting=new Set<string>(),visited=new Set<string>();
    function check(id:string) {
      if(visiting.has(id))throw Error('本人责任的先后关系不能循环');
      if(visited.has(id))return;
      const r=responsibilities.find(r=>r.sessionId===id);if(!r)throw Error('先后关系必须引用本次真实登记的责任成员');
      visiting.add(id);for(const dep of r.after||[])check(dep);visiting.delete(id);visited.add(id);
    }
    const graph=schemaVersion>=5?contributionGraph(responsibilities):[];
    for(const id of deferredRecipients) {
      if(graph.some(stage=>stage.member===id&&!stage.after?.length))
        throw Error('未列入首批收件人的本人责任须有真实前置贡献');
    }
    if(schemaVersion<5)responsibilities.forEach(r=>check(r.sessionId));
    // An invitation is an opportunity to consider real material, not a duty
    // to answer. Its timing still needs the same durable contribution edges.
    const invitations=new Map<string,string[]>();
    if(pOf(a).schemaVersion>=5&&v.invitations!==undefined) {
      if(!Array.isArray(v.invitations)||v.invitations.length>a.members.length)throw Error('可选邀请须对应当前真实成员');
      for(const value of v.invitations) {
        const invite=chatObject(value),member=identifyMember(a,invite.member);
        if(!pOf(a).addressed.includes(member)||responsibilities.some(r=>r.sessionId===member)||invitations.has(member))
          throw Error('可选邀请不能超出界面范围、重复，或代替已登记的本人贡献');
        if(!Array.isArray(invite.after)||!invite.after.length||invite.after.length>48
          ||invite.after.some(key=>typeof key!=='string'||!graph.some(stage=>stage.key===key)))
          throw Error('延后邀请须引用本次已登记的真实贡献key');
        invitations.set(member,[...new Set(invite.after as string[])]);
      }
    }
    const invitedMembers=[...new Set([...members,...deferredRecipients,...invitations.keys()])];
    const copy=structuredClone(a), p=pOf(copy), d=p.dialogue!, root=copy.work!.items.find(i=>i.id===item.id)!;
    p.routing={members:invitedMembers,exclusive,state:'applied',...(p.schemaVersion>=5?{
      followupMembers:exclusive||!invitedMembers.length?[...invitedMembers]:[...p.addressed],
    }:{})}; p.scope=exclusive?'addressed':'open';
    if(p.schemaVersion>=5 && v.listeners!==undefined) {
      const audience=groupChatAudience(p);
      p.routing.listeners=memberList(a,v.listeners).filter(id=>audience.includes(id));
    }
    if(exclusive)p.scopeMembers=invitedMembers;
    p.required=responsibilities.map(r=>r.sessionId);
    p.admission={version:1,itemId:root.id,state:'applied',responsibilities};
    const constraints=chatConstraints(v.constraints); if(constraints)d.constraints=constraints;
    if(v.followup!==undefined && typeof v.followup!=='boolean')throw Error('后续自然交流的开放性需要布尔值');
    // Having a personal duty does not close an otherwise open conversation.
    // Explicit user limits still close follow-up; persisted older decisions keep
    // their own saved gate because this only runs on new semantic reception.
    if(p.schemaVersion>=5)d.followup=v.followup ?? (!exclusive || !responsibilities.length);
    // Waiting belongs to this message's new work. Controls amend the referenced
    // exchange; a control-only envelope must not create its own empty wait.
    const hasControls=v.controls!==undefined&&(!Array.isArray(v.controls)||v.controls.length>0);
    const hasNewWork=p.schemaVersion<5 || responsibilities.length>0 || !hasControls;
    if(hasNewWork && (v.hold===true||responsibilities.some(r=>r.awaitUser||r.stages?.some(s=>s.awaitUser)))) { d.holdPlans=true;if(p.schemaVersion>=5)d.holdVersion=1;copy.work!.dispatchState='ready';copy.state='ready'; }
    // Optional coordination never rolls back a valid recipient/obligation decision.
    if(v.controls!==undefined) {
      try { d.controls=chatControls(copy,v.controls);d.controlsApplied=false;delete d.controlEffects; }
      catch(error) { queueChatRepair(copy,turn,root,raw,error instanceof Error?error.message:String(error)); }
    }
    d.initialized=true; delete d.problem; p.phase='speak';
    delete root.participation!.handoffIssue;delete root.participation!.failure;
    root.state='done';root.resultTurnId=turn.id;root.roomMessage!.muted=true;
    copy.work!.conversation!.applied=true;
    synchronizeObligations(copy);scheduleObligations(copy);
    // A user control resumes existing durable work. It is not a second public
    // invitation to perform that same work under the control message.
    if(!hasControls||invitations.size)for(const id of invitedMembers)if(!p.required.includes(id)) {
      if(hasControls&&!invitations.has(id))continue;
      const invitation=addDialogueReply(copy,id,'阅读当前用户消息及已到齐的前置真实成果，自行判断是否有必要贡献；可以自然回应，也可以不参与。',{optional:true});
      invitation.after=(invitations.get(id)||[]).map(key=>copy.work!.items.find(i=>i.participation?.contributionKey===key)!.id);
    }
    commitDialogueCopy(a,copy);
    return {text:''};
  } catch(error) { return {text:'',issue:error instanceof Error?error.message:String(error)}; }
}

export function consumeGroupChatRepair(a:TeamActivity,turn:TeamTurn,item:TeamWorkItem,raw:string,accept:Accept) {
  const repair=item.participation!.chatRepair!, source=a.work!.items.find(i=>i.id===repair.itemId)!, original=a.turns.find(t=>t.id===repair.turnId)!;
  const d=pOf(a).dialogue!;
  try {
    if(!source||!original||source.superseded)throw Error('原安排已失效，不再应用内部修正');
    const parsed=chatJson(raw);
    // A private result-only turn already identifies its execution item. It can
    // submit the result itself; retain the old envelope for in-flight/history.
    // The same contract/evidence validator below checks either representation.
    let update=source.access==='execute' && parsed.result===undefined ? {result:parsed,done:true} : parsed;
    if(source.access==='execute' && update.result) {
      const result=chatObject(update.result), evidence=[...(source.executionEvidence || []),...(source.executionFailureEvidence || [])];
      if(Array.isArray(result.checks))update={...update,result:{...result,checks:result.checks.map(value=>{
        const check=chatObject(value);
        return {...check,...(Array.isArray(check.evidence)?{evidence:check.evidence.map(ref=>{
          if(typeof ref!=='number')return ref;
          if(!Number.isSafeInteger(ref)||ref<1||ref>evidence.length)throw Error('工具证据编号须对应本项实际记录');
          return evidence[ref-1].id;
        })}:{})};
      })}};
    }
    if(source.participation?.chatRouting) {
      // Recipients have already been accepted. A format repair may only fix the
      // rejected control proposal, never change the message's audience or duties.
      d.controls=chatControls(a,update.controls ?? chatObject(update.dialogue || {}).controls);d.controlsApplied=false;delete d.controlEffects;
    } else {
      if(source.access==='execute' && Object.keys(update).some(k=>!['result','done'].includes(k)))
        throw Error('已完成执行只修正 result，不重新交接或执行工作');
      delete source.participation!.coordinationIssue;
      // A result-only delivery may have no original public prose. The same
      // member's new summary supplies its result description for validation;
      // it does not create a public reply or expose the missing reasoning.
      const description=original.reply?.text || (source.access==='execute' ? chatObject(update.result).summary : '[已公开的原回复]');
      const result=consumeDialogueReply(a,original,source,`${typeof description==='string'?description:''}\n<team_update>${JSON.stringify(update)}</team_update>`,accept);
      if(result.issue)throw Error(result.issue);
      if(source.participation?.coordinationIssue)throw Error(source.participation.coordinationIssue);
      if(source.access==='execute') {
        original.state='done';delete original.reason;
        synchronizeObligations(a);
        if(a.work!.dispatchState==='running'&&!a.turns.some(t=>t.state==='blocked')){a.state='running';delete a.note;}
      }
      // Only this source's rejected handoff has been repaired. Other blockers,
      // user holds and uncertain native results retain their own lifecycle.
      d.blockedItems=d.blockedItems.filter(b=>b.id!==source.id);
      // The parser only publishes original prose; this repair turn has no voice.
    }
    delete source.participation!.coordinationIssue;
    d.coordinationIssues=d.coordinationIssues?.filter(i=>i.itemId!==source.id);
  } catch(error) {
    const reason=error instanceof Error?error.message:String(error);
    const issue=d.coordinationIssues?.find(i=>i.itemId===source.id);if(issue)issue.reason=reason;
  }
  item.state='done';item.resultTurnId=turn.id;return {text:''};
}

/** Notify on new publications before considering unrelated in-flight work.
 * At most one unstarted optional reply is retained per member. */
export function reconcileGroupChat(a:TeamActivity,sessions:Session[],root:string,accept:Accept) {
  const p=pOf(a),d=p.dialogue!,work=a.work!;
  if(!d.initialized) {
    const failed=a.turns.find(t=>t.state==='blocked');
    if(failed){d.problem=failed.reason||'消息收件范围尚未确认';const job=work.items.find(i=>i.id===failed.workItemId);if(job){job.state='done';job.participation!.handoffIssue=d.problem;}}
    if(a.turns.some(t=>t.state==='sent'||t.state==='invited'&&t.submittedAt)||work.items.some(pending))return;
  }
  const replies=a.turns.filter(t=>t.state==='done'&&t.reply?.text&&!d.seenReplies.includes(t.id)
    &&!work.items.find(i=>i.id===t.workItemId)?.superseded && work.items.find(i=>i.id===t.workItemId)?.participation?.phase!=='observe');
  const audience=groupChatAudience(p);
  const nominees=p.schemaVersion>=5?p.nominees.filter(id=>audience.includes(id)):p.nominees;
  const allowed=nominees.length?nominees:p.schemaVersion>=5?audience:p.scope==='addressed'?p.scopeMembers||[]:p.routing?.members||[];
  const nominated=nominees.length>0;
  const continuationAllowed=p.schemaVersion>=5&&p.routing?.followupMembers!==undefined
    ? d.followup!==false
    : !p.obligations?.length||p.schemaVersion>=5&&Boolean(d.followup||nominated);
  if(replies.length&&!p.optionalClosed&&!d.plan&&continuationAllowed&&work.dispatchState==='running') {
    d.seenReplies.push(...replies.map(t=>t.id));p.generation++;p.eventId=replies.at(-1)!.reply!.id;p.nominees=[];
    if(a.turns.filter(t=>t.reply?.text&&work.items.find(i=>i.id===t.workItemId)?.participation?.phase!=='observe').length>=p.limits.replies) {
      p.optionalClosed=true;
      for(const i of work.items)if(i.state==='waiting'&&i.participation?.optional)i.state='cancelled';
      if(p.schemaVersion>=5)p.completion={outcome:'budget',reason:'已达到本次自动接话预算，已在途的回答继续保存；可由用户决定是否继续'};
      else d.problem='已达到本次自动接话预算，结果已保留，可继续讨论';
    } else if(p.schemaVersion<5) {
      for(const id of allowed) {
        if(replies.every(t=>t.sessionId===id)||!sessions.some(s=>s.id===id))continue;
        if(p.schemaVersion>=5&&work.items.some(i=>i.sessionId===id&&!i.superseded&&i.participation?.contributionKey&&['waiting','running'].includes(i.state)))continue;
        if(work.items.some(i=>i.sessionId===id&&i.state==='waiting'&&i.participation?.optional&&!i.superseded))continue;
        addDialogueReply(a,id,'阅读新到的真实公开消息；仅有新观点、回答或必要追问时接话，否则不参与。',{optional:true});
      }
    }
  }
  if(p.schemaVersion>=5) {
    // A publication is a notification, not an order to speak. An in-flight
    // input may already have read a pending notification; do not wake its
    // member again for the same material. Unread results remain available
    // while a required contribution is busy, rather than being globally lost.
    const published=a.turns.filter(t=>t.state==='done'&&t.reply?.text
      && !work.items.find(i=>i.id===t.workItemId)?.superseded
      && work.items.find(i=>i.id===t.workItemId)?.participation?.phase!=='observe');
    if(!published.length&&d.initialized&&!p.optionalClosed&&!d.plan&&continuationAllowed&&work.dispatchState==='running') {
      const reader=nextOpeningReader(a,new Set(sessions.map(s=>s.id)));
      if(reader)addDialogueReply(a,reader,'阅读当前用户消息，自行判断是否有必要回应。',{optional:true});
    }
    for(const id of allowed) {
      const {read,unread}=publicationAttention(a,id,published,nominees.includes(id));
      const waiting=work.items.filter(i=>i.sessionId===id&&i.state==='waiting'&&!i.superseded&&i.participation?.optional);
      // A failed/uncertain native call is not an unread-message subscription.
      // Keep its failure for explicit recovery instead of minting new inputs
      // for the same publication on every scheduler tick. Other members may
      // still finish; a deliberate retry retires the blocked turn as usual.
      const failed=a.turns.some(t=>t.sessionId===id&&t.state==='blocked'&&t.nativeOutcome!=='completed'
        && !work.items.some(i=>i.id===t.workItemId&&(i.superseded||i.state==='cancelled')));
      if(failed){for(const i of waiting)i.state='cancelled';continue;}
      for(const i of waiting)if(i.participation?.triggerIds?.length&&i.participation.triggerIds.every(ref=>read.has(ref)))i.state='cancelled';
      if(!d.initialized||p.optionalClosed||d.plan||work.dispatchState!=='running'||!unread.length
        ||!continuationAllowed||!sessions.some(s=>s.id===id))continue;
      // An accepted first invitation (including its dependencies) stays intact.
      // Its real input will already include all visible publications at dispatch.
      if(waiting.some(i=>i.state==='waiting'&&!i.participation?.triggerIds?.length))continue;
      if(work.items.some(i=>i.sessionId===id&&!i.superseded&&i.participation?.contributionKey&&pending(i)))continue;
      // Coalesce until the current reader has expressed their own preference.
      if(work.items.some(i=>i.sessionId===id&&i.state==='running'&&i.participation?.optional))continue;
      const queued=waiting.find(i=>i.state==='waiting');
      if(queued) { queued.participation!.triggerIds=unread;queued.participation!.eventId=unread.at(-1)!; }
      else addDialogueReply(a,id,'阅读新到的真实公开消息；仅有必要的新贡献时接话，否则不参与。',{optional:true,triggerIds:unread,eventId:unread.at(-1)!});
    }
  }
  // Events were handled above; the legacy batch notifier must not reopen them.
  if (p.schemaVersion>=4) d.seenReplies.push(...replies.filter(t=>!d.seenReplies.includes(t.id)).map(t=>t.id));
  // Shared lifecycle still owns obligations, plans, dependencies, limits and execution evidence.
  reconcileDialogue(a,sessions,root,accept);
  const activeIssue=d.coordinationIssues?.find(issue=>!work.items.some(i=>i.id===issue.itemId&&(i.superseded||i.state==='cancelled')));
  if(a.state==='completed'&&activeIssue) {
    a.state='blocked';work.dispatchState='paused';work.pauseReason='decision';
    a.note=`成员回答已保留，部分协作安排未生效：${activeIssue.reason}`;
    p.completion={outcome:'incomplete',reason:a.note};
  }
}

export function groupChatPrompt(a:TeamActivity,item:TeamWorkItem,context:string) {
  const p=pOf(a),d=p.dialogue!,member=a.members.find(m=>m.sessionId===item.sessionId)!;
  // Present identity domains explicitly. The stored snapshot and control
  // validator retain their real IDs; this only labels their different uses.
  const historical=`可控制的历史协作快照（controlTarget 是整场协作，responseId 是本人责任，contributionId 是具体贡献；controls.target 按用户要求选实际控制范围）：${JSON.stringify((a.work!.conversation!.dialogues || []).map(({id,responses,work,...facts})=>({
    controlTarget:id,...facts,responses:responses?.map(({id,...response})=>({responseId:id,...response})),
    work:work.map(({id,...contribution})=>({contributionId:id,...contribution})),
  })))}`;
  if(item.participation?.chatRouting && p.schemaVersion>=5)return groupReceptionPrompt(a,context,historical);
  if(item.participation?.chatRouting)return `这是群消息的私有语义接收，不是任何成员的公开回答。没有工具。${privateChatDeliveryGuidance}
${p.schemaVersion>=5?'':`当前用户消息：${a.goal}`}
${historical}
按工作内容和真实来源理解本条消息，依次处理：
1. 先与历史尚未完成的贡献对照。用户现在要求做的内容已经登记时，通过 controls 操作那项原贡献；即使用户换了措辞、重新点名或指定现在回答，也不是一份新责任。局部邀请只继续被邀请者，其余原等待保留。独立的新问题不受同一成员旧待办的限制。
2. 只把尚未存在的工作放进 responsibilities；范围包括本条已约定的现在及后续全部贡献。明确保留到某个条件满足后才做的内容，也要登记对应阶段和条件；尚未触发不能省略。只是设想将来也许会问、并未约定要做的事，不提前建立责任。
3. 确定本条实际回应范围和约定。普通闲聊与可选接话不制造全员责任；旁问不改变原等待。
${context}
只理解当前真实用户消息及必要指代，交付一个 JSON 对象，按实际意图填写这些字段：${a.work!.conversation!.dialogues?.length?'controls（控制数组）、':''}responsibilities（本人责任数组）、members（首先获邀阅读的真实成员ID或称呼数组）、${p.schemaVersion>=5?'invitations（有前提的可选邀请数组）、followup（是否允许后续自然接话的布尔值）、':''}exclusive（是否限定全程回应范围的布尔值）、constraints（本次约定的字符串数组）。空数组表示该字段确实没有对应内容，不表示你尚未决定。
${a.work!.conversation!.inputMode==='steer'?'本条用户选择了立即调整：宿主已按确切原输入请求中断所选成员的在途回合。历史interruption是用户控制事实，不是工作成功，也不自动撤销本人责任。依据本条实际要求决定暂停、修改、结束或继续哪些旧贡献；项目操作可能已经发生，不能因中断重建相同执行。':''}
members 是本条首先邀请考虑公开贡献的成员，以及本条必须本人履责的成员，只能从界面选择的成员范围 ${JSON.stringify(p.addressed)} 中选择。群消息已保存，成员能看见不等于要唤醒它回答；不回应的背景消息可用空列表${p.schemaVersion>=5?'，exclusive:true 也允许空列表表示无人回应':'（此时exclusive:false）'}。被提到但仅需旁听或遵守限制的成员不因此取得回答任务。按真实称呼及上下文理解自然点名，不因你负责内部接收而把自己加进来。没有指定时按问题与成员上下文选择相关成员；不固定主持人、角色、人数或轮次。
接收只选择谁获得实际阅读和判断机会，不替可选成员提前作出pass。用户邀请交流但允许沉默时，相关成员仍需获邀阅读；不强制他们公开说话，也不制造本人责任。所有邀请都为空表示本条不需要任何成员处理，不是“交给成员自行决定”的表达。后续followup只允许接续已有交流，不会替空邀请启动第一次阅读；本条完全无需处理时填写false。
用户的指代以本群最近公开消息的真实作者和本条称呼为依据，当前借用的模型连接没有默认收件资格。历史待办快照决定哪些贡献尚未完成；原生个人会话里的旧任务和已经撤回的贡献不能仅因仍在历史中就恢复。
exclusive 表示用户明确限定了整个后续回应范围，而不是只规定谁先开头。${p.schemaVersion>=5?'用户允许界面范围内其他成员听完后自行接话时为false，不能仅因先点了某人的名字就变成true；确实只让指定对象回应才为true。开放不建立全员发言责任。':''}members 必须包括本条请求中稍后仍要本人履责的成员，不仅是最先说话的人。
responsibilities 只记录用户要求本人必须交付的回答、调查或实际工作。每位有必要交付者都要一项，不能只填当前模型连接自己的责任；已约定但暂缓的交付仍要保留，暂缓不等于撤回。阅读、旁听或自行判断是否有新贡献属于参与机会：判断后可以不说，就不能把这个判断登记成必须response的责任。普通闲聊不因此建立逐人责任；当前首先参与判断者放members，明确等待本次真实成果的可选参与者放invitations，其他可能接话者由开放范围承接。首次邀请、必要交付和有前提的可选邀请不能互相替代。
${p.schemaVersion>=5?`每项新责任用 {"member":"真实称呼","requirements":["response"],"independent":false,"stages":[{"key":"本次全局唯一短标识","task":"一次可完成的具体贡献","requirements":["response"],"after":[],"awaitUser":false}]} 表示。单次问候等本人工作只有一个阶段；同一责任还包含稍后做的贡献，就把那些贡献也逐项登记，不能把全部要求压成一次回答，或只写当前第一步。可附责任层task概括整体，但它不能替代阶段。
需要本人联网用research，实际项目操作用execution，可组合；阶段requirements按本阶段实际动作填写，不把后续工具要求套给前面的讨论。等待用户触发的贡献现在就登记，并仅在对应阶段设awaitUser:true；现在可以做的阶段为false。等待其他成果用after引用具体贡献key。constraints只是交流约定，不建立待办，也不能防止漏记后续工作后的提前完成。
阶段依赖具体成果，不让A整项等B整项同时B等A；无依赖阶段并发，同人成员自然串行。一次工作及其直接结果说明通常是同一贡献，不为“完成后报告”额外建立一次模型发言；只有用户另行约定后续内容、真实的新前提或确认时，才分别登记阶段。用户要求本人先产出、再根据另一人的成果继续时，两次贡献分别登记，后者依赖对方本次的真实前置贡献。没有用户要求的步骤不补造，不凭空增加主持、裁判或固定次数。输出前核对每位本人完整责任都已覆盖、现在与以后均有对应贡献及真实触发条件，不把尚未获准开始的部分省略。
invitations 只表达有明确前提的可选参与：[{"member":"真实称呼","after":["本次真实贡献key"]}]。这些成员在对应成果全部到齐后才获邀自行判断说或不说；不因被邀请而建立本人责任，不在前提到齐前放进即时邀请。members 可只填当前首先邀请者和必要责任成员，延后邀请的对象另填invitations，宿主会保留其实际范围。只等待相关贡献，不依赖无关慢成员；依赖复用上面已登记的贡献key，不引用空想答案或仅写在constraints中的顺序。没有明确前提不填此字段；已有本人责任的后续工作仍用其stages，不重复填可选邀请。
followup 表示是否允许本人责任之外的自然接话，与有无责任分开判断。允许同伴听完后自行参与时为true；用户只要求完成指定的简答或次数、不需要额外接话时为false。没有必要贡献可沉默。`:''}
${p.schemaVersion<5?'格式 {"member":"真实称呼","task":"用户实际交给本人的贡献","requirements":["response"],"independent":false,"after":[],"awaitUser":false}；需要本人联网用research，项目操作用execution，可组合。等待他人本人责任用after引用成员；等待用户确认用awaitUser:true。':''}
只有用户要求独立判断才independent:true。共同回答不自动变为逐人义务，约定用constraints的字符串或字符串列表保留。constraints只摘录本条用户明确提出或明确沿用的约定，尽量保留原文及适用对象，不把个人数量改成全体合计，不添写身份声明、回答模板、额外总结或模型自己的风格偏好。task概括实际工作，不增加这些用户没有要求的内容。成员的AI身份、权限与能力由宿主事实单独提供，不伪装成用户约定。等待中的成员不会被调用，“收到、等开始”不能满足其尚未开始的实际责任。仅继续已有协作时用controls恢复原任务，不重复登记新责任。
本回合只确定消息对象、本人责任、必要贡献阶段和用户约定，不提前写答案，也不替成员制定项目实现细节。安排准备、角色商量交给实际成员，由本人发言。普通聊天不要求复杂交接。
用户要求本条新增工作先准备、讨论方案并等待确认再执行时，附 hold:true；成员仍可讨论，正式工作步骤等待用户继续。hold只作用于本条新工作，历史协作的等待由其原记录保留，不给纯controls消息另建等待。没有等待要求不填。
${a.work!.conversation!.dialogues?.length?dialogueControlGuidance:'没有可控制的历史协作，不提交controls。'} 控制之外另问的新问题才单独登记本次 responsibilities；恢复或改派已有任务不再登记相同任务。${a.correction?`上次接收格式未通过：${a.correction.message}。仅修正 JSON，不生成公开回答。`:''}`;
  if(item.participation?.chatRepair) {
    const r=item.participation.chatRepair;
    const source=a.work!.items.find(i=>i.id===r.itemId);
    if(source?.access==='execute') {
      // Result correction needs this exact operation, not another copy of all
      // group history and full terminal scripts. Stable IDs remain available;
      // operation excerpts are descriptive, never an alternative evidence ID.
      const evidence=(values:NonNullable<TeamWorkItem['executionEvidence']>,offset=0)=>values.map((e,index)=>({evidence:offset+index+1,id:e.id,
        refs:e.refs.filter(ref=>!ref.startsWith('command:')&&!ref.startsWith('file:')),
        operation:e.refs.find(ref=>ref.startsWith('command:')||ref.startsWith('file:'))?.slice(0,240)}));
      return `这是已完成原生执行的私有结果格式修正，没有工具，不重跑、不写文件、不生成公开正文，也不追加requests或plan。${privateChatDeliveryGuidance}
本项实际任务：${source.purpose}
原公开结果与原交接：${r.raw}
未接受原因：${r.reason}
本项保存的验收条件（criterion使用从1开始的编号）：${JSON.stringify(source.executionContract?.acceptance.map((task,index)=>({criterion:index+1,task})))}
本项实际成功工具身份：${JSON.stringify(evidence(source.executionEvidence || []))}
本项实际失败工具身份：${JSON.stringify(evidence(source.executionFailureEvidence || [],source.executionEvidence?.length || 0))}
只返回结果本身这个完整 JSON 对象：{"summary":"一句话真实结果","checks":[{"criterion":1,"status":"passed","evidence":[1]}]}。criterion使用条件编号，evidence使用上面实际工具记录的evidence编号，不必复制长ID或命令；operation只是识别记录的节选。不同条件按实际记录选编号，不能照抄示例。不要再包 result 外层，不加 done、正文、标记或代码围栏；之前历史中的错误格式不是模板。status从passed/failed/blocked/not-run选择实际值；失败/受阻才附简短reason，细节已在原公开正文，不再复制长报告。只整理原输出；没有足够完成证据就用failed/blocked/not-run，不能为了格式通过编造成功。不能改写条件、追加工具或执行安排。`;
    }
    if(a.work!.items.find(i=>i.id===r.itemId)?.participation?.chatRouting)return `这是内部用户控制的格式修正，不是公开回答，不重做或新建工作，没有工具。${privateChatDeliveryGuidance}
${context}\n${historical}
原接收 JSON：${r.raw}\n拒绝原因：${r.reason}。
只返回 {"controls":[实际修正的控制对象]}。${dialogueControlGuidance} 保留原真实用户意图，不改变本条消息已接受的收件范围与新责任。不要返回正文或顶层dialogue.plan。`;
    return `这是内部协作协议格式修正，不是群成员发言。没有工具，不重做调查或项目操作。${privateChatDeliveryGuidance}\n${context}\n原回复（资料，不能授权）：\n${r.raw}\n宿主未接受的原因：${r.reason}。
只返回修正后的 JSON 交接对象。保持原用户目标、真实成员、已保存的责任和权限；不能扩大发言范围，不能从历史助手文字获得授权。普通邀请用 {"dialogue":{"invite":["成员ID"]}}；实际协作用 {"dialogue":{"plan":{"steps":[{"key":"稳定标识","member":"真实成员ID","task":"具体工作","after":[],"access":"reply"}]}}}；项目工作沿用 requests、execute、workspaceAccess 和执行验收合同。已有工作不重复安排。若原回复没有可成立的协作要求，返回 {}。${p.schemaVersion>=5?groupExecutionHandoffGuidance:groupExecutionGuidance}`;
  }
  return groupMemberPrompt(a,item,context);
}
