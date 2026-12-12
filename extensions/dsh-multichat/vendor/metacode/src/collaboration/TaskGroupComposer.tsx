import { useId, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, LoaderCircle, Send, Square, Paperclip, ChevronDown, X } from "lucide-react";
import { ProviderIcon } from "../branding/ProviderIcon";
import type { ProviderControlSnapshot } from "../providers/types";
import type { CollaborationReference, CollaborationSnapshot } from "../../server/tasks/collaborationTypes";
import {deliveryPlan, mentionQuery, temporaryComposer} from "../../../../src/client/composer-state";
import { EVERYONE_MENTION, resolveParticipantMentions } from "./timelineModel";
import { fitGroupComposerField } from './composerSizing';
import '../design/group-composer.css';

export type GroupDraft = {
  previous?:GroupDraft;
  editing?: { entryId:string; previous:GroupDraft; epoch?:number; expectedText?:string };
  text: string; recipients: string[] | null; selected: string[]; refs: CollaborationReference[];
  responsePolicy?: 'auto'|'each'|'one';
  teamMode?: "auto" | "discuss" | "deliver" | "note";
  intent: "instruction" | "decision" | "accepted"; mode: "queue" | "steer"; visibility: "group" | "private"; native: boolean;
};
export const emptyGroupDraft = (): GroupDraft => ({ text: "", recipients: null, selected: [], refs: [], intent: "instruction", mode: "queue", visibility: "group", native: false });
type Props = { renderMemberAvatar?: (id:string,size?:number)=>ReactNode; draft: GroupDraft; snapshot: CollaborationSnapshot; providers: ProviderControlSnapshot[]; busy: boolean; running?:boolean; stopping?:boolean; onStop?:()=>void; currentFilePath?: string; onUpdate: (patch: Partial<GroupDraft>) => void; onCancelEdit?:()=>void; onBranchEdit?:()=>void; workspace?:string; onSend: () => void; onReferenceFile: (path: string) => void };
export function TaskGroupComposer({ draft, snapshot, providers, renderMemberAvatar, busy, running=false, stopping=false, onStop, currentFilePath, onUpdate, onCancelEdit, onBranchEdit, workspace, onSend, onReferenceFile }: Props) {
  const field = useRef<HTMLTextAreaElement>(null), file = useRef<HTMLInputElement>(null);
  const pickerId = useId();
  const [caret,setCaret] = useState<number|null>(null);
  const [active,setActive] = useState(0);
  const [enterSend,setEnterSend] = useState(()=>{try{return localStorage.getItem('dsh:group-enter-send')==='yes'}catch{return false}});
  const [filePath,setFilePath] = useState(currentFilePath || '');
  const recentFiles = useRef<string[]>([]);
  useEffect(()=>{
    for(const ref of draft.refs){
      if(ref.kind==='file' && ref.path)recentFiles.current=[ref.path,...recentFiles.current.filter(path=>path!==ref.path)].slice(0,5);
    }
  },[draft.refs]);
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => { if (field.current) fitGroupComposerField(field.current); }, [draft.text, draft.intent]);
  useEffect(() => {
    const input = field.current;
    if (!input) return;
    let width = input.clientWidth;
    const resize = () => fitGroupComposerField(input);
    const widthChanged = () => { if (input.clientWidth !== width) { width = input.clientWidth; resize(); } };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(widthChanged) : undefined;
    observer?.observe(input);
    window.addEventListener('resize', resize);
    return () => { observer?.disconnect(); window.removeEventListener('resize', resize); };
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!form.current?.contains(event.target as Node)) form.current?.querySelectorAll<HTMLDetailsElement>(".group-options[open]").forEach((item) => { item.open = false; }); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  const participants = snapshot.sessions.map((session) => ({ id: session.id, label: snapshot.participants.find((item) => item.sessionId === session.id)?.label || providers.find((item) => item.providerId === session.engine)?.identity.shortName || session.engine, provider: session.engine }));
  const {mentions, recipients, error} = deliveryPlan(draft,participants);
  const disabled = busy || stopping || !draft.text.trim() || Boolean(error);
  const defaultPolicy = 'auto';
  const labels = participants.filter(p => recipients.includes(p.id)).map(p => p.label);
  const [expanded,setExpanded] = useState(false);
  const note = draft.teamMode === 'note';
  const focus = () => field.current?.focus();
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const input = field.current;
    if (input && pendingCaret.current !== null) {
      input.focus();
      input.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [draft.text]);
  function insertMention(label: string, complete = false) {
    const input = field.current;
    if (!input) return;
    const before = draft.text.slice(0, input.selectionStart);
    const prefix = complete && token ? before.slice(0,token.start) : before;
    setCaret(null);
    const separator = prefix && !/\s$/u.test(prefix) ? ' ' : '';
    const inserted = `${prefix}${separator}@${label} `;
    const text = inserted + draft.text.slice(input.selectionEnd);
    if (text.length > input.maxLength) return;
    if (text === draft.text) {
      input.focus();
      input.setSelectionRange(inserted.length, inserted.length);
      return;
    }
    pendingCaret.current = inserted.length;
    onUpdate({ text, recipients: null });
  }
  const visible = expanded ? participants : participants.slice(0, 4);
  const action = draft.editing ? '保存并重新发送' : draft.intent !== 'instruction' ? '保存共同约定' : note ? '发布背景' : draft.mode==='steer' ? '立即引导' : draft.visibility === 'private' ? '私发' : '发送';
  const working = running || snapshot.sessions.some(s=>s.status==='running');
  const special = draft.teamMode==='deliver' || draft.teamMode==='discuss';
  const policyLabel = special ? draft.teamMode === 'deliver' ? '协作交付' : '分别讨论' : note ? '仅发背景' : draft.responsePolicy === 'each' ? '各自回答' : draft.responsePolicy === 'one' ? '一人回答' : '';
  const token = caret !== null && draft.intent === 'instruction' ? mentionQuery(draft.text,caret) : null;
  const choices = token ? [{id:'',label:EVERYONE_MENTION}, ...participants].filter(p=>p.label.toLowerCase().includes(token.query)) : [];
  const highlighted = active < choices.length ? active : 0;
  useEffect(()=>{ if (choices.length) document.getElementById(`${pickerId}-${highlighted}`)?.scrollIntoView({block:'nearest'}); },[pickerId,highlighted,choices.length]);
  function referencePath(){
    if (!filePath.trim() || busy || (!draft.refs.some(ref=>ref.path===filePath.trim()) && draft.refs.length>=3)) return;
    onReferenceFile(filePath.trim());
    file.current?.closest('details')?.removeAttribute('open'); focus();
  }
  return <form ref={form} className="task-group-composer" aria-label="群聊输入" data-private={draft.visibility==='private' && draft.intent==='instruction'} onKeyDown={(event) => {
    if (event.key === "Escape") { const menu = form.current?.querySelector<HTMLDetailsElement>(".group-options[open]"); if (menu) { event.preventDefault(); event.stopPropagation(); menu.open = false; menu.querySelector("summary")?.focus(); }
      else if(!busy && !draft.text.trim() && (draft.previous || draft.editing)){event.preventDefault();onCancelEdit?.();}
    }
  }} onToggle={(event) => { const opened = event.target as HTMLDetailsElement; if (opened.matches(".group-options[open]")) form.current?.querySelectorAll<HTMLDetailsElement>(".group-options[open]").forEach((item) => { if (item !== opened) item.open = false; }); }} onSubmit={(event) => { event.preventDefault(); if(!disabled) onSend(); }}>
    {draft.previous && <div className="message-path-editing"><span>原草稿已保留，完成后恢复</span><button type="button" disabled={busy} onClick={onCancelEdit}>返回原草稿</button></div>}
    {draft.editing&&<div className="message-path-editing"><span>编辑消息 · 重新发送将替换后续对话，文件不回退</span>{onBranchEdit && <button type="button" disabled={busy} title="以原消息另开群聊，保留当前对话" onClick={onBranchEdit}>从原消息另开群聊</button>}<button type="button" disabled={busy} onClick={onCancelEdit}>取消编辑</button></div>}
    {draft.intent === 'instruction' && <div className="room-audience" role="group" aria-label="快捷提及成员">
      <button type="button" aria-label="提及所有人" onMouseDown={e=>e.preventDefault()} onClick={()=>insertMention(EVERYONE_MENTION)}>@{EVERYONE_MENTION}</button>
      {visible.map(p => <button type="button" key={p.id} aria-label={`提及 ${p.label}`} onMouseDown={e=>e.preventDefault()} onClick={()=>insertMention(p.label)}>
        {renderMemberAvatar?.(p.id,20) || <ProviderIcon provider={p.provider} size={13}/>} {p.label}
      </button>)}
      {(expanded || visible.length < participants.length) && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起':`其他 ${participants.length-visible.length} 人`}</button>}
    </div>}
    {draft.intent !== "instruction" && <div className="group-intent-note"><Check size={13} /><span>{draft.intent === "accepted" ? "采纳选段 · 保存为共同约定" : "确认共同约定"}</span><button type="button" aria-label="返回发送消息" onClick={() => draft.previous ? onCancelEdit?.() : onUpdate({ intent: "instruction" })}><X size={13} /></button></div>}
    {draft.refs.map((ref, index) => <details className="group-quote" key={ref.id}><summary><span>引用 {snapshot.participants.find(p=>p.sessionId===ref.sessionId)?.label || ref.label} · {ref.excerpt}</span><button type="button" aria-label={`移除引用 ${index + 1}`} onClick={(event) => { event.preventDefault(); onUpdate({ refs: draft.refs.filter((_, item) => item !== index) }); focus(); }}><X size={12} /></button></summary><textarea aria-label={`引用选段 ${index + 1}`} rows={3} maxLength={4000} value={ref.excerpt} onChange={(event) => onUpdate({ refs: draft.refs.map((item, position) => position === index ? { ...item, excerpt: event.target.value } : item) })} /></details>)}
    <textarea ref={field} aria-controls={choices.length ? pickerId : undefined} aria-activedescendant={choices.length ? `${pickerId}-${highlighted}` : undefined}
      onSelect={e=>{const input=e.currentTarget;setCaret(input.selectionStart===input.selectionEnd?input.selectionStart:null);setActive(0)}}
      onBlur={()=>setCaret(null)} aria-label="群聊消息" placeholder={draft.intent === "instruction" ? "发条消息，或 @ 一位成员…" : "写下要共同遵守的要求…"} rows={1} maxLength={draft.intent === "instruction" ? 8000 : 2000} value={draft.text} onChange={(event) => { const text=event.target.value;const next=resolveParticipantMentions(text,participants);onUpdate({text,...(JSON.stringify(next.recipients)!==JSON.stringify(mentions.recipients)?{recipients:null}:{})}); }} onKeyDown={event=>{
        if(event.nativeEvent.isComposing || event.nativeEvent.keyCode===229)return;
        if(choices.length && !event.ctrlKey && !event.metaKey && !event.shiftKey){
          if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setCaret(null);return;}
          if(event.key==='ArrowUp'||event.key==='ArrowDown'){
            event.preventDefault();setActive((highlighted+(event.key==='ArrowUp'?-1:1)+choices.length)%choices.length);return;
          }
          if(event.key==='Enter'){event.preventDefault();insertMention(choices[highlighted].label,true);return;}
        }
        if(event.key==='Enter' && (event.metaKey || event.ctrlKey || (enterSend && !event.shiftKey && !event.altKey))){
          event.preventDefault(); if(!disabled) onSend();
        }
      }} />
    {choices.length>0 && <div id={pickerId} role="listbox" className="group-mention-picker" aria-label="选择提及的参与者">
      {choices.map((choice,index)=><button type="button" role="option" aria-selected={highlighted===index} key={choice.id} id={`${pickerId}-${index}`} tabIndex={-1}
        onMouseDown={e=>e.preventDefault()} onClick={()=>insertMention(choice.label,true)}>
        {choice.id ? renderMemberAvatar?.(choice.id,24) : '@'}{choice.label}
        {mentions.recipients.includes(choice.id)&&<Check size={13}/>}
      </button>)}
    </div>}
    <footer>
      {draft.intent==='instruction' && !note && <span className="room-toolbar-select" data-visibility={draft.visibility}><select aria-label="消息可见范围" value={draft.visibility} onChange={e=>{onUpdate({visibility:e.target.value as GroupDraft['visibility'],...(special ? {teamMode:'auto'} : {})});focus();}}><option value="group">群内公开</option><option value="private">仅收件人</option></select><ChevronDown aria-hidden="true" size={12}/></span>}
      <details className="group-options group-delivery"><summary aria-label="引用工作区文件" title="引用工作区文件"><Paperclip size={15}/></summary><div className="group-file-option"><label>工作区文件 · {draft.refs.length}/3
        {workspace && <small title={workspace}>{workspace.split(/[\\/]/).filter(Boolean).at(-1)}</small>}
        <input ref={file} placeholder="相对文件路径" value={filePath} onChange={e=>setFilePath(e.target.value)} onKeyDown={e=>{
          if(e.key==='Enter'){e.preventDefault();if(!e.nativeEvent.isComposing && e.nativeEvent.keyCode!==229)referencePath();}
        }}/></label>
        {recentFiles.current.length>0 && <div className="group-recent-files" aria-label="本次会话最近引用的文件">
          {recentFiles.current.map(path=><button type="button" key={path} title={path} onClick={()=>{setFilePath(path);file.current?.focus()}}>{path}</button>)}
        </div>}
        <small>发送前可展开引用并截取原文，最多 4000 字。</small>
        <button type="button" disabled={busy || !filePath.trim() || (!draft.refs.some(ref=>ref.path===filePath.trim()) && draft.refs.length>=3)} onClick={referencePath}>引用文件</button></div></details>
      <details className="group-options group-delivery group-send-settings"><summary className="room-more-trigger" aria-label={`发送设置${policyLabel ? ` · ${policyLabel}` : ''}`}>发送设置{policyLabel && <span className="group-policy-label"> · {policyLabel}</span>}<ChevronDown aria-hidden="true" size={12}/></summary><div>
        {draft.intent==='instruction' && <label>应答方式<select aria-label="应答方式" value={special ? draft.teamMode : note ? 'note' : draft.responsePolicy ?? defaultPolicy} onChange={e=>{
          const value=e.target.value;
          if(value==='deliver'||value==='discuss'){onUpdate({teamMode:value,responsePolicy:undefined});return;}
          onUpdate(value==='note' ? {teamMode:'note',visibility:'group',mode:'queue',responsePolicy:undefined} : {teamMode:'auto',responsePolicy:value as GroupDraft['responsePolicy']});
        }}><option value="auto">自动安排</option><option value="each">各自回答</option><option value="one">一人回答</option><option value="note" disabled={draft.visibility==='private'}>仅发背景</option><optgroup label="协作方式" disabled={draft.visibility==='private'}><option value="discuss">分别讨论</option><option value="deliver">协作交付</option></optgroup></select></label>}
        <label>消息类型<select aria-label="协作操作" disabled={Boolean(draft.editing||draft.previous)} value={draft.intent} onChange={event=>{
          const intent=event.target.value as GroupDraft['intent'];
          if(draft.intent==='instruction' && intent!=='instruction' && (draft.text.trim() || draft.refs.length)) {
            onUpdate({...temporaryComposer(draft), intent, refs:draft.visibility==='group' ? draft.refs : []});
          }else onUpdate({intent});
        }}><option value="instruction">发送消息</option><option value="decision">确认共同约定</option><option value="accepted">采纳引用选段</option></select></label>
        {draft.intent==='instruction' && (working || draft.mode==='steer') && !note && <label>运行中处理<select value={draft.mode} onChange={e=>onUpdate({mode:e.target.value as GroupDraft['mode']})}><option value="queue">排队发送</option><option value="steer">中止当前回合并引导（仅本次）</option></select></label>}
        <label>发送快捷键<select value={enterSend?'enter':'modifier'} onChange={e=>{
          const enabled=e.target.value==='enter';setEnterSend(enabled);
          try{localStorage.setItem('dsh:group-enter-send',enabled?'yes':'no')}catch{/* Session only. */}
        }}><option value="modifier">⌘ / Ctrl + Enter 发送</option><option value="enter">Enter 发送，Shift + Enter 换行</option></select></label>
      </div></details>
      <small className="group-delivery-preview" data-default-audience={draft.intent==='instruction'&&!note&&draft.visibility==='group'&&participants.every(p=>recipients.includes(p.id))&&draft.mode!=='steer'} title={labels.join('、')}>{draft.intent === "instruction" ? [note ? '全组可见 · 无需回复' : draft.visibility === 'private' ? `私发给 ${labels.join('、') || '…'}` : `收件人：${participants.every(p => recipients.includes(p.id)) && !mentions.ambiguous.length ? '所有人' : labels.join('、') || '未选择'}`, draft.mode === "steer" ? "立即引导" : ""].filter(Boolean).join(" · ") : draft.intent === "accepted" ? "全组共同遵守，不自动合并文件" : "全组共同遵守"}</small>
      {(running||stopping)&&onStop&&<button className="group-send group-stop" type="button" title="停止当前群聊的派发、调用和自动重试，保留已有结果" aria-label="停止群聊" disabled={stopping} onClick={onStop}>{stopping?<LoaderCircle className="spin" size={16}/>:<Square size={14} fill="currentColor"/>}<span>{stopping?'停止中…':'停止'}</span></button>}
      {(!(running||stopping)||!onStop||Boolean(draft.text.trim()))&&<button className="group-send" type="submit" title={`${action}（${enterSend?'Enter':'⌘/Ctrl + Enter'}）`} aria-label={draft.intent === "instruction" ? "发送群聊消息" : "保存共同约定"} disabled={disabled}>{busy ? <LoaderCircle className="spin" size={16} /> : draft.intent === "instruction" ? <Send size={16} /> : <Check size={16} />}<span>{action}</span></button>}
    </footer>
    {error && <small role="status" className="group-composer-hint">{error}</small>}
  </form>;
}
