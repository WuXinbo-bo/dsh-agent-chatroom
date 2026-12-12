import { Pause, Play, RotateCcw, Square, ChevronDown, History, ArrowRight } from 'lucide-react';
import type { TeamActivity, TeamCommand, TeamTurn } from '../../server/tasks/teamActivity';
import { useState, type ReactNode } from 'react';
import { teamMemberState } from './teamActivityPresentation';
import type { CollaborationSession } from '../../server/tasks/collaborationTypes';
import {teamWorkItemLabel} from './teamWorkItemLabel';
export const activityStateText = (a: TeamActivity) => {
    if(a.work?.conversation){
        if(a.state==='blocked')return '本条回复需要处理';
        if(a.work.question)return '本条消息等待补充';
        if(a.state==='paused')return a.work.pauseReason==='budget'?'本条自动回复已达预算':'本条自动回复已暂停';
        if(a.state==='completed')return '等待新消息';
        return '正在回应群消息';
    }
    if(a.kind==='work') {
        if(a.work?.question && a.state !== 'completed')return '等待你决定';
        if(a.state==='preparing')return '确认收到中';
        if(a.state==='ready')return '等待开始';
        if(a.state==='paused')return '工作已暂停';
        if(a.state==='blocked')return '需要处理';
        if(a.state==='completed')return '本次工作已完成';
        const working=a.turns.filter(t=>t.state==='sent'||t.state==='invited');
        return working.length>1?`${working.length} 位成员工作中`:working.length?`${a.members.find(m=>m.sessionId===working[0].sessionId)?.label||'成员'} 正在工作`:'准备接续工作';
    }
    const turn = a.turns.find(t => t.state === 'sent' || t.state === 'invited');
    const name = a.members.find(m => m.sessionId === turn?.sessionId)?.label;
    if (a.state === 'preparing')
        return '确认角色中';
    if (a.state === 'ready')
        return '等待开始';
    if (a.state === 'paused')
        return '已暂停';
    if (a.state === 'blocked')
        return '需要处理';
    if (a.state === 'completed')
        return '讨论结束';
    return name ? `${name} 正在发言` : '准备下一位';
};
export function TeamActivityBar({ activity: a, sessions, label, busy, onAction, onDeliver, renderRecovery }: {
    activity: TeamActivity;
    renderRecovery?: (turn:TeamTurn)=>ReactNode;
    busy: boolean;
    onAction: (command: TeamCommand, targetId?: string, replacementId?: string) => void;
    onDeliver: () => void;
    sessions: CollaborationSession[];
    label: (id: string) => string;
}) {
    const [target, setTarget] = useState(''), [replacement, setReplacement] = useState('');
    const candidates = sessions.filter(s => !a.members.some(m => m.sessionId === s.id));
    const recoverable=(t:TeamTurn)=>t.state==='blocked'&&!t.interruption&&!['completed','paused'].includes(a.state)&&!a.work?.items.find(i=>i.id===t.workItemId)?.superseded&&(!t.workItemId||a.turns.findLast(v=>v.workItemId===t.workItemId)?.id===t.id);
    const latestBlocked = a.turns.slice().reverse().find(recoverable);
    const cannotRetry = (turn: typeof latestBlocked) => !turn || (!turn.admissionBlocked && (turn.attempt >= 2 || Boolean(turn.reason?.includes('待核对'))));
    return <div className="team-activity-bar" data-state={a.state} aria-label={a.work?.conversation?'群聊应答':'团队活动'}>
    <details className="team-activity-detail"><summary aria-label={a.state === 'completed' ? '查看团队工作详情' : activityStateText(a)} title={a.state === 'completed' ? '查看团队工作详情' : activityStateText(a)}>{a.state === 'completed' ? <History size={14}/> : <><span role="status">{activityStateText(a)}</span><ChevronDown size={12}/></>}</summary><div>
      {a.work?.agreement && <p>{a.work.agreement.speakers.map(id=>`${label(id)} · ${a.work!.agreement!.roles[id]}`).join('、')}；由{label(a.work.agreement.reviewer)}收尾{a.work.agreement.count ? ` · ${a.work.agreement.policy==='maximum'?'最多':a.work.agreement.policy==='minimum'?'至少':'共'} ${a.work.agreement.count} 轮` : ''}</p>}
      {(a.work?.rounds || a.kind !== 'work') && <p className="team-activity-round">第 {a.round}{a.work?.rounds ? ` / ${a.work.rounds.target}` : ''} 轮</p>}
      <p>{a.note || (a.work?.conversation?'根据本条消息邀请相关成员回应。':a.kind==='work'?'根据真实结果接续工作，独立任务可以并行。':'后续发言基于成员真实公开回复，只有正式发言推进议程。')}</p>
      {a.pendingModeratorId && <p>下一回合由 {label(a.pendingModeratorId)} 主持</p>}
      {a.pendingSpeakerId && <p>下一位优先邀请 {label(a.pendingSpeakerId)}</p>}
      {a.members.map(m => {
        const blocked = a.turns.slice().reverse().find(t => t.sessionId === m.sessionId && recoverable(t));
        return <div className="team-recovery-member" key={m.sessionId}><p>{m.label}{m.role && ` · ${m.role}`} · {teamMemberState(a, sessions.find(s => s.id === m.sessionId) || { id: m.sessionId, status: 'interrupted', needsAttention: null })}
          {blocked && !renderRecovery && <><span> · {blocked.reason}</span><button type="button" disabled={busy || cannotRetry(blocked)} onClick={() => onAction('retry', m.sessionId)}>重试 {m.label}</button></>}
        </p>{blocked&&renderRecovery?.(blocked)}</div>;
      })}
      {a.work&&<ul className="team-work-items">{a.work.items.filter(i=>i.state!=='cancelled').map(i=><li key={i.id}><span>{teamWorkItemLabel(a,i)}</span> {label(i.sessionId)} · {i.purpose}{i.executionResult?.status&&i.executionResult.status!=='passed'&&<small> · {i.executionResult.summary}</small>}</li>)}</ul>}
      <small>{a.metrics.calls}{a.kind==='work'&&a.maxTurns?`/${a.maxTurns}`:''} 次调用 · {a.turns.filter(t => t.state === 'done' && t.kind !== 'ack').length} 次公开回复</small>
      <p>{a.work?.conversation?'本条应答可单独暂停、继续或结束，仍可发送新消息或 @ 其他成员。':'可直接发送追加要求、@ 指定成员、“暂停”“继续”或“结束”。成员失败不会由其他人冒充完成。'}</p>
      {!a.work?.conversation && ['paused', 'blocked', 'ready'].includes(a.state) && <div className="team-replace-member"><label>替换成员<select aria-label="要替换的成员" value={target} onChange={e => setTarget(e.target.value)}><option value="">选择原成员</option>{a.members.map(m => <option key={m.sessionId} value={m.sessionId}>{m.label}</option>)}</select></label>
        {candidates.length ? <><label>接任者<select aria-label="接任成员" value={replacement} onChange={e => setReplacement(e.target.value)}><option value="">选择接任者</option>{candidates.map(m => <option key={m.id} value={m.id}>{label(m.id)}</option>)}</select></label><button type="button" disabled={busy || !target || !replacement || a.turns.some(t => t.state === 'sent')} onClick={() => onAction('replace-member', target, replacement)}>应用替换</button></> : <small>先在参与者中添加接任者，再替换。旧发言和原作者保留。</small>}
      </div>}
    </div></details>
    {(a.state==='blocked' && a.kind==='work' && a.turns.some(t=>t.state==='blocked' && t.admissionBlocked) || ['ready', 'paused'].includes(a.state)) && !a.work?.question && <button type="button" disabled={busy} aria-label={a.work?.conversation?'继续本条应答':'开始或继续团队工作'} onClick={() => onAction(a.state === 'ready' ? 'start' : 'resume')}><Play size={13}/></button>}
    {a.state === 'running' && <button type="button" disabled={busy} aria-label={a.work?.conversation?'暂停本条应答':'暂停团队讨论'} onClick={() => onAction('pause')}><Pause size={13}/></button>}
    {a.state === 'blocked' && !renderRecovery && <button type="button" disabled={busy || cannotRetry(latestBlocked)} aria-label="重试当前发言" title={cannotRetry(latestBlocked) ? '请先查看成员的运行记录，核对结果或更换成员' : '重试当前发言'} onClick={() => onAction('retry')}><RotateCcw size={13}/></button>}
    {a.state !== 'completed' && <button type="button" disabled={busy} aria-label={a.work?.conversation?'结束本条应答':'结束团队讨论'} onClick={() => onAction('finish')}><Square size={12}/></button>}
    {a.state === 'completed' && a.kind!=='work' && <button type="button" className="team-activity-deliver" disabled={busy} aria-label="按结论交付" title="按结论交付" onClick={onDeliver}><ArrowRight size={14}/><span>按结论交付</span></button>}
  </div>;
}
