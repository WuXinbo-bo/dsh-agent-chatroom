import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle, X, Check, Plus, Bookmark, Trash2 } from 'lucide-react';
import type { MemberConfiguration, MemberOptions, MemberVerification } from '../../server/providers/memberAdmission';
import type { TeamPermission } from '../../server/tasks/teamActivity';
import type { ProviderControlSnapshot } from '../providers/types';
import type { CollaborationRequest, CollaborationSource } from './useTaskCollaboration';
import { completeMemberAdmission } from './memberAdmissionFlow';

export type MemberPresetValue = {engine:string;label:string;permission:TeamPermission;configuration:MemberConfiguration};
export type MemberTemplate = MemberPresetValue & {id:string;createdAt:string;updatedAt:string};
export type MemberPresetLibrary = {
  list(signal?:AbortSignal):Promise<MemberTemplate[]>;
  save(value:MemberPresetValue,id?:string):Promise<MemberTemplate>;
  remove(id:string):Promise<void>;
};
export type MemberAvatarOption = {id:string;label:string;preview:ReactNode};

export function MemberConfigurationForm({ taskId, source, request, providers, initial, busy, saveError, onClose, onSave, presets, avatars, existingLabels=[] }: {
  taskId:string; source:CollaborationSource; request:CollaborationRequest; providers:ProviderControlSnapshot[];
  initial:{engine:string;label:string;permission:TeamPermission;configuration?:MemberConfiguration;participantId?:string;isNew:boolean};
  busy:boolean; saveError?:string; onClose():void; onSave(value:MemberPresetValue & {verificationId?:string}):Promise<boolean>;
  presets?:MemberPresetLibrary; avatars?:MemberAvatarOption[]; existingLabels?:string[];
}) {
  const [engine,setEngine]=useState(initial.engine),[label,setLabel]=useState(initial.label);
  const [permission,setPermission]=useState(initial.permission),[configuration,setConfiguration]=useState<MemberConfiguration>(initial.configuration || {});
  const [options,setOptions]=useState<MemberOptions>(),[loading,setLoading]=useState(false);
  const [verification,setVerification]=useState<MemberVerification>(),[error,setError]=useState('');
  const [verifying,setVerifying]=useState(false),[saving,setSaving]=useState(false),[slow,setSlow]=useState(false);
  const [mode,setMode]=useState<'new'|'presets'>('new'),[templates,setTemplates]=useState<MemberTemplate[]>([]);
  const [templatesLoading,setTemplatesLoading]=useState(Boolean(presets)),[selectedPreset,setSelectedPreset]=useState('');
  const [alsoSave,setAlsoSave]=useState(false),[presetNotice,setPresetNotice]=useState('');
  const [removing,setRemoving]=useState('');
  const probe=useRef<AbortController|null>(null),pending=useRef(false),savedPreset=useRef<string|undefined>(undefined);
  const newDraft=useRef({engine:initial.engine,label:initial.label,permission:initial.permission,configuration:{...initial.configuration},alsoSave:false});
  const endpoint=`/api/task-contexts/${encodeURIComponent(taskId)}/collaboration`;
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setOptions(undefined);setError('');
    const query=new URLSearchParams({...source,engine} as Record<string,string>);
    void request<MemberOptions>(`${endpoint}/member-options?${query}`,{signal:controller.signal}).then(async value=>{
      if(initial.participantId){
        const statusQuery=new URLSearchParams({...source,participantId:initial.participantId} as Record<string,string>);
        const status=await request<{verification?:MemberVerification;reason?:string}>(`${endpoint}/member-verification?${statusQuery}`,{signal:controller.signal});
        if(controller.signal.aborted)return;setVerification(status.verification);setError(status.reason || '');
      }
      if(controller.signal.aborted)return;
      setOptions(value);
    }).catch(failure=>{if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:String(failure));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[engine,endpoint,request,source.sessionId,source.workflowId]);
  useEffect(()=>{
    if(!presets)return;
    const controller=new AbortController();setTemplatesLoading(true);
    void presets.list(controller.signal).then(value=>{if(!controller.signal.aborted)setTemplates(value);})
      .catch(failure=>{if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:String(failure));})
      .finally(()=>{if(!controller.signal.aborted)setTemplatesLoading(false);});
    return()=>controller.abort();
  },[presets]);
  useEffect(()=>()=>{probe.current?.abort();},[]);
  useEffect(()=>{setSlow(false);if(!verifying)return;const timer=setTimeout(()=>setSlow(true),8000);return()=>clearTimeout(timer);},[verifying]);
  function invalidate(){probe.current?.abort();probe.current=null;setVerifying(false);setVerification(undefined);setError('');setPresetNotice('');}
  const selectedModel=configuration.model || options?.model;
  const descriptor=options?.models.find(model=>model.value===selectedModel);
  const reasoning=descriptor?.reasoning || (selectedModel===options?.model?options?.reasoning:undefined) || {type:'none' as const};
  const reasoningDefault=selectedModel===options?.model && options?.reasoningValue!==undefined?options.reasoningValue:reasoning.type!=='none'?reasoning.defaultValue:undefined;
  const disabled=busy || saving || verifying;
  const reasoningValue=configuration.reasoningValue;
  const reasoningInvalid=reasoningValue!==undefined && (reasoning.type==='none'
    || reasoning.type==='enum' && !reasoning.options.some(option=>option.value===reasoningValue)
    || reasoning.type==='number' && (typeof reasoningValue!=='number' || !Number.isFinite(reasoningValue) || reasoningValue<reasoning.minimum || reasoningValue>reasoning.maximum)
    || reasoning.type==='boolean' && typeof reasoningValue!=='boolean');
  const allowed=Boolean(options?.permissions.includes(permission) && descriptor && !reasoningInvalid);
  const value=():MemberPresetValue=>({engine,label:label.trim(),permission,configuration:{...configuration}});
  async function verify(signal:AbortSignal,refresh=false){setVerifying(true);try{return await request<MemberVerification>(`${endpoint}/verify-member`,{method:'POST',signal,body:JSON.stringify({...source,engine,permission,configuration,refresh})});}finally{if(probe.current?.signal===signal)setVerifying(false);}}
  async function saveTemplate(id?:string){
    if(!presets)return;
    const template=await presets.save(value(),id);
    setTemplates(current=>[template,...current.filter(item=>item.id!==template.id)]);setPresetNotice('已保存到预设库，可在其他工作区复用');return template;
  }
  async function storePreset(id?:string){
    if(pending.current || disabled)return;pending.current=true;setSaving(true);setError('');
    try{await saveTemplate(id);}catch(failure){setError(failure instanceof Error?failure.message:String(failure));}finally{pending.current=false;setSaving(false);}
  }
  async function submit(refresh=false){
    if(pending.current || disabled || loading || !allowed)return;
    pending.current=true;const controller=new AbortController();probe.current=controller;setError('');
    try{
      if(refresh){setVerification(undefined);const result=await verify(controller.signal,true);if(!controller.signal.aborted)setVerification(result);}
      else await completeMemberAdmission({signal:controller.signal,verification,verify:signal=>verify(signal),verified:setVerification,
        save:async receipt=>{
          setSaving(true);
          if(alsoSave && presets){const template=await saveTemplate(savedPreset.current);savedPreset.current=template?.id;controller.signal.throwIfAborted();}
          const saved=await onSave({...value(),verificationId:receipt.id});if(!saved)setVerification(undefined);return saved;
        }});
    }catch(failure){if(!controller.signal.aborted){setVerification(undefined);setError(failure instanceof Error?failure.message:String(failure));}}
    finally{pending.current=false;setSaving(false);if(probe.current===controller){probe.current=null;setVerifying(false);}}
  }
  function choosePreset(template:MemberTemplate){
    invalidate();setSelectedPreset(template.id);setEngine(template.engine);setPermission(template.permission);setConfiguration({...template.configuration});
    let name=template.label;for(let suffix=2;existingLabels.includes(name);suffix++)name=`${template.label} ${suffix}`;
    setLabel(name);setAlsoSave(false);savedPreset.current=undefined;
  }
  function switchMode(next:'new'|'presets'){
    if(next===mode)return;
    invalidate();savedPreset.current=undefined;
    if(next==='presets')newDraft.current={engine,label,permission,configuration:{...configuration},alsoSave};
    else {const draft=newDraft.current;setEngine(draft.engine);setLabel(draft.label);setPermission(draft.permission);setConfiguration({...draft.configuration});setAlsoSave(draft.alsoSave);setSelectedPreset('');}
    setMode(next);
  }
  async function removeTemplate(id:string){
    if(!presets || disabled || removing)return;setRemoving(id);setError('');
    try{await presets.remove(id);setTemplates(current=>current.filter(item=>item.id!==id));if(selectedPreset===id)setSelectedPreset('');}
    catch(failure){setError(failure instanceof Error?failure.message:String(failure));}finally{setRemoving('');}
  }
  const valid=verification && Date.parse(verification.expiresAt)>Date.now();
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const modal=dialog.current!;modal.showModal();return()=>modal.close();},[]);
  const providerName=providers.find(provider=>provider.providerId===engine)?.identity.shortName || engine;
  const permissionReason=(item:TeamPermission)=>options?.teamCapability?.permissions.find(p=>p.permission===item)?.reason || '当前执行策略未适配此权限';
  const permissionLabels={reply:'只回答',approve:'请求批准',full:'完全访问'};
  const hasEditor=mode==='new' || Boolean(selectedPreset) || !initial.isNew;
  return createPortal(<dialog ref={dialog} className="room-member-dialog unified-member-dialog" aria-labelledby="room-member-title" onCancel={event=>{event.preventDefault();if(!saving)onClose();}} onKeyDown={event=>event.stopPropagation()}>
    <form className="member-configuration" onSubmit={event=>{event.preventDefault();void submit();}}>
      <header><div><strong id="room-member-title">{initial.isNew?'添加成员':'成员设置'}</strong><small className="member-retention" title="成员配置长期保存，下次使用时按需检查连接">配置长期保留</small></div><button type="button" disabled={saving} aria-label="关闭成员设置" onClick={onClose}><X size={16}/></button></header>
      {initial.isNew && presets && <div className="member-entry-tabs" role="tablist" aria-label="添加成员方式">
        <button type="button" role="tab" aria-selected={mode==='new'} aria-controls="member-configuration-content" disabled={disabled} onClick={()=>switchMode('new')}><Plus size={15}/>新建成员</button>
        <button type="button" role="tab" aria-selected={mode==='presets'} aria-controls="member-configuration-content" disabled={disabled} onClick={()=>switchMode('presets')}><Bookmark size={15}/>从预设添加<span>{templates.length}</span></button>
      </div>}
      <div className="room-member-body" id="member-configuration-content">
        {initial.isNew && mode==='presets' && <section className="member-preset-library" aria-label="成员预设库">
          <div className="member-preset-heading"><strong>我的预设</strong><small title="预设保存在群聊插件中，可在其他工作区复用">所有工作区可用</small></div>
          {templatesLoading?<p role="status">正在读取预设…</p>:!templates.length?<div className="member-presets-empty"><Bookmark size={24}/><strong>还没有保存的成员</strong><p>新建成员时选择“同时存入预设库”，下次即可直接使用</p><button type="button" onClick={()=>switchMode('new')}>新建成员</button></div>:<div className="member-preset-list">{templates.map(template=><div className="member-preset-row" data-selected={selectedPreset===template.id} key={template.id}>
            <button type="button" disabled={disabled} aria-pressed={selectedPreset===template.id} onClick={()=>choosePreset(template)}>
              {avatars?.find(avatar=>avatar.id===template.configuration.avatarId)?.preview || <Bookmark size={24}/>}
              <span><strong>{template.label}</strong><small>{permissionLabels[template.permission]} · {modelName(template.configuration.model)}</small></span>{selectedPreset===template.id && <Check size={15}/>}</button>
            <button type="button" disabled={disabled || Boolean(removing)} aria-label={`删除预设 ${template.label}`} title="删除预设，不影响已加入群聊的成员" onClick={()=>void removeTemplate(template.id)}>{removing===template.id?<LoaderCircle className="spin" size={14}/>:<Trash2 size={14}/>}</button>
          </div>)}</div>}
        </section>}
        {hasEditor && <section className="member-configuration-fields" aria-label="成员配置">
          {providers.length>1 && initial.isNew && <label>连接<select aria-label="成员连接" value={engine} disabled={disabled} onChange={event=>{invalidate();setEngine(event.target.value);setConfiguration({});}}>{providers.map(provider=><option key={provider.providerId} value={provider.providerId}>{provider.identity.displayName}</option>)}</select></label>}
          <label>称呼<input aria-label="成员称呼" maxLength={60} value={label} disabled={disabled} placeholder="给成员起个名字" onChange={event=>{setLabel(event.target.value);setPresetNotice('');}}/></label>
          {loading?<p className="member-check-status" role="status"><LoaderCircle size={14} className="spin"/>正在读取模型与权限…</p>:options && <>
            <label>权限<select aria-label="参与者权限" value={permission} disabled={disabled || !options.permissions.length} onChange={event=>{invalidate();setPermission(event.target.value as TeamPermission);}}>{(['reply','approve','full'] as const).map(item=><option key={item} value={item} disabled={!options.permissions.includes(item)}>{permissionLabels[item]}{!options.permissions.includes(item)?` · ${permissionReason(item)}`:''}</option>)}</select></label>
            <small className="member-permission-help">{permission==='reply'?'可按需联网回答，不访问项目文件':permission==='approve'?'项目操作逐项请求你的批准':'允许按你的要求读取、修改项目并执行命令'}</small>
            <div className="member-model-grid">
              <label>模型<select aria-label="参与者模型" value={configuration.model || ''} disabled={disabled} onChange={event=>{invalidate();setConfiguration({...(configuration.avatarId?{avatarId:configuration.avatarId}:{}),...(event.target.value?{model:event.target.value}:{})});}}><option value="">跟随 DSH 默认 · {options.models.find(model=>model.value===options.model)?.label || options.model}</option>{configuration.model && !descriptor && <option value={configuration.model}>当前模型不可用 · {modelName(configuration.model)}</option>}{options.models.map(model=><option key={model.value} value={model.value}>{model.label}</option>)}</select></label>
              {reasoning.type==='enum'?<label>思考强度<select aria-label="参与者思考强度" value={String(configuration.reasoningValue ?? '')} disabled={disabled} onChange={event=>{invalidate();setConfiguration({...configuration,reasoningValue:event.target.value || undefined});}}><option value="">使用模型默认{reasoningDefault!==undefined?` · ${reasoningDefault}`:''}</option>{reasoning.options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              :reasoning.type==='number'?<label>思考强度<input aria-label="参与者思考强度" disabled={disabled} type="number" min={reasoning.minimum} max={reasoning.maximum} step={reasoning.step} placeholder={`模型默认 · ${reasoningDefault ?? ''}`} value={configuration.reasoningValue===undefined?'':Number(configuration.reasoningValue)} onChange={event=>{invalidate();setConfiguration({...configuration,reasoningValue:event.target.value===''?undefined:Number(event.target.value)});}}/></label>
              :reasoning.type==='boolean'?<label>思考强度<select aria-label="参与者思考强度" disabled={disabled} value={configuration.reasoningValue===undefined?'':String(configuration.reasoningValue)} onChange={event=>{invalidate();setConfiguration({...configuration,reasoningValue:event.target.value===''?undefined:event.target.value==='true'});}}><option value="">使用模型默认</option><option value="true">开启</option><option value="false">关闭</option></select></label>
              :<label>思考强度<span className="member-reasoning-unavailable">此模型不支持调节</span></label>}
            </div>
            {reasoningInvalid && <p className="collaboration-error" role="alert">已保存的思考强度不适用于当前模型，请重新选择模型或强度</p>}
            {avatars && <details className="member-avatar-options"><summary>头像<span>{avatars.find(avatar=>avatar.id===configuration.avatarId)?.label || '自动分配'}</span></summary><div role="group" aria-label="选择成员头像"><button type="button" disabled={disabled} aria-pressed={!configuration.avatarId} onClick={()=>setConfiguration({...configuration,avatarId:undefined})}>自动</button>{avatars.map(avatar=><button type="button" key={avatar.id} disabled={disabled} title={avatar.label} aria-label={`使用${avatar.label}头像`} aria-pressed={configuration.avatarId===avatar.id} onClick={()=>setConfiguration({...configuration,avatarId:avatar.id})}>{avatar.preview}</button>)}</div></details>}
            {verifying && <div className="member-check-actions" role="status"><LoaderCircle size={14} className="spin"/><span>{slow?'仍在等待模型回复…':'正在检查连接…'}</span><button type="button" onClick={invalidate}>取消</button></div>}
            <details className="member-check-details"><summary>连接详情{valid?' · 已验证':''}</summary>{valid && <div className="member-check-result"><Check size={14}/><span>已收到实际回复<small>{verification.preview} · {(verification.latencyMs/1000).toFixed(1)} 秒</small></span></div>}<button type="button" disabled={disabled || !allowed} onClick={()=>void submit(true)}>重新检查连接</button></details>
          </>}
        </section>}
      </div>
      {(error || saveError) && <p className="collaboration-error member-form-error" role="alert">{error || saveError}</p>}
      {presetNotice && <p className="member-preset-notice" role="status"><Check size={14}/>{presetNotice}</p>}
      <footer>
        <div className="member-preset-footer">{presets && hasEditor && (initial.isNew && mode==='new'?<label><input type="checkbox" checked={alsoSave} disabled={disabled} onChange={event=>setAlsoSave(event.target.checked)}/>同时存入预设库</label>:<button type="button" disabled={disabled || !label.trim()} onClick={()=>void storePreset(selectedPreset || undefined)}><Bookmark size={14}/>{selectedPreset?'更新此预设':'存为预设'}</button>)}</div>
        <button type="button" disabled={saving} onClick={onClose}>取消</button><button type="submit" disabled={disabled || loading || !allowed || !hasEditor}>{saving?'保存中':verifying?`正在验证 ${providerName}…`:initial.isNew?'添加为成员':'保存修改'}</button>
      </footer>
    </form>
  </dialog>,document.body);
}
function modelName(model?:string){if(!model)return '跟随 DSH 默认';try{const parsed:unknown=JSON.parse(model);if(Array.isArray(parsed))return String(parsed.at(-1));}catch{/* Imported generic model IDs remain readable. */}return model;}
