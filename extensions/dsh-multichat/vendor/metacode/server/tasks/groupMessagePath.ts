import type { Session } from '../workbench/types.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import type { GroupPathOptions } from './messagePaths.js';
import { branchSessionId } from './groupBranch.js';

export function groupPathMembers(owner:string, sourceTask:string, title:string, original:Session[], ledger:TaskCollaboration,
  entry:string, key:string, options?:GroupPathOptions): Session[] {
  const now=new Date().toISOString(), name=options?.kind==='edit'?title:`${title.slice(0,100)} · 分支`;
  const ids=original.map((_,index)=>branchSessionId(owner,sourceTask,'message-path',key,index));
  const familyId=options?.kind==='edit'?(original.find(s=>s.conversationFamilyId)?.conversationFamilyId || original[0].id):ids[0];
  const draft=options?.draft?structuredClone(options.draft):undefined;
  if(draft?.recipients)draft.recipients=draft.recipients.map(id=>{
    const index=original.findIndex(s=>s.id===id);
    if(index<0)throw Error('原收件人已移除，请重新选择');
    return ids[index];
  });
  return original.map((old,index)=>({id:ids[index],ownerUserId:owner,workspaceId:old.workspaceId,scopeKind:old.scopeKind,
    ...(old.scopeKind==='standalone'?{sharedTemporaryOwnerId:old.sharedTemporaryOwnerId||old.id,standaloneExecutionMode:old.standaloneExecutionMode || 'native'}:{}),
    title:index?`${name} · ${ledger.participants.find(p=>p.sessionId===old.id)?.label||old.engine}`:name,
    folderId:old.folderId,engine:old.engine,engineSessionId:null,codexThreadId:null,
    memberConfiguration:structuredClone(old.memberConfiguration),memberVerification:structuredClone(old.memberVerification),
    providerConfigValues:structuredClone(old.providerConfigValues),providerConfigOptions:structuredClone(old.providerConfigOptions),
    nativeOptions:structuredClone(old.nativeOptions),standaloneSkillPolicies:structuredClone(old.standaloneSkillPolicies),
    standaloneCapabilityProfileId:old.standaloneCapabilityProfileId,
    conversationFamilyId:familyId,
    ...(index===0?{conversationPath:{familyId,sourceSessionId:original[0].id,entryId:entry,kind:options?.kind || 'branch',requestId:key,fingerprint:options?.fingerprint || '',draft}}:{}),
    messages:[],pendingInputs:[],createdAt:now,updatedAt:now,usage:{input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0},status:'idle',revision:0}));
}
