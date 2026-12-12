import type { TeamActivity, TeamTurn } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import { identifyMember } from './teamAgreement.js';
import { duplicateParticipation, parseParticipationProposal, participationEvidence, participationOf } from './groupParticipation.js';
import { parseGoalAssessment } from './groupGoalAssessment.js';
import { consumeRequestAdmission } from './groupRequestAdmission.js';

/** Undefined means use the existing public-reply / execute handoff validator. */
export function consumeParticipationReply(a: TeamActivity, turn: TeamTurn, item: TeamWorkItem, raw: string): { text: string; issue?: string } | undefined {
  const p = participationOf(a);
  if (!p || !item.participation) return;
  if (item.participation.phase === 'observe') {
    if (item.superseded || item.participation.generation !== p.generation) { item.state = 'done'; item.resultTurnId = turn.id; return { text: '[过时参与判断，未公开]' }; }
    try {
      if (item.participation.admission) {
        consumeRequestAdmission(a,turn,item,raw);
        return { text: '[用户消息责任已接收，未公开]' };
      }
      if (item.participation.review) {
        item.participation.assessment = parseGoalAssessment(raw, participationEvidence(a,item), item.participation.eventId);
        item.state = 'done'; item.resultTurnId = turn.id;
        return { text: '[目标复核已记录，未公开]' };
      }
      const proposal = parseParticipationProposal(raw, participationEvidence(a, item));
      if (duplicateParticipation(a, item, proposal)) { proposal.decision = 'pass'; proposal.summary = '相同贡献已经发表'; }
      item.participation.proposal = proposal; item.state = 'done'; item.resultTurnId = turn.id;
      p.diagnostics.observations++;
      return { text: '[参与判断已记录，未公开]' };
    } catch (error) { return { text: '[参与判断未公开]', issue: error instanceof Error ? error.message : String(error) }; }
  }
  if (item.participation.obligationId) {
    const responsibility = p.obligations?.find(o=>o.id===item.participation!.obligationId);
    const hasRequests = /<team_update>/u.test(raw);
    if (!raw.trim()) return {text:'',issue:'本人回应不能为空'};
    if (!hasRequests && responsibility?.requirements?.includes('research') && !item.researchEvidence?.length)
      return {text:'',issue:'用户要求你本人调查，尚无你本次输入的成功查询回执；请实际查询或如实说明阻塞，不能用他人的调查替代'};
    if (!hasRequests && responsibility?.requirements?.includes('execution'))
      return {text:'',issue:'用户要求你本人实际检查，请交接给自己 access=execute 并取得真实结果，不能仅发表意见代替执行'};
    if (/<team_update>/u.test(raw)) {
      try {
        const markers = [...raw.matchAll(/<team_update>\s*([\s\S]*?)\s*<\/team_update>/g)];
        if (markers.length !== 1) throw Error('每条回复只能提交一个交接信息');
        const update = JSON.parse(markers[0][1]);
        if (!update || typeof update !== 'object' || Array.isArray(update)
          || Object.keys(update).some(k => !['requests','done','question'].includes(k))) throw Error('本人回应不能控制群聊或撤销其他人的回应');
        if (Array.isArray(update.requests) && update.requests.length) return; // Same execution validator as every other formal reply.
        if (update.question) return;
        if (Object.keys(update).some(k => k !== 'done') || update.done !== true) throw Error('本人回应交接格式无效');
        if (responsibility?.requirements?.includes('research') && !item.researchEvidence?.length) throw Error('本人调查缺少本次实际成功查询回执');
        if (responsibility?.requirements?.includes('execution')) throw Error('本人检查须完成实际 execute 交接和结果验收');
        item.state = 'done'; item.resultTurnId = turn.id;
        return { text: raw.replace(/<team_update>[\s\S]*?<\/team_update>/g, '').trim() };
      } catch (error) { return { text: '', issue: error instanceof Error ? error.message : String(error) }; }
    }
    item.state = 'done'; item.resultTurnId = turn.id;
    return { text: raw.trim() };
  }
  // Ordinary reply invitations are nominations, not a mandatory future DAG.
  // Explicit execute work continues through the established permission/dependency validator.
  const markers = [...raw.matchAll(/<team_update>\s*([\s\S]*?)\s*<\/team_update>/g)];
  if (markers.length > 1) return { text: '', issue: '每条回复只能提交一个交接信息' };
  if (!markers.length) {
    if (item.roomMessage && !p.admission) return; // Legacy initial semantic control.
    item.state = 'done'; item.resultTurnId = turn.id;
    return { text: raw.trim() };
  }
  try {
    const update = JSON.parse(markers[0][1]);
    if (!update || typeof update !== 'object' || Array.isArray(update)) throw Error('群聊交接需要对象');
    if (item.roomMessage && update.room && !p.admission) return;
    if (update.room && (!item.roomMessage || p.admission)) {
      if (Object.keys(update).some(k => k !== 'room' && k !== 'done') || !update.room || Object.keys(update.room).some(k => !['action', 'members'].includes(k)) || !['answer','ask','discuss'].includes(update.room.action)) throw Error('自主接话不能修改活动或用户约定');
      const ids = update.room.members;
      if (ids !== undefined && (!Array.isArray(ids) || ids.length > a.members.length)) throw Error('接话邀请成员无效');
      p.nominees = [...new Set<string>((ids || []).map((id: unknown) => identifyMember(a, id)))];
    } else if (Array.isArray(update.requests) && update.requests.length && update.requests.every((r: Record<string, unknown>) => !r.access || r.access === 'reply') && !update.question) {
      if (Object.keys(update).some(k => !['requests','done'].includes(k)) || update.requests.length > 8) throw Error('普通接话邀请格式无效');
      p.nominees = [...new Set<string>(update.requests.map((r: Record<string, unknown>) => identifyMember(a, r.member)))];
      if (item.roomMessage && !p.admission) a.work!.conversation!.decision = { action: 'answer' };
    } else return;
    item.state = 'done'; item.resultTurnId = turn.id;
    return { text: raw.replace(/<team_update>[\s\S]*?<\/team_update>/g, '').trim() };
  } catch (error) { return { text: '', issue: error instanceof Error ? error.message : String(error) }; }
}
