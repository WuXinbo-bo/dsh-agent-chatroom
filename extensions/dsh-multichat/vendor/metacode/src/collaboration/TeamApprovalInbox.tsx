import { useEffect, useState } from 'react';
import { NativePromptCard, type Prompt } from '../chat/NativeConversationControls';
import type { CollaborationRequest } from './useTaskCollaboration';
/** Approval stays in the team view, next to the named actor, rather than in a hidden native composer. */
export function TeamApprovalInbox({ sessionId, label, request, onResolved }: {
    sessionId: string;
    label: string;
    request: CollaborationRequest;
    onResolved: () => void;
}) {
    const [prompts, setPrompts] = useState<Prompt[]>([]), [error, setError] = useState('');
    const endpoint = `/api/sessions/${encodeURIComponent(sessionId)}/native`;
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const load = async () => {
            try {
                const value = await request<{
                    requests: Prompt[];
                }>(endpoint + '/requests', { signal: controller.signal });
                if (!controller.signal.aborted) {
                    setPrompts(value.requests);
                    setError('');
                }
            }
            catch (failure) {
                if (!controller.signal.aborted)
                    setError(failure instanceof Error ? failure.message : String(failure));
            }
            if (!controller.signal.aborted)
                timer = setTimeout(load, 1500);
        };
        void load();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [endpoint, request]);
    if (!prompts.length && !error)
        return null;
    return <section className="team-approval-inbox" aria-label={`${label} 的审批`}><strong>{label} · 等待你的决定</strong>
    {error && <p role="alert">{error}</p>}
    {prompts.map(prompt => <NativePromptCard key={prompt.id} prompt={prompt} request={request} endpoint={endpoint} onResolved={() => { setPrompts(previous => previous.filter(p => p.id !== prompt.id)); onResolved(); }}/>)}
  </section>;
}
