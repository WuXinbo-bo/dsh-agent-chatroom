import type { Express } from 'express';
import { randomUUID } from 'node:crypto';
import { attachmentPrompt, copySessionAttachments, deleteSessionAttachments, validateAttachments } from '../attachments.js';
import type { Message, Session, Workspace } from '../workbench/types.js';
import { conversationVersions, pathFingerprint, pathRequestId, pathSessionId } from '../tasks/messagePaths.js';

type Host = {
  session:(id:string,owner:string)=>Session|undefined;
  sessions:(owner:string)=>Session[];
  workspace:(session:Session)=>Workspace|undefined;
  narrative:(message:Message)=>boolean;
  create:(source:Session,branch:Session,root:string)=>Promise<void>;
  submit:(session:Session,role:string,text:string,attachments:Message['attachments'],key:string,skillNames?:string[])=>Promise<Session>;
  present:(session:Session)=>unknown;
  edit?:(session:Session,entryId:string,draft:import('../tasks/messagePaths.js').MessagePathDraft,key:string,role:string,epoch?:unknown,expectedText?:unknown)=>Promise<Session>;
};

/** A branch creates a new identity. An edit rewrites the existing identity. */
export function registerMessagePathRoutes(app:Express,host:Host) {
  const pending=new Map<string,Promise<unknown>>();
  const edit = async (req: import('express').Request, res: import('express').Response) => {
    const owner=req.authUser!.id;
    const source=host.session(String(req.params.id),owner),workspace=source&&host.workspace(source);
    if(!source||!workspace||!host.edit)throw Error('对话不存在或暂不支持编辑');
    const key=pathRequestId(req.body.requestId), entryId=String(req.body.messageId||'');
    const text=String(req.body.text||'').trim();
    if(!text||text.length>8000)throw Error('请输入 1～8000 字的消息');
    const target=source.messages.find(m=>m.id===entryId&&m.role==='user');
    const attachments=await validateAttachments({workspaceRoot:workspace.root,sessionId:source.id,value:req.body.attachments ?? target?.attachments ?? source.conversationEdit?.draft?.attachments});
    const payload=target?.payload as Record<string,unknown>|undefined;
    const skillNames=req.body.skillNames ?? payload?.skillNames ?? [];
    if(!Array.isArray(skillNames)||skillNames.length>100||skillNames.some(n=>typeof n!=='string'))throw Error('Skill 列表格式无效');
    const result=await host.edit(source,entryId,{text,attachments,skillNames},key,req.authUser!.role,req.body.conversationEpoch,req.body.expectedText);
    res.status(200).json(host.present(result));
  };
  for(const suffix of ['edit','overwrite'])app.post(`/api/sessions/:id/${suffix}`,async(req,res)=>{
    try{await edit(req,res);}catch(error){res.status(409).json({error:error instanceof Error?error.message:String(error)});}
  });
  app.get('/api/sessions/:id/message-paths',(req,res)=>{
    const source=host.session(String(req.params.id),req.authUser!.id);
    if(!source)return res.status(404).json({error:'对话不存在'});
    res.json({versions:conversationVersions(host.sessions(req.authUser!.id),source),sourceSessionId:source.conversationPath?.sourceSessionId});
  });
  for(const suffix of ['message-path','branch'])app.post(`/api/sessions/:id/${suffix}`,async(req,res)=>{
    const owner=req.authUser!.id;
    let lock='';
    try{
      // Old clients use kind=edit on this endpoint. Preserve in-place semantics.
      if(req.body.kind==='edit')return await edit(req,res);
      const source=host.session(String(req.params.id),owner), workspace=source&&host.workspace(source);
      if(!source||!workspace)throw Error('对话或工作区不存在');
      const key=pathRequestId(req.body.requestId),kind='branch' as const;
      const entryId=String(req.body.messageId||'');
      const fingerprint=pathFingerprint([entryId,kind]);
      lock=`${owner}:${source.id}:${key}`;
      const previous=pending.get(lock);
      let release!:()=>void; const held=new Promise<void>(resolve=>{release=resolve;});
      pending.set(lock,held);
      await previous?.catch(()=>undefined);
      try{
        const id=pathSessionId(owner,source.id,key);
        let branch=host.session(id,owner);
        if(branch&&branch.conversationPath?.fingerprint!==fingerprint)throw Error('重复请求的内容不一致');
        if(!branch){
          const index=source.messages.findIndex(m=>m.id===entryId&&host.narrative(m));
          if(index<0)throw Error('分支起点不存在，请重新打开消息');
          const prior=source.messages.slice(0,index+1).filter(host.narrative);
          const now=new Date().toISOString(),familyId=id;
          branch={id,ownerUserId:owner,workspaceId:source.workspaceId,scopeKind:source.scopeKind,
            ...(source.scopeKind==='standalone'?{sharedTemporaryOwnerId:source.sharedTemporaryOwnerId||source.id}:{}),
            title:`${source.title.slice(0,100)} · 分支`,parentSessionId:source.id,branchedFromMessageId:entryId,
            engine:source.engine,engineSessionId:null,codexThreadId:null,status:'idle',revision:1,createdAt:now,updatedAt:now,
            folderId:source.folderId,pinned:false,usage:{input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0},pendingInputs:[],
            messages:prior.map(m=>({...structuredClone(m),id:`msg_${randomUUID()}`,sourceId:undefined,payload:{...(m.payload&&typeof m.payload==='object'?m.payload:{}),conversationHistory:true}})),
            nativeOptions:structuredClone(source.nativeOptions),memberConfiguration:structuredClone(source.memberConfiguration),memberVerification:structuredClone(source.memberVerification),
            providerConfigValues:structuredClone(source.providerConfigValues),providerConfigOptions:structuredClone(source.providerConfigOptions),
            standaloneSkillPolicies:structuredClone(source.standaloneSkillPolicies),standaloneCapabilityProfileId:source.standaloneCapabilityProfileId,standaloneExecutionMode:source.standaloneExecutionMode,
            conversationFamilyId:familyId,conversationPath:{familyId,sourceSessionId:source.id,entryId,kind,requestId:key,fingerprint,
              context:prior.map(m=>({role:m.role as 'user'|'assistant',text:m.text}))}};
          try{
            for(const m of branch.messages)if(m.attachments?.length)m.attachments=await copySessionAttachments(workspace.root,source.id,workspace.root,id,m.attachments);
            branch.conversationPath!.context=branch.messages.map(m=>({role:m.role as 'user'|'assistant',text:attachmentPrompt(m.text,m.attachments||[])}));
            await host.create(source,branch,workspace.root);
          }catch(error){await deleteSessionAttachments(workspace.root,id);throw error;}
        }
        res.status(201).json(host.present(branch));
      }finally{release();if(pending.get(lock)===held)pending.delete(lock);}
    }catch(error){res.status(409).json({error:error instanceof Error?error.message:String(error)});}
  });
}
