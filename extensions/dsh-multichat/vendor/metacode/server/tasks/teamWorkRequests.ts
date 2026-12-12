import type { TeamActivity } from './teamActivity.js';
import type { TeamWorkItem } from './teamWork.js';
import { assertImmutableExecutionContract } from './groupExecutionContract.js';
import { executionContribution, validateContributionExecutionGraph } from './groupContributions.js';

/** Explicit request keys identify immutable work within one activity/exchange.
 * Repeating a key is not authority to execute again, even from a later turn. */
export function bindTeamWorkRequests(activity: TeamActivity, source: TeamWorkItem, additions: TeamWorkItem[], requests: unknown[]) {
  const items = activity.work!.items, reused = new Map<string, string>();
  const sorted = (values: string[] | undefined) => JSON.stringify([...(values || [])].sort());
  for (const [index, addition] of additions.entries()) {
    if (!(requests[index] as { key?: unknown }).key) continue; // Legacy omitted keys stay turn-local.
    const matches = items.filter(i => i.key === addition.key && !i.roomMessage && (!i.participation || i.access==='execute' || activity.work?.conversation?.participation?.dialogue?.cycleItems.includes(i.id)));
    if (!matches.length) continue;
    if (matches.length !== 1) throw Error(`工作项 ${addition.key} 的旧标识不唯一，请使用新的 key`);
    const existing = matches[0];
    const sameMember = existing.sessionId === addition.sessionId || !addition.sessionId && Boolean(existing.candidates?.includes(existing.sessionId));
    if (existing.superseded || existing.state === 'cancelled' || !sameMember
      || sorted(existing.candidates) !== sorted(addition.candidates) || existing.access !== addition.access
      || (existing.workspaceAccess || (existing.access === 'reply' ? 'none' : 'write')) !== addition.workspaceAccess
      || sorted(existing.needs) !== sorted(addition.needs)
      || sorted(existing.scope) !== sorted(addition.scope))
      throw Error(`工作项 ${addition.key} 已登记不同的执行合同；新任务或重做须使用新的 key`);
    reused.set(addition.id, existing.id);
  }
  const resolve = (ref: string): string => {
    const local = additions.find(i => i.key === ref);
    if (local) return reused.get(local.id) || local.id;
    const exact = items.find(i => i.id === ref);
    if (exact) return exact.id;
    const matches = items.filter(i => i.key === ref);
    if (matches.length !== 1) throw Error('交接依赖不存在或不唯一');
    return matches[0].id;
  };
  const bindings=new Map<string,string[]>();
  additions.forEach((addition, index) => {
    const after = (requests[index] as { after?: unknown }).after ?? [];
    if (!Array.isArray(after) || after.length > 16 || after.some(v => typeof v !== 'string')) throw Error('工作依赖格式无效');
    addition.requestDependencies = [...new Set(after.map(resolve))];
    const target=executionContribution(activity,source,addition);
    if(target?.participation?.verificationTargets?.length&&addition.executionContract) {
      // The accepted review is the same work, not another per-writer check.
      // Keep all promised targets even if a later handoff only repeats one.
      addition.executionContract.verifies=[...new Set([...addition.executionContract.verifies,...target.participation.verificationTargets])];
      addition.requestDependencies=[...new Set([...addition.requestDependencies,...target.participation.verificationTargets])];
    }
    const contribution=target || executionContribution(activity,source,addition,true);
    if(contribution) {
      // Accepted prerequisites and user gates survive a later execution plan.
      // These identities also initialize prompt provenance before submission.
      addition.requestDependencies=[...new Set([...addition.requestDependencies,...contribution.after])];
      const p=activity.work!.conversation!.participation!, origin=contribution.participation!;
      addition.participation={phase:'speak',generation:p.generation,eventId:p.eventId,
        ...(origin.userGate?{userGate:origin.userGate}:{}),...(origin.awaitUser?{awaitUser:true}:{})};
      if(target)bindings.set(contribution.id,[...(bindings.get(contribution.id) || []),reused.get(addition.id) || addition.id]);
    }
    addition.after = [...new Set([source.id, ...addition.requestDependencies])];
    if (addition.executionContract) addition.executionContract.verifies = [...new Set(addition.executionContract.verifies.map(resolve))];
  });
  const fresh = additions.filter(i => !reused.has(i.id)), all = [...items, ...fresh];
  const visiting = new Set<string>(), visited = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw Error('交接依赖形成循环');
    if (visited.has(id)) return;
    const target = all.find(i => i.id === id);
    if (!target || target.state === 'cancelled') throw Error('依赖的工作已取消或不存在');
    visiting.add(id); target.after.forEach(visit); visiting.delete(id); visited.add(id);
  }
  fresh.forEach(i => visit(i.id));
  if((activity.work?.conversation?.participation?.schemaVersion || 0)>=5)validateContributionExecutionGraph(all,bindings,source);
  const frontier = (ids: string[]) => {
    const ancestors = new Set<string>();
    const collect = (id: string) => {
      for (const parent of all.find(i => i.id === id)?.after || []) {
        if (!ancestors.has(parent)) { ancestors.add(parent); collect(parent); }
      }
    };
    ids.forEach(collect);
    return sorted(ids.filter(id => !ancestors.has(id)));
  };
  for (const addition of additions) {
    const oldId = reused.get(addition.id);
    if (!oldId) continue;
    const existing = items.find(i => i.id === oldId)!;
    assertImmutableExecutionContract(existing,addition);
    // Old records stored the producer barrier together with explicit after.
    // Derive only that mechanical barrier; do not guess from task wording.
    const producer = activity.turns.find(t => t.id === existing.id.slice(0, existing.id.lastIndexOf('/')))?.workItemId;
    const dependencies = existing.requestDependencies ?? existing.after.filter(id => id !== producer);
    if (frontier(dependencies) !== frontier(addition.requestDependencies!))
      throw Error(`工作项 ${addition.key} 的依赖已登记；变更或修复后复验须使用新的 key`);
  }
  if (fresh.length && items.filter(i => !i.roomMessage && (!i.participation || i.access==='execute') && ((activity.work?.conversation?.participation?.schemaVersion || 0) < 3 || i.state==='waiting' || i.state==='running')).length + fresh.length > 48)
    throw Error('本次活动工作项过多，请先收束当前成果');
  return { additions: fresh, all, resolve, contributions:bindings };
}
