/**
 * TaskCompletionGuard — 完成判定门卫
 *
 * 在 SessionRunner 准备以 "success" 结束前执行评估。
 * 只有 pass===true 时才允许 success，否则注入 feedback 让模型继续或硬阻断。
 */

import SessionStore from './SessionStore.js';

/**
 * @typedef {'goal_reached'|'incomplete_todos'|'incomplete_workflow'|'guard_retry_exhausted'|'preflight_auth_blocked'|'iteration_limit'|'user_abort'|'model_stop_without_content'|'watchdog_timeout'} StopReason
 */

/**
 * @typedef {{
 *   pass: boolean,
 *   stopReason: StopReason,
 *   feedback?: string,
 *   pendingTodos?: object[],
 *   warnings?: string[]
 * }} GuardResult
 */

class TaskCompletionGuard {

    /**
     * 评估当前会话是否可以以 success 结束。
     *
     * @param {{
     *   session: object,
     *   sessionId?: string,
     *   assistantText: string,
     *   finishReason: string,
     *   mode: string,
     *   changedFiles: Set<string>,
     *   hasPlanApproved: boolean,
     *   executionMode?: string
     * }} ctx
     * @returns {GuardResult}
     */
    static evaluate(ctx) {
        const {
            session,
            sessionId,
            assistantText,
            finishReason,
            mode,
            changedFiles,
            hasPlanApproved,
        } = ctx;

        const warnings = [];

        // ── 规则 1: 空回复 ──
        // 模型返回 stop 但无任何文本内容
        if (finishReason === 'stop' && (!assistantText || assistantText.trim().length === 0)) {
            return {
                pass: false,
                stopReason: 'model_stop_without_content',
                feedback: [
                    '<system_reminder>',
                    '你发送了一条空回复。请不要以空消息结束。',
                    '检查你的任务进度：',
                    '- 如果还有未完成的工作，请继续执行。',
                    '- 如果需要用户输入，请使用 AskQuestion 工具。',
                    '- 如果任务确实已完成，请提供完成总结。',
                    '</system_reminder>',
                ].join('\n'),
                warnings: ['模型返回空回复，已注入继续提示'],
            };
        }

        // ── 规则 2: Todos 未完成 ──
        const pendingTodos = SessionStore.getPendingTodos(sessionId, session);
        if (pendingTodos.length > 0) {
            const todoList = pendingTodos
                .map(t => `- [${t.status}] ${t.content}`)
                .join('\n');

            return {
                pass: false,
                stopReason: 'incomplete_todos',
                pendingTodos,
                feedback: [
                    '<system_reminder>',
                    `你还有 ${pendingTodos.length} 个未完成的任务项：`,
                    todoList,
                    '',
                    '请继续完成这些任务。完成后使用 TodoWrite 工具将它们标记为 completed。',
                    '如果某些任务确实无法完成，请将它们标记为 cancelled 并说明原因。',
                    '</system_reminder>',
                ].join('\n'),
                warnings: [`${pendingTodos.length} 个 todos 未完成`],
            };
        }
        // ── 规则 2.5: 多文件变更但从未使用 TodoWrite ──
        // 强制要求 agent 模式下多文件修改必须有任务清单
        const todosArray = Array.isArray(session?.todos) ? session.todos : [];
        if (mode === 'agent' && changedFiles.size >= 2 && todosArray.length === 0) {
            return {
                pass: false,
                stopReason: 'incomplete_workflow',
                feedback: [
                    '<system_reminder>',
                    `你已经修改了 ${changedFiles.size} 个文件，但没有创建任务清单。`,
                    '对于多文件修改的任务，你必须：',
                    '1. 使用 TodoWrite 工具创建任务清单，列出所有要完成的步骤。',
                    '2. 在完成每一步后将对应任务标记为 completed。',
                    '3. 确保所有任务都标记完成后再结束。',
                    '',
                    '请立即使用 TodoWrite 创建任务清单来跟踪你的工作进度。',
                    '</system_reminder>',
                ].join('\n'),
                warnings: ['多文件变更但未使用 TodoWrite'],
            };
        }

        // ── 规则 3: Agent 模式下有文件变更但无计划 ──
        // 复杂任务（多文件写入）应先有计划
        if (mode === 'agent' && changedFiles.size >= 3 && !hasPlanApproved) {
            const hasPlan = SessionStore.hasPlanInHistory(sessionId, session);
            if (!hasPlan) {
                warnings.push('多文件变更但无 CreatePlan 记录');
                // 这是软警告，不阻断（模型可能已在文本中说明了计划）
            }
        }

        // ── 规则 4: 通过 ──
        return {
            pass: true,
            stopReason: 'goal_reached',
            warnings,
        };
    }
}

export default TaskCompletionGuard;
