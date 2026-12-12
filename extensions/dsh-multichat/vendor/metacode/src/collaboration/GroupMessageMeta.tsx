import {useId,type ReactNode} from 'react';
import { ArrowRight, Check, CircleAlert, Link2, Pause, ShieldQuestion, Users, X } from 'lucide-react';
import type { CollaborationInstruction } from '../../server/tasks/collaborationTypes';
import { linkedProgressLabel, messageReceiptText, type MessageReceipt } from './messageReceiptModel';

export function GroupMessageAudience({ recipients, everyone, label, icon }: {
  recipients: string[]; everyone: boolean; label: (id: string) => string; icon: (id: string) => ReactNode;
}) {
  const ids = [...new Set(recipients)];
  return <><strong>你</strong><ArrowRight size={14} aria-hidden="true" />
    <div className="group-message-audience" aria-label={`发送给${ids.map(label).join('、') || '群聊'}`}>
      {everyone ? <span className="group-message-recipient"><Users size={14} />所有人</span>
        : <>{ids.slice(0, 2).map(id => <span className="group-message-recipient" key={id} title={label(id)}>{icon(id)}<span>{label(id)}</span></span>)}
          {ids.length > 2 && <details className="group-recipient-overflow"><summary aria-label={`另外 ${ids.length - 2} 位收件人`}>+{ids.length - 2}</summary><div>{ids.slice(2).map(id => <span className="group-message-recipient" key={id}>{icon(id)}<span>{label(id)}</span></span>)}</div></details>}</>}
    </div></>;
}

export function ResumedWorkNotice({receipts,label}: {receipts:MessageReceipt[];label:(id:string)=>string}) {
  const targets = new Map<string,{status:string; title:string; members:Set<string>}>();
  for (const receipt of receipts) for (const work of receipt.linkedWork || []) {
    const target = targets.get(work.instructionId);
    if (target) target.members.add(receipt.sessionId);
    else targets.set(work.instructionId,{status:linkedProgressLabel[work.progress],title:work.targetGoal,members:new Set([receipt.sessionId])});
  }
  if (!targets.size) return null;
  return <div className="group-inline-notice" role="status">{[...targets].map(([id,target]) =>
    <span key={id} title={target.title}>{target.status} · {[...target.members].map(label).join('、')}</span>
  )}</div>;
}

export function GroupMessageMeta({ instruction, receipts, label, icon, onOpenNative }: {
  instruction: CollaborationInstruction; receipts: MessageReceipt[]; label: (id: string) => string; icon: (id: string) => ReactNode; onOpenNative: (id: string) => void;
}) {
  const refs = instruction.references;
  const receiptListId = useId();
  const receiptAvatar = (receipt: MessageReceipt) => {
    const { sessionId, state } = receipt;
    const text = `${label(sessionId)} · ${messageReceiptText(receipt)}`;
    const marker = state === 'replied' ? <Check size={9} /> : state === 'updated' ? <Link2 size={9} /> : state === 'approval' ? <ShieldQuestion size={10} /> : state === 'failed' ? <CircleAlert size={10} /> : state === 'paused' ? <Pause size={8} /> : state === 'cancelled' ? <X size={8} /> : null;
    return <span className="group-receipt-item" key={sessionId} data-state={state}><details className="group-receipt-detail" onToggle={event=>{
      if(event.currentTarget.open) for(const item of document.getElementById(receiptListId)?.querySelectorAll<HTMLDetailsElement>('.group-receipt-detail[open]')||[]){if(item!==event.currentTarget)item.open=false;}
    }} onKeyDown={event=>{
      if(event.key==='Escape' && event.currentTarget.open){event.stopPropagation();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}
    }} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node | null))event.currentTarget.open=false;}}>
      <summary className="group-receipt-avatar" aria-label={text}>{icon(sessionId)}<span className="group-receipt-marker" aria-hidden="true">{marker}</span></summary>
      <div className="group-receipt-details"><strong>{label(sessionId)}</strong><span>{messageReceiptText(receipt)}</span>
        <button type="button" onClick={()=>onOpenNative(sessionId)}>打开成员会话</button>
      </div>
    </details><span className="group-receipt-tooltip" aria-hidden="true">{text}</span></span>;
  };
  return <div className="group-message-meta" role="group" aria-label="消息引用与回复状态">
    {refs.length > 0 && <details className="group-message-references"><summary title={`引用 ${refs.length} 项内容`} aria-label={`查看 ${refs.length} 项引用`}><Link2 size={14} /><span>{refs.length}</span></summary><div>{refs.map(ref => <blockquote key={ref.id}><small>{ref.label}</small>{ref.excerpt}</blockquote>)}</div></details>}
    {receipts.length > 0 && <div id={receiptListId} className="group-inline-receipts" role="group" aria-label="这条消息的成员回复回执">
      {receipts.slice(0,4).map(receiptAvatar)}
      {receipts.length>4 && <details className="group-receipt-overflow" onKeyDown={event=>{if(event.key==='Escape'){event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node | null))event.currentTarget.open=false;}}>
        <summary aria-label={`另外 ${receipts.length-4} 位成员的回复回执`}>+{receipts.length-4}</summary><div className="group-receipt-overflow-list">{receipts.slice(4).map(receiptAvatar)}</div>
      </details>}
    </div>}
  </div>;
}
