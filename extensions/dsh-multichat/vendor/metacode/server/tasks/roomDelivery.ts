import { nativeInputText } from '../engines/nativeInput.js';
import { observeNativeTurn } from '../engines/turnLifecycle.js';
import { preflightFailure } from './memberPreflight.js';
import type { Session } from '../workbench/types.js';
import type { TaskCollaborationStore } from './collaboration.js';
import { collaborationVersion, renderCollaborationReferences } from './collaboration.js';
import type { CollaborationInstruction } from './collaborationTypes.js';
import { collaborationDeliveryId } from './collaborationIdentity.js';
import { recordRoomInputs, roomInputRecords, type RoomInputSource } from './roomInputs.js';
import { teamPlanningMaterial } from './teamHandoff.js';
import { observeStep } from './teamRound.js';
import { redactTaskText } from './context.js';

const recoverable = (d: CollaborationInstruction['deliveries'][number]) => d.receipt === 'failed' && Boolean(d.inputVersion) && (d.nativeOutcome === 'unknown' || !d.nativeOutcome && d.error === '原生回执待核对');
const cancelling = (d: CollaborationInstruction['deliveries'][number]) => d.receipt === 'cancelled' && Boolean(d.cancelRequestId && d.inputVersion) && (!d.nativeOutcome || d.nativeOutcome === 'unknown');
export const deliveryOpen = (i: CollaborationInstruction) =>
  Boolean(i.responsePolicy && i.deliveries.some((d) => d.receipt === 'queued' || d.receipt === 'running' || recoverable(d) || cancelling(d)));

type Delivery = CollaborationInstruction['deliveries'][number];
export function roomDeliveryRequestId(task:string, instruction:CollaborationInstruction, d:Delivery) {
  const attempt = d.admissionAttempts?.length || 0;
  return collaborationDeliveryId(task, attempt ? `${instruction.id}/renew/${attempt}` : instruction.id,d.sessionId);
}

export function cancelledRoomInputs(task:string, instructions:CollaborationInstruction[]) {
  return instructions.flatMap(i => i.responsePolicy ? i.deliveries.filter(cancelling).map(d => ({
    sessionId:d.sessionId, mutationId:roomDeliveryRequestId(task,i,d), kind:'finish' as const,
  })) : []);
}

export function recoveryEvidence(task:string, i:CollaborationInstruction, d:Delivery, sessions:Pick<Session,'id'|'messages'>[]) {
  if (!i.responsePolicy || d.receipt!=='failed') return;
  const session = sessions.find(s=>s.id===d.sessionId);
  return session && preflightFailure(session,roomDeliveryRequestId(task,i,d));
}

export function projectRecovery(task:string, instructions:CollaborationInstruction[], sessions:Session[]) {
  for (const i of instructions) for (const d of i.deliveries) {
    if (d.receipt==='failed') d.retryableAdmission = Boolean(recoveryEvidence(task,i,d,sessions));
  }
}

export function retryDeliveryAdmission(task:string, i:CollaborationInstruction, sessions:Session[]) {
  for (const d of i.deliveries) {
    if (!recoveryEvidence(task,i,d,sessions)) continue;
    const key=roomDeliveryRequestId(task,i,d);
    (d.admissionAttempts ||= []).push(key);
    d.receipt='queued'; d.status='pending';
    delete d.retryableAdmission; delete d.error; delete d.inputId; delete d.inputVersion; delete d.turnId; delete d.nativeOutcome; delete d.inputEpoch;
  }
}

