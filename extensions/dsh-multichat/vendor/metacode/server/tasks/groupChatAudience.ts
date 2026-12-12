import type { TeamActivity, TeamTurn } from './teamActivity.js';
import type {GroupParticipation} from './groupParticipationTypes.js';

/** The accepted range for optional peer replies, distinct from the first wake-up.
 * Absence means the saved legacy range, never an invitation to migrate history. */
export function groupChatAudience(p:GroupParticipation | undefined):readonly string[] {
  if(p?.routing?.state!=='applied')return [];
  return p.routing.followupMembers ?? p.routing.members;
}


/** Only completed, admitted inputs attest to material already provided. Private
 * admission borrows an agent but cannot acknowledge reading for that speaker. */
export function memberReadEvidence(a:TeamActivity, member:string) {
  const read=new Set<string>();
  const items=new Map(a.work!.items.map(i=>[i.id,i]));
  for(const turn of a.turns) {
    if(turn.sessionId!==member||!turn.submittedAt||!(turn.state==='sent'||turn.state==='done'||turn.nativeOutcome==='completed'))continue;
    const part=items.get(turn.workItemId || '')?.participation;
    if(!part || part.chatRouting || part.chatRepair)continue;
    for(const ref of turn.inputContextEvidence ?? part.contextEvidence ?? [])read.add(ref);
  }
  return read;
}

/** An opportunity is tied to a publication, never a timer or topic. Explicit
 * invitations survive a busy reader and remain bounded by the user audience. */
export function publicationAttention(a:TeamActivity, member:string, published:TeamTurn[], legacyNominee:boolean) {
  const p=a.work!.conversation!.participation!;
  const byId=new Map(a.work!.items.map(i=>[i.id,i]));
  const read=memberReadEvidence(a,member);
  const unseen=published.filter(t=>t.sessionId!==member&&!read.has(t.reply!.id));
  const direct=legacyNominee||unseen.some(t=>byId.get(t.workItemId || '')?.participation?.invitedPeers?.includes(member));
  const lastChoice=a.work!.items.findLast(i=>i.sessionId===member&&i.state==='done'&&!i.superseded&&i.participation?.optional)?.participation?.proposal?.decision;
  const watch=a.work!.items.findLast(i=>i.sessionId===member&&i.state==='done'&&!i.superseded&&i.participation?.watchAuthors!==undefined)?.participation?.watchAuthors;
  const listeners=p.routing?.listeners;
  const interested=watch!==undefined ? unseen.some(t=>watch.includes(t.sessionId))
    : listeners===undefined || lastChoice==='defer' || (listeners.includes(member)&&lastChoice!=='pass');
  const notify=direct||(!p.quietMembers?.includes(member)&&interested);
  // After a pass, a verbatim repeat from the same author adds no material.
  // Keep new authors, changed text and deliberate invitations observable.
  const fresh = !legacyNominee && watch === undefined && lastChoice === 'pass' ? unseen.filter(turn =>
    byId.get(turn.workItemId || '')?.participation?.invitedPeers?.includes(member)
    || !published.some(previous => previous.sessionId === turn.sessionId && read.has(previous.reply!.id)
      && previous.reply!.text.trim() === turn.reply!.text.trim())) : unseen;
  return {read,unread:notify?fresh.map(t=>t.reply!.id):[]};
}

/** An open question should not go silent solely because the initial invitees
 * all passed. Offer one untried, admitted listener the same choice. */
export function nextOpeningReader(a:TeamActivity, available:ReadonlySet<string>) {
  const p=a.work!.conversation!.participation!;
  const listeners=p.routing?.listeners;
  if(!listeners?.length||p.required.length||p.dialogue?.controls?.length||p.dialogue?.problem||p.dialogue?.holdPlans||a.work!.question)return;
  const attempts=a.work!.items.filter(i=>i.participation?.optional&&!i.superseded);
  if(!attempts.length||attempts.some(i=>i.state!=='done'||!i.participation?.proposal))return;
  return listeners.find(id=>available.has(id)&&groupChatAudience(p).includes(id)&&!p.quietMembers?.includes(id)&&!attempts.some(i=>i.sessionId===id));
}
