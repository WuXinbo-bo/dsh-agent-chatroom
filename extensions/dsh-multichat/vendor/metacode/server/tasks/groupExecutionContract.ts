import type { TeamActivity, TeamTurn } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import { collaborationFile, collaborationWriteScope } from './collaboration.js';
import type { Message } from '../workbench/types.js';
import { redactTaskText } from './context.js';

export type GroupExecutionContract = { acceptance: string[]; artifacts: string[]; verifies: string[]; changesProject?: boolean };
export type GroupCheckStatus = 'passed' | 'failed' | 'blocked' | 'not-run';
export type GroupExecutionResult = {
  summary: string;
  status?: GroupCheckStatus;
  checks: Array<{ criterion: string; evidence: string[]; status?: GroupCheckStatus; reason?: string }>;
  artifacts: Array<{ path: string; version: string }>;
};
export type GroupExecutionEvidence = { id: string; refs: string[] };
/** Translate known native call/command/file identities, never ask a CLI to invent host message IDs. */
export function groupExecutionEvidence(messages: Message[], outcome: 'success' | 'failure' = 'success'): GroupExecutionEvidence[] {
  return messages.flatMap(m => {
    const phase = m.activity?.phase || m.activityPhase;
    if (phase !== 'completed' && phase !== 'failed') return [];
    const category = m.activity?.semanticType || m.activityCategory;
    if (!['command','file','read','search','tool','mcp'].includes(category || '')) return [];
    const detail = (m.activity?.detail || m.activityDetail || {}) as Record<string, unknown>;
    const failed = phase === 'failed' || Boolean(detail.error) || category === 'command' && typeof detail.exitCode === 'number' && detail.exitCode !== 0;
    if (failed !== (outcome === 'failure')) return [];
    const refs = [m.id,...[m.sourceId,m.activity?.sourceId].filter((s): s is string => Boolean(s))];
    if (typeof detail.command === 'string') refs.push(`command:${redactTaskText(detail.command).trim()}`);
    if (Array.isArray(detail.changes)) for (const change of detail.changes) {
      if (change && typeof change.path === 'string') refs.push(`file:${redactTaskText(change.path)}`);
    }
    return [{ id: m.id, refs: [...new Set(refs)] }];
  });
}
const enabled = (a: TeamActivity) => (a.work?.conversation?.participation?.schemaVersion || 0) >= 2;
const same = (x: string[], y: string[]) => JSON.stringify([...x].sort()) === JSON.stringify([...y].sort());

/** Failed/cancelled native work may already have written files. Only proven preflight failure is replayable. */
export function assertGroupExecutionReplaySafe(a: TeamActivity, turn: TeamTurn) {
  if (enabled(a) && a.work!.items.some(i => i.id === turn.workItemId && i.access === 'execute') && turn.submittedAt && !turn.admissionBlocked)
    throw Error('真实执行可能已经发生，不能重放副作用；请在群聊追加新的修复或独立复验要求，使用新的工作项 key');
}

