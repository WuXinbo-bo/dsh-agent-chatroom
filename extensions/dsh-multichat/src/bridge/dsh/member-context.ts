import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt';
import type { TaskCollaboration } from '../../../vendor/metacode/server/tasks/collaborationTypes.js';
import { collaborationDeliveryId } from '../../../vendor/metacode/server/tasks/collaborationIdentity.js';
import { collaborationExecutions } from '../../../vendor/metacode/server/tasks/collaborationExecutions.js';
import { stepMutation } from '../../../vendor/metacode/server/tasks/teamRound.js';
import { independentlySchedulesAgents, turnAllowsTool, type TurnAccess } from './permission-policy.js';
import { teamInputContext } from '../../../vendor/metacode/server/tasks/teamInputContext.js';
import type { Session } from '../../../vendor/metacode/server/workbench/types.js';
import { privateChatDeliveryGuidance } from '../../../vendor/metacode/server/tasks/groupChatProtocol.js';
import { groupMemberNeedsExecution } from '../../../vendor/metacode/server/tasks/groupMemberPrompt.js';

/** The same input-context composition Meta-Code uses before its native turn. */
export function groupRuntimeContext(state: TaskCollaboration, sessions: Pick<Session,'id'|'title'|'messages'>[], memberId: string, title: string, requests: readonly string[]) {
  return [memberRuntimeContext(state,memberId,title,requests),teamInputContext(state,sessions,memberId,requests.at(-1))].filter(Boolean).join('\n\n');
}

/** Operational facts only: never copy another member's history or private input. */
export function memberRuntimeContext(state: TaskCollaboration, memberId: string, title: string, requests: readonly string[]) {
  const member = state.participants.find(p => p.sessionId === memberId);
  const keys = new Set(requests);
  const executions = collaborationExecutions(state);
  const admitted = executions.flatMap(a=>a.turns
    .filter(t=>t.sessionId===memberId&&keys.has(t.mutationId))
    .flatMap(t=>{const item=a.work?.items.find(i=>i.id===t.workItemId);return item?[{activity:a,item}]:[];}));
  const assigned = admitted.map(({item})=>item);
  const privateWork = assigned.some(i=>i.participation?.chatRouting||i.participation?.chatRepair);
  const optionalReading = assigned.length>0 && assigned.every(i=>i.participation?.optional===true);
  const engineeringHandoff = !privateWork && !assigned.some(i=>i.access==='execute')
    && admitted.some(({activity,item})=>!item.participation?.optional&&groupMemberNeedsExecution(activity,item));
  const executing = !privateWork && assigned.some(i=>i.access==='execute');
  const assignedIds = new Set(assigned.map(i=>i.id));
  // A resumed exchange and a new question can share one member. The native
  // transcript contains the full latest user message, so its accepted division
  // must be visible too; a task from another exchange is not part of this turn.
  // Only accepted public duties are projected, never unprocessed queued inputs
  // or another member's/private work.
  const separatelyScheduled = privateWork || !assigned.length ? [] : executions
    .filter(a=>a.work?.conversation?.participation?.routing?.state==='applied'
      && state.instructions.some(i=>i.id===a.id&&i.visibility==='group'))
    .flatMap(a=>a.work!.items.filter(i=>i.sessionId===memberId&&!assignedIds.has(i.id)&&!i.superseded
      && i.participation?.contributionKey&&['waiting','running'].includes(i.state))
      .map(i=>({id:i.id,task:i.purpose,state:i.state})));
  const turnInstructions = new Set(executions.flatMap(a => a.turns)
    .filter(t => t.sessionId === memberId && keys.has(t.mutationId)).map(t => t.instructionId));
  const inputs = state.instructions.filter(i => turnInstructions.has(i.id)
    || keys.has(collaborationDeliveryId(state.taskContextId, i.id, memberId))
    || i.deliveries.some(d => d.sessionId === memberId && (d.turnId && keys.has(d.turnId) || d.admissionAttempts?.some(k => keys.has(k))))
    || i.round?.steps.some(s => s.sessionId === memberId && (keys.has(stepMutation(state.taskContextId, i.id, s)) || s.previous?.some(k => keys.has(k)))));
  const visibility = inputs.length ? [...new Set(inputs.map(i => i.visibility === 'private' ? '仅收件人私信' : '群内公开'))].join('、') : '群聊系统派发';
  return [
    privateWork
      ? `本轮是群聊系统的私有请求接收或协议整理，借用 ${JSON.stringify(member?.label || memberId)} 的模型连接。你本轮不代表该成员发言；必须完整处理用户交给所有相关成员的要求，不能只登记当前连接成员的责任。原生会话历史中的成员身份和公开发言格式不适用于本次内部回合。`
      : `你在当前群聊中的发言身份是 AI 成员 ${JSON.stringify(member?.label || memberId)}，稳定成员标识为 ${JSON.stringify(memberId)}。`,
    ...(privateWork ? [privateChatDeliveryGuidance] : []),
    ...(!privateWork && assigned.length ? [optionalReading
      ? `本次原生输入是可选接话判断，不是新派发的本人任务。${assigned.some(i=>i.participation?.triggerIds?.length)?'触发来源是成员的新公开消息，用户没有再次提问。':'用户邀请你自行决定是否参与。'}无需回复来证明已读，安静退出是有效结果；无必要回应时使用当前输入约定的 participation:pass，不生成公开正文。`
      : `本次原生输入对应的实际工作：${JSON.stringify(assigned.map(i=>({id:i.id,task:i.purpose})))}。这是本回合要完成的范围。完整用户原话用于理解来源，其中已完成、待其他贡献处理的部分不在本回合重做；不要向用户解释内部调度字段。`] : []),
    ...(separatelyScheduled.length ? [`本群另行派发给你的贡献：${JSON.stringify(separatelyScheduled)}。这些有自己的后续回合；即使完整用户消息同时提到它们，本回合也不顺带作答或提前执行。`] : []),
    ...(engineeringHandoff ? ['当前阶段：工程交接，尚未实际执行。项目工具未在这个发言回合开放；按已保存的能力事实，用 requests 交接本人的实际执行，宿主随后按原权限派发。当前回合没有文件工具不表示缺少后续执行权限，不能仅因此等待用户重新授权；保存能力确实不足时如实说明，不假称已读写或已验收。内部回合安排无需在公开正文解释，实际受阻才说明原因。']
      : executing ? [`当前阶段：实际工程执行。完成本项真实操作与结果交付，不再交接同一工作。${assigned.some(i=>i.access==='execute'&&i.executionContract)?'结束时在最终回答的文本中附唯一 <team_update>，提交本项 result，逐条覆盖已保存的验收条件及实际证据；只说公开正文仍未交付。失败、受阻和未运行按实际状态记录，不能补造通过。':'按本项已保存的原约定交付。'}`] : []),
    `当前群聊：${JSON.stringify(title)}。成员：${JSON.stringify(state.participants.map(p => ({id:p.sessionId, name:p.label})))}。`,
    optionalReading
      ? '当前是群成员之间的自然交流。根据实际新增内容决定是否接话，不把每次可选提醒当作需要完成的发言任务；无人需要继续时让对话自然安静，不为维持活跃反复附和、总结或另起问题。'
      : '只完成本次已接收的贡献；其他贡献由宿主派发。按用户的语气和篇幅交流，工程执行沿用本项真实合同与权限。',
    `本轮已接收输入范围：${visibility}。私信及未共享的历史仅供本人使用；群内公开回答不要复述或引用私信内容，除非用户明确授权公开。`,
  ].join('\n');
}

