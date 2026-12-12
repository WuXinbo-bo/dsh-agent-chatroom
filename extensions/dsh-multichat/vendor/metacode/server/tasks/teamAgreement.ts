import type { TeamActivity, TeamTurn } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import { memberAliases, normalizeMemberName } from './teamIdentity.js';
import { roundRequest } from './workRounds.js';

// A contract is scoped to one user activity. It grants no tool or file access.
export type Agreement = {
  schemaVersion?: 2;
  reviewTiming?: 'final'|'each-round';
  speakers: string[];
  reviewer: string;
  roles: Record<string, string>;
  policy: 'exact' | 'maximum' | 'minimum' | 'goal';
  count?: number;
  generation: number;
  cycle: number;
  focus: string;
  checkpoints: string[];
  pendingRevision?: boolean;
  ended?: boolean;
};
export type AgreementStep = { generation: number; cycle: number; type: 'contribution' | 'review' };
export function identifyMember(a: TeamActivity, value: unknown) {
  if (typeof value !== 'string') throw Error('需要指定一个真实成员');
  const exact = a.members.find((m) => m.sessionId === value);
  if (exact) return exact.sessionId;
  const matches = a.members.filter((m) => memberAliases(m.label).includes(normalizeMemberName(value)));
  if (matches.length !== 1)
    throw Error('接手人不明确，请从名单中逐字复制成员称呼：' + a.members.map((m) => m.label).join('、'));
  return matches[0].sessionId;
}
export function parseAgreement(a: TeamActivity, proposal: unknown): Agreement {
  if (!proposal || typeof proposal !== 'object') throw Error('协作约定格式无效');
  const p = proposal as Record<string, unknown>,
    roles: Record<string, string> = {};
  if (!Array.isArray(p.speakers) || !p.speakers.length || p.speakers.length >= a.members.length)
    throw Error('请列出需要真实回应的成员');
  const speakers = p.speakers.map((v) => {
    const id = identifyMember(a, v?.member);
    if (typeof v.role !== 'string' || !v.role.trim() || v.role.length > 120) throw Error('请简述本次分工');
    roles[id] = v.role.trim();
    return id;
  });
  const reviewer = identifyMember(a, p.reviewer);
  if (new Set([...speakers, reviewer]).size !== speakers.length + 1) throw Error('收尾人不能代替回应者');
  roles[reviewer] = '复核与收尾';
  const semantic=p.schemaVersion===2;
  const rounds=p.rounds as {count:number;policy:'exact'|'maximum'|'minimum'}|undefined;
  if(semantic&&rounds&&(!Number.isSafeInteger(rounds.count)||rounds.count<1||rounds.count>1000||!['exact','maximum','minimum'].includes(rounds.policy)))throw Error('结构化轮数无效');
  const rule = semantic ? undefined : roundRequest(a.work!.countInstruction || a.goal);
  return {
    ...(semantic?{schemaVersion:2 as const,reviewTiming:p.reviewTiming==='each-round'?'each-round' as const:'final' as const}:{}),
    speakers,
    reviewer,
    roles,
    policy: semantic ? rounds?.policy||'goal' : rule ? (rule.maximum ? 'maximum' : rule.minimum ? 'minimum' : 'exact') : 'goal',
    count: semantic ? rounds?.count : rule?.count,
    generation: (a.work!.agreement?.generation || 0) + 1,
    cycle: 1,
    focus: '',
    checkpoints: [],
  };
}
export function agreementItems(
  a: TeamActivity,
  c: Agreement,
  parent: string,
  participants = c.speakers,
): TeamWorkItem[] {
  const floor = c.count ?? 1,
    review = c.reviewTiming==='each-round' || (!c.schemaVersion && c.policy === 'maximum') || c.policy === 'goal' || c.cycle >= floor;
  let after = parent;
  return [...participants, ...(review ? [c.reviewer] : [])].map((id, i) => {
    const key = `agreement-${c.generation}-${c.cycle}-${i}`,
      isReview = id === c.reviewer;
    const item: TeamWorkItem = {
      id: `${a.id}:${key}`,
      key,
      sessionId: id,
      kind: 'work',
      access: 'reply',
      scope: [],
      after: after ? [after] : [],
      state: 'waiting',
      agreementStep: { generation: c.generation, cycle: c.cycle, type: isReview ? 'review' : 'contribution' },
      purpose: isReview
        ? '依据本场真实回复判断能否收尾。'
        : `你的分工：${c.roles[id]}。${c.focus || '依据用户要求和前文，仅给出自己的实际贡献。'}`,
    };
    after = item.id;
    return item;
  });
}
export function agreementReceipt(
  a: TeamActivity,
  turn: TeamTurn,
  item: TeamWorkItem,
  text: string,
  update: Record<string, unknown>,
) {
  const work = a.work!,
    c = work.agreement!,
    s = item.agreementStep!;
  if (c.pendingRevision || s.generation !== c.generation || s.cycle !== c.cycle || a.state === 'completed') {
    item.state = 'done';
    item.resultTurnId = turn.id;
    return;
  }
  if (/以下(?:是|为).{0,16}(?:完整辩论|模拟(?:双方|全场))/.test(text)) throw Error('请只提交自己的实际发言');
  if (!text.trim() || /^(?:明白|收到|理解|了解|好的|确认收到)[。！!，,\s]*$/u.test(text))
    throw Error('确认收到不是正式贡献');
  if (
    item.sessionId !== turn.sessionId ||
    !item.after.every((id) =>
      work.items.some(
        (i) =>
          i.id === id &&
          i.state === 'done' &&
          a.turns.some((t) => t.id === i.resultTurnId && t.state === 'done' && t.reply),
      ),
    )
  )
    throw Error('尚未收到所依赖的真实回复');
  const done = () => {
    item.state = 'done';
    item.resultTurnId = turn.id;
  };
  if (s.type === 'contribution') {
    if (update.decision || update.requests || update.agreement)
      throw Error('此项仅接受本人贡献，不接受代为收尾或改派');
    done();
    if (
      !work.items.some(
        (i) =>
          i.agreementStep?.generation === s.generation &&
          i.agreementStep.cycle === s.cycle &&
          i.state === 'waiting',
      )
    ) {
      c.cycle++;
      a.round = c.cycle;
      work.items.push(...agreementItems(a, c, item.id));
    }
    return;
  }
  if (turn.sessionId !== c.reviewer) throw Error('只有指定收尾人能决定下一步');
  const required = work.items.filter(
    (i) =>
      i.agreementStep?.generation === s.generation &&
      i.agreementStep.type === 'contribution' &&
      i.agreementStep.cycle <= s.cycle &&
      i.state !== 'cancelled',
  );
  if (
    !required.length ||
    required.some(
      (i) =>
        !a.turns.some(
          (t) =>
            t.state === 'done' && t.id === i.resultTurnId && t.sessionId === i.sessionId && t.reply?.text,
        ),
    )
  )
    throw Error('缺少约定中的真实回应，不能收尾');
  const sources = latestContributions(a);
  const evidence = update.evidence;
  if (
    !Array.isArray(evidence) ||
    sources.some(
      (source) => !source.id || !(evidence.includes(source.id) || evidence.includes(source.ref)),
    ) ||
    evidence.some((id) => !sources.some((source) => id === source.id || id === source.ref))
  )
    throw Error('收尾须引用每位回应者最新的真实回执编号');
  if (update.decision === 'finish') {
    if(c.schemaVersion===2&&(c.policy==='exact'||c.policy==='minimum')&&c.cycle<c.count!)throw Error('尚未满足用户约定的正式轮数，不能提前收尾');
    done();
    c.ended = true;
    return;
  }
  if (update.decision !== 'continue' && update.decision !== 'insufficient')
    throw Error('请给出 finish、continue 或 insufficient 判断');
  const focus = typeof update.focus === 'string' ? update.focus.trim() : '';
  if (!focus || focus.length > 1000) throw Error('请说明具体未决问题');
  const next = update.member ? identifyMember(a, update.member) : undefined;
  if (next && !c.speakers.includes(next)) throw Error('下一位必须是本场回应者');
  const normalized = focus.replace(/[\s\p{P}]/gu, '').toLowerCase();
  const repeated = c.checkpoints.includes(normalized);
  done();
  c.focus = focus;
  c.checkpoints.push(normalized);
  if (
    update.decision === 'insufficient' ||
    repeated ||
    ((c.policy === 'exact' || c.policy === 'maximum') && c.cycle >= c.count!)
  ) {
    work.question = `仍未解决：${focus}。请补充材料或决定是否继续。`;
    work.pauseReason = 'decision';
    work.dispatchState = 'paused';
    a.state = 'paused';
    a.note = work.question;
    return;
  }
  c.cycle++;
  a.round = c.cycle;
  work.items.push(...agreementItems(a, c, item.id, c.policy === 'goal' && next ? [next] : c.speakers));
}
function latestContributions(a: TeamActivity) {
  const work = a.work!,
    c = work.agreement!;
  return c.speakers.map((member) => {
    const turn = a.turns
      .filter(
        (t) =>
          t.sessionId === member &&
          t.state === 'done' &&
          t.reply &&
          work.items.some(
            (i) =>
              i.resultTurnId === t.id &&
              i.agreementStep?.generation === c.generation &&
              i.agreementStep.type === 'contribution',
          ),
      )
      .at(-1);
    return { member, id: turn?.reply?.id, ref: turn ? `R${a.turns.indexOf(turn) + 1}` : undefined };
  });
}
export function agreementPrompt(a: TeamActivity, item: TeamWorkItem) {
  const c = a.work!.agreement!;
  return item.agreementStep?.type === 'review'
    ? `你是指定的收尾人。数量条件：${c.policy} ${c.count ?? ''}，已完成 ${c.cycle} 次交锋。公开正文只给出用户需要的真实判断，遵守用户约定的长度，不展示内部字段、调度状态或回执编号；这些编号仅用于末尾交接。末尾附 <team_update>{"decision":"finish 或 continue 或 insufficient","evidence":["每位回应者最新真实回执编号"],"focus":"继续时指出具体未决问题","member":"继续时可指定一位回应者"}</team_update>。本场当前有效回执：${JSON.stringify(latestContributions(a))}。证据不足不编造结论。`
    : '只提交自己的实际回应，不代替别人，不需要交接标记。';
}
export const interpretationPrompt =
  '从最近的公开用户指令理解本次分工、改口（最后一次更正优先）、别名和停止条件。若用户指定多人进行只读讨论并由某人裁决/复核，请只简述分工，不提前裁决，在 team_update 中提交 agreement:{speakers:[{member:"逐字复制成员称呼（例如1号）",role:"本次角色"}],reviewer:"收尾成员称呼"}。使用 agreement 时不要再输出 requests。不要抄写长会话 UUID。只解释分工，不代演。不用用户报人数。次数从原要求核对，不擅自把多轮解释为固定数字。需要读取、修改、运行或验证项目时绝不能用只回答的 agreement，使用 requests 和 access=execute。其他任务沿用 requests。适合多个成员且未指定人选时可用 candidates:[称呼,...] 代替 member，仅一人实际领取；简单问题自己回答；不确定且会改变执行时用 question。';