export function parseGroupExecutionContract(a: TeamActivity, request: Record<string, unknown>, root: string): GroupExecutionContract | undefined {
  if (!enabled(a)) return;
  if (request.access !== 'execute') {
    if (request.acceptance !== undefined || request.artifacts !== undefined || request.verifies !== undefined || request.changesProject !== undefined) throw Error('工程验收合同只能附在实际执行项上');
    return;
  }
  // Keep the legacy envelope; new work can express ordinary, more granular
  // criteria within the same total text budget instead of merging them to
  // satisfy an eight-row UI/protocol limit. Coverage and evidence stay exact.
  const current = (a.work!.conversation?.participation?.schemaVersion || 0) >= 5;
  if (!Array.isArray(request.acceptance) || !request.acceptance.length || request.acceptance.length > (current ? 32 : 8)
    || request.acceptance.some(v => typeof v !== 'string' || !v.trim() || v.length > 600)
    || request.acceptance.reduce((size, value) => size + (value as string).length, 0) > 4800)
    throw Error(current ? '实际执行的 acceptance 须为1至32项具体可验证条件，每项不超过600字、合计不超过4800字' : '真实执行项须声明1至8项具体可验证的 acceptance 验收条件');
  const acceptance = request.acceptance.map(v => (v as string).trim());
  if (new Set(acceptance).size !== acceptance.length) throw Error('验收条件不能重复');
  const artifacts = request.artifacts === undefined ? [] : collaborationWriteScope(root,request.artifacts);
  const verifies = request.verifies === undefined ? [] : request.verifies;
  if (!Array.isArray(verifies) || verifies.length > 16 || verifies.some(v => typeof v !== 'string' || !v)) throw Error('verifies 须引用实际执行项的key或id');
  if (request.changesProject !== undefined && (!current || typeof request.changesProject !== 'boolean'))
    throw Error('changesProject 仅用于当前协议，须明确为布尔值');
  if (request.changesProject === false && Array.isArray(request.needs) && request.needs.includes('write-files'))
    throw Error('不改变项目的检查不能同时申请写文件能力');
  return { acceptance, artifacts, verifies: [...new Set(verifies)] as string[],
    ...(current && request.changesProject !== undefined ? {changesProject:request.changesProject as boolean} : {}) };
}

/** An accepted contribution is a stable handle even before its native work is
 * registered. Only user-authorized contribution replacements redirect it;
 * historical execution results always keep their original identity. */
function verificationTarget(all:TeamWorkItem[],ref:string,seen=new Set<string>()):TeamWorkItem|undefined {
  const target=all.find(i=>i.id===ref);
  if(!target || seen.has(ref))return;
  if(target.access==='reply'&&target.participation?.contributionKey&&target.replacedBy) {
    seen.add(ref);return verificationTarget(all,target.replacedBy,seen);
  }
  return target;
}

function verifiesReferences(references:string[]|undefined,job:TeamWorkItem,all:TeamWorkItem[],bindings?:Map<string,string[]>) {
  return references?.some(ref=>{
    const target=verificationTarget(all,ref);
    return target?.id===job.id || target?.access==='reply'&&target.participation?.contributionKey
      &&[...(target.participation.executionItemIds || []),...(bindings?.get(target.id) || [])].includes(job.id);
  });
}
const verifiesWork=(verifier:TeamWorkItem,job:TeamWorkItem,all:TeamWorkItem[],bindings?:Map<string,string[]>)=>
  verifiesReferences(verifier.executionContract?.verifies,job,all,bindings);

/** A terminal needs an exclusive resource lock even for inspection. That lock
 * alone is not a request to change the project or commission another reviewer.
 * Missing declarations and old contracts retain their original review gate. */
function requiresIndependentReview(a:TeamActivity,job:TeamWorkItem) {
  return (job.workspaceAccess || 'write') === 'write'
    && ((a.work?.conversation?.participation?.schemaVersion || 0)<5 || job.executionContract?.changesProject!==false
      || [...(job.executionEvidence || []),...(job.executionFailureEvidence || [])].some(e=>e.refs.some(ref=>ref.startsWith('file:'))));
}

