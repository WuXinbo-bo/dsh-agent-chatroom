import type { Message, Session } from '../workbench/types.js';
import type { NormalizedEngineEvent } from '../engines/types.js';
import { runSharedContentTurn, type SharedContentPorts } from '../engines/sharedContentTurn.js';
import { unbackedExecutionClaim } from './sharedContentEvidence.js';
export async function runSharedSessionTurn(input: {
    session: Session;
    prompt: string;
    controller: AbortController;
    abortIntent?: string;
    maxAttempts?: 1 | 2;
    ports: SharedContentPorts;
    append: (s: Session, m: Omit<Message, 'id' | 'createdAt'>) => unknown;
    save: () => Promise<unknown>;
    changed: () => void;
    addUsage: (event: NormalizedEngineEvent) => void;
}) {
    const { session, controller, append } = input;
    function settleReasoning(phase: 'completed' | 'failed') {
        for (const m of session.messages)
            if (m.activityCategory === 'reasoning' && m.activityPhase === 'running') {
                m.activityPhase = phase;
                session.revision++;
            }
    }
    append(session, { role: 'event', text: '正在基于共享内容回答', eventType: 'turn.started' });
    try {
        const execute = (prompt: string) => runSharedContentTurn(input.ports, session.engine, `本回合只有文字回复能力，没有可调用工具。成员的最高权限不代表本回合的执行授权。需要执行时按下文协议交接工作，不要模拟工具调用或输出 tool_calls/invoke 标记。\n\n${prompt}`, controller.signal, async (event) => {
            if (event.usage)
                input.addUsage(event);
            if (event.type === 'reasoning') {
                const sourceId = `shared:${session.runStartedAt}:${event.sourceId || 'reasoning'}`;
                const existing = session.messages.find(m => m.sourceId === sourceId);
                if (existing) {
                    existing.text = event.text;
                    existing.activityPhase = event.phase || 'running';
                    session.revision++;
                }
                else
                    append(session, { role: 'event', text: event.text, eventType: 'reasoning', activityCategory: 'reasoning', activityPhase: event.phase || 'running', sourceId });
                input.changed();
            }
            // Formal replies publish only after the native completion receipt. Partial replies stay in activity state.
        });
        let result = await execute(`${input.prompt}\n\n执行边界：本回合没有项目、终端、网络、MCP或子Agent执行工具，也没有任何工具执行回执。仅基于明确共享的内容作答；不得声称已读取文件、运行命令或启动子Agent。`);
        if (unbackedExecutionClaim(result.answer)) {
            append(session, { role: 'event', eventType: 'shared.answer.rejected', text: input.maxAttempts === 1 ? '已拦截没有执行回执的工具宣称，等待团队校正' : '已拦截没有执行回执的工具宣称，正在校正回复', activityCategory: 'status', activityPhase: 'completed', activityDetail: { originalAnswer: result.answer } });
            input.changed();
            await input.save();
            if (input.maxAttempts !== 1) result = await execute(`${input.prompt}\n\n纠正要求：上次回复声称已执行工具，但本回合没有任何工具，也没有执行回执。请重新回答，只解释能基于共享材料得出的内容和实际限制。不得声称执行过外部操作。`);
            if (unbackedExecutionClaim(result.answer)) {
                append(session, { role: 'event', eventType: 'shared.answer.invalid', text: '校正后仍缺少执行回执，未发布正式回复', activityCategory: 'status', activityPhase: 'failed', activityDetail: { originalAnswer: result.answer } });
                throw new Error('回复仍包含没有执行回执的操作宣称，已停止发布，请检查原生记录');
            }
        }
        append(session, { role: 'assistant', text: result.answer, payload: { nativeSessionId: result.nativeId, sharedContentOnly: true } });
        settleReasoning('completed');
        append(session, { role: 'event', text: '回答完成', eventType: 'turn.completed', payload: { nativeSessionId: result.nativeId, sharedContentOnly: true } });
        await input.save();
        input.changed();
        return 'completed' as const;
    }
    catch (error) {
        const aborted = controller.signal.aborted, steered = aborted && input.abortIntent === 'steer';
        session.status = steered ? 'running' : aborted ? (input.abortIntent === 'pause' ? 'paused' : 'stopped') : 'failed';
        session.runFinishedAt = new Date().toISOString();
        session.updatedAt = session.runFinishedAt;
        session.lastError = aborted ? undefined : error instanceof Error ? error.message : String(error);
        settleReasoning(aborted ? 'completed' : 'failed');
        append(session, { role: aborted ? 'event' : 'error', text: session.lastError || '当前发言已中止', eventType: steered ? 'turn.steered' : aborted ? session.status === 'paused' ? 'turn.paused' : 'turn.stopped' : 'turn.failed' });
        await input.save();
        input.changed();
        return steered ? 'steered' as const : aborted ? input.abortIntent === 'pause' ? 'paused' as const : 'stopped' as const : 'failed' as const;
    }
}
