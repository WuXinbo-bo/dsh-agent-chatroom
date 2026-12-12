import { Check, Copy, CornerUpRight, Ellipsis, GitBranch, MessageSquareQuote, Reply } from 'lucide-react';
import type { CollaborationTimelineEntry } from '../../server/tasks/collaborationTypes';
import { useEffect, useRef, useState } from 'react';

export function GroupReplyActions({ entry, name, time, busy, running, onCopy, onContinue, onBranch, onQuote, onOpenNative }: {
  entry: CollaborationTimelineEntry; name: string; time: string; busy: boolean; running: boolean;
  onCopy?: (entry: CollaborationTimelineEntry) => void | boolean | Promise<void | boolean>; onContinue?: (entry: CollaborationTimelineEntry) => void;
  onBranch?: (entry: CollaborationTimelineEntry) => void;
  onQuote: (entry: CollaborationTimelineEntry, accept?: boolean) => void; onOpenNative: (id: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (!onCopy) return;
    try {
      const success = await onCopy(entry);
      if (success === false) return;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
    }
    catch { /* The containing conversation displays the copy error. */ }
  }
  return <div className="group-answer-actions" role="group" aria-label="回答操作">
    <button type="button" title={copied?'已复制':'复制回答'} aria-label={copied?'已复制回答':'复制回答'} onClick={()=>void copy()}>{copied?<Check size={14}/>:<Copy size={14}/>}</button>
    {entry.visibility === 'group' && entry.presentation?.settled && <>
      <button type="button" className="room-followup" title="引用追问" aria-label="引用追问" disabled={busy || running || !entry.sessionId} onClick={() => onContinue?.(entry)}><Reply size={14} /></button>
      <button type="button" title="从这里另开群聊" aria-label="从这里另开群聊" disabled={busy} onClick={() => onBranch?.(entry)}><GitBranch size={14} /></button>
    </>}
    <details className="group-reply-more" onKeyDown={event => {
      if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); }
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
    }}>
      <summary title="更多操作" aria-label={`${name} 的消息操作`}><Ellipsis size={14} /></summary>
      <div onClick={event => { if ((event.target as Element).closest('button')) event.currentTarget.closest('details')!.open = false; }}>
        <time>{time}</time>
        <button type="button" disabled={busy || running || !entry.sessionId} onClick={() => onQuote(entry)}><MessageSquareQuote size={13} />引用 / 转交</button>
        <button type="button" disabled={busy || running || !entry.sessionId} onClick={() => onQuote(entry, true)}><Check size={13} />采纳为共同约定</button>
        {entry.sessionId && <button type="button" onClick={() => onOpenNative(entry.sessionId!)}><CornerUpRight size={13} />打开原生会话</button>}
      </div>
    </details>
  </div>;
}
