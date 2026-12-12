import type { Session } from "./types.js";
import type { TaskDeletionPolicy } from "../sessionManagement/deletionPolicy.js";

/** Bootstrap and live inventory must carry the same task identity, not raw Session storage. */
export function projectSessionSummary(session: Session, metadata: { taskContextId: string; executionRoot?: string; deletionPolicy: TaskDeletionPolicy }) {
  const { messages, conversationPath, conversationContext, conversationEdit, ...summary } = session;
  const path = conversationPath ? { ...conversationPath, context:undefined, draft:undefined } : undefined;
  return { ...summary, conversationPath:path, ...metadata, messageCount: messages.length };
}
