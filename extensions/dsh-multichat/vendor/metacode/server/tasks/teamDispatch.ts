import { nativeInputText } from '../engines/nativeInput.js';
import type { Session } from '../workbench/types.js';
import type { TaskCollaborationStore } from './collaboration.js';
import { renderCollaborationReferences, collaborationFile, collaborationVersion } from './collaboration.js';
import { observeNativeTurn } from '../engines/turnLifecycle.js';
import { observeStep, roundPrompt, stepMutation } from './teamRound.js';
import { redactTaskText } from './context.js';

/** Caller serializes by task. Stable native mutation IDs make the submit/receipt crash window replayable. */
export async function advanceTeamRounds(store: TaskCollaborationStore, task: string, root: string, sessions: Session[], running: (id: string) => boolean, submit: (s:Session, prompt:string, key:string) => Promise<void>) {
  let changed = false;
  const epoch = store.get(task,root).conversationEpoch || 0;
  for (const i of store.get(task, root).instructions.filter(i => i.round?.state === 'working' || i.round?.state === 'blocked' && i.round.steps.some(s=>s.phase==='blocked' && s.inputVersion && s.nativeOutcome==='unknown'))) {
    const round = i.round!;
    let expectedRound = JSON.stringify(round), retired = false;
    function update(fn: () => void) {
      const state = store.get(task,root), live = state.instructions.find(v=>v.id===i.id);
      if (!live || live.fingerprint !== i.fingerprint || (state.conversationEpoch || 0) !== epoch || JSON.stringify(live.round) !== expectedRound) { retired = true; return; }
      fn(); store.update(task, root, undefined, state => { const live = state.instructions.find(v => v.id === i.id)!; live.round = round; live.deliveries = i.deliveries; }); changed = true;
      expectedRound = JSON.stringify(round);
    }
    for (const step of round.steps) {
      if (retired) break;
      const recovering = step.phase === 'blocked' && step.inputVersion && step.nativeOutcome === 'unknown';
      if (step.phase === 'blocked' && !recovering || step.phase === 'done') continue;
      const session = sessions.find(s => s.id === step.sessionId);
      if (!session) { update(() => { step.phase = 'blocked'; step.reason = '参与者或执行目录已变化'; }); continue; }
      const mutation = stepMutation(task, i.id, step);
      if (step.phase === 'sent' || recovering) {
        const expected = {inputId:step.inputId,inputVersion:step.inputVersion,conversationEpoch:step.inputEpoch};
        const result = observeStep(session, mutation, running(session.id),expected);
        if (recovering && result?.phase !== 'done') continue;
        if (result) {
          if (result.phase === 'done') result.files = step.scope.flatMap(path => { try {return [{ path, version: collaborationFile(root, path).version }];} catch {return [];} });
          if (step.expectedFile && result.phase === 'done' && !result.files?.some(f => f.path === step.expectedFile)) {
            result.phase = 'blocked'; result.reason = `没有可核对的文件：${step.expectedFile}`;
          }
          const native = observeNativeTurn(session,mutation,running(session.id),expected);
          update(() => { Object.assign(step, result); step.nativeOutcome = native.outcome === 'pending' ? 'unknown' : native.outcome; if(result.phase==='done')delete step.reason; });
        }
        else if (!running(session.id) && !session.pendingInputs?.some(v => v.clientMutationId === mutation) && !session.messages.some(m => (m.payload as {clientMutationId?:string})?.clientMutationId === mutation)) update(() => { step.phase = 'blocked'; step.reason = '未找到原生投递记录，请重新分配'; });
        continue;
      }
      if (round.state !== 'working') continue;
      if (!step.after.every(id => round.steps.some(x => x.key === id && x.phase === 'done'))) continue;
      const stale = round.steps.filter(s => step.after.includes(s.key)).flatMap(s => s.files || []).find(f => {
        try { return collaborationFile(root, f.path).version !== f.version; } catch { return true; }
      });
      if (stale) { update(() => { step.phase = 'blocked'; step.reason = `上游文件已变化：${stale.path}，请修订并复验`; }); continue; }
      const delivery = i.deliveries.find(d => d.sessionId === session.id)!;
      try {
        const prompt=nativeInputText(roundPrompt(i, step, renderCollaborationReferences(i.references)));
        update(()=>{step.phase='sent';step.inputVersion=collaborationVersion(prompt);step.inputEpoch=session.conversationEpoch || 0;});
        if (retired) break;
        await submit(session, prompt, mutation);
        update(() => { step.phase = 'sent'; delivery.status = 'delivered'; delete delivery.error; });
      } catch (e) { update(() => { step.phase = 'blocked'; step.reason = redactTaskText(e instanceof Error ? e.message : '投递失败').slice(0,400); delivery.status = 'failed'; delivery.error = step.reason; }); }
    }
    if (retired) continue;
    if (round.steps.some(s => s.phase === 'blocked')) update(() => { round.state = 'blocked'; });
    else if (round.steps.every(s => s.phase === 'done')) update(() => { round.state = 'review'; });
    else if (round.state === 'blocked') update(() => { round.state = 'working'; });
  }
  return changed;
}