/** Extend the existing handoff validator, not a second scheduler or authority source. */
export function validateGroupExecutionGraph(a: TeamActivity, all: TeamWorkItem[], bindings?:Map<string,string[]>) {
  if (!enabled(a)) return;
  const jobs = all.filter(i => i.access === 'execute' && !i.superseded && i.state !== 'cancelled');
  for (const job of jobs) {
    if (!job.executionContract) throw Error('实际执行工作缺少验收合同');
    for (const id of job.executionContract.verifies) {
      const target = verificationTarget(all,id);
      const contribution=(a.work?.conversation?.participation?.schemaVersion || 0)>=5&&target?.access==='reply'
        &&target.participation?.contributionKey&&target.participation.requirements?.includes('execution');
      if (!target || target.superseded || target.state==='cancelled' || target.id === job.id
        || !(target.access==='execute'||contribution) || !job.after.includes(target.id)) throw Error('独立验收必须依赖实际执行项或已登记的本人执行贡献');
      if (!job.sessionId || !target.sessionId || job.sessionId === target.sessionId) throw Error('工程写入与独立验收须由不同的明确责任成员执行');
    }
    const writes = requiresIndependentReview(a,job);
    const acceptedReview=(a.work!.conversation?.participation?.schemaVersion || 0)>=5&&all.some(other=>
      !other.superseded&&other.state!=='cancelled'&&other.access==='reply'&&other.participation?.contributionKey
      &&other.participation.requirements?.includes('execution')&&other.sessionId&&other.sessionId!==job.sessionId
      &&verifiesReferences(other.participation.verificationTargets,job,all,bindings));
    if (writes && !job.executionContract.verifies.length && !acceptedReview && !jobs.some(other => other.sessionId && other.sessionId !== job.sessionId && verifiesWork(other,job,all,bindings)))
      throw Error('写入工作必须同时安排不同成员的实际独立验收，使用 verifies 和 after 引用实现项');
  }
}

export function assertImmutableExecutionContract(existing: TeamWorkItem, addition: TeamWorkItem) {
  const x = existing.executionContract, y = addition.executionContract;
  if (!x && !y) return;
  if (!x || !y || !same(x.acceptance,y.acceptance) || !same(x.artifacts,y.artifacts) || !same(x.verifies,y.verifies) || x.changesProject!==y.changesProject)
    throw Error(`工作项 ${addition.key} 的验收合同已登记；变更或复验须使用新的 key`);
}

