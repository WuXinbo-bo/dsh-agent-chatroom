import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-user-questions';
import type { ApprovalOutcome, ApprovalRequestId } from '@deepseek-ai/dsh-user-approval/types';
import { randomUUID } from 'node:crypto';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { NativeInteractionBroker } from '../../../vendor/metacode/server/engines/nativeInteraction.js';
import { OWNER, ENGINE, type MemberRecord } from '../../shared/contracts.js';

/** Preserve the source approval cards and broker; DSH owns the actual decision and audit. */
export class Interactions {
  private readonly lifetime = new AbortController();
  readonly broker: NativeInteractionBroker;
  constructor(changed:(memberId:string)=>void) {this.broker=new NativeInteractionBroker(id=>changed(id));}
  async approveTool(agent:Agent,member:MemberRecord,execution:ToolExecution):Promise<ApprovalOutcome> {
    // Use DSH's durable, native approval audit vocabulary, but enforce the
    // group's explicit decision here. Some installed hosts auto-grant their
    // approval service; that must not weaken a group's per-call permission.
    const id=randomUUID() as ApprovalRequestId;
    const signal=AbortSignal.any([this.lifetime.signal,execution.signal]);
    agent.session.append('approval/asked',{id,toolName:execution.name,callId:execution.callId,reason:'群成员权限要求逐次批准工具操作'});
    let outcome:ApprovalOutcome='unavailable';
    try {
      const answer=await this.broker.request(member.id,OWNER,ENGINE,{kind:'approval',title:`${member.view.title} · ${execution.name}`,detail:`请确认本次操作：\n${JSON.stringify(execution.arguments,null,2).slice(0,12000)}`,canAccept:true},signal);
      outcome=answer.decision==='accept'?'allowed-once':'rejected';
    }catch{outcome=signal.aborted?'cancelled':'unavailable';}
    finally{agent.session.append('approval/decided',{id,outcome});}
    return outcome;
  }
  attach(scope:Context,agent:Agent,member:MemberRecord) {
    scope.on('approval/request',async(req,next)=>{
      if(req.agent!==agent)return next();
      const signal=AbortSignal.any([this.lifetime.signal,...(req.signal?[req.signal]:[])]);
      try {
        const answer=await this.broker.request(member.id,OWNER,ENGINE,{kind:'approval',title:`${member.view.title} · ${req.toolName}`,detail:req.reason || 'DSH 请求确认本次工具操作',canAccept:true},signal);
        return answer.decision==='accept'?'allowed-once':'rejected';
      }catch{return signal.aborted?'cancelled':'unavailable';}
    });
    scope.on('user-questions/request',async(req,next)=>{
      if(req.agent!==agent)return next();
      const lifetime=new AbortController();
      const signal=AbortSignal.any([this.lifetime.signal,lifetime.signal,...(req.signal?[req.signal]:[])]);
      let claim:AsyncIterator<{remainingMs:number}>|undefined;
      try {
        if(req.wait?.timed){claim=scope.userQuestions.attachWait(agent,req.wait.callId,signal)[Symbol.asyncIterator]();await claim.next();}
        const answer=await this.broker.request(member.id,OWNER,ENGINE,{kind:'question',title:'成员需要你的回答',detail:req.questions.map(q=>q.detail || '').filter(Boolean).join('\n\n'),questions:req.questions},signal);
        return {answers:req.questions.map(q=>{
          const values=answer.answers?.[q.id] || [];
          const options=new Set(q.options?.map(o=>o.label));
          return {id:q.id,selected:values.filter(v=>options.has(v)),custom:values.filter(v=>!options.has(v)).join('\n') || undefined};
        })};
      }finally{lifetime.abort();await claim?.return?.();}
    });
  }
  cancel(member:MemberRecord){this.broker.cancel(member.id,OWNER);}
  dispose(){this.lifetime.abort();}
}
