import {useEffect,useState} from 'react';
import {Plus, UserRound, X} from 'lucide-react';
import {normalizeMemberName} from '../../vendor/metacode/server/tasks/teamIdentity';
import type {MemberConfiguration} from '../../vendor/metacode/server/providers/memberAdmission';
import type {MemberPreset} from '../shared/member-presets';
import {request} from './transport';

export type RoomMemberInput = {label:string; configuration?:MemberConfiguration};

export function validRoomMembers(draft: readonly RoomMemberInput[]) {
  const members = draft.map(member=>({...member,label:member.label.trim()})).filter(member=>member.label);
  if (members.length<2 || members.length>8) return {members,error:'请填写 2～8 位成员'};
  if (new Set(members.map(member=>normalizeMemberName(member.label))).size!==members.length) {
    return {members,error:'成员称呼不能重复'};
  }
  return {members,error:''};
}

export function RoomMemberFields({draft,onChange,busy}: {
  draft:RoomMemberInput[]; onChange:(members:RoomMemberInput[])=>void; busy:boolean;
}) {
  const {members,error}=validRoomMembers(draft);
  const [presets,setPresets]=useState<MemberPreset[]>([]);
  const [presetError,setPresetError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    void request<{presets:MemberPreset[]}>('/api/multichat/member-presets',{signal:controller.signal})
      .then(result=>setPresets(result.presets))
      .catch(()=>{if(!controller.signal.aborted)setPresetError('成员预设暂不可用')});
    return ()=>controller.abort();
  },[]);
  function applyPreset(index:number,id:string) {
    const preset=presets.find(item=>item.id===id);
    const member=draft[index];
    onChange(draft.map((item,i)=>i!==index ? item : preset ? {label:preset.label,configuration:preset.configuration} : {label:member.label}));
  }
  return <fieldset className="dsh-multichat-create-members" disabled={busy}>
    <legend>成员称呼 · {members.length} / 8</legend>
    {draft.map((member,index)=><div className="dsh-multichat-invite-row" key={index}>
      <span aria-hidden="true" className="room-create-member-icon"><UserRound size={14}/></span>
      <input aria-label={`成员 ${index+1} 称呼`} placeholder={`成员 ${index+1}`} maxLength={60} value={member.label}
        onChange={event=>onChange(draft.map((item,i)=>i===index ? {...item,label:event.target.value} : item))}/>
      {(presets.length>0 || member.configuration) && <select aria-label={`成员 ${index+1} 预设`} value="" onChange={event=>applyPreset(index,event.target.value)}>
        <option value="" disabled>{member.configuration?'已应用预设':'使用预设'}</option>
        {member.configuration && <option value="default">恢复默认模型</option>}
        {presets.map(preset=><option key={preset.id} value={preset.id}>{preset.label}</option>)}
      </select>}
      <button type="button" aria-label={`移除成员 ${index+1}`} disabled={draft.length<=2} onClick={()=>onChange(draft.filter((_,i)=>i!==index))}><X size={14}/></button>
    </div>)}
    <button type="button" className="dsh-multichat-invite-add" disabled={draft.length>=8} onClick={()=>onChange([...draft,{label:''}])}><Plus size={14}/>新增成员</button>
    {presets.length>0 && <small>新成员默认只回答。预设应用模型、思考强度和头像。</small>}
    {presetError && <small role="status">{presetError}</small>}
    {error && <small role="status">{error}</small>}
  </fieldset>;
}
