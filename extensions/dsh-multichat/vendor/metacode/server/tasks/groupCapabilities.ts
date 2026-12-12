/** DSH additions to the portable handoff contract. The adapter owns capability facts. */
import { teamMemberToolFacts, type TeamToolNeed, type MemberPermission } from '../providers/teamPolicy.js';
import type { TeamActivity } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import type { CollaborationParticipant } from './collaborationTypes.js';

export function parseWorkNeeds(raw:unknown):TeamToolNeed[]|undefined {
  if(raw===undefined)return;
  if(!Array.isArray(raw)||raw.length>4||raw.some(n=>!['network','read-files','run-commands','write-files'].includes(n)))throw Error('needs 只描述 network / read-files / run-commands / write-files 实际能力');
  return [...new Set(raw)] as TeamToolNeed[];
}
export function memberToolFacts(a:TeamActivity,id:string,permission:MemberPermission,access:'none'|'read'|'write') {
  const member=a.members.find(m=>m.sessionId===id);
  return member && teamMemberToolFacts(id,permission,access);
}
export function validateWorkNeeds(a:TeamActivity,item:TeamWorkItem,participants:CollaborationParticipant[]) {
  if((a.work?.conversation?.participation?.schemaVersion || 0)<5 || !item.needs?.length)return;
  for(const id of item.candidates || [item.sessionId]) {
    const permission=item.access==='execute'?participants.find(p=>p.sessionId===id)?.permission || 'approve':'reply';
    const access=item.access==='execute'?item.workspaceAccess || 'write':'none';
    const facts=memberToolFacts(a,id,permission,access);
    // Unadapted hosts retain their existing runtime gate; don't fabricate capabilities.
    if(!facts)continue;
    const missing=item.needs.filter(n=>!facts.abilities.includes(n));
    if(missing.length)throw Error(`成员 ${a.members.find(m=>m.sessionId===id)?.label || id} 的 ${access} 资源和已保存权限不提供 ${missing.join(', ')}；实际能力 ${facts.abilities.join(', ') || '无工具'}。请调整安排，不能自动升权；运行命令需要 write 资源。`);
  }
}
