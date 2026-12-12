import type { TeamActivity } from '../../server/tasks/teamActivity';
import type { CollaborationSession } from '../../server/tasks/collaborationTypes';
import type { CollaborationInstruction, CollaborationSnapshot } from '../../server/tasks/collaborationTypes';
/** A native completed call may be a private decision or a rejected handoff.
 * Resolve the member's actual group work before falling back to native status. */
export function memberGroupActivity(snapshot: CollaborationSnapshot | null, sessionId: string) {
    if (!snapshot) return;
    const all=[...(snapshot.activities || []),...(snapshot.conversation?.exchanges || [])];
    const relevant=all.filter(a=>a.state!=='completed' && (a.turns.some(t=>t.sessionId===sessionId && ['sent','invited','blocked'].includes(t.state))
      || a.work?.items.some(i=>i.sessionId===sessionId&&!i.superseded&&['waiting','running'].includes(i.state))
      || a.work?.conversation?.participation?.obligations?.some(o=>o.sessionId===sessionId&&!['satisfied','cancelled'].includes(o.state))));
    return relevant.find(a=>a.turns.some(t=>t.sessionId===sessionId&&['sent','invited'].includes(t.state)))
      || relevant.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
}
export function memberGroupState(snapshot: CollaborationSnapshot | null, session: Pick<CollaborationSession,'id'|'status'|'needsAttention'|'waitingForWrite'>) {
    return memberGroupPresentation(snapshot,session).label;
}
export function memberGroupPresentation(snapshot: CollaborationSnapshot | null, session: Pick<CollaborationSession,'id'|'status'|'needsAttention'|'waitingForWrite'>) {
    const activity=memberGroupActivity(snapshot,session.id);
    return teamMemberPresentation(activity,!activity&&session.status==='completed'?{...session,status:'idle'}:session);
}
export function instructionReceiptText(instruction: CollaborationInstruction, label: (id: string) => string) {
    if (instruction.responsePolicy) {
        const claimed = instruction.responsePolicy === 'one' && instruction.deliveries.some(d => d.turnId);
        return instruction.deliveries.map(d => {
            let status = '等待投递';
            if (d.receipt === 'replied') status = '已回复';
            else if (d.receipt === 'failed') status = '回复失败';
            else if (d.receipt === 'cancelled') status = claimed ? '无需回复' : '已取消';
            else if (d.inputId) status = '已提供给本轮输入，待回复';
            else if (d.receipt === 'running') status = '正在投递';
            return `${label(d.sessionId)} ${status}`;
        }).join(' · ');
    }
    if (instruction.teamMode==='note' && instruction.providedTo?.length) {
      return [instruction.effect || '已发布到群内', ...instruction.providedTo.map(r=>`${label(r.sessionId)} 本轮已收到${r.extent==='excerpt'?'节选':'全文'}`)].join(' · ');
    }
    if (instruction.effect) return instruction.effect;
    const replies = instruction.deliveries.filter(d => d.receipt === 'replied');
    const failed = instruction.deliveries.filter(d => d.receipt === 'failed');
    const active = instruction.deliveries.filter(d => d.receipt === 'running' || d.receipt === 'queued');
    return [replies.length ? `${replies.length} 位已回复` : '已记录',
        active.length ? `${active.map(d => label(d.sessionId)).join('、')} 正在回复` : '',
        failed.length ? `${failed.map(d => label(d.sessionId)).join('、')} 回复未完成` : ''].filter(Boolean).join(' · ');
}
export function teamMemberState(activity: TeamActivity | undefined, session: Pick<CollaborationSession, 'id' | 'status' | 'needsAttention' | 'waitingForWrite'>) {
    return teamMemberPresentation(activity,session).label;
}
type MemberPresentation = {state:'idle'|'running'|'waiting'|'approval'|'paused'|'failed'|'stopped'|'completed';label:string};
function teamMemberPresentation(activity: TeamActivity | undefined, session: Pick<CollaborationSession, 'id' | 'status' | 'needsAttention' | 'waitingForWrite'>):MemberPresentation {
    if (session.needsAttention === 'input')
        return {state:'approval',label:'等待批准'};
    if (session.waitingForWrite)
        return {state:'approval',label:'等待文件写入'};
    const turn = activity?.turns.slice().reverse().find(t => t.sessionId === session.id && ['invited', 'sent', 'blocked'].includes(t.state));
    if (turn?.state === 'blocked')
        return {state:'failed',label:activity?.kind === 'work' ? '运行结果待处理' : '发言未完成'};
    if (turn?.state === 'sent' || turn?.state === 'invited')
        return {state:'running',label:turn.kind === 'ack' ? '确认收到中' : activity?.kind === 'work' ? '正在工作' : '正在发言'};
    if (activity?.members.some(m => m.sessionId === session.id)) {
        if (activity.state === 'preparing')
            return {state:'waiting',label:'等待确认'};
        if (activity.state === 'ready')
            return {state:'waiting',label:'等待开始'};
        if (activity.state === 'paused')
            return {state:'paused',label:'已暂停'};
        if (activity.state === 'running') {
            const waiting = activity.work?.items.find(i=>i.sessionId===session.id&&i.state==='waiting');
            return {state:waiting||activity.kind!=='work'?'waiting':'idle',label:activity.kind === 'work' ? waiting ? waiting.after.some(id=>!activity.work!.items.some(i=>i.id===id&&i.state==='done')) ? '等待上游结果' : '等待接续' : '待命' : '等对方发言'};
        }
        if (activity.state === 'blocked')
            return {state:'failed',label:'等待处理'};
    }
    return ({ idle:{state:'idle',label:'待命'}, running:{state:'running',label:'正在工作'}, completed:{state:'completed',label:'已完成'}, failed:{state:'failed',label:'连接或执行失败'}, stopped:{state:'stopped',label:'已停止'}, paused:{state:'paused',label:'已暂停'}, interrupted:{state:'failed',label:'等待核对'} } satisfies Record<string,MemberPresentation>)[session.status] || {state:'idle',label:session.status};
}

export function receiptSummary(instruction: CollaborationInstruction, label: (id: string) => string) {
  if (instruction.teamMode === 'note') return `已发布背景 · ${instruction.providedTo?.length || 0} 人已收到材料`;
  const pending = instruction.deliveries.filter(d=>d.receipt==='running' || d.receipt==='queued');
  const failed = instruction.deliveries.filter(d=>d.receipt==='failed');
  const replied = instruction.deliveries.filter(d=>d.receipt==='replied');
  const waiting = pending.length && (instruction.responsePolicy === 'one' && pending.every(d=>d.receipt==='queued') ? '等一位成员回答' : `等 ${pending.map(d=>label(d.sessionId)).join('、')} 回答`);
  return [failed.length && `${failed.map(d=>label(d.sessionId)).join('、')} 回复失败`, waiting, replied.length && `${pending.length ? replied.map(d=>label(d.sessionId)).join('、') : replied.length+' 人'}已回复`].filter(Boolean).join(' · ') || '已取消';
}
