import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Codex, Usage } from '@openai/codex-sdk';
import { runClaudeSessionTurn, type ClaudeSessionHandle } from './claude/session.js';
import { consumeCodexTurnEvents, codexTurnFailure } from './codex/events.js';
import type { NormalizedEngineEvent } from './types.js';
export type SharedContentPorts = {
    directory: string;
    runProvider?: (provider: string, cwd: string, prompt: string, signal: AbortSignal, onEvent: (event: NormalizedEngineEvent) => void | Promise<void>) => Promise<{ answer: string; nativeId?: string; usage?: Usage }>;
    buildCodex: (directory: string) => Codex;
    codexSettings: () => {
        model: string;
        reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
    };
    createClaude: (options: {
        cwd: string;
        mcpConfigPath: string;
        signal: AbortSignal;
        onEvent: (event: NormalizedEngineEvent) => void | Promise<void>;
    }) => Promise<ClaudeSessionHandle>;
};
/** Always starts a fresh, tool-free native context. No project, skills, hooks, previous thread or MCP is inherited. */
export async function runSharedContentTurn(ports: SharedContentPorts, provider: string, prompt: string, signal: AbortSignal, onEvent: (event: NormalizedEngineEvent) => void | Promise<void>) {
    if (!['codex', 'claude'].includes(provider) && !ports.runProvider)
        throw new Error('此 Harness 无法验证只回答模式，未启动调用');
    await fsp.mkdir(ports.directory, { recursive: true });
    const directory = await fsp.mkdtemp(path.join(ports.directory, 'shared-turn-'));
    let answer = '', nativeId: string | undefined, usage: Usage | undefined;
    try {
        if (!['codex', 'claude'].includes(provider)) return await ports.runProvider!(provider, directory, prompt, signal, onEvent);
        if (provider === 'claude') {
            const mcpConfigPath = path.join(directory, 'mcp.json');
            await fsp.writeFile(mcpConfigPath, JSON.stringify({ mcpServers: {} }), { mode: 0o600 });
            const turn = await runClaudeSessionTurn({ createHandle: () => ports.createClaude({ cwd: directory, mcpConfigPath, signal, onEvent: async (event) => {
                        if (event.type === 'tool.started' || event.type === 'tool.completed')
                            throw new Error('只回答模式拒绝工具调用');
                        if (event.type === 'assistant')
                            answer = event.text;
                        if (event.sessionId)
                            nativeId = event.sessionId;
                        await onEvent(event);
                    } }), prompt, recoveryAttempts: 0, signal, mode: 'validator' });
            if (turn.result.failed)
                throw new Error(turn.result.error || '原生回合未完成');
        }
        else {
            const settings = ports.codexSettings(), codex = ports.buildCodex(directory);
            const thread = codex.startThread({ workingDirectory: directory, skipGitRepoCheck: true, model: settings.model || undefined, modelReasoningEffort: settings.reasoningEffort, sandboxMode: 'read-only', approvalPolicy: 'never', networkAccessEnabled: false, webSearchMode: 'disabled' });
            const controller = new AbortController();
            const { events } = await thread.runStreamed(prompt, { signal: AbortSignal.any([signal, controller.signal]) });
            const terminal = await consumeCodexTurnEvents(events, async (event) => {
                if (event.type === 'thread.started')
                    nativeId = event.thread_id;
                if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
                    const item = event.item;
                    // The native CLI emits non-terminal deprecation notices as error items too.
                    // Only the terminal receipt decides success; an error item is never a tool.
                    if(item.type === 'error') {await onEvent({type:'status',rawType:'native.notice',text:item.message});return;}
                    if (!['agent_message', 'reasoning', 'todo_list'].includes(item.type)) {
                        controller.abort();
                        throw new Error(`只回答模式拒绝工具调用：${item.type}`);
                    }
                    if (event.type === 'item.completed' && item.type === 'agent_message') {
                        answer = item.text;
                        await onEvent({ type: 'assistant', rawType: 'item.completed', sourceId: item.id, text: answer });
                    }
                    if (item.type === 'reasoning')
                        await onEvent({ type: 'reasoning', rawType: event.type, sourceId: item.id, text: item.text, phase: event.type === 'item.completed' ? 'completed' : 'running' });
                }
                if (event.type === 'turn.completed') {
                    usage = event.usage;
                    await onEvent({ type: 'status', rawType: 'shared.usage', text: '', usage: event.usage });
                }
            }, { onTerminal: () => controller.abort() });
            const failure = codexTurnFailure(terminal, terminal.lastError, '原生回合未完成');
            if (failure)
                throw new Error(failure);
        }
        signal.throwIfAborted();
        if (!answer.trim())
            throw new Error('原生回合没有正式答复');
        return { answer, nativeId, usage };
    }
    finally {
        await fsp.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
}
