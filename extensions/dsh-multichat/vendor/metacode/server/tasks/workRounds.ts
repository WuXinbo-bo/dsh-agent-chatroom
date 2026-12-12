import { memberAliases, normalizeMemberName } from './teamIdentity.js';
import type { TeamActivity } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';

export function roundRequest(text:string) {
  const m=/(最多|至多|至少|最少|再(?:做|进行|来)?|追加)?\s*([1-9]\d{0,5}|[一二两三四五六七八九十]+)\s*轮/u.exec(text);
  if(!m)return;
  const n=(s:string)=>s==='两'?2:'一二三四五六七八九'.indexOf(s)+1;
  const parts=m[2].split('十');const count=Number(m[2])||(parts.length===2?(parts[0]?n(parts[0]):1)*10+(parts[1]?n(parts[1]):0):n(m[2]));
  if(!count)return;
  return {count,maximum:m[1]==='最多'||m[1]==='至多',minimum:m[1]==='至少'||m[1]==='最少',additional:/再|追加/.test(m[1]||'')};
}

export type WorkRounds={target:number; speakers:string[]; reviewer?:string; reviewTiming?:'each-round'|'final'; generation?:number; maximum:boolean; minimum:boolean};
export function discussionRounds(text:string,members:TeamActivity['members']):WorkRounds|undefined {
  const rule=roundRequest(text);if(!rule||!/(讨论|辩论|交锋|评审|互证|轮流|发言|各.{0,3}回应)/u.test(text))return;
  const normalized=normalizeMemberName(text);
  const reviewers=members.filter(m=>memberAliases(m.label).some(alias=>normalized.split(alias).slice(1).some(s=>/^[，,:：、]?(?:你|您)?(?:就是|担任|作为|是|当|负责|做|来)?(?:本场|本次)?(?:辩论赛?)?(?:的)?(?:裁判|主持|总结)/.test(s))));
  const reviewer=reviewers.length===1&&members.length>1?reviewers[0].sessionId:undefined;
  const reviewTiming = /(?:最后|结束后|全部.{0,6}(?:结束|完成)|轮后).{0,20}(?:裁判|总结|裁决|评判)|(?:裁判|总结|裁决).{0,20}(?:最后|结束后|轮后)/u.test(text) ? 'final' : 'each-round';
  return {target:rule.count,speakers:members.map(m=>m.sessionId).filter(id=>id!==reviewer),reviewer,reviewTiming,maximum:rule.maximum,minimum:rule.minimum};
}

/** Materialize one round at a time. The hidden control block is never evidence of another member speaking. */
export function nextRoundItems(a:TeamActivity,after:string[]=[]):TeamWorkItem[]{
  const r=a.work!.rounds!,prefix=`${a.id}:schedule-${r.generation||0}:`;
  return [...r.speakers,...(r.reviewer && (r.reviewTiming!=='final'||a.round>=r.target)?[r.reviewer]:[])].map((id,i)=>{
    const key=`round-${a.round}-${i+1}`,last=i===r.speakers.length;
    const purpose=last?`第${a.round}轮：核对上述成员的真实发言。${a.round>=r.target?'根据真实发言给出最终判断和理由。':'概括本轮分歧，点出下一轮重点。'}`:`第${a.round}轮：依据原要求与前面的真实发言，只代表自己作答，不替其他成员发言。`;
    return {id:`${prefix}${key}`,key,sessionId:id,purpose,kind:'work',access:'reply',scope:[],after:i?[`${prefix}round-${a.round}-${i}`]:after,state:'waiting'};
  });
}
