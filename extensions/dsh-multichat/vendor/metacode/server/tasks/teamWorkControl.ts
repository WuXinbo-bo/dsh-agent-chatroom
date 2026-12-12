import type { TeamActivity } from './teamActivity.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import { discussionRounds, nextRoundItems } from './workRounds.js';
import { collaborationExecutions } from './collaborationExecutions.js';
import { teamTurnReceiptKind } from './teamTurnReceipt.js';

export type TeamConfirmation = { instructionId: string; members: string[] };

/** Execution authorization is independent of messages, invitations and failures. */
export function initializeTeamWorkControl(a: TeamActivity, ledger?: TaskCollaboration) {
  const work = a.work!;
  work.dispatchState ??= a.state === 'running' || a.state === 'blocked' ? 'running'
    : a.state === 'paused' ? 'paused' : 'ready';
  if (work.dispatchState === 'paused') work.pauseReason ??= work.question ? 'decision' : 'user';
  if (!work.confirmations && (!work.requireConfirmation || ledger)) {
    work.confirmations = [];
    const first = ledger?.instructions.find(i => i.activityId === a.id && i.visibility !== 'private');
    if (work.requireConfirmation && first) work.confirmations.push({ instructionId: first.id, members: a.members.map(m => m.sessionId) });
  }
  // Upgrade only unstarted work. Persisted unanswered public confirmations are
  // still pending requests; never replay a completed reply or resume business.
  if (ledger && !work.controlVersion) {
    if (!a.turns.some(t => t.kind !== 'ack' && t.submittedAt)) {
      const instructions = ledger.instructions.filter(i => i.activityId === a.id && i.visibility !== 'private');
      for (const instruction of instructions) {
        if (!teamMessageIntent(instruction.text).confirm) continue;
        if (!work.confirmations!.some(r => r.instructionId === instruction.id))
          work.confirmations!.push({instructionId: instruction.id, members: instruction.deliveries.map(d => d.sessionId)});
        work.items.filter(i => i.instructionId === instruction.id || i.id === `${a.id}:user:${instruction.id}`)
          .filter(i => i.state === 'waiting').forEach(i => { i.state = 'cancelled'; });
      }
      const rules = [...instructions].reverse().map(i => discussionRounds(`${i.text}\n${a.goal}`, a.members)).find(Boolean);
      if (rules && !work.rounds) {
        work.rounds = rules; a.maxRounds = rules.target; a.minRounds = rules.maximum ? 1 : rules.target;
        work.items.filter(i => i.state === 'waiting').forEach(i => { i.state = 'cancelled'; });
        work.items.push(...nextRoundItems(a));
      }
    }
    work.controlVersion = 1;
  }
  return work;
}

export function pendingTeamConfirmations(a: TeamActivity, scoped = true) {
  const gate = scoped ? a.work?.room?.startGate : undefined;
  return (a.work?.confirmations || []).flatMap(request => request.members
    .filter(sessionId => (!gate || gate.some(g => g.instructionId===request.instructionId && g.sessionId===sessionId)) && !a.turns.some(t => t.instructionId === request.instructionId && t.sessionId === sessionId && t.kind === 'ack' && t.state === 'done'))
    .map(sessionId => ({ instructionId: request.instructionId, sessionId })));
}

export function teamMessageIntent(text: string, natural = false) {
  const hold = /先不要开始|暂(?:时)?不(?:要)?开始|(?:先|继续|保持).{0,4}(?:等待|暂停)|不要(?:开始|执行)|等我.{0,8}(?:开始|确认|通知)/u.test(text);
  const confirm = /(?:只|请|再次|重新|都|各自|分别|收到后).{0,12}(?:回复|确认|答复).{0,12}(?:明白|收到|理解|确认|知晓)|(?:回复|确认).{0,8}(?:明白|收到|理解)|(?:请|再次|重新).{0,5}确认(?:一下|收到|以上|规则|要求|角色|理解|分工)/u.test(text)
    && !/(?:不用|无需|不必|不要|不需要).{0,4}(?:确认|回复|答复)/u.test(text);
  const question = /[?？]\s*$|(?:现在|目前|当前).{0,8}(?:进度|进展|状态)|(?:进度|进展|状态).{0,8}(?:如何|怎样|怎么样)|^(?:请问|为什么|怎么|能否|是否|告诉我)/u.test(text);
  const directAcknowledgement = natural && /(?:只|仅|先)(?:需|要)?(?:确认收到|回(?:一句|个)?[“「]?(?:收到|明白)|报个到)/u.test(text) && !/(?:不必|不要|无需|不用|不需要)[^，,。；;\n]{0,4}(?:确认|回复|回个)/u.test(text);
  return { hold, confirm: confirm || directAcknowledgement, question };
}

/** Project only evidence for this instruction. Being in the group is not delivery. */
export function syncTeamInstructionReceipts(ledger: TaskCollaboration, a: TeamActivity) {
  for (const instruction of ledger.instructions.filter(i => i.exchangeId===a.id || i.activityId === a.id)) {
    const message = a.work?.items.find(i => i.roomMessage && i.instructionId === instruction.id);
    if (message?.roomMessage) {
      const failure = a.turns.find(t => t.workItemId === message.id && t.state === 'blocked');
      const p = a.work?.conversation?.participation;
      const receptionEffect = p?.admission?.state === 'applied'
        ? p.completion?.reason || (p.obligations?.length ? '已接收成员本人责任，等待本人结果' : '已接收，正在处理') : undefined;
      instruction.effect = receptionEffect || message.roomMessage.effect || (failure ? `未生效：${failure.reason || '请查看成员状态'}` : message.state === 'done' ? undefined : '已收到，正在处理');
    }
    for (const delivery of instruction.deliveries) {
      const turns = collaborationExecutions(ledger).flatMap(e=>e.turns.filter(t => teamTurnReceiptKind(e, t) === 'public')).filter(t => t.instructionId === instruction.id && t.sessionId === delivery.sessionId);
      const turn = turns.find(t => t.state === 'done') || turns.at(-1);
      delivery.receipt = turn?.state === 'done' && Boolean(turn.reply?.text) ? 'replied' : turn?.state === 'blocked' ? 'failed'
        : turn?.state === 'sent' ? 'running' : turn?.submittedAt ? 'queued' : 'recorded';
      delivery.status = delivery.receipt === 'failed' ? 'failed'
        : delivery.receipt === 'replied' || delivery.receipt === 'running' ? 'delivered' : 'pending';
      delivery.turnId = turn?.id;
      delivery.replyMessageId = turn?.reply?.id;
      delivery.error = turn?.state === 'blocked' ? turn.reason : undefined;
    }
  }
}