/** A passed check requires successful native evidence. Other outcomes preserve facts, never grant success. */
export function consumeGroupExecutionResult(a: TeamActivity, item: TeamWorkItem, raw: unknown, root: string): GroupExecutionResult | undefined {
  if (!enabled(a) || item.access !== 'execute') return;
  const contract = item.executionContract;
  if (contract?.changesProject===false && [...(item.executionEvidence || []),...(item.executionFailureEvidence || [])].some(e=>e.refs.some(ref=>ref.startsWith('file:'))))
    throw Error('不改变项目的检查出现实际文件变更证据，须保留结果并按真实变更重新安排验收，不能宣告检查通过');
  if (!contract || !raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('实际执行结果须提交 result:{summary,checks:[{criterion,status:"passed|failed",evidence:[真实工具回执ID]}]}，不能仅凭正文宣告完成');
  const result = raw as Record<string, unknown>;
  const fourStates = (a.work!.conversation?.participation?.schemaVersion || 0) >= 5;
  // Known lifecycle metadata is harmless at either envelope level. It never
  // replaces the checks, native evidence or independent verification gates.
  if (fourStates && result.done!==undefined && typeof result.done!=='boolean')throw Error('done 必须是布尔值，不能代替实际验收条目');
  if (Object.keys(result).some(k => !(fourStates ? ['summary','checks','status','artifacts','done'] : ['summary','checks']).includes(k)) || typeof result.summary !== 'string' || !result.summary.trim() || result.summary.length > 4000)
    throw Error('实际执行结果格式无效');
  if (!Array.isArray(result.checks) || result.checks.length !== contract.acceptance.length) throw Error('实际执行结果必须覆盖全部已登记验收条件');
  const checks = result.checks.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('验收条目格式无效');
    const c = value as Record<string, unknown>;
    // A numbered reference names an exact saved criterion without requiring
    // the model to copy long user text (including quotes/emoji) into JSON.
    // Persist only its canonical text; evidence and coverage remain unchanged.
    // A quoted decimal index is the same exact saved criterion, unless that
    // string is itself a literal acceptance clause. No fuzzy text matching.
    const reference=fourStates&&typeof c.criterion==='string'&&!contract.acceptance.includes(c.criterion)&&/^[1-9]\d*$/.test(c.criterion)
      ? Number(c.criterion) : c.criterion;
    const criterion = fourStates && Number.isSafeInteger(reference) && typeof reference==='number'
      ? contract.acceptance[reference-1] : reference;
    if (Object.keys(c).some(k => !(fourStates ? ['criterion','status','evidence','reason'] : ['criterion','status','evidence']).includes(k)) || typeof criterion !== 'string' || !contract.acceptance.includes(criterion)) throw Error('验收条目须对应实际合同原文或从1开始的条目编号');
    if (!fourStates && c.status !== 'passed') throw Error(`验收未通过：${c.criterion}；保留执行结果，不重复副作用`);
    if (fourStates && !['passed','failed','blocked','not-run'].includes(String(c.status))) throw Error('验收状态须为 passed / failed / blocked / not-run');
    const status = c.status as GroupCheckStatus;
    if (c.reason !== undefined && (typeof c.reason !== 'string' || c.reason.length > 2000)) throw Error('验收原因格式无效');
    const available = [...(item.executionEvidence || []), ...(status === 'passed' ? [] : item.executionFailureEvidence || [])];
    const refs = fourStates && c.evidence === undefined ? [] : c.evidence;
    if (!Array.isArray(refs) || (status === 'passed' || status === 'failed') && !refs.length || refs.length > 16 || refs.some(ref => typeof ref !== 'string' || !available.some(e => e.refs.includes(ref))))
      throw Error('验收只能引用本执行项实际成功的工具回执ID');
    return { criterion, evidence: [...new Set(refs.map(ref => available.find(e => e.refs.includes(ref))!.id))],
      ...(fourStates ? {status, ...(status !== 'passed' ? {reason: typeof c.reason === 'string' && c.reason.trim() || result.summary as string} : {})} : {}) };
  });
  if (new Set(checks.map(c => c.criterion)).size !== checks.length) throw Error('不能重复一个验收条目代替其他条件');
  const status: GroupCheckStatus = checks.some(c => c.status === 'failed') ? 'failed' : checks.some(c => c.status === 'blocked') ? 'blocked' : checks.some(c => c.status === 'not-run') ? 'not-run' : 'passed';
  if (fourStates && result.status !== undefined && result.status !== status) throw Error('整体工程状态须与实际验收条目一致');
  // Model-supplied artifacts are descriptive only. Paths and versions always come from the saved contract.
  const artifacts = contract.artifacts.flatMap(relative => {
    try { const file = collaborationFile(root,relative); return [{path:file.path,version:file.version}]; }
    catch (error) { if (status === 'passed') throw error; return []; }
  });
  return { summary: result.summary.trim(), checks, artifacts, ...(fourStates ? {status} : {}) };
}

export function groupExecutionCompletionIssue(a: TeamActivity, root: string) {
  if (!enabled(a)) return;
  const jobs = a.work!.items.filter(i => i.access === 'execute' && !i.superseded && i.state !== 'cancelled');
  for (const job of jobs) {
    if (job.state !== 'done' || !job.executionResult) return '仍有工程执行或验收项未通过结果门禁';
    if (job.executionResult.status && job.executionResult.status !== 'passed') return `${job.key}：${job.executionResult.summary}（${job.executionResult.status}）`;
    for (const artifact of job.executionResult.artifacts) {
      try { if (collaborationFile(root,artifact.path).version !== artifact.version) return `产物 ${artifact.path} 已变化，需要实际复验`; }
      catch { return `产物 ${artifact.path} 无法核对，需要实际复验`; }
    }
    if (requiresIndependentReview(a,job) && !job.executionContract?.verifies.length) {
      if (!jobs.some(other => other.state === 'done' && other.executionResult && (!other.executionResult.status || other.executionResult.status === 'passed') && other.sessionId !== job.sessionId && verifiesWork(other,job,a.work!.items)))
        return '工程写入缺少已完成的独立验收，不能宣告交付';
    }
  }
}

