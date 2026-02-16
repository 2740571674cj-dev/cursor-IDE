import LLMService from './LLMService.js';
import ToolRegistry from './ToolRegistry.js';
import ContextBudgeter from './ContextBudgeter.js';
import PlanScoringService from './PlanScoringService.js';
import ShadowManager from './ShadowManager.js';
import TaskCompletionGuard from './TaskCompletionGuard.js';

class SessionRunner {
    static _extractTopLevelJsonObjects(text) {
        const s = String(text || '');
        const out = [];
        let start = -1;
        let depth = 0;
        let inStr = false;
        let esc = false;

        for (let i = 0; i < s.length; i++) {
            const ch = s[i];
            if (esc) { esc = false; continue; }
            if (ch === '\\\\') { esc = true; continue; }
            if (ch === '\"') { inStr = !inStr; continue; }
            if (inStr) continue;

            if (ch === '{') {
                if (depth === 0) start = i;
                depth++;
                continue;
            }
            if (ch === '}') {
                depth = Math.max(0, depth - 1);
                if (depth === 0 && start !== -1) {
                    out.push(s.slice(start, i + 1));
                    start = -1;
                }
            }
        }
        return out;
    }

    static _parseToolArgs(argsStr, fnName) {
        const raw = String(argsStr || '').trim();
        if (!raw) return {};

        // First try strict JSON.
        try {
            const parsed = JSON.parse(raw);
            return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch {
            // fallthrough
        }

        // Best-effort repair for a common provider bug: concatenated JSON objects like "{}{}"
        const candidates = SessionRunner._extractTopLevelJsonObjects(raw);
        const objs = [];
        for (const c of candidates) {
            try {
                const p = JSON.parse(c);
                if (p && typeof p === 'object' && !Array.isArray(p)) objs.push(p);
            } catch {
                // ignore
            }
        }
        if (objs.length === 0) {
            // Let caller handle original parse error for good diagnostics.
            return null;
        }

        // Prefer the candidate that best matches required keys for this tool.
        const required = Array.isArray(ToolRegistry?.tools?.[fnName]?.parameters?.required)
            ? ToolRegistry.tools[fnName].parameters.required
            : [];
        if (required.length === 0) return objs[0];

        let best = objs[0];
        let bestScore = -1;
        for (const o of objs) {
            let score = 0;
            for (const k of required) if (o[k] != null) score++;
            if (score > bestScore) { bestScore = score; best = o; }
        }
        return best;
    }

    static async _runWithConcurrencyLimit(fns, limit = 3) {
        const results = new Array(fns.length);
        let next = 0;

        const worker = async () => {
            while (true) {
                const idx = next++;
                if (idx >= fns.length) return;
                results[idx] = await fns[idx]();
            }
        };

        const workers = [];
        const n = Math.max(1, Math.min(limit, fns.length));
        for (let i = 0; i < n; i++) workers.push(worker());
        await Promise.all(workers);
        return results;
    }

    static _getMaxIterations(overrideMax) {
        if (typeof overrideMax === 'number' && Number.isFinite(overrideMax) && overrideMax > 0) {
            return overrideMax;
        }
        const env = parseInt(process.env.CURSOR_IDE_MAX_ITERATIONS || '', 10);
        return Number.isFinite(env) && env > 0 ? env : 32;
    }

    static async runLoop({
        requestId,
        session,
        sessionId,
        imageModelName,
        ephemeralMessages,
        model,
        mode,
        signal,
        workspacePath,
        emit, // (event, payload) => void
        maxIterations,
        readonly = false,
        executionMode = 'semi-auto',
        openFiles = []
    }) {
        const effectiveMax = SessionRunner._getMaxIterations(maxIterations);
        let iterations = 0;
        let lastStage = 'init';          // Observability: 'streaming' | 'tool-exec' | 'init'
        let lastToolName = '';           // Observability: last successfully executed tool
        let lastChunkAt = Date.now();    // Observability: timestamp of last chunk received

        // Anti-loop guard: if the model repeats the same tool error many times, stop and ask the user.
        const repeatedErrorCounts = new Map(); // signature -> count
        let consecutiveShellNotAllowed = 0;
        let consecutiveEmptyWorkspaceSignals = 0;
        let planRevisionCount = 0;       // v3.0: plan revision limit (max 3)
        let consecutiveToolFailures = 0; // v3.0: for snapshot+rollback suggestion
        const usedToolCallIds = new Set(); // Ensure uniqueness across the whole request.

        // Phase X: completion guard
        let guardAttempts = 0;
        const MAX_GUARD_ATTEMPTS = 2;
        let hasPlanApproved = false;

        // v3.0: 统计数据（用于总结事件）
        let totalToolCalls = 0;
        const changedFiles = new Set();
        const loopStartTime = Date.now();

        // v3.0: 看门狗 90s — 每次迭代重置
        const WATCHDOG_TIMEOUT_MS = 90_000;
        let watchdogTimer = null;
        const resetWatchdog = () => {
            if (watchdogTimer) clearTimeout(watchdogTimer);
            watchdogTimer = setTimeout(() => {
                emit('llm:error', {
                    requestId,
                    message: `[WATCHDOG] 单次迭代超过 ${WATCHDOG_TIMEOUT_MS / 1000}s 无响应，自动终止。`,
                    iteration: iterations,
                    maxIterations: effectiveMax,
                    lastStage,
                    lastToolName,
                    lastChunkAt,
                });
                emit('llm:done', { requestId });
                // 通过 abort signal 终止
                if (signal && typeof signal.abort === 'function') {
                    try { signal.abort(); } catch { /* ignore */ }
                }
            }, WATCHDOG_TIMEOUT_MS);
        };

        // 发射总结的辅助函数 (Phase X: 扩展签名)
        const emitSummary = (status, stopReason = 'goal_reached', pendingTodos = [], extraWarnings = []) => {
            emit('llm:summary', {
                requestId,
                summaryData: {
                    status,
                    stopReason,
                    iterations,
                    toolCalls: totalToolCalls,
                    filesChanged: changedFiles.size,
                    durationMs: Date.now() - loopStartTime,
                    changes: Array.from(changedFiles).slice(0, 10).map(f => ({ file: String(f).split(/[\\/]/).pop() || f, desc: '已修改' })),
                    pendingTodos: pendingTodos.slice(0, 20),
                    guardAttempts,
                    warnings: extraWarnings,
                    suggestions: [],
                },
            });
        };

        while (iterations < effectiveMax && !signal.aborted) {
            iterations++;
            lastStage = 'streaming';
            resetWatchdog(); // v3.0: 看门狗重置

            // ── E) Observability: iteration start ──
            emit('llm:iterationStart', { requestId, iteration: iterations, maxIterations: effectiveMax });

            // Phase X: phase 事件
            emit('llm:phase', {
                requestId,
                phase: 'streaming',
                iteration: iterations,
                goal: `迭代 ${iterations}/${effectiveMax}`,
                nextAction: '等待 LLM 响应',
            });

            // Trim session messages to prevent unbounded memory growth (Module 2).
            ContextBudgeter.trimSessionMessages(session, 200);

            try {
                const effectiveMode = readonly ? 'plan' : mode;
                const tools = ToolRegistry.getDefinitions(effectiveMode);

                let toolCallsToExecute = [];
                let assistantText = '';
                let finishReason = 'unknown';

                // Construct Context
                const history = session.messages.length > 0 ? [...session.messages] : [];
                let lastUser = null;
                let historyBeforeLast = history;
                if (history.length > 0 && history[history.length - 1]?.role === 'user') {
                    lastUser = history[history.length - 1];
                    historyBeforeLast = history.slice(0, -1);
                }

                const envBudget = parseInt(process.env.CURSOR_IDE_CONTEXT_BUDGET_TOKENS || '', 10);
                const defaultBudget =
                    effectiveMode === 'plan' ? 10000 :
                        effectiveMode === 'ask' ? 8000 :
                            14000;
                const budgetTokens = Number.isFinite(envBudget) && envBudget > 0 ? envBudget : defaultBudget;

                const messagesForLLM = [
                    ...ContextBudgeter.assemble({
                        historyMessages: historyBeforeLast,
                        ephemeralMessages,
                        budgetTokens,
                        reserveTokens: 2000,
                    }),
                    ...(lastUser ? [lastUser] : [])
                ];

                await LLMService.streamChat({
                    messages: messagesForLLM,
                    model,
                    tools: tools.length > 0 ? tools : undefined,
                    signal,
                    onChunk: (text) => {
                        lastChunkAt = Date.now();
                        assistantText += text;
                        emit('llm:chunk', { requestId, deltaText: text });
                    },
                    onToolCall: (toolCalls) => {
                        toolCallsToExecute = toolCalls;
                        finishReason = 'tool_calls';
                    },
                    onError: (err) => { throw err; }
                });

                if (signal.aborted) return;

                if (toolCallsToExecute.length === 0) {
                    finishReason = 'stop';
                }

                // Persist Assistant Response
                const assistantMsg = {
                    role: 'assistant',
                    content: assistantText || null,
                    tool_calls: toolCallsToExecute.length > 0 ? toolCallsToExecute : undefined
                };
                session.messages.push(assistantMsg);

                if (toolCallsToExecute.length > 0) {
                    lastStage = 'tool-exec';
                    const context = { workspacePath, readonly, sessionId, modelName: model, imageModelName, executionMode, openFiles };

                    const runOne = async (tc) => {
                        if (signal.aborted) return { interrupted: true };

                        const fnName = tc.function.name;
                        const argsStr = tc.function.arguments;

                        // Guarantee toolCallId uniqueness across iterations to avoid UI/association issues.
                        let toolCallId = String(tc.id || '').trim();
                        if (!toolCallId || usedToolCallIds.has(toolCallId)) {
                            toolCallId = `toolcall-${fnName || 'tool'}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
                            tc.id = toolCallId;
                        }
                        usedToolCallIds.add(toolCallId);

                        // ── C) Guard: empty toolName ──
                        if (!fnName) {
                            const errResult = JSON.stringify({
                                success: false,
                                error: 'Tool call has empty function name. Please provide a valid tool name.',
                                rawArgs: String(argsStr).slice(0, 500)
                            });
                            emit('llm:toolResult', { requestId, toolCallId, toolName: '(empty)', result: errResult });
                            session.messages.push({ role: 'tool', tool_call_id: toolCallId, name: fnName || 'unknown', content: errResult });
                            return { interrupted: false };
                        }

                        // ── C) Guard: JSON parse failure ──
                        let args = {};
                        try {
                            const parsed = SessionRunner._parseToolArgs(argsStr, fnName);
                            if (parsed == null) throw new Error('Unparseable JSON arguments');
                            args = parsed;
                        } catch (parseErr) {
                            const errResult = JSON.stringify({
                                success: false,
                                error: `Invalid JSON arguments for tool "${fnName}": ${parseErr.message}. Please fix the JSON and retry.`,
                                rawArgs: String(argsStr).slice(0, 500)
                            });
                            emit('llm:toolCall', { requestId, toolCallId, toolName: fnName, args: { _parseError: true } });
                            emit('llm:toolResult', { requestId, toolCallId, toolName: fnName, result: errResult });
                            session.messages.push({ role: 'tool', tool_call_id: toolCallId, name: fnName, content: errResult });

                            const sig = `${fnName}:JSON_PARSE:${String(argsStr).slice(0, 200)}`;
                            repeatedErrorCounts.set(sig, (repeatedErrorCounts.get(sig) || 0) + 1);
                            return { interrupted: false };
                        }

                        // v3.0: For Shell commands, pass the command string to context for permission checking
                        if (fnName === 'Shell' && args.command) {
                            context.shellCommand = args.command;
                        } else {
                            delete context.shellCommand;
                        }

                        emit('llm:toolCall', { requestId, toolCallId, toolName: fnName, args });
                        totalToolCalls++; // v3.0: 统计

                        let rawResult = null;
                        let resultContent = '';
                        try {
                            rawResult = await ToolRegistry.execute(fnName, args, context);

                            if (rawResult === '__INTERRUPT__' && fnName === 'AskQuestion') {
                                emit('llm:ask', { requestId, toolCallId, question: args.questions || args.question });
                                emit('llm:done', { requestId });
                                return { interrupted: true };
                            }

                            // ── v3.0: CreatePlan → PlanScoringService (fail-closed) ──
                            if (fnName === 'CreatePlan') {
                                let plan;
                                if (rawResult && typeof rawResult === 'object' && rawResult.__INTERRUPT__) {
                                    plan = rawResult.output || {};
                                } else {
                                    try {
                                        const parsed = typeof rawResult === 'string' ? JSON.parse(rawResult) : rawResult;
                                        plan = parsed?.output && typeof parsed.output === 'object' ? parsed.output : parsed;
                                    } catch {
                                        plan = { title: 'Plan', steps: [] };
                                    }
                                }

                                // Score the plan (fail-closed)
                                const scoreResult = await PlanScoringService.scorePlan(plan, {
                                    workspacePath,
                                    openFiles,
                                    executionMode,
                                });

                                // fail-closed: if scoring errored, block execution
                                if (scoreResult.error) {
                                    emit('llm:plan', {
                                        requestId, toolCallId,
                                        title: plan.title, steps: plan.steps,
                                        scoreResult,
                                    });
                                    emit('llm:error', {
                                        requestId,
                                        message: `[${scoreResult.error.code}] ${scoreResult.error.message}`,
                                        iteration: iterations,
                                    });
                                    emit('llm:done', { requestId });
                                    return { interrupted: true };
                                }

                                // ── full-auto: 绝对零打断，不走任何人工审批 ──
                                if (executionMode === 'full-auto') {
                                    // full-auto: score >= 90 → 自动批准继续
                                    if (scoreResult.score >= 90) {
                                        scoreResult.autoApproved = true;
                                        emit('llm:plan', {
                                            requestId, toolCallId,
                                            title: plan.title, steps: plan.steps,
                                            scoreResult,
                                        });
                                        hasPlanApproved = true; // Phase X: track plan approval
                                        session.messages.push({
                                            role: 'tool',
                                            tool_call_id: toolCallId,
                                            name: fnName,
                                            content: JSON.stringify({ success: true, autoApproved: true, scoreResult }),
                                        });
                                        return { interrupted: false };
                                    }

                                    // full-auto: score < 90 → 自动重写（最多3次）
                                    planRevisionCount++;
                                    if (planRevisionCount >= 3) {
                                        // 3次重写仍不达标 → 自动终止，给失败结论，不弹窗
                                        emit('llm:plan', {
                                            requestId, toolCallId,
                                            title: plan.title, steps: plan.steps,
                                            scoreResult,
                                        });
                                        emit('llm:error', {
                                            requestId,
                                            message: `[FULL-AUTO] 计划经 ${planRevisionCount} 次自动修改后仍未达标（${scoreResult.score}分 ${scoreResult.grade}级，需≥90）。任务自动终止。`,
                                            iteration: iterations,
                                        });
                                        emit('llm:done', { requestId });
                                        return { interrupted: true };
                                    }

                                    // 注入修改反馈让 LLM 自动修改
                                    const feedback = `[FULL-AUTO] 计划评分 ${scoreResult.score}（需≥90），第 ${planRevisionCount}/3 次自动修改。\n问题：\n${scoreResult.dimensions.filter(d => d.score < d.maxScore).map(d => `• ${d.name}（${d.score}/${d.maxScore}）：${d.reason}`).join('\n')}\n请修改计划并重新调用 CreatePlan。`;
                                    session.messages.push({
                                        role: 'tool',
                                        tool_call_id: toolCallId,
                                        name: fnName,
                                        content: JSON.stringify({ success: false, revision_required: true, feedback, scoreResult }),
                                    });
                                    return { interrupted: false };
                                }

                                // ── strict / semi-auto: 保留人工审批路径 ──

                                // score < 80 → 自动重写（最多3次）
                                if (scoreResult.score < 80) {
                                    planRevisionCount++;
                                    if (planRevisionCount >= 3) {
                                        emit('llm:plan', {
                                            requestId, toolCallId,
                                            title: plan.title, steps: plan.steps,
                                            scoreResult,
                                        });
                                        emit('llm:ask', {
                                            requestId,
                                            toolCallId: `system-plan-limit-${Date.now()}`,
                                            question: `计划已修改 ${planRevisionCount} 次但评分仍不达标（${scoreResult.score}分 ${scoreResult.grade}级）。请重新描述需求或手动调整计划。`,
                                        });
                                        emit('llm:done', { requestId });
                                        return { interrupted: true };
                                    }

                                    const feedback = `计划评分不合格（${scoreResult.score}分，${scoreResult.grade}级），需要修改后重新提交。\n问题：\n${scoreResult.dimensions.filter(d => d.score < d.maxScore).map(d => `• ${d.name}（${d.score}/${d.maxScore}）：${d.reason}`).join('\n')}\n请修改计划并重新调用 CreatePlan。`;
                                    session.messages.push({
                                        role: 'tool',
                                        tool_call_id: toolCallId,
                                        name: fnName,
                                        content: JSON.stringify({ success: false, revision_required: true, feedback, scoreResult }),
                                    });
                                    return { interrupted: false };
                                }

                                // score >= 80 → 展示评分，等待用户审批
                                hasPlanApproved = true; // Phase X: 用户将在 UI 审批
                                emit('llm:plan', {
                                    requestId, toolCallId,
                                    title: plan.title, steps: plan.steps,
                                    scoreResult,
                                });
                                emit('llm:done', { requestId });
                                return { interrupted: true };
                            }

                            if (fnName === 'SwitchMode') {
                                try {
                                    const resObj = typeof rawResult === 'string' ? JSON.parse(rawResult) : rawResult;
                                    if (resObj.action === 'SWITCH_MODE') {
                                        emit('llm:switchMode', { requestId, mode: resObj.mode, message: resObj.message });
                                    }
                                } catch {
                                    // ignore
                                }
                            }

                            if (fnName === 'TodoWrite') {
                                try {
                                    const resObj = typeof rawResult === 'string' ? JSON.parse(rawResult) : rawResult;
                                    if (resObj && resObj.todos) {
                                        emit('llm:todos', { requestId, todos: resObj.todos, message: resObj.message });
                                    }
                                } catch {
                                    // ignore
                                }
                            }

                            // ToolRegistry.execute() now returns a standardized envelope
                            // { success, data?, error?, meta: { tool, execution_time_ms }, ...handlerFields }
                            resultContent = JSON.stringify(rawResult);

                            // v3.0: Track consecutive tool failures for rollback suggestion
                            const isSuccess = rawResult && typeof rawResult === 'object' && rawResult.success !== false;
                            if (isSuccess) {
                                consecutiveToolFailures = 0;
                                // v3.0: 追踪变更文件
                                if (['Write', 'StrReplace', 'Delete'].includes(fnName)) {
                                    const fp = args?.file_path || args?.filePath || args?.path;
                                    if (fp) changedFiles.add(fp);
                                }
                            } else {
                                consecutiveToolFailures++;
                                if (consecutiveToolFailures >= 3 && workspacePath) {
                                    // Snapshot + suggest rollback
                                    try {
                                        await ShadowManager.snapshot(workspacePath);
                                        emit('llm:rollbackSuggestion', {
                                            requestId,
                                            message: `连续 ${consecutiveToolFailures} 个工具执行失败。已创建快照，您可以选择回滚变更或继续执行。`,
                                            failCount: consecutiveToolFailures,
                                        });
                                    } catch { /* best-effort */ }
                                }
                            }

                            // v3.0: Auto-commit for semi-auto/full-auto after write operations
                            if (['Write', 'StrReplace', 'Delete'].includes(fnName) && isSuccess && workspacePath) {
                                if (executionMode === 'semi-auto' || executionMode === 'full-auto') {
                                    try {
                                        await ShadowManager.autoCommit(workspacePath);
                                    } catch { /* best-effort */ }
                                }
                            }
                        } catch (e) {
                            resultContent = JSON.stringify({ success: false, error: e.message });
                            consecutiveToolFailures++;
                        }

                        const execMs = rawResult?.meta?.execution_time_ms;
                        emit('llm:toolResult', { requestId, toolCallId, toolName: fnName, result: resultContent, ...(execMs != null ? { execution_time_ms: execMs } : {}) });
                        const toolMsg = {
                            role: 'tool',
                            tool_call_id: toolCallId,
                            name: fnName,
                            content: resultContent
                        };
                        // Compress oversized tool results before storing in session (Module 2).
                        session.messages.push(ContextBudgeter.compressToolResult(toolMsg, 3000));

                        // Anti-loop signals (best-effort; must never crash the loop)
                        try {
                            const parsed = JSON.parse(resultContent);
                            const isErr = parsed && typeof parsed === 'object' && parsed.success === false;
                            if (isErr) {
                                const sig = `${fnName}:${String(parsed.error || '').slice(0, 220)}`;
                                repeatedErrorCounts.set(sig, (repeatedErrorCounts.get(sig) || 0) + 1);

                                if (fnName === 'Shell' && /not allowed/i.test(String(parsed.error || ''))) {
                                    consecutiveShellNotAllowed += 1;
                                } else {
                                    consecutiveShellNotAllowed = 0;
                                }
                            } else {
                                consecutiveShellNotAllowed = 0;
                            }

                            if (fnName === 'Glob') {
                                const out = parsed?.output;
                                const emptyWs = !!out?.workspace_empty;
                                const count = Number(out?.count || 0);
                                const pat = String(out?.glob_pattern || '');
                                if (emptyWs && count === 0 && (pat === '*' || pat === '**/*' || pat === '**/*.*')) {
                                    consecutiveEmptyWorkspaceSignals += 1;
                                } else {
                                    consecutiveEmptyWorkspaceSignals = 0;
                                }
                            } else {
                                consecutiveEmptyWorkspaceSignals = 0;
                            }
                        } catch {
                            // ignore
                        }

                        lastToolName = fnName;
                        return { interrupted: false };
                    };

                    // Dynamic parallel safety: use ToolRegistry.isSideEffectFree() instead of hardcoded Set.
                    const allParallelSafe = toolCallsToExecute.length > 1 && toolCallsToExecute.every(tc => ToolRegistry.isSideEffectFree(tc.function.name));

                    if (allParallelSafe) {
                        const fns = toolCallsToExecute.map(tc => () => runOne(tc));
                        const hasTask = toolCallsToExecute.some(tc => tc.function.name === 'Task');
                        const limit = hasTask ? 2 : 3;
                        const results = await SessionRunner._runWithConcurrencyLimit(fns, limit);
                        if (results.some(r => r && r.interrupted)) return;
                    } else {
                        for (const tc of toolCallsToExecute) {
                            const r = await runOne(tc);
                            if (r && r.interrupted) return;
                            if (signal.aborted) break;

                            // Anti-loop: stop if we are clearly stuck on a repeated blocker.
                            if (consecutiveShellNotAllowed >= 3 || consecutiveEmptyWorkspaceSignals >= 2) {
                                const toolCallId = `system-ask-${Date.now()}`;
                                const question =
                                    consecutiveEmptyWorkspaceSignals >= 2
                                        ? 'The selected workspace appears to be empty (no files found). Do you want to open a different folder, or should I create a new project here?'
                                        : 'Shell rejected a command repeatedly (not allowed). Should I proceed using Glob / "rg --files" for listing and continue, or do you want to relax the Shell allowlist?';
                                emit('llm:ask', { requestId, toolCallId, question });
                                emit('llm:done', { requestId });
                                return;
                            }

                            // Generic repeated tool error signature breaker.
                            for (const [sig, c] of repeatedErrorCounts) {
                                const threshold =
                                    /JSON_PARSE|Invalid JSON arguments|Missing required arguments/i.test(String(sig))
                                        ? 3
                                        : 5;
                                if (c >= threshold) {
                                    const toolCallId = `system-ask-${Date.now()}`;
                                    emit('llm:ask', {
                                        requestId,
                                        toolCallId,
                                        question: 'I am stuck repeating the same tool error. Do you want to change the workspace/config, or should I take a different approach?'
                                    });
                                    emit('llm:done', { requestId });
                                    return;
                                }
                            }
                        }
                    }

                    // ── Self-repair lint check (Module 4) ──
                    // After tool calls, if any files were edited, run lint and inject errors.
                    try {
                        const editedFiles = toolCallsToExecute
                            .map(tc => tc.function?.name)
                            .filter(n => n === 'Write' || n === 'StrReplace')
                            .length;
                        if (editedFiles > 0 && !readonly) {
                            // Collect edited file paths from the tool calls' arguments.
                            const editedPaths = toolCallsToExecute
                                .filter(tc => ['Write', 'StrReplace'].includes(tc.function?.name))
                                .map(tc => {
                                    try { return JSON.parse(tc.function.arguments || '{}').path; } catch { return null; }
                                })
                                .filter(Boolean);
                            if (editedPaths.length > 0) {
                                const lintResult = await ToolRegistry.execute('ReadLints', { paths: editedPaths }, context);
                                const lintData = lintResult?.output || lintResult?.data;
                                if (lintData && ((Array.isArray(lintData) && lintData.length > 0) || (typeof lintData === 'string' && lintData.trim().length > 0))) {
                                    const lintStr = typeof lintData === 'string' ? lintData : JSON.stringify(lintData);
                                    const toolMsg = {
                                        role: 'tool',
                                        tool_call_id: `lint-check-${Date.now()}`,
                                        name: 'ReadLints',
                                        content: `<system_reminder>Lint errors found in files you just edited. Fix them:\n${lintStr}</system_reminder>`
                                    };
                                    session.messages.push(ContextBudgeter.compressToolResult(toolMsg, 2000));
                                }
                            }
                        }
                    } catch {
                        // Non-critical; never crash the loop.
                    }

                    // ── E) Observability: iteration done ──
                    emit('llm:iterationDone', {
                        requestId,
                        iteration: iterations,
                        finishReason,
                        toolCallsCount: toolCallsToExecute.length,
                        lastToolName
                    });
                } else {
                    // No tool calls → Phase X: evaluate guard before declaring success
                    emit('llm:iterationDone', {
                        requestId,
                        iteration: iterations,
                        finishReason,
                        toolCallsCount: 0
                    });

                    const guardResult = TaskCompletionGuard.evaluate({
                        session,
                        sessionId,
                        assistantText,
                        finishReason,
                        mode,
                        changedFiles,
                        hasPlanApproved,
                        executionMode,
                    });

                    emit('llm:decision', {
                        requestId,
                        decision: guardResult.pass ? 'allow_completion' : 'block_completion',
                        stopReason: guardResult.stopReason,
                        guardAttempts,
                        pendingTodos: guardResult.pendingTodos?.length || 0,
                    });

                    if (guardResult.pass) {
                        // Guard 通过 → 真正的 success
                        if (watchdogTimer) clearTimeout(watchdogTimer);
                        emitSummary('success', guardResult.stopReason, [], guardResult.warnings || []);
                        emit('llm:done', { requestId });
                        return;
                    }

                    // Guard 失败 → 尝试注入 feedback 让模型继续
                    guardAttempts++;

                    if (guardAttempts > MAX_GUARD_ATTEMPTS) {
                        // 超过重试上限 → 硬阻断为 partial
                        if (watchdogTimer) clearTimeout(watchdogTimer);
                        const finalReason = guardResult.stopReason === 'incomplete_todos'
                            ? 'incomplete_todos'
                            : 'guard_retry_exhausted';
                        emitSummary(
                            'partial',
                            finalReason,
                            guardResult.pendingTodos || [],
                            [`Guard 阻断（${guardAttempts}次）: ${guardResult.stopReason}`, ...(guardResult.warnings || [])]
                        );
                        emit('llm:error', {
                            requestId,
                            message: `[GUARD] 完成判定失败（${finalReason}），已达最大重试次数 ${MAX_GUARD_ATTEMPTS}。`,
                            code: finalReason === 'incomplete_todos' ? 'INCOMPLETE_TODOS_BLOCKED' : 'GUARD_RETRY_EXHAUSTED',
                            iteration: iterations,
                            maxIterations: effectiveMax,
                            stopReason: finalReason,
                        });
                        emit('llm:done', { requestId });
                        return;
                    }

                    // 注入 feedback → 不 return，让 while 继续
                    emit('llm:phase', {
                        requestId,
                        phase: 'guard_injection',
                        iteration: iterations,
                        goal: `Guard 注入（第 ${guardAttempts} 次）`,
                        nextAction: guardResult.stopReason,
                        detail: `注入继续提示，原因: ${guardResult.stopReason}`,
                    });

                    session.messages.push({
                        role: 'user',
                        content: guardResult.feedback || '<system_reminder>请继续完成任务。</system_reminder>',
                    });
                    // 继续循环
                }

            } catch (error) {
                if (signal.aborted) return;
                console.error("Loop Error", error);
                emit('llm:error', {
                    requestId,
                    message: error.message,
                    iteration: iterations,
                    maxIterations: effectiveMax,
                    lastStage,
                    lastToolName,
                    lastChunkAt,
                    retryable: !!error.retryable,
                    attempts: error.attempts || 1
                });
                return;
            }
        }

        if (watchdogTimer) clearTimeout(watchdogTimer);

        if (iterations >= effectiveMax) {
            const pendingTodos = session.todos?.filter(t => t.status === 'pending' || t.status === 'in_progress') || [];
            emitSummary('partial', 'iteration_limit', pendingTodos, ['达到最大迭代次数']);
            emit('llm:error', {
                requestId,
                message: `Max iterations reached (${effectiveMax}). The task may be incomplete. Consider increasing CURSOR_IDE_MAX_ITERATIONS or breaking the task into smaller steps.`,
                iteration: iterations,
                maxIterations: effectiveMax,
                lastStage,
                lastToolName,
                lastChunkAt,
                stopReason: 'iteration_limit',
            });
        }
    }
}

export default SessionRunner;
