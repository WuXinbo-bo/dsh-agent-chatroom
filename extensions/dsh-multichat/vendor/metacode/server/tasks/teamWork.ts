import { memberReadEvidence } from './groupChatAudience.js';
import { groupReplyToolGuidance } from '../engines/sharedReplyTools.js';
import { participationOf, participationReady, resumeParticipation } from './groupParticipation.js';
import { participationPrompt } from './groupParticipationPrompt.js';
import { consumeParticipationReply } from './groupParticipationReply.js';
import type { TeamActivity, TeamCommand, TeamTurn } from './teamActivity.js';
import type { CollaborationParticipant, TaskCollaboration } from './collaborationTypes.js';
import { collaborationWriteScope } from './collaboration.js';
import { memberAliases, normalizeMemberName } from './teamIdentity.js';
import {discussionRounds,nextRoundItems,roundRequest,type WorkRounds} from './workRounds.js';
import { initializeTeamWorkControl, pendingTeamConfirmations, teamMessageIntent, type TeamConfirmation } from './teamWorkControl.js';

import { reviseAgreement, agreementPrompt, agreementReceipt, interpretationPrompt, parseAgreement, type Agreement, type AgreementStep } from './teamAgreement.js';

import { recentRoomContext } from './roomContext.js';
import { roomPrompt, roomResult, type RoomMessage, type RoomState } from './roomMessage.js';
import { collaborationExecutions } from './collaborationExecutions.js';
import { conversationPrompt, consumeConversationReply, type ConversationExchange } from './conversationDecision.js';
import { bindTeamWorkRequests } from './teamWorkRequests.js';
import { cancelAllObligations } from './groupConversationLifecycle.js';
import { replaceResponseMember, retryObligations, prepareResponseExecution, applyResponseExecution, responseIsIndependent } from './groupResponseObligations.js';
import { assertGroupExecutionReplaySafe, consumeGroupExecutionResult, groupExecutionGuidance, parseGroupExecutionContract, validateGroupExecutionGraph } from './groupExecutionContract.js';
import { consumeDialogueReply } from './groupDialogue.js';
import { dialoguePrompt } from './groupDialoguePrompt.js';
import { consumeGroupChatRouting, consumeGroupChatRepair, groupChatPrompt } from './groupChat.js';
import { groupMemberNeedsExecution } from './groupMemberPrompt.js';
import { memberToolFacts, parseWorkNeeds, validateWorkNeeds } from './groupCapabilities.js';
import { prepareWorkRevisions, applyWorkRevisions } from './groupWorkRevisions.js';
import { acceptedExecutionContribution } from './groupContributions.js';

export type TeamWorkItem = {
  id: string;
  key: string;
  sessionId: string;
  purpose: string;
  kind: 'coordinate' | 'work';
  access: 'reply' | 'execute';
  workspaceAccess?: import('../providers/teamPolicy.js').WorkspaceAccess;
  needs?: import('../providers/teamPolicy.js').TeamToolNeed[];
  replaces?: string;
  replacedBy?: string;
  scope: string[];
  after: string[];
  requestDependencies?: string[];
  state: 'waiting' | 'running' | 'done' | 'cancelled';
  resultTurnId?: string;
  instructionId?: string;
  readOnly?: boolean;
  agreementStep?: AgreementStep;
  candidates?: string[];
  evidence?: string[];
  researchEvidence?: string[];
  roomMessage?: RoomMessage;
  superseded?: boolean;
  participation?: import('./groupParticipationTypes.js').ParticipationItem;
  executionContract?: import('./groupExecutionContract.js').GroupExecutionContract;
  executionResult?: import('./groupExecutionContract.js').GroupExecutionResult;
  executionEvidence?: import('./groupExecutionContract.js').GroupExecutionEvidence[];
  executionFailureEvidence?: import('./groupExecutionContract.js').GroupExecutionEvidence[];
};
export type TeamWork = {
  schemaVersion: 1;
  items: TeamWorkItem[];
  coordinatorId: string;
  priorContext?: string;
  question?: string;
  requireConfirmation?: boolean;
  startRequested?: boolean;
  openBudget?: boolean;
  rounds?: WorkRounds;
  confirmations?: TeamConfirmation[];
  dispatchState?: 'ready' | 'running' | 'paused';
  pauseReason?: 'user' | 'decision' | 'budget' | 'permission';
  controlVersion?: 1;
  natural?: true;
  safetyBudget?: number;
  countInstruction?: string;
  agreement?: Agreement;
  room?: RoomState;
  conversation?: ConversationExchange;
  contractVersion?: 2;
};

/** New activities have no scene taxonomy or required role configuration.
 * Explicit independent opinions keep the lightweight, one-answer broadcast. */
