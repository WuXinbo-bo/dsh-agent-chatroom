import { LoaderCircle } from 'lucide-react';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
/** Id of the in-conversation group View registered by this plugin. */
export const GROUP_VIEW = 'dsh-multichat';
/** Local per-Session Conversation store the shell reads its View from. */
const STORE_PREFIX = 'dsh.conversation';

/**
 * Add the group View to this Session's active target set. The Conversation
 * shell renders its View area only for a Session that is blank but has an
 * active target, so this is what lets a freshly created conversation show the
 * group surface before it has any chat history of its own.
 * @param ctx - client context carrying the Conversation service.
 * @param sessionId - Session whose group View should become active.
 */
export function activateGroupTarget(ctx: { uiConversation: { binding(id: SessionId): { activate(target: string): void } } }, sessionId: SessionId) {
  try { ctx.uiConversation.binding(sessionId).activate(GROUP_VIEW); }
  catch { /* A Session without a binding is not yet assembled; its own mount retries. */ }
}

/**
 * Land this Session on the group View. The Conversation shell owns View
 * selection and persists it under `dsh.conversation.<id>.view`; writing that
 * key preserves the stored draft and makes the group surface the remembered
 * View for the next open.
 */
export function preferGroupView(sessionId: string, view: string = GROUP_VIEW) {
  try {
    const key = `${STORE_PREFIX}.${sessionId}`;
    const raw = localStorage.getItem(key);
    const stored = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    localStorage.setItem(key, JSON.stringify({ ...stored, view }));
  } catch { /* Storage is optional; the View tab stays reachable without it. */ }
}

/** Find the resident header that owns a session-scoped action slot. */
export function conversationHeader(marker: HTMLElement | null) {
  return marker?.closest('header:has(> [data-conversation-header-leading])');
}

/**
 * Select the group View through the shell's own tab strip. View selection is
 * shell state; the tab is its public affordance, so activating it keeps the
 * shell's store, draft persistence and accessibility state consistent.
 */
export function selectGroupTab(sessionId: string) {
  const pick = () => {
    const marker = document.querySelector<HTMLElement>(`[data-multichat-session="${CSS.escape(sessionId)}"]`);
    const header = conversationHeader(marker);
    if (!header) return false;
    for (const tab of header.querySelectorAll<HTMLButtonElement>('[data-conversation-tabs] button[role="tab"]')) {
      if ((tab.textContent || '').trim() === '群聊' && !tab.hasAttribute('data-multichat-hidden-tab')) { tab.click(); return true; }
    }
    return false;
  };
  if (pick()) return;
  // The strip renders once the View area leaves the blank phase.
  requestAnimationFrame(() => { if (!pick()) requestAnimationFrame(pick); });
}

/** Loading placeholder shared by the group surface. */
export function GroupLoading({ label = '正在读取群聊…' }: { label?: string }) {
  return <div className="dsh-multichat dsh-multichat-loading" role="status"><LoaderCircle className="dsh-multichat-spin" size={16}/>{label}</div>;
}
