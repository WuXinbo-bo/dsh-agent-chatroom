import { collaborationExecutions } from './collaborationExecutions.js';
import {branchMaterial} from './groupBranch.js';
import type { Session } from '../workbench/types.js';
import type { TaskCollaboration } from './collaborationTypes.js';
import { renderCollaborationContext } from './collaboration.js';
import { renderPublicCollaborationContext } from './collaborationTimeline.js';

/** Discussion dispatch has already projected its own exact transcript and roles.
 * Mixing the generic recent feed back in would reintroduce retired members and old activities. */
export function teamInputContext(state: TaskCollaboration, sessions: Pick<Session, 'id' | 'messages' | 'title'>[], sessionId: string, mutation: unknown) {
  const discussion = collaborationExecutions(state).some(a => a.turns.some(t => t.sessionId === sessionId && t.mutationId === mutation));
  return discussion ? renderCollaborationContext({ ...state, participants: [] }, sessionId)
    : [branchMaterial(state, sessionId), renderCollaborationContext(state, sessionId), renderPublicCollaborationContext(state, sessions, sessionId)].filter(Boolean).join('\n\n');
}