/** Called inside the task's serialized scheduler. A submitted receipt survives a restart. */
export async function advanceRoomDeliveries(
  store: TaskCollaborationStore,
  task: string,
  root: string,
  sessions: Session[],
  busy: (id: string) => boolean,
  submit: (s: Session, text: string, key: string, mode: 'queue'|'steer') => Promise<void>,
) {
  let changed = false;
  const occupied = new Set<string>();
  const epoch = store.get(task,root).conversationEpoch || 0;
  // Explicit steering takes precedence over unsubmitted ordinary deliveries.
  // Existing running receipts are still reconciled against their own turn.
  const instructions=store.get(task,root).instructions.filter(deliveryOpen);
  instructions.sort((a,b)=>Number(b.mode==='steer')-Number(a.mode==='steer'));
  for (const instruction of instructions) {
    const retryOwner = instruction.deliveries.find(d=>d.receipt==='queued' && d.admissionAttempts?.length);
    const claimed = retryOwner || instruction.deliveries.find((d) => d.receipt !== 'queued' && d.receipt !== 'cancelled');
    const deliveries =
      instruction.responsePolicy === 'one'
        ? [
            claimed ||
              instruction.deliveries.find(
                (d) => d.receipt === 'queued' && !busy(d.sessionId) && !occupied.has(d.sessionId),
              ) || (instruction.mode==='steer' ? instruction.deliveries.find(d=>d.receipt==='queued') : undefined),
          ].filter((d) => !!d)
        : instruction.deliveries;
    for (const delivery of deliveries) {
      const live = store.get(task,root);
      if ((live.conversationEpoch || 0) !== epoch || live.instructions.find(i=>i.id===instruction.id)?.fingerprint !== instruction.fingerprint) return changed;
      const current=live.instructions.find(i=>i.id===instruction.id)?.deliveries.find(d=>d.sessionId===delivery?.sessionId);
      // An urgent stop may commit while another recipient's admission awaits.
      // Never dispatch from the older scheduler copy after that cancellation.
      if(current?.receipt==='cancelled'&&!cancelling(current))continue;
      if(current&&cancelling(current)) {
        const session=sessions.find(s=>s.id===current.sessionId);
        if(session) {
          const observed=observeNativeTurn(session,roomDeliveryRequestId(task,instruction,current),busy(session.id),{
            inputId:current.inputId,inputVersion:current.inputVersion,conversationEpoch:current.inputEpoch,
          });
          if(observed.outcome!=='pending'&&observed.outcome!=='unknown') {
            const outcome=observed.outcome;
            store.update(task,root,undefined,state=>{
              const d=state.instructions.find(i=>i.id===instruction.id)?.deliveries.find(d=>d.sessionId===current.sessionId);
              if(d?.cancelRequestId===current.cancelRequestId)d!.nativeOutcome=outcome;
            });changed=true;
          }
        }
        continue;
      }
      if (!delivery || !['queued', 'running'].includes(delivery.receipt || '') && !recoverable(delivery)) continue;
      const session = sessions.find((s) => s.id === delivery.sessionId);
      const key = roomDeliveryRequestId(task,instruction,delivery);
      const patch = (change: Partial<typeof delivery>, claim = false, sources?: RoomInputSource[]) => {
        store.update(task, root, undefined, (state) => {
          const i = state.instructions.find((i) => i.id === instruction.id);
          if (!i || i.fingerprint !== instruction.fingerprint || (state.conversationEpoch || 0) !== epoch) return;
          const current = i.deliveries.find(d=>d.sessionId===delivery.sessionId);
          if (!current || current.receipt === 'cancelled' || (current.admissionAttempts?.length || 0) !== (delivery.admissionAttempts?.length || 0)) return;
          Object.assign(
            i.deliveries.find((d) => d.sessionId === delivery.sessionId)!,
            change,
          );
          if (change.inputId && sources) recordRoomInputs(state,sources,delivery.sessionId,change.inputId);
          if (claim && i.responsePolicy === 'one')
            for (const d of i.deliveries)
              if (d.sessionId !== delivery.sessionId && d.receipt === 'queued') d.receipt = 'cancelled';
        });
        changed = true;
      };
      if (!session) {
        patch({ receipt: 'failed', status: 'failed', error: '成员已离开' });
        continue;
      }
      if (delivery.receipt === 'running' || recoverable(delivery)) {
        const native = session.messages.find(
          (m) => m.role === 'user' && (m.payload as { clientMutationId?: string })?.clientMutationId === key,
        );
        if (native && !delivery.inputId && (!delivery.inputVersion || collaborationVersion(native.text) === delivery.inputVersion))
          patch({ inputId: native.id, inputVersion: collaborationVersion(native.text) }, false, delivery.sources);
        const expected={inputId:delivery.inputId,inputVersion:delivery.inputVersion,conversationEpoch:delivery.inputEpoch};
        const result = observeStep(session, key, busy(session.id), expected);
        const observed = observeNativeTurn(session,key,busy(session.id),expected);
        if (recoverable(delivery) && result?.phase !== 'done' && ['pending','unknown'].includes(observed.outcome)) continue;
        if (result?.phase === 'done' && result.reply)
          patch({ receipt: 'replied', status: 'delivered', nativeOutcome:'completed', error:undefined, retryableAdmission:undefined, replyMessageId: result.reply.id });
        else if (
          result?.phase === 'blocked' ||
          (!native && !busy(session.id) && !session.pendingInputs?.some((p) => p.clientMutationId === key))
        ) {
          const failure=preflightFailure(session,key);
          const outcome=observed.outcome;
          patch({ receipt:'failed',status:'failed', nativeOutcome:outcome==='pending'?'unknown':outcome, retryableAdmission: Boolean(failure),error:failure ? redactTaskText(failure).slice(0,250) : result?.reason || '原生回执待核对' });
        } else occupied.add(session.id);
        continue;
      }
      if (instruction.mode!=='steer' && (busy(session.id) || occupied.has(session.id) || session.pendingInputs?.length)) continue;
      occupied.add(session.id);
      const notes = live.instructions.filter(i=>i.teamMode==='note' && i.visibility!=='private' && i.createdAt <= instruction.createdAt);
      const input = roomInputRecords(notes,6000);
      let publicContext = '';
      if (instruction.responsePolicy === 'one' && instruction.deliveries.length === 1 && instruction.visibility === 'group') {
        const represented = new Set([instruction.id, ...input.sources.map(source => source.id),
          ...instruction.references.flatMap(ref => ref.messageId ? [ref.messageId] : [])]);
        publicContext = teamPlanningMaterial(live, sessions, represented, {before:instruction.createdAt, characters:3500}).text;
      }
      const text = nativeInputText([publicContext, input.text && `以下是群内公开的背景资料：\n${input.text}`,
        renderCollaborationReferences(instruction.references), instruction.text]
        .filter(Boolean)
        .join('\n\n'));
      patch({ receipt:'running', turnId:key, inputVersion:collaborationVersion(text), inputEpoch:session.conversationEpoch || 0, sources:input.sources },true);
      try {
        await submit(session, text, key, instruction.mode);
      } catch (error) {
        patch({ receipt: 'failed', status: 'failed', error: redactTaskText(String(error)) });
      }
    }
  }
  return changed;
}
