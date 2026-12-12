import { useState } from 'react';
import type { CollaborationInstruction, CollaborationSnapshot } from '../../server/tasks/collaborationTypes';
export type RoundAction = (id: string, action: 'accept'|'cancel'|'retry'|'revise', evidence?: string) => void;
export function TeamRoundCard({instruction, snapshot, label, action, busy}: {instruction: CollaborationInstruction; snapshot: CollaborationSnapshot; label:(id:string)=>string; action?:RoundAction; busy:boolean}) {
  const [note,setNote] = useState(''), [revision,setRevision] = useState(''); const round = instruction.round!;
  const stateLabel = {working:'分工',blocked:'交接已暂停',review:'交付待验收',accepted:'已验收',cancelled:'已结束交接'}[round.state];
  const roster = round.steps.map(step => `${label(step.sessionId)} · ${step.expectedFile || (step.after.length ? '复核' : '实现')}`).join('，');
  const blocked = round.steps.find(step => step.phase === 'blocked');
  return <section className="team-round" aria-label="本轮分工与交付">
    <details className="team-assignment"><summary><strong>{stateLabel}</strong><span title={roster}>{roster}</span></summary>
    {round.revisionNote && <p>最新要求：{round.revisionNote}</p>}
    {round.steps.map(s => {const person = snapshot.sessions.find(p => p.id === s.sessionId);return <div key={s.key}><b>{label(s.sessionId)}</b> · {s.job}<small>{s.phase === 'done' ? '本步已交付' : s.phase === 'blocked' ? s.reason : round.state === 'cancelled' ? '不再安排后续工作' : s.phase === 'waiting' && s.after.length ? `等待 ${s.after.map(key => label(round.steps.find(v => v.key === key)!.sessionId)).join('、')} 交接` : s.phase === 'sent' ? person?.waitingForWrite ? '等待项目写入权限' : '已投递，进度见工作过程' : '等待投递'}</small></div>;})}
    {round.steps.some(s => s.reply) && <details><summary>交接摘要与检查记录</summary>{round.steps.filter(s=>s.reply).map(s=><div key={s.key}><b>{label(s.sessionId)}</b><p>{s.reply!.text}</p>{s.files?.map(f=><small key={f.path}>{f.path} · {f.version.slice(0,8)}</small>)}{s.checks?.map(c=><small key={c.id}>{c.ok?'命令成功':'命令失败'} · <code>{c.command}</code></small>)}</div>)}</details>}
    {round.accepted && <small>验收依据：{round.accepted.evidence}</small>}
    {['working','review','blocked'].includes(round.state) && <details><summary>调整这轮分工</summary><label>修订要求<input maxLength={1000} value={revision} onChange={e=>setRevision(e.target.value)} placeholder="例如：先完成接口，再按新值验证" /></label><button disabled={busy || !revision.trim()} onClick={()=>action?.(instruction.id,'revise',revision.trim())}>按新要求重新交付</button><small>可 @ 参与者补充要求；结束交接后可重新分配，已启动的原生任务不会被中止。</small>{round.state !== 'review' && <button disabled={busy} onClick={()=>action?.(instruction.id,'cancel')}>结束后续交接</button>}</details>}
    </details>
    {blocked && round.state === 'blocked' && <small role="status">{blocked.reason || '有步骤需要处理'}</small>}
    {round.state === 'blocked' && <button disabled={busy} onClick={()=>action?.(instruction.id,'retry')}>重试未完成步骤</button>}
    {round.state === 'review' && <details><summary>核对交付并验收</summary><label>你验证了哪些结果？<input maxLength={1000} value={note} onChange={e=>setNote(e.target.value)} placeholder="实际文件、通过的检查或人工验证结果" /></label><button disabled={busy || !note.trim()} onClick={()=>action?.(instruction.id,'accept',note.trim())}>确认验收</button></details>}
  </section>;
}