/** Change future invitations; keep receipt-backed contributions from completed
 * cycles when the speaker identities are unchanged. Revisions never rewrite replies. */
export function reviseAgreement(a: TeamActivity, next: Agreement, parent: Pick<TeamWorkItem,'id'>, focus: string) {
  const work = a.work!,
    old = work.agreement;
  if (
    old &&
    old.speakers.length === next.speakers.length &&
    old.speakers.every((id) => next.speakers.includes(id) && old.roles[id] === next.roles[id])
  ) {
    const confirmed = work.items.filter(
      (i) =>
        i.agreementStep?.generation === old.generation &&
        i.agreementStep.type === 'contribution' &&
        i.state === 'done' &&
        a.turns.some((t) => t.id === i.resultTurnId && t.state === 'done' && t.reply),
    );
    // Re-associate the plan metadata only, not the native receipt or its author.
    for (const i of confirmed) i.agreementStep = { ...i.agreementStep!, generation: next.generation };
    next.cycle = Math.max(1, ...confirmed.map((i) => i.agreementStep!.cycle));
    const heard = new Set(
      confirmed.filter((i) => i.agreementStep!.cycle === next.cycle).map((i) => i.sessionId),
    );
    let missing = next.speakers.filter((id) => !heard.has(id));
    next.focus = focus;
    if (
      !missing.length &&
      next.reviewTiming !== 'each-round' &&
      (next.policy === 'exact' || next.policy === 'minimum') &&
      next.cycle < (next.count ?? 1)
    ) {
      next.cycle++;
      missing = next.speakers;
    }
    return agreementItems(a, next, parent.id, missing);
  }
  return agreementItems(a, next, parent.id);
}
