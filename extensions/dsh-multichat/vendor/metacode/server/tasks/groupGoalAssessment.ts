import type { GoalAssessment } from './groupParticipationTypes.js';

/** Structural/evidence validation is deterministic; semantic accuracy still needs real-model evaluation. */
export function parseGoalAssessment(raw: string, visible: Set<string>, eventId: string): GoalAssessment {
  const value: unknown = JSON.parse(raw.trim());
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('目标复核需要 JSON 对象');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !['status','summary','evidence','issues'].includes(k))) throw Error('目标复核字段无效');
  if (!['satisfied','continue','needs_input'].includes(String(v.status))) throw Error('目标复核状态无效');
  if (typeof v.summary !== 'string' || !v.summary.trim() || v.summary.length > 600) throw Error('目标复核须给出简短具体依据');
  const evidence = (input: unknown) => {
    if (!Array.isArray(input) || !input.length || input.length > 8 || input.some(id => typeof id !== 'string' || !visible.has(id))) throw Error('目标复核只能引用实际共享的消息');
    return [...new Set(input)] as string[];
  };
  const refs = evidence(v.evidence);
  if (!refs.includes(eventId)) throw Error('目标复核必须实际看到并引用本次正式回复');
  if (!Array.isArray(v.issues) || v.issues.length > 4) throw Error('目标缺口最多四项');
  const issues = v.issues.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('目标缺口格式无效');
    const item = value as Record<string, unknown>;
    if (Object.keys(item).some(k => !['id','question','evidence'].includes(k)) || typeof item.id !== 'string' || !/^[\w.-]{1,60}$/.test(item.id)
      || typeof item.question !== 'string' || !item.question.trim() || item.question.length > 600) throw Error('目标缺口需要稳定标识和具体问题');
    return { id: item.id, question: item.question.trim(), evidence: evidence(item.evidence) };
  });
  if (new Set(issues.map(i => i.id)).size !== issues.length) throw Error('目标缺口标识重复');
  if (v.status === 'satisfied' ? issues.length : !issues.length) throw Error('复核结论与未解决缺口不一致');
  return { status: v.status as GoalAssessment['status'], summary: v.summary.trim(), evidence: refs, issues };
}