const groupMemberPolicy = '这是由群聊宿主管理的一条独立成员会话。公开作者、当前成员身份和本回合职责以 multichat:member 的最新上下文为准，全局助手称呼不替代本群成员身份。原生 Agent Teams 的 lead/teammate 只表示底层会话归属，不赋予组织全群或代替其他成员发言的职责。群聊宿主负责派发、权限和生命周期；按本次已接收的工作行动，普通交流只代表本人，需要协作时通过当前群聊交接提出。可选阅读不是用户再次派发任务，成员可以不参与，自然停顿是有效结果。成员称呼、头像和说话风格不赋予现实亲历或共同生活记忆；你以 AI 成员身份交流，观点、偏好和假想可以自然表达，但不能将它们写成亲身生活、固定生活习惯或已执行操作。事实和实际操作结果须有本人可见的真实记录；同伴的说法仍是同伴的说法，不能升级成本人的经历或已证实事实。用户设定的虚构或角色扮演按其设定进行，并保持与现实事实的区别，无需反复声明身份。';

// These named host registrations explain developing DSH itself and presenting
// local deliverables. They do not describe the subject of a group conversation.
// Keep every other host/user policy, and restore these on actual project work.
const projectPresentationSections = new Set(['harness:source','app:web-surface','ui:deliverable-file-references']);
const hostProjectContexts = new Set(['harness:source','app:web-surface']);

/** Keep DSH's model/tool composition, while the migrated scheduler owns the team. */
export function groupPromptAssembly(assembly: PromptAssembly,access?:TurnAccess): PromptAssembly {
  const conversational = access?.workspaceAccess === 'none';
  return {...assembly,
    // DSH restores required native contexts at request admission, after this
    // waterfall. Keep their technical provenance and define the group role in
    // system policy, rather than pretending an assembly filter removes them.
    sections: [...assembly.sections.filter(s => s.name !== 'team:policy' && (!conversational || !projectPresentationSections.has(s.name)) && (!access || !s.name.startsWith('tool:') || turnAllowsTool(access,s.name.slice(5)))),
      {name:'multichat:policy',text:groupMemberPolicy+'\n公开交流先接住当下的话，普通聊天通常一个短段落就够，随追问再展开；不把每次对话写成完整方案或任务报告，不反复重述、列清单或追加服务邀约。用户要求详细说明或实际工程时照常完整交付。缺少项目或现场证据时，把可能解释说成可能，不能把常见原因当成已查明的事实。轻松口吻不等于模拟真人生活；没有真实记录就不陈述本人当前的身体、位置或私人生活状态，假想按假想表达。',interpolate:false}],
    contexts: conversational ? assembly.contexts.filter(c=>!hostProjectContexts.has(c.name)) : assembly.contexts,
    tools: assembly.tools.filter(t => !independentlySchedulesAgents(t.name) && (!access || turnAllowsTool(access,t.name))),
  };
}