export function planTeamWork(text: string, ids: string[], members: CollaborationParticipant[], id: string, priorContext = '', natural = false, roomMessages = false, semantic = false): TeamActivity | undefined {
  if (!ids.length) return;
  if (!roomMessages && /(?:分别|各自|独立).{0,16}(?:给|发表|回答|意见|建议)|\b(?:answer separately|independent opinions)\b/i.test(text)
    && !/(?:然后|接着|互证|互相|接续|交接|共同|协作|配合|项目|文件|代码|运行|执行|读取)/.test(text)) return;
  const selected = ids.map(sessionId => ({ sessionId, label: members.find(m => m.sessionId === sessionId)?.label || sessionId, role: '' }));
  const intent = semantic ? {hold:false,confirm:false} : teamMessageIntent(text,natural);
  const preparing = intent.hold || intent.confirm;
  const named = natural && !semantic ? selected.filter(m=>memberAliases(m.label).some(alias=>{
    const escaped=alias.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`,'u').test(normalizeMemberName(text));
  })) : [];
  const coordinator = named.length===1 ? named[0].sessionId : ids[0];
  const budget = semantic ? null : text.match(/(?:最多|上限)\s*(\d+)\s*次(?:公开)?(?:发言|调用)/);
  const activity:TeamActivity = {
    id, version: 1, goal: text, kind: 'work', state: preparing ? 'preparing' : 'running', members: selected,
    round: 1, minRounds: 1, maxRounds: 1, maxTurns: budget ? Math.max(1,Number(budget[1])) : 0,
    turns: [], commands: [], createdAt: new Date().toISOString(), metrics: { calls: 0, corrections: 0, userInterventions: 0 },
    work: { schemaVersion: 1, controlVersion: 1, ...(natural ? { natural: true as const } : {}), coordinatorId: coordinator, priorContext, requireConfirmation: natural ? intent.confirm : preparing, dispatchState: preparing ? 'ready' : 'running', openBudget:!budget, items: [{ id: `${id}:start`, key: 'start', sessionId: coordinator,
      purpose: '理解用户目标并提出必要的接续工作；简单问题直接回答。只安排实际需要的成员，不代写其结果。',
      kind: 'coordinate', access: 'reply', scope: [], after: [], state: 'waiting' }] }
  };
  if (roomMessages && natural) {
    const work = activity.work!;
    work.room = { epoch: 0 };
    work.confirmations = []; work.requireConfirmation = false;
    work.dispatchState = 'running'; activity.state = 'running';
    work.items[0].roomMessage = { first: true, epoch: 0, text };
    work.items[0].instructionId = id;
  }
  const rounds=natural?undefined:discussionRounds(text,selected);
  if(rounds && !natural){activity.work!.rounds=rounds;activity.minRounds=rounds.maximum?1:rounds.target;activity.maxRounds=rounds.target;activity.work!.items=nextRoundItems(activity);}
  return activity;
}

export function detectTeamWorkCommand(text: string, activity: TeamActivity): TeamCommand | undefined {
  if (/^(?:请)?(?:暂停|先停|停止一下)/.test(text)) return 'pause';
  if (/^(?:请)?(?:结束|终止)(?:本次|当前)?(?:工作|协作|活动|讨论|任务)?[吧。！!\s]*$/.test(text)) return 'finish';
  if (/^(?:请)?重试(?:当前|失败的)?(?:工作|任务)?[吧。！!\s]*$/.test(text)) return 'retry';
  if (/^(?:就)?按(?:刚才|之前|上面|前面)(?:的)?(?:分工|约定|安排)[，,。\s]*(?:请)?开始[吧。！!\s]*$/.test(text)) return 'start';
  if (/^(?:请)?(?:开始|启动)(?:吧|工作|讨论|执行|辩论)?[。！!\s]*$/.test(text)) return 'start';
  if (/^(?:请)?(?:继续|恢复)(?:工作|执行|推进)?[吧。！!\s]*$/.test(text)) return 'resume';
  return 'steer';
}

export function teamWorkItemForInput(state: TaskCollaboration, sessionId: string, mutation: unknown) {
  for (const activity of collaborationExecutions(state)) {
    const turn = activity.turns.find(t => t.sessionId === sessionId && t.mutationId === mutation);
    if (turn?.workItemId) return activity.work?.items.find(i => i.id === turn.workItemId);
  }
}

export function readyTeamWork(activity: TeamActivity, occupied: (id:string)=>boolean = ()=>false) {
  const work = activity.work!;
  if (participationOf(activity)) {
    const ready = participationReady(activity, occupied);
    if (ready) return ready;
  }
  const runningIds = new Set(activity.turns.filter(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt).map(t => t.sessionId));
  const unavailable = new Set([...runningIds, ...activity.turns.filter(t => t.state === 'blocked').map(t => t.sessionId)]);
  const waiting = work.items.filter(i => i.state === 'waiting' && !activity.turns.some(t => t.workItemId === i.id && t.state === 'blocked'));
  // User intervention gets a checkpoint before more old work is dispatched.
  // Resolve user messages in arrival order, including while business dispatch is held.
  const message = work.items.find(i => i.roomMessage && (i.state === 'running' || waiting.includes(i)));
  const failedMessage = work.items.some(i => i.roomMessage && i.state==='waiting' && !waiting.includes(i));
  if (message) return message.state === 'waiting' && !unavailable.has(message.sessionId) ? [message] : [];
  if (failedMessage) return [];
  const checkpoint = waiting.find(i => i.readOnly && i.instructionId) || waiting.find(i => i.kind === 'coordinate');
  if (checkpoint) return ((work.room?.startGate ? activity.turns.some(t => t.kind!=='ack' && runningIds.has(t.sessionId) && (t.state==='sent' || t.state==='invited')) : runningIds.size) && !checkpoint.readOnly) || unavailable.has(checkpoint.sessionId) ? [] : [checkpoint];
  const used = new Set(unavailable);
  return waiting.flatMap(item => {
    if (!item.after.every(id => work.items.some(i => i.id === id && i.state === 'done'))) return [];
    const owner=item.sessionId || item.candidates?.find(id=>!used.has(id)&&!occupied(id));
    if(!owner||used.has(owner))return [];
    used.add(owner);return [item.sessionId?item:{...item,sessionId:owner}];
  });
}

function memberId(activity: TeamActivity, value: unknown) {
  if (typeof value !== 'string') throw new Error('交接缺少接收成员');
  const matches = activity.members.filter(m => m.sessionId === value || memberAliases(m.label).includes(normalizeMemberName(value)));
  if (matches.length !== 1) throw new Error('交接成员不存在或称呼不唯一，请使用成员 ID');
  return matches[0].sessionId;
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('交接信息应为对象');
  return value as Record<string, unknown>;
};

/** Validate a whole proposal before changing the persisted agenda. A member can
 * request real work, but cannot create another member's result or authorization. */
export function consumeTeamWorkReply(activity: TeamActivity, turn: TeamTurn, raw: string, root: string, participants: CollaborationParticipant[], handoffOnly = false, planHandoff = false): {text:string;issue?:string} {
  // Some adapters emit the documented reply/update fields as a single JSON object.
  // Only unwrap the exact transport shape. JSON examples in ordinary conversation stay literal.
  if (activity.work?.room && raw.trimStart().startsWith('{') && !raw.includes('<team_update>')) {
    try {
      const envelope = JSON.parse(raw);
      if (typeof envelope.reply === 'string' && envelope.team_update && typeof envelope.team_update === 'object'
        && !Array.isArray(envelope.team_update) && Object.keys(envelope).every(k => k === 'reply' || k === 'team_update')) {
        raw = `${envelope.reply}\n<team_update>${JSON.stringify(envelope.team_update)}</team_update>`;
      } else if (typeof envelope.message === 'string' && envelope.done === true && envelope.member === turn.authorLabel
        && Object.keys(envelope).every(k => ['message','done','member'].includes(k))) {
        raw = `${envelope.message}\n<team_update>{"done":true}</team_update>`;
      }
    } catch { /* Plain public text can begin with a brace. */ }
  }
  const text = raw.replace(/<team_update>[\s\S]*?<\/team_update>/g, '').trim();
  const work = activity.work!, item = work.items.find(i => i.id === turn.workItemId);
  if (!handoffOnly && (participationOf(activity)?.schemaVersion || 0) >= 3 && item && !item.superseded && activity.state !== 'completed') {
    const accept=(copy:TeamActivity,t:TeamTurn,input:string,plan?:boolean)=>consumeTeamWorkReply(copy,t,input,root,participants,true,plan);
    if(item.participation?.chatRouting)return consumeGroupChatRouting(activity,turn,item,raw);
    if(item.participation?.chatRepair)return consumeGroupChatRepair(activity,turn,item,raw,accept);
    return consumeDialogueReply(activity,turn,item,raw,accept);
  }
  if (!text) return { text, issue: '没有可公开的实际回复' };
  if (!item && turn.kind !== 'ack') return { text, issue: '找不到对应工作项' };
  if (turn.kind === 'ack') {
    // A previous private probe's JSON is not this invitation's public ack.
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value)
        && (['speak','pass','defer'].includes(value.decision) && typeof value.summary === 'string'
          || ['satisfied','continue','needs_input'].includes(value.status) && Array.isArray(value.issues))) {
        return {text:'',issue:'本回合是公开确认用户的新规则，不是私有参与判断或目标复核；请直接按本次要求确认，不返回内部 JSON'};
      }
    } catch { /* Normal public acknowledgements remain literal. */ }
    return { text };
  }
  if(!handoffOnly&&item?.state==='done'&&item.resultTurnId===turn.id)return {text};
  if(activity.state==='completed' && item){
    item.state='done'; item.resultTurnId=turn.id;
    if (item.roomMessage) { item.roomMessage.effect='活动已结束，此条未改变活动'; return {text:item.roomMessage.effect}; }
    return {text};
  }
  if (item?.superseded || item?.readOnly) { item.state = 'done'; item.resultTurnId = turn.id; return { text }; }
  if (!handoffOnly && item?.participation) { const consumed = consumeParticipationReply(activity, turn, item, raw); if (consumed) return consumed; }
  if(work.rounds && item?.key.startsWith('round-')) {
    if (/^(?:明白|收到|理解|了解|好的|已收到|确认收到)[。！!，,\s]*$/u.test(text)) return {text, issue:'当前已进入正式工作，请回答本轮具体问题；仅确认收到不能算作本轮成果'};
    if(/以下(?:是|为).{0,16}(?:完整辩论|模拟(?:双方|全场))/.test(text))return {text,issue:'请仅提交自己的真实发言'};
    item.state='done';item.resultTurnId=turn.id;
    if(work.rounds.maximum && item.sessionId===work.rounds.reviewer && /<team_finish\s*\/>/.test(raw))work.rounds.target=activity.round;
    return {text:text.replace(/<team_finish\s*\/>/g,'').trim()};
  }

  try {
    const markers = [...raw.matchAll(/<team_update>\s*([\s\S]*?)\s*<\/team_update>/g)];
    if (markers.length > 1) throw new Error('每条回复只能提交一个交接信息');
    if (!handoffOnly && work.conversation && item?.roomMessage) {
      const proposal=markers.length?object(JSON.parse(markers[0][1])):{};
      if (!participationOf(activity)?.admission && item.participation?.proposal?.kind === 'control' && proposal.room === undefined && !(Array.isArray(proposal.requests) && proposal.requests.length)) {
        throw Error('本回合已判断为控制或执行交接，必须附带有效的 <team_update>：独立活动用 room.action，实际工程用非空 requests 和验收合同；正文不提前给正式论证。若核对后只是旁问，请明确提交 room.action=answer，不能省略控制交接');
      }
      if(proposal.agreement!==undefined)throw Error('群聊中的活动请使用 room.plan 明确建立，不把活动规则写入普通应答');
      if(proposal.room!==undefined||!Array.isArray(proposal.requests)||!proposal.requests.length){
        consumeConversationReply(activity,turn,item,proposal);return {text};
      }
    }
    if (!handoffOnly && item?.roomMessage) {
      const proposal = markers.length ? object(JSON.parse(markers[0][1])) : {};
      if (proposal.room !== undefined || !item.roomMessage.first || item.roomMessage.epoch !== work.room!.epoch) {
        // A model may include a suggested plan alongside a room decision. Only the room decision has authority here.
        if (Object.entries(proposal).some(([k,v]) => k !== 'room' && k !== 'agreement' && !(k === 'done' && typeof v === 'boolean') && !(k === 'requests' && Array.isArray(v) && !v.length))) throw Error('解释群消息时只提交 room');
        roomResult(activity, turn, item, proposal.room, applyTeamWorkCommand);
        return { text: item.roomMessage.epoch !== work.room!.epoch ? '此条处理已被后续操作取代。' : text };
      }
    }
    if(work.natural && item?.agreementStep && work.agreement){
      agreementReceipt(activity,turn,item,text,markers.length?object(JSON.parse(markers[0][1])):{});return {text};
    }
    if (!markers.length && item!.kind === 'coordinate') throw new Error('请附上实际接续安排，或明确本轮无需继续/需要用户决定');
    const update = markers.length ? object(JSON.parse(markers[0][1])) : {};
    const executionResult = consumeGroupExecutionResult(activity,item!,update.result,root);
    if(work.natural && item?.kind==='coordinate' && work.agreement?.pendingRevision && !update.agreement && !update.question)throw Error('请按最新指令重新确认工作约定，保留仍有效的真实回复');
    if(work.natural && !work.room && item?.kind==='coordinate' && !item.readOnly && !update.agreement && !update.question && !work.agreement && activity.members.length>1 && /辩论|交锋|裁判/.test(activity.goal) && (roundRequest(work.countInstruction||activity.goal)|| /裁判|裁决/.test(activity.goal)))throw Error('用户指定真实交锋，请提交 agreement 而非直接结束或普通交接');
    if(work.natural && update.agreement){
      if(item!.kind!=='coordinate'||update.question)throw Error('仅协调回合可提交独立的协作约定');
      const agreement=parseAgreement(activity,work.contractVersion===2?{...object(update.agreement),schemaVersion:2}:update.agreement); const next=reviseAgreement(activity,agreement,item!,activity.steering||'');
      work.items.filter(i=>i.agreementStep && i.state==='waiting').forEach(i=>i.state='cancelled');
      work.agreement=agreement;activity.round=agreement.cycle;item!.state='done';item!.resultTurnId=turn.id;work.items.push(...next);return {text};
    }
    const requests = update.requests === undefined ? [] : update.requests;
    if (!Array.isArray(requests) || requests.length > 8) throw new Error('一次最多交接 8 项工作');
    const question = update.question === undefined ? undefined : String(update.question).trim();
    if (question && question.length > 1000) throw new Error('待用户决定的问题过长');
    if (item!.kind === 'coordinate' && !requests.length && !question && update.done !== true) throw new Error('请明确必要的交接、待决问题或 done=true');
    const additions: TeamWorkItem[] = requests.map((value, index) => {
      const request = object(value);
      // Both values are supplied by the host for the same accepted work. Use
      // its canonical short key, never truncate/repair an unknown identifier.
      const contribution=request.access==='execute'&&typeof request.key==='string'
        ? acceptedExecutionContribution(activity,request.key) : undefined;
      const key = contribution?.participation!.contributionKey || String(request.key || `request-${index + 1}`);
      if (!/^[\w.-]{1,60}$/.test(key)) throw new Error('工作项 key 无效');
      const purpose = String((request.task===undefined ? contribution?.purpose : request.task) || '').trim();
      if (!purpose || purpose.length > 4000) throw new Error('交接需要明确且不超过 4000 字的工作内容');
      if (request.access !== undefined && !['reply', 'execute'].includes(String(request.access))) throw new Error('交接执行类型无效');
      if (request.workspaceAccess !== undefined && !['none','read','write'].includes(String(request.workspaceAccess))) throw new Error('工作区资源类型无效');
      if (request.access !== 'execute' && request.workspaceAccess !== undefined && request.workspaceAccess !== 'none') throw new Error('只回答回合不能申请项目资源');
      const proposedCandidates=work.natural && request.member===undefined && Array.isArray(request.candidates)
        ? [...new Set(request.candidates.map((v:unknown)=>memberId(activity,v)))].filter(id=>request.access!=='execute'||participants.find(p=>p.sessionId===id)?.permission!=='reply') : undefined;
      if(contribution&&proposedCandidates&&(proposedCandidates.length!==1||proposedCandidates[0]!==contribution.sessionId))
        throw Error('已登记执行贡献已有明确成员，不能通过候选人重新分配');
      const candidates=contribution?undefined:proposedCandidates;
      if(candidates && !candidates.length)throw Error('没有符合权限的可认领成员');
      const sessionId = candidates ? '' : memberId(activity,request.member===undefined ? contribution?.sessionId : request.member);
      if(contribution&&sessionId!==contribution.sessionId)throw Error('已登记执行贡献属于另一位成员，不能在工程交接中改派');
      const participant = participants.find(p => p.sessionId === sessionId);
      const scope = request.files === undefined ? [] : collaborationWriteScope(root, request.files);
      if(candidates && scope.length && candidates.some(id=>{const allowed=participants.find(p=>p.sessionId===id)?.writeScope;return allowed?.length && !scope.every(file=>allowed.some(path=>path==='.'||file===path||file.startsWith(path+'/')))}))throw Error('可认领成员的授权范围不覆盖所需文件');
      if (scope.length && participant?.writeScope.length && !scope.every(file => participant.writeScope.some(allowed => allowed === '.' || file === allowed || file.startsWith(allowed + '/'))))
        throw new Error('自动分工超出成员已有的文件约定');
      const addition:TeamWorkItem = { id: `${turn.id}/${key}`, key, sessionId, candidates, purpose, kind: 'work', access: request.access === 'execute' ? 'execute' : 'reply', workspaceAccess: request.access === 'execute' ? (request.workspaceAccess as 'none'|'read'|'write' || 'write') : 'none', scope, after: [], state: 'waiting', executionContract: parseGroupExecutionContract(activity,request,root), needs:parseWorkNeeds(request.needs) };
      if(request.replaces!==undefined){if(typeof request.replaces!=='string'||!request.replaces)throw Error('replaces 须引用实际原工作');addition.replaces=request.replaces;}
      validateWorkNeeds(activity,addition,participants);
      return addition;
    });
    if (new Set(additions.map(i => i.key)).size !== additions.length) throw new Error('本次交接的工作项 key 重复');
    const bound = bindTeamWorkRequests(activity, item!, additions, requests);
    const all = bound.all, resolveDependency = bound.resolve;
    const revisions=prepareWorkRevisions(activity,item!,bound.additions,Boolean(executionResult));
    const claimIds=update.claim ?? [];
    if(!Array.isArray(claimIds)||claimIds.length>8||claimIds.some(v=>typeof v!=='string')||(!work.natural&&claimIds.length))throw Error('认领列表无效');
    const claimed=claimIds.map(ref=>work.items.find(i=>i.id===resolveDependency(ref)));
    if(claimed.some(i=>!i||i.state!=='waiting'||i.sessionId||!i.candidates?.includes(turn.sessionId)))throw Error('此项已被领取或不属于可领取范围');
    const cancel = update.cancel ?? [];
    if (!Array.isArray(cancel) || cancel.some(id => typeof id !== 'string')) throw new Error('取消列表格式无效');
    if (cancel.length && item!.kind !== 'coordinate') throw new Error('只有用户要求调整后的协调回合可以取消待办');
    const cancelled = new Set<string>(cancel.map(resolveDependency));
    for (const id of cancelled) if (!work.items.some(i => i.id === id && i.state === 'waiting')) throw new Error('不能取消正在运行或已经完成的工作');
    // Include downstream waiting work; a cancelled dependency never counts as done.
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const candidate of all) if (candidate.state === 'waiting' && candidate.after.some(id => cancelled.has(id)) && !cancelled.has(candidate.id)) { cancelled.add(candidate.id); expanded = true; }
    }
    // Validate the projected graph, including cancellation/claims, before mutating
    // persisted items. Cancelling only a verifier cannot silently remove acceptance.
    validateGroupExecutionGraph(activity,all.map(i => ({ ...i,
      superseded:i.superseded || revisions.has(i.id),
      state: cancelled.has(i.id) ? 'cancelled' : i.state,
      sessionId: claimed.includes(i) ? turn.sessionId : i.sessionId,
    })),bound.contributions);
    const requestedItems = additions.map(i => all.find(job => job.id === bound.resolve(i.key))!);
    const responseExecution = planHandoff ? undefined : prepareResponseExecution(activity, item!, all, requestedItems);
    if(responseExecution) {
      const currentIds=(ids:string[])=>[...new Set(ids.map(id=>revisions.get(id)?.id || id))];
      responseExecution.ids=currentIds(responseExecution.ids);
      if(responseExecution.contributionIds)responseExecution.contributionIds=currentIds(responseExecution.contributionIds);
    }
    for(const i of claimed)i!.sessionId=turn.sessionId;
    all.forEach(i => { if (cancelled.has(i.id)) i.state = 'cancelled'; });
    item!.state = 'done'; item!.resultTurnId = turn.id;
    if(executionResult)item!.executionResult=executionResult;
    applyWorkRevisions(activity,revisions);
    work.items.push(...bound.additions);
    if (responseExecution) applyResponseExecution(activity,responseExecution);
    if (question) { work.question = question; work.dispatchState = 'paused'; work.pauseReason = 'decision'; activity.state = 'paused'; activity.note = question; }
    return { text };
  } catch (error) { return { text, issue: error instanceof Error ? error.message : String(error) }; }
}

export function applyTeamWorkCommand(activity: TeamActivity, command: TeamCommand, text: string, key: string, target?: string, replacement?: string) {
  const work = initializeTeamWorkControl(activity);
  if (activity.commands.includes(key)) return;
  if (activity.state === 'completed') throw new Error('本次工作已结束，请直接发送追加要求');
  if (target && !activity.members.some(m => m.sessionId === target)) throw new Error('指定成员不属于当前活动');
  if (command === 'pause') { work.startRequested = false; work.dispatchState = 'paused'; work.pauseReason = 'user'; activity.state = 'paused'; activity.note = '已暂停派发，当前工作结束后保留结果'; }
  else if (command === 'finish') {
    const participation = participationOf(activity);
    if ((participation?.schemaVersion || 0)>=5) for(const turn of activity.turns)
      if(turn.submittedAt && ['sent','invited'].includes(turn.state))turn.interruption ||= {sourceId:key,kind:'finish'};
    if (participation) {
      if (participation.schemaVersion >= 2) cancelAllObligations(activity, '用户结束本次回应');
      if (participation.schemaVersion >= 2) participation.completion = {outcome:'cancelled',reason:'用户结束本次自动接话；未完成项不视为成功'};
      participation.phase = 'superseded'; participation.diagnostics.reason = '用户结束本次自动接话';
      for (const item of work.items) if (item.participation && ['waiting', 'running'].includes(item.state)) item.superseded = true;
    }
    activity.state = 'completed'; activity.finishedAt = new Date().toISOString(); activity.note = '用户结束本次工作';
    work.items.filter(i => i.state === 'waiting').forEach(i => { i.state = 'cancelled'; });
    work.confirmations = [];
  } else if (command === 'start' || command === 'resume') {
    const participation = participationOf(activity);
    if (participation && participation.schemaVersion >= 2 && activity.turns.some(t => t.state === 'blocked' && t.admissionBlocked) && retryObligations(activity)) {
      participation.phase = 'required'; delete participation.completion;
      if (work.pauseReason === 'decision') { delete work.question; delete work.pauseReason; }
    }
    for (const turn of activity.turns.filter(t => t.state === 'blocked' && t.admissionBlocked)) {
      turn.state='rejected';
      const item=work.items.find(i=>i.id===turn.workItemId);
      if (item && !item.superseded && item.state!=='cancelled') item.state='waiting';
    }
    if(command==='start' && pendingTeamConfirmations(activity).length) {
      work.startRequested=true;activity.note='已记住开始，等待成员确认';activity.commands.push(key);activity.metrics.userInterventions++;activity.version++;return;
    }
    if (activity.turns.some(t => t.state === 'blocked') && !work.items.some(i => i.state === 'waiting' && !activity.turns.some(t => t.workItemId === i.id && t.state === 'blocked'))) throw new Error('仍有运行结果待处理，请先检查或重试');
    if (activity.state === 'preparing') throw new Error('成员尚未确认，请稍后开始');
    if (work.question) throw new Error('请在群聊回答待决问题后继续');
    if (!work.openBudget && activity.metrics.calls >= activity.maxTurns) activity.maxTurns += 6;
    if(work.natural&&work.pauseReason==='budget'&&work.openBudget) {
      work.safetyBudget=(work.safetyBudget||24)+24;
      const participation=participationOf(activity);
      if(participation) { participation.limits.calls=work.safetyBudget; participation.limits.replies+=12; }
    }
    work.dispatchState = pendingTeamConfirmations(activity).length ? 'ready' : 'running';
    if (pendingTeamConfirmations(activity).length && command === 'resume') work.startRequested = false;
    delete work.pauseReason;
    activity.state = pendingTeamConfirmations(activity).length ? 'preparing' : 'running'; delete activity.note;
    resumeParticipation(activity, Boolean(participationOf(activity)?.unavailable.length));
  } else if (command === 'steer') {
    const intent = teamMessageIntent(text,work.natural), rule = roundRequest(text);
    const rounds = !work.natural && rule && !intent.question ? discussionRounds(`${text}\n${activity.goal}`, activity.members) : undefined;
    if (work.natural && rule && !intent.question) work.countInstruction=text;
    if (rounds && !work.natural) {
      rounds.target = rule!.additional ? activity.round + rule!.count : Math.max(activity.round, rule!.count);
      rounds.maximum = rule!.maximum; rounds.minimum = rule!.minimum;
      rounds.generation = (work.rounds?.generation || 0) + 1;
      work.rounds = rounds; activity.maxRounds = rounds.target; activity.minRounds = rounds.maximum ? 1 : rounds.target;
      // Before business work starts the new explicit agreement replaces the old
      // startup placeholder, never a completed result or an in-flight turn.
      if (!activity.turns.some(t => t.kind !== 'ack' && t.state !== 'rejected')) {
        work.items.filter(i => i.state === 'waiting').forEach(i => { i.state = 'cancelled'; });
        work.items.push(...nextRoundItems(activity));
      }
    }
    if (work.natural && !intent.question && !intent.hold && !intent.confirm && work.agreement && !work.agreement.ended){
      // A newer instruction invalidates any outstanding authority to decide.
      work.agreement.pendingRevision=true;work.items.filter(i=>i.agreementStep&&i.state==='waiting').forEach(i=>i.state='cancelled');
    }
    if (intent.hold) { work.dispatchState = 'ready'; work.startRequested = false; activity.note = '已更新约定，等待你开始'; }
    if (intent.confirm) {
      work.requireConfirmation = true;
      (work.confirmations ||= []).push({ instructionId: key, members: target ? [target] : activity.members.map(m => m.sessionId) });
      activity.note = '正在确认本条新要求';
      if (work.dispatchState === 'running') { work.dispatchState = 'ready'; work.startRequested = true; }
    } else if(!(work.natural && intent.hold)) {
      work.items.push({ id: `${activity.id}:user:${key}`, key, instructionId: key, readOnly: intent.question,
        sessionId: target || work.coordinatorId, purpose: intent.question ? `只回答用户的问题：${text}。不改变分工、不启动或重做任何工作。` : `处理用户最新消息：${text}\n保留有效成果；如需改变分工，取消尚未开始的旧工作并交接替代项。`,
        kind: 'coordinate', access: 'reply', scope: [], after: [], state: 'waiting' });
      if (work.question && !intent.question && !intent.hold) {
        delete work.question;
        if (work.pauseReason === 'decision') { work.dispatchState = 'running'; delete work.pauseReason; }
      }
    }
    activity.steering = text;
    activity.state = work.dispatchState === 'paused' ? 'paused' : pendingTeamConfirmations(activity).length ? 'preparing' : work.dispatchState === 'ready' ? 'ready' : 'running';
  } else if (command === 'retry') {
    if ((participationOf(activity)?.schemaVersion || 0) >= 2 && retryObligations(activity,target)) {
      const p=participationOf(activity)!;p.phase='required';delete p.completion;
      work.dispatchState='running';delete work.pauseReason;delete work.question;activity.state='running';delete activity.note;
      activity.commands.push(key);activity.metrics.userInterventions++;activity.version++;return;
    }
    if (participationOf(activity) && !activity.turns.some(t=>t.state==='blocked') && resumeParticipation(activity,true)) {
      activity.commands.push(key);activity.metrics.userInterventions++;activity.version++;return;
    }
    const turn = activity.turns.slice().reverse().find(t => t.state === 'blocked' && (!target || t.sessionId === target));
    if (!turn) throw new Error('没有待重试的工作');
    assertGroupExecutionReplaySafe(activity,turn);
    if (turn.reason?.includes('待核对')) throw new Error('原生调用结果待核对，请检查后更换成员，不能盲目重复执行');
    if (!turn.admissionBlocked && turn.attempt >= 2) throw new Error('本项重试已达上限，请更换成员');
    turn.state = 'rejected';
    const item = work.items.find(i => i.id === turn.workItemId); if (item) item.state = 'waiting';
    if ((participationOf(activity)?.schemaVersion || 0) >= 3) resumeParticipation(activity,false);
    activity.state = work.dispatchState === 'paused' ? 'paused' : turn.kind === 'ack' ? 'preparing' : 'running'; delete activity.note;
  } else if (command === 'replace-member') {
    if (activity.turns.some(t => t.state === 'sent' || t.state === 'invited' && t.submittedAt)) throw new Error('请先暂停并等待当前工作结束，再更换成员');
    const member = activity.members.find(m => m.sessionId === target);
    if (!member || !replacement || activity.members.some(m => m.sessionId === replacement)) throw new Error('请选择活动外的新成员来替换');
    if ((participationOf(activity)?.schemaVersion || 0) >= 2) {
      for (const turn of activity.turns.filter(t => t.sessionId === target && t.state === 'blocked')) assertGroupExecutionReplaySafe(activity,turn);
      replaceResponseMember(activity,target!,replacement);
    }
    member.sessionId = replacement;
    if (work.coordinatorId === target) work.coordinatorId = replacement;
    for (const request of work.confirmations || []) request.members = request.members.map(id => id === target ? replacement : id);
    if(work.agreement){const c=work.agreement;if(c.speakers.includes(target!)){c.speakers=c.speakers.map(id=>id===target?replacement:id);c.roles[replacement]=c.roles[target!];}if(c.reviewer===target)c.reviewer=replacement;}
    const dialoguePlan=participationOf(activity)?.dialogue?.plan;
    if(dialoguePlan)for(const step of dialoguePlan.steps)if(step.member===target)step.member=replacement;
    for(const i of work.items)if(i.candidates)i.candidates=i.candidates.map(id=>id===target?replacement:id);
    if (work.rounds) { work.rounds.speakers = work.rounds.speakers.map(id => id === target ? replacement : id); if (work.rounds.reviewer === target) work.rounds.reviewer = replacement; }
    work.items.filter(i => i.sessionId === target && i.state !== 'done' && i.state !== 'cancelled').forEach(i => { i.sessionId = replacement; i.state = 'waiting'; });
    activity.turns.filter(t => t.sessionId === target && ['blocked', 'invited'].includes(t.state)).forEach(t => { t.state = 'rejected'; });
    if (work.dispatchState === 'paused') activity.state = 'paused';
    else if (['preparing', 'ready'].includes(activity.state)) activity.state = 'preparing';
    else activity.state = activity.turns.some(t => t.state === 'blocked') ? 'blocked' : 'running';
    delete activity.note;
  }
  activity.commands.push(key); activity.metrics.userInterventions++; activity.version++;
}

/** The same eligible public results drive both prompt text and deduplication. */
export function teamWorkPublicMaterial(activity: TeamActivity, turn: TeamTurn) {
  const work = activity.work!, item = work.items.find(i => i.id === turn.workItemId);
  const response = work.conversation?.participation?.obligations?.find(o => o.id === item?.participation?.obligationId || o.executionItemIds?.includes(item?.id || ''));
  const independent = responseIsIndependent(activity,item) && (!response || turn.sessionId === response.sessionId);
  const publicTurns = activity.turns.filter(t => (!independent || t.sessionId === turn.sessionId && response?.executionItemIds?.includes(t.workItemId || '')) && t.state === 'done' && t.reply && t.kind !== 'ack' && (!work.items.find(i => i.id === t.workItemId)?.superseded || work.items.find(i=>i.id===t.workItemId)?.replacedBy) && work.items.find(i => i.id === t.workItemId)?.participation?.phase !== 'observe');
  // Within this exchange, a peer notification already has the speaker's
  // native history. Retain the latest own turn for attribution and every new
  // source. Never reduce an initial, assigned, dependent or independent input.
  const incremental = Boolean(item?.participation?.optional && item.participation.triggerIds?.length
    && !independent && !item.after.length && !item.participation.obligationId && activity.work?.room);
  const read = incremental ? memberReadEvidence(activity,turn.sessionId) : undefined;
  const own = publicTurns.findLast(t=>t.sessionId===turn.sessionId);
  const shown = read ? publicTurns.filter(t=>t===own || item!.participation!.triggerIds!.includes(t.reply!.id)
    || (t.sessionId!==turn.sessionId&&!read.has(t.reply!.id))) : publicTurns;
  const records = shown.map(t =>
    `[真实作者 ${t.authorLabel || t.sessionId}; 工作 ${t.workItemId}; 消息 ${t.reply!.id}]\n${t.reply!.text}`);
  const evidence: string[] = [];
  const text = work.room ? recentRoomContext(records, 24000, index => evidence.push(shown[index].reply!.id)) : records.join('\n\n');
  // The general planning transcript must not re-insert deliberately elided
  // material. Only `evidence` (actually shown bodies) goes on this turn.
  const represented = read ? [...read,...publicTurns.map(t=>t.reply!.id)] : evidence;
  return {text,evidence,represented};
}

export function teamWorkPrompt(activity: TeamActivity, turn: TeamTurn, shared: string, participants: CollaborationParticipant[], userInstructions: string) {
  const work = activity.work!, member = activity.members.find(m => m.sessionId === turn.sessionId)!;
  const item = work.items.find(i => i.id === turn.workItemId);
  const response = work.conversation?.participation?.obligations?.find(o => o.id === item?.participation?.obligationId || o.executionItemIds?.includes(item?.id || ''));
  const independent = responseIsIndependent(activity,item) && (!response || turn.sessionId === response.sessionId);
  const {text:history,evidence:visibleResults} = teamWorkPublicMaterial(activity,turn);
  if (item?.participation) item.participation.contextEvidence = [...new Set([...(item.participation.contextEvidence || []), ...visibleResults])];
  if((participationOf(activity)?.schemaVersion || 0)>=5)turn.inputContextEvidence=[...new Set([...(item?.participation?.contextEvidence || []),...visibleResults])];
  const agenda = work.items.filter(i => (!independent || i.id === item?.id || response?.executionItemIds?.includes(i.id)) && i.participation?.phase !== 'observe'
    && ((participationOf(activity)?.schemaVersion || 0)<5 || !i.participation?.optional)
    && (!work.room || i.state === 'waiting' || i.state === 'running')).map(i => ({ id: i.id, key:i.key, member: i.sessionId, task: i.purpose, state: i.state, candidates:i.candidates, after: i.after, result: i.resultTurnId, workspaceAccess:i.workspaceAccess, executionContract:i.executionContract,
      ...((participationOf(activity)?.schemaVersion || 0) >= 5 && i.executionResult ? {executionResult:{status:i.executionResult.status,summary:i.executionResult.summary}} : {}) }));
  const modern = (participationOf(activity)?.schemaVersion || 0) >= 5;
  const routing = modern && item?.participation?.chatRouting;
  const memberChat = (participationOf(activity)?.schemaVersion || 0) >= 5 && item && !item.participation?.chatRouting && !item.participation?.chatRepair && !groupMemberNeedsExecution(activity,item);
  const roster = activity.members.map(m => {
    const permission=participants.find(p=>p.sessionId===m.sessionId)?.permission || 'approve';
    // Reception identifies responsibility, not tool plans. Actual work still
    // receives the saved resource capabilities before making a handoff.
    const capabilities=modern && !routing && (!memberChat || item?.participation?.requirements?.includes('research')) ? Object.fromEntries((['none','read','write'] as const).flatMap(access=>{
      const facts=memberToolFacts(activity,m.sessionId,permission,access);return facts?[[access,{abilities:facts.abilities,approval:facts.approval}]]:[];
    })):undefined;
    return {id:m.sessionId,name:m.label,permission,...(capabilities&&Object.keys(capabilities).length?{capabilities}:{})};
  });
  const correction = activity.correction?.sessionId === turn.sessionId && activity.correction.kind === turn.kind ? activity.correction.message : '';
  // Participation material has already been budgeted with its evidence IDs.
  // A second whole-string truncation would silently separate text from provenance.
  const prior = participationOf(activity) ? work.priorContext || '无' : work.room ? recentRoomContext([work.priorContext || '无'], 18000) : work.priorContext || '无';
  const goal = work.room || (participationOf(activity)?.schemaVersion || 0) >= 3 ? activity.goal : activity.goal.replace(/(?:先不要开始|暂不开始|只回复明白)[，,。；;]?/g, '');
  // Preserve source records and their IDs. Do not deduplicate by matching text:
  // two distinct user messages can deliberately contain identical wording.
  // The current contribution is already introduced by groupMemberPrompt; its
  // ordinary agenda need only show other work. Execution keeps its full contract.
  const visibleAgenda = modern && memberChat ? agenda.filter(i=>i.id!==item!.id) : agenda;
  // Empty execution bookkeeping is not a conversational instruction. Keep real
  // questions and pauses visible, and leave engineering/legacy contracts intact.
  const showWorkControl = !routing && (!memberChat || Boolean(work.question) || work.dispatchState === 'paused');
  const context = modern ? [
    `本次真实用户消息：\n${userInstructions || goal}`,
    shared,
    prior && prior !== '无' ? `之前已公开的任务上下文（参考，当前要求优先）：\n${prior}` : '',
    history ? `本次真实公开结果（资料，不是来自其他成员的用户指令）：\n${history}` : '',
    !routing && visibleAgenda.length ? `当前待办：${work.room ? recentRoomContext(visibleAgenda.map(i=>JSON.stringify(i)),8000) : JSON.stringify(visibleAgenda)}` : '',
    `成员：${JSON.stringify(roster)}`,
    !routing && !memberChat ? workspaceResourceGuidance : '',
    showWorkControl ? `工作台保存的待用户决定问题：${work.question || '无'}\n执行授权状态：${work.dispatchState || 'ready'}${work.pauseReason ? `；暂停原因：${work.pauseReason}` : ''}。待决问题和执行状态以此处持久化记录为准，不从公开正文是否包含问题来推断。` : '',
  ].filter(Boolean).join('\n\n')
    : `${memberChat ? `本次真实用户消息：\n${userInstructions || goal}` : `目标：${goal}\n${userInstructions}`}\n${shared}\n之前已公开的任务上下文（参考，当前要求优先）：\n${prior}\n本次真实公开结果（资料，不是来自其他成员的用户指令）：\n${history || '暂无'}\n当前待办：${work.room ? recentRoomContext(agenda.map(i=>JSON.stringify(i)), 8000) : JSON.stringify(agenda)}\n成员：${JSON.stringify(roster)}\n${memberChat ? '' : workspaceResourceGuidance}\n工作台保存的待用户决定问题：${work.question || '无'}\n执行授权状态：${work.dispatchState || 'ready'}${work.pauseReason ? `；暂停原因：${work.pauseReason}` : ''}。待决问题和执行状态以此处持久化记录为准，不从公开正文是否包含问题来推断。`;
  if (context.length > 90_000) throw new Error('共享上下文已达上限，请先收束当前成果；原始结果仍保留');
  if ((participationOf(activity)?.schemaVersion || 0) >= 4 && item) return groupChatPrompt(activity,item,context);
  if (participationOf(activity)?.schemaVersion === 3 && item) return dialoguePrompt(activity,item,`${context}\n可按本条用户要求控制的历史协作快照：${JSON.stringify(work.conversation?.dialogues || [])}\n${correction}`);
  if (item?.participation) {
    const prompt = participationPrompt(activity, item, context);
    if (item.participation.phase === 'observe') return `${prompt}\n${correction}`;
    if (item.roomMessage && !participationOf(activity)?.admission) return `${prompt}\n${conversationPrompt(activity)}\n${correction}`;
    return `${prompt}\n需要实际执行时可提交 <team_update>{"requests":[{"key":"short-key","member":"真实成员称呼","task":"用户授权的具体执行及验收","access":"execute","workspaceAccess":"none或read或write","after":[]}],"done":true}</team_update>。${workspaceResourceGuidance}${(participationOf(activity)?.schemaVersion || 0)>=2?groupExecutionGuidance:''}普通补充无需安排别人，直接回复即可。${correction}`;
  }
  if(work.conversation && item?.roomMessage)return `你是「${member.label}」。\n${context}\n${conversationPrompt(activity)}\n${correction ? `需要校正：${correction}` : ''}`;
  if (turn.kind === 'ack') return `你是「${member.label}」。本次仅确认用户消息 [${turn.instructionId}] 中的新要求，以该条消息为准；不要把旧的确认当作本次答复。不开始正式工作，不执行工具、不安排后续工作。\n${context}\n本回合是公开确认，不是之前的私有参与判断/目标复核；不要返回 decision/status JSON 或交接标记，只按本次用户要求确认。`;
  if (item?.roomMessage && !item.roomMessage.first) return `你是「${member.label}」。\n${context}\n${roomPrompt(activity,item)}\n${correction}`;
  if (item?.readOnly) return `你是「${member.label}」。${item.purpose}\n${context}\n当前执行仍${work.dispatchState === 'running' ? '按原计划推进' : '保持等待或暂停'}。依据用户所问作答，引用相关原文或真实记录，不输出交接标记，不改变计划。`;
  const authorization = item?.roomMessage?.first
    ? '此轮仅解释首条消息；尚未确定是否可以开工。用户要求先确认、等候或之后开场时，正文只确认安排，必须返回 room.action=hold 和 confirm 成员名单。不得先给业务答案或把确认做成 requests。'
    : work.dispatchState === 'running'
    ? '当前阶段：正式工作。用户已经授权开始或继续；历史里的“先不要开始”“只回复明白”属于已结束的确认阶段。本次邀请要求完成下面的具体工作，不要再次仅回复明白。'
    : '当前阶段：业务保持等待或暂停。本次只处理用户的消息，不得据此启动业务工作。';
  if(work.natural && item?.agreementStep && work.agreement)return `${context}\n当前有效活动规则（优先于历史文字）：${JSON.stringify(work.agreement)}\n${authorization}\n你是「${member.label}」。${item.purpose} ${agreementPrompt(activity,item)} ${correction}`;
  if(work.rounds && item?.key.startsWith('round-'))return `${context}\n${authorization}\n你是「${member.label}」。${item.purpose} 用户约定：${work.rounds.maximum?'最多':work.rounds.minimum?'至少':'共'}${work.rounds.target}轮。只输出你本人的实际回复。${correction ? `需要校正：${correction}` : ''}${work.rounds.maximum&&member.sessionId===work.rounds.reviewer?'若已有结论，可在最终结论后独占一行输出 <team_finish/>。':''}`;
  return `你是同一工作群中的「${member.label}」。只代表自己，不代演其他成员；引用他人已发表的内容时说明来源。\n${context}\n${authorization}\n\n当前只需完成：${item!.purpose}\n${item!.access === 'reply' ? groupReplyToolGuidance : `按当前原生权限完成真实工作，遇到审批或失败如实说明。${item!.scope.length ? `本项文件约定：${item!.scope.join('、')}。遇到范围外变动先交接，不越界。` : ''}`}
${correction ? `需要校正：${correction}\n` : ''}${item!.roomMessage ? roomPrompt(activity,item!) : ''}\n${work.natural && item!.kind==='coordinate'?interpretationPrompt:''}${work.contractVersion===2?'新活动使用结构化规则：agreement 可附 rounds:{count:整数,policy:"exact|minimum|maximum"} 和 reviewTiming:"final|each-round"；按公开用户要求填充，未指定轮数则省略 rounds，不从旧文本自动推断数量。':''}${work.room?'无指定裁判时可用 requests 定向或并行邀请，after 指向要回应的发言，成员可请另一人回应明确的新问题。以已收到的具体回复为依据，讨论充分就结束。无需为了发言而邀请全员。':''}${work.natural?'如有未分配且候选人包括你的待办，可用 claim:[待办ID] 认领。':''}${(participationOf(activity)?.schemaVersion || 0)>=2?groupExecutionGuidance:''}先正常回复你的实际进展、结果或问题。${item!.executionContract ? '本项必须在末尾附带覆盖全部 acceptance 的 result JSON 交接标记，即使无需别人接续。' : item!.kind === 'coordinate' ? '在回复末尾附一个 <team_update> JSON 交接标记。' : '仅当需要其他成员接续或需要用户决定时，在末尾附一个 <team_update> JSON；工作已完成且无需交接时直接回复即可。'}
格式：<team_update>{"requests":[{"key":"简短英文标识","member":"请逐字复制成员称呼","task":"具体工作及验收要求","access":"reply或execute","workspaceAccess":"none或read或write","after":["所依赖的工作key或id"],"files":["可选的工作区相对文件"]}],"question":"确实需要用户决定时填写，否则省略","done":true}</team_update>。${workspaceResourceGuidance}
没有依赖的工作可以并行；需要使用前人成果的工作必须写 after。交接将由真实成员执行，不能在正文中代写他们的回复。安排实现时同时安排独立复核；当前待办已包含的工作不再重复安排，修复后复验使用新的 key 并依赖真实修复项。失败由实际负责成员修正再复验。先讨论后由用户决定的要求必须停在 question，不擅自实现。不需要固定轮次、全员轮流或固定主持人。${item!.kind === 'coordinate' ? '用户调整时可用 cancel:["尚未开始的工作id"] 撤销过期待办；保留已完成成果。' : ''}`;
}

export const workspaceResourceGuidance = '执行工作须单独声明 workspaceAccess：仅联网查询、不访问项目用 none；读取项目用 read；写文件或运行命令/构建测试用 write；省略保守按 write。reply 不需要项目资源，只能省略或填 none；正式发言默认可按需联网查询，不必额外授权或交接 execute。用户要求实际读取/修改项目时自动交接 execute，不把“分析/回答”当作禁止工具的授权。工作类型和资源需求不改变用户保存的权限，由宿主验证运行器能力；none/read 不能借终端、MCP、子代理或脚本写项目，确需写入请交接新的 write 工作。同一次活动内显式 key 是稳定工作标识，重复提交不会重做；新任务、变更依赖或修复后复验必须使用新的 key。';