/** Keep planning and execution deliveries distinct. Legacy callers retain both. */
const groupExecutionPlanningGuidance = `实际工程交接须声明 acceptance:["具体可验证条件"]、needs:["network或read-files或run-commands或write-files"] 和可选 artifacts:["需存在的相对文本文件，单文件至多1MB"]。写入项须有不同成员的独立验收：已有接收阶段登记的verifies检查贡献时沿用，由宿主接续，不重复创建；没有对应检查才在本次交接安排。新增验收请求用 access:"execute"、after:["实现key"]、verifies:["实现key"]，并声明自己的验收条件及必要 workspaceAccess。运行命令/测试用 write，纯读用 read；以成员实际能力为准，这些声明不扩大权限。只回答的观点不算工程验收。`;

export const groupExecutionHandoffGuidance = `实际工程交接须声明 acceptance:["具体可验证条件"]、needs:["实际所需的network/read-files/run-commands/write-files"] 和可选 artifacts:["需存在的相对文本文件，单文件至多1MB"]。workspaceAccess 表示工具及资源锁，不代表本次一定修改项目。仅检查、诊断、运行现有测试且不修改或交付项目产物时，明确 changesProject:false；仍用实际所需的 write 资源运行命令，不因此增派其他成员复核。实际创建、修改或构建交付产物用 changesProject:true，继续安排不同成员独立验收；不填沿用原独立验收要求。已有接收阶段登记的verifies检查贡献时沿用，不重复创建；没有对应检查才用 access:"execute"、after:["实现key"]、verifies:["实现key"] 安排不同成员，并声明其验收条件及资源。只回答的观点不算工程验收。声明不扩大权限，不能代替用户授权或改变用户等待。交接格式：<team_update>{"requests":[{"key":"已登记的本人贡献key，新增工作才用新key","member":"真实成员ID","task":"完整工作及用户限制","access":"execute","workspaceAccess":"none或read或write","after":["真实前提key或id"],"needs":["实际所需能力"],"acceptance":["具体可验证条件"]}]}</team_update>。artifacts只登记需核对存在和版本的产物，不凭列出路径推断本次会修改它。这里只登记后续实际工作，不提交执行结果；保留原任务、等待和独立检查关系。`;

export const groupExecutionResultGuidance = `执行结束附 <team_update>{"result":{"summary":"一句话实际结果","checks":[{"criterion":"逐字对应本项acceptance","status":"passed","evidence":["本项实际原生工具调用ID"]}]},"done":true}</team_update>。协议5的criterion优先用本项acceptance从1开始的编号，也可逐字原文；旧协议仍用原文；summary保持简短，细节放公开正文，不在JSON里重复长报告。每条check支持 passed/failed/blocked/not-run：通过须引用本项实际成功工具；失败须引用真实工具记录；受阻或未运行可 evidence:[] 并用 reason 说明真实原因。逐条覆盖验收条件，不将没运行写成通过；不因工具成功就声称相关条件通过。独立验收评判被验成果是否满足要求，不能将“已经检查过”当成“成果通过”；实际发现影响约定的缺陷时，对应check用failed并说明，保留其他通过项。模型自报artifacts不作为路径或hash证据，宿主按原合同核对。不能猜测调用ID或为补交接重复执行工具。修复或复验使用新key，可用 replaces:"被替代的原工作key或id" 明确接回原责任；历史结果保留，不能重放旧调用。修复实际失败可 after 引用本次失败工作作为诊断输入，并为新版本安排独立复验。只需复验时不替代或重做已成功的实现。工程结束不自动继续闲聊。`;

export const groupExecutionGuidance = `${groupExecutionPlanningGuidance}${groupExecutionResultGuidance}`;
