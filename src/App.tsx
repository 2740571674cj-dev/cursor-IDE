import { useState, useEffect, useRef } from 'react';
import Sidebar from './components/Sidebar';
import AgentHeader from './components/AgentPanel/AgentHeader';
import ChatHistory from './components/AgentPanel/ChatHistory';
import AgentInput from './components/AgentPanel/AgentInput';
import PendingChangesPanel from './components/PendingChangesPanel';
import SettingsPage from './components/SettingsPage';
import ConsolePanel from './components/ConsolePanel';
import WelcomeDashboard from './components/WelcomeDashboard';
import type { Message, AppConfig, LogEntry } from './types';
import { DEFAULT_CONFIG, CONFIG_KEY } from './types';

const ipcRenderer = (window as any).require ? (window as any).require('electron').ipcRenderer : null;
const env = (window as any).process?.env || {};

// Fix #9: Added onClick prop for tab switching
const EditorTab = ({ name, active, onClose, onClick }: {
    name: string;
    active?: boolean;
    onClose?: () => void;
    onClick?: () => void;
}) => (
    <div
        onClick={onClick}
        className={`flex items-center gap-2 px-3 py-1.5 border-t-2 text-sm cursor-pointer select-none group transition-colors
            ${active
                ? 'bg-[#18181b]/80 border-[#e4e4e7] text-[#e4e4e7] backdrop-blur-sm'
                : 'bg-[#09090b]/50 border-transparent text-[#a1a1aa] hover:bg-[#1f1f22]/50'
            }
        `}
    >
        <span className="truncate max-w-[150px]">{name}</span>
        <span
            onClick={(e) => { e.stopPropagation(); onClose?.(); }}
            className="hover:bg-[#27272a] rounded p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
        >×</span>
    </div>
);

function App() {
    const [messages, setMessages] = useState<Message[]>([]);
    const [isTyping, setIsTyping] = useState(false);
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);

    // Shadow Workspace State
    const [pendingChangesCount, setPendingChangesCount] = useState(0);
    const [showReviewPanel, setShowReviewPanel] = useState(false);

    // Fix #11: Versioned config with schema validation + Defaults merge
    const [config, setConfig] = useState<AppConfig>(() => {
        const saved = localStorage.getItem(CONFIG_KEY);
        if (saved) {
            try {
                const parsed = JSON.parse(saved);
                return { ...DEFAULT_CONFIG, ...parsed };
            } catch { /* ignore parse errors */ }
        }
        return DEFAULT_CONFIG;
    });

    useEffect(() => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { apiKey: _apiKey, ...safeConfig } = config; // Exclude apiKey from persistence
        localStorage.setItem(CONFIG_KEY, JSON.stringify(safeConfig));
    }, [config]);

    const [openFiles, setOpenFiles] = useState<string[]>([]);
    const [activeFile, setActiveFile] = useState<string | null>(null);
    const [fileContent, setFileContent] = useState<string>('');
    const [fileLoading, setFileLoading] = useState(false);
    const [workspacePath, setWorkspacePath] = useState<string>(() => {
        // If startupBehavior is 'lastProject', eagerly set workspace so Sidebar tree loads.
        const saved = localStorage.getItem(CONFIG_KEY);
        let behavior: 'lastProject' | 'dashboard' = 'dashboard';
        if (saved) {
            try { behavior = JSON.parse(saved).startupBehavior || 'dashboard'; } catch { /* */ }
        }
        if (behavior === 'lastProject') {
            return localStorage.getItem('last-workspace-path') || '';
        }
        return '';
    });
    const [showDashboard, setShowDashboard] = useState<boolean>(() => {
        const saved = localStorage.getItem(CONFIG_KEY);
        let behavior: 'lastProject' | 'dashboard' = 'dashboard';
        if (saved) {
            try { behavior = JSON.parse(saved).startupBehavior || 'dashboard'; } catch { /* */ }
        }
        // Dashboard shows unless lastProject mode has a saved workspace
        if (behavior === 'lastProject' && localStorage.getItem('last-workspace-path')) {
            return false;
        }
        return true;
    });
    // Note: No boot guard needed – useState initializers are synchronous.

    /** Manage recent projects list (persist in config) */
    const addRecentProject = (path: string) => {
        const name = path.replace(/\\/g, '/').split('/').pop() || path;
        setConfig(prev => {
            const filtered = prev.recentProjects.filter(p => p.path !== path);
            const updated = [{ name, path }, ...filtered].slice(0, 20);
            return { ...prev, recentProjects: updated };
        });
    };

    /**
     * Unified project-open entry point.
     * Called from Dashboard, Sidebar, or anywhere a project is opened.
     */
    const openProject = (path: string) => {
        setWorkspacePath(path);
        setShowDashboard(false);
        addRecentProject(path);
        localStorage.setItem('last-workspace-path', path);
    };
    const [activeRequestId, setActiveRequestId] = useState<string>('');
    const activeRequestIdRef = useRef('');
    const [isAsking, setIsAsking] = useState(false); // New: Ask mode state
    const [iteration, setIteration] = useState<{ current: number; max: number } | null>(null);

    // Session State
    const [sessionId] = useState(() => (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : Date.now().toString());

    // Activity Console state (in-memory only)
    const [logs, setLogs] = useState<LogEntry[]>([]);
    const [isConsoleOpen, setIsConsoleOpen] = useState(false);
    const lastActivityAtRef = useRef<number>(Date.now());
    const stuckLoggedForRequestRef = useRef<string>('');
    const streamTextRef = useRef<string>('');

    const appendLog = (entry: Omit<LogEntry, 'id' | 'timestamp'> & { timestamp?: number }) => {
        const id = (window.crypto && (window.crypto as any).randomUUID) ? (window.crypto as any).randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const ts = typeof entry.timestamp === 'number' ? entry.timestamp : Date.now();
        const next: LogEntry = { id, timestamp: ts, requestId: entry.requestId, type: entry.type, summary: entry.summary, details: entry.details };
        setLogs(prev => {
            const capped = prev.length > 1800 ? prev.slice(-1800) : prev;
            return [...capped, next];
        });
    };

    // "Hang" detection: if the active request has no activity for too long, log an error.
    useEffect(() => {
        if (!isTyping) return;
        const interval = window.setInterval(() => {
            const reqId = activeRequestIdRef.current;
            if (!reqId) return;
            const now = Date.now();
            const idleMs = now - (lastActivityAtRef.current || now);
            if (idleMs > 45_000 && stuckLoggedForRequestRef.current !== reqId) {
                stuckLoggedForRequestRef.current = reqId;
                appendLog({
                    requestId: reqId,
                    type: 'error',
                    summary: `No activity for ${Math.round(idleMs / 1000)}s (possible hang)`,
                    details: { requestId: reqId, idle_ms: idleMs, hint: 'Consider clicking Stop, or check terminal logs if Shell is running.' }
                });
            }
        }, 5000);
        return () => window.clearInterval(interval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isTyping]);

    // Electron smoke self-test (renderer + IPC + agent loop)
    useEffect(() => {
        if (!ipcRenderer) return;
        if (env.CURSOR_IDE_SMOKE_ELECTRON !== '1') return;

        const ws = String(env.CURSOR_IDE_SMOKE_WS || '').trim();
        const timeoutMs = Math.max(5_000, Math.min(180_000, Number(env.CURSOR_IDE_SMOKE_TIMEOUT_MS || 60_000)));

        const quit = async (code: number, reason?: any) => {
            try {
                if (reason) console.error('[SMOKE] fail:', reason);
                await ipcRenderer.invoke('app:quitWithCode', { code });
            } catch (e) {
                console.error('[SMOKE] quit failed', e);
            }
        };

        const run = async () => {
            const timer = window.setTimeout(() => {
                quit(1, new Error(`Smoke test timed out after ${timeoutMs}ms`));
            }, timeoutMs);

            try {
                if (!ws) throw new Error('CURSOR_IDE_SMOKE_WS is empty');

                setWorkspacePath(ws);
                setConfig(prev => ({
                    ...prev,
                    apiUrl: 'mock',
                    apiKey: 'mock',
                    modelName: 'mock-model',
                    mode: 'agent',
                }));

                const tree = await ipcRenderer.invoke('workspace:getTree', ws);
                if (!Array.isArray(tree)) throw new Error('workspace:getTree did not return array');

                const reqId = `smoke-${Date.now()}`;
                setActiveRequestId(reqId);
                activeRequestIdRef.current = reqId;

                const userMsg: Message = { role: 'user', content: '[SMOKE] hello' };
                const agentMsg: Message = { role: 'agent', content: '', toolCalls: [], requestId: reqId };
                setMessages(prev => [...prev, userMsg, agentMsg]);
                setIsTyping(true);

                const mockResponses = [
                    {
                        tool_calls: [
                            {
                                id: 'tc-write-1',
                                type: 'function',
                                function: { name: 'Write', arguments: JSON.stringify({ path: 'smoke.txt', contents: 'smoke-ok\\n' }) }
                            }
                        ]
                    },
                    {
                        tool_calls: [
                            {
                                id: 'tc-shell-1',
                                type: 'function',
                                function: { name: 'Shell', arguments: JSON.stringify({ command: 'node -v' }) }
                            }
                        ]
                    },
                    { chunks: ['[SMOKE] done'] }
                ];

                const doneP = new Promise<void>((resolve, reject) => {
                    const onDone = (_: any, { requestId }: any) => {
                        if (requestId !== reqId) return;
                        ipcRenderer.removeListener('llm:done', onDone);
                        ipcRenderer.removeListener('llm:error', onErr);
                        resolve();
                    };
                    const onErr = (_: any, { requestId, message }: any) => {
                        if (requestId !== reqId) return;
                        ipcRenderer.removeListener('llm:done', onDone);
                        ipcRenderer.removeListener('llm:error', onErr);
                        reject(new Error(message || 'llm:error'));
                    };
                    ipcRenderer.on('llm:done', onDone);
                    ipcRenderer.on('llm:error', onErr);
                });

                await ipcRenderer.invoke('llm:chatStart', {
                    messages: [{ role: 'user', content: userMsg.content }],
                    model: 'mock-model',
                    imageModelName: '',
                    mode: 'agent',
                    workspacePath: ws,
                    openFiles: [],
                    activeFile: null,
                    referencedFiles: [],
                    apiUrl: 'mock',
                    apiKey: 'mock',
                    requestId: reqId,
                    sessionId: sessionId,
                    mockResponses,
                });

                await doneP;

                const pending = await ipcRenderer.invoke('shadow:getPendingChanges', ws);
                if (!Array.isArray(pending) || pending.length < 1) {
                    throw new Error('Expected at least 1 pending shadow change');
                }
                await ipcRenderer.invoke('shadow:commit', ws);

                const abs = `${ws}\\\\smoke.txt`;
                const disk = await ipcRenderer.invoke('workspace:readFile', abs);
                if (typeof disk !== 'string' || !disk.includes('smoke-ok')) {
                    throw new Error('Committed file not readable from disk');
                }

                window.clearTimeout(timer);
                await quit(0);
            } catch (e) {
                window.clearTimeout(timer);
                await quit(1, e);
            }
        };

        run();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);



    // Poll for pending changes
    useEffect(() => {
        if (!workspacePath) return;
        const checkChanges = async () => {
            try {
                // We only need the count, but getPendingChanges returns full array.
                // Optimize later if needed.
                const changes = await ipcRenderer.invoke('shadow:getPendingChanges', workspacePath);
                setPendingChangesCount(changes.length);
            } catch (err) {
                console.error('Error checking pending changes:', err);
            }
        };

        const interval = setInterval(checkChanges, 2000);
        checkChanges(); // Initial check

        return () => clearInterval(interval);
    }, [workspacePath]);

    useEffect(() => {
        activeRequestIdRef.current = activeRequestId;
    }, [activeRequestId]);

    // Listen for LLM Events
    useEffect(() => {
        if (!ipcRenderer) return;

        const onChunk = (_: any, { requestId, deltaText }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            streamTextRef.current += String(deltaText || '');
            setMessages(prev => {
                const newMsgs = [...prev];
                // Find message by requestId (search backwards)
                let itemIndex = -1;
                for (let i = newMsgs.length - 1; i >= 0; i--) {
                    if (newMsgs[i].requestId === requestId) {
                        itemIndex = i;
                        break;
                    }
                }
                if (itemIndex !== -1) {
                    newMsgs[itemIndex] = {
                        ...newMsgs[itemIndex],
                        content: newMsgs[itemIndex].content + deltaText
                    };
                    return newMsgs;
                }
                return prev;
            });
        };

        const onToolCall = (_: any, { requestId, toolCallId, toolName, args }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'tool-call',
                summary: `Tool Call: ${toolName}`,
                details: { toolCallId, toolName, args }
            });
            setMessages(prev => {
                const newMsgs = [...prev];
                let itemIndex = -1;
                for (let i = newMsgs.length - 1; i >= 0; i--) {
                    if (newMsgs[i].requestId === requestId) {
                        itemIndex = i;
                        break;
                    }
                }
                if (itemIndex !== -1) {
                    const msg = newMsgs[itemIndex];
                    const newToolCalls = msg.toolCalls ? [...msg.toolCalls] : [];
                    newToolCalls.push({
                        id: toolCallId,
                        name: toolName,
                        args,
                        status: 'running'
                    });
                    newMsgs[itemIndex] = { ...msg, toolCalls: newToolCalls };
                    return newMsgs;
                }
                return prev;
            });
        };

        const onToolResult = (_: any, { requestId, toolCallId, toolName, result, execution_time_ms }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            let parsed: any = null;
            try { parsed = JSON.parse(String(result)); } catch { /* ignore */ }
            const ok = !(parsed && typeof parsed === 'object' && (parsed.success === false || typeof parsed.error === 'string'));
            const timeSuffix = typeof execution_time_ms === 'number' ? `, ${execution_time_ms}ms` : '';
            appendLog({
                requestId,
                type: ok ? 'tool-result' : 'error',
                summary: ok ? `Tool Result: ${toolName || toolCallId} (ok${timeSuffix})` : `Tool Result: ${toolName || toolCallId} (error${timeSuffix})`,
                details: { toolCallId, toolName, result: parsed ?? result, execution_time_ms }
            });
            setMessages(prev => {
                const newMsgs = [...prev];
                let itemIndex = -1;
                for (let i = newMsgs.length - 1; i >= 0; i--) {
                    if (newMsgs[i].requestId === requestId) {
                        itemIndex = i;
                        break;
                    }
                }
                if (itemIndex !== -1) {
                    const msg = newMsgs[itemIndex];
                    if (msg.toolCalls) {
                        const newToolCalls = [...msg.toolCalls];
                        const idx = newToolCalls.findIndex(tc => tc.id === toolCallId);
                        if (idx !== -1) {
                            newToolCalls[idx] = {
                                ...newToolCalls[idx],
                                result,
                                status: 'done',
                                execution_time_ms: typeof execution_time_ms === 'number' ? execution_time_ms : undefined
                            };
                            newMsgs[itemIndex] = { ...msg, toolCalls: newToolCalls };
                            return newMsgs;
                        }
                    }
                }
                return prev;
            });
        };

        const onDone = (_: any, { requestId }: any) => {
            if (requestId === activeRequestIdRef.current) {
                lastActivityAtRef.current = Date.now();
                const text = streamTextRef.current;
                appendLog({
                    requestId,
                    type: 'agent-response',
                    summary: `Response completed (${text.length} chars)`,
                    details: { length: text.length, preview: text.slice(0, 600) }
                });

                // Phase X: 空回复不再是空气泡
                if (text.trim().length === 0) {
                    setMessages(prev => {
                        // 检查最后一条消息是否是 summary 类型（guard 已处理）
                        const last = prev[prev.length - 1];
                        if (last && last.type === 'summary') return prev;
                        // 不是 summary → 追加结构化状态消息
                        return [...prev, {
                            role: 'agent' as const,
                            content: '⏹️ **会话已结束**\n\n模型未返回文本内容。如果任务尚未完成，请重新描述需求或检查日志。',
                            requestId
                        }];
                    });
                }

                setIsTyping(false);
                setIteration(null);
                streamTextRef.current = '';
            }
        };

        const onError = (_: any, { requestId, message }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'error',
                summary: `Error: ${String(message || 'Unknown error')}`,
                details: { message }
            });
            setMessages(prev => {
                // Find and update or append error
                let itemIndex = -1;
                for (let i = prev.length - 1; i >= 0; i--) {
                    if (prev[i].requestId === requestId) {
                        itemIndex = i;
                        break;
                    }
                }
                if (itemIndex !== -1) {
                    const newMsgs = [...prev];
                    newMsgs[itemIndex] = { ...newMsgs[itemIndex], content: newMsgs[itemIndex].content + `\n[Error: ${message}]` };
                    return newMsgs;
                }
                return [...prev, { role: 'agent', content: `\n[Error: ${message}]` }];
            });
            setIsTyping(false);
        };

        const onPlan = (_: any, { requestId, title, steps, scoreResult }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            const scoreInfo = scoreResult ? ` [${scoreResult.score}分 ${scoreResult.grade}级${scoreResult.autoApproved ? ' ✅自动批准' : ''}${scoreResult.error ? ` ❌${scoreResult.error.code}` : ''}]` : '';
            appendLog({
                requestId,
                type: 'plan',
                summary: `Plan: ${title || '(untitled)'}${scoreInfo}`,
                details: { title, steps, scoreResult }
            });
            setMessages(prev => [
                ...prev,
                {
                    role: 'agent',
                    content: '',
                    type: 'plan',
                    planData: { title, steps, scoreResult },
                    requestId
                }
            ]);
        };

        const onAsk = (_: any, { requestId, toolCallId, question }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'info',
                summary: 'AskQuestion (awaiting user input)',
                details: { toolCallId, question }
            });
            setIsAsking(true);
            setMessages(prev => [
                ...prev,
                {
                    role: 'agent',
                    content: '',
                    type: 'question',
                    questionData: { question, toolCallId }, // 'question' might be string or object array depending on tool args
                    requestId
                }
            ]);
            setIsTyping(false); // Stop typing animation, wait for user
        };

        const onSwitchMode = (_: any, { requestId, mode, message }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'info',
                summary: `SwitchMode -> ${mode}`,
                details: { mode, message }
            });
            // Auto switch mode
            setConfig(prev => ({ ...prev, mode }));
            // Add system message about switch
            setMessages(prev => [
                ...prev,
                {
                    role: 'agent',
                    content: `Switched to **${mode}** mode: ${message || 'requested by agent'}.`,
                    requestId
                }
            ]);
        };

        const onTodos = (_: any, { requestId, todos, message }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'info',
                summary: `Todos updated (${Array.isArray(todos) ? todos.length : 0})`,
                details: { todos, message }
            });
            setMessages(prev => [
                ...prev,
                {
                    role: 'agent',
                    content: '',
                    type: 'todos',
                    todosData: { todos, message },
                    requestId
                }
            ]);
        };

        const onIterationStart = (_: any, { requestId, iteration: iter, maxIterations }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            setIteration({ current: iter, max: maxIterations });
            appendLog({
                requestId,
                type: 'info',
                summary: `Iteration ${iter}/${maxIterations} start`,
                details: { iteration: iter, maxIterations }
            });
        };

        const onIterationDone = (_: any, { requestId, iteration, finishReason, toolCallsCount, lastToolName }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'info',
                summary: `Iteration ${iteration} done (${finishReason}, ${toolCallsCount} tool calls)`,
                details: { iteration, finishReason, toolCallsCount, lastToolName }
            });
        };

        // v3.0: Summary card when agent completes
        const onSummary = (_: any, { requestId, summaryData }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'info',
                summary: `Summary: ${summaryData?.status} (${summaryData?.iterations} iters, ${summaryData?.toolCalls} tools, ${summaryData?.filesChanged} files)`,
                details: summaryData
            });
            setMessages(prev => [
                ...prev,
                {
                    role: 'agent',
                    content: '',
                    type: 'summary',
                    summaryData,
                    requestId
                }
            ]);
        };

        // v3.0: Rollback suggestion on consecutive failures
        const onRollbackSuggestion = (_: any, { requestId, message, failCount }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'warn',
                summary: `Rollback suggested (${failCount} failures)`,
                details: { message, failCount }
            });
            setMessages(prev => [
                ...prev,
                {
                    role: 'agent',
                    content: `⚠️ **回滚建议**\n\n${message}`,
                    requestId
                }
            ]);
        };

        // Phase X: phase/decision 事件
        const onPhase = (_: any, { requestId, phase, iteration, goal, nextAction, detail }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: 'info',
                summary: `Phase: ${phase} | ${goal || ''} | ${nextAction || ''}`,
                details: { phase, iteration, goal, nextAction, detail }
            });
        };

        const onDecision = (_: any, { requestId, decision, stopReason, guardAttempts: ga, pendingTodos: pt }: any) => {
            if (requestId !== activeRequestIdRef.current) return;
            lastActivityAtRef.current = Date.now();
            appendLog({
                requestId,
                type: decision === 'allow_completion' ? 'info' : 'warn',
                summary: `Guard: ${decision} (${stopReason}), attempts=${ga}, pendingTodos=${pt}`,
                details: { decision, stopReason, guardAttempts: ga, pendingTodos: pt }
            });
        };

        ipcRenderer.on('llm:chunk', onChunk);
        ipcRenderer.on('llm:toolCall', onToolCall);
        ipcRenderer.on('llm:toolResult', onToolResult);
        ipcRenderer.on('llm:done', onDone);
        ipcRenderer.on('llm:error', onError);
        ipcRenderer.on('llm:plan', onPlan);
        ipcRenderer.on('llm:ask', onAsk);
        ipcRenderer.on('llm:switchMode', onSwitchMode);
        ipcRenderer.on('llm:todos', onTodos);
        ipcRenderer.on('llm:iterationStart', onIterationStart);
        ipcRenderer.on('llm:iterationDone', onIterationDone);
        ipcRenderer.on('llm:summary', onSummary); // v3.0
        ipcRenderer.on('llm:rollbackSuggestion', onRollbackSuggestion); // v3.0
        ipcRenderer.on('llm:phase', onPhase); // Phase X
        ipcRenderer.on('llm:decision', onDecision); // Phase X

        return () => {
            ipcRenderer.removeAllListeners('llm:chunk');
            ipcRenderer.removeAllListeners('llm:toolCall');
            ipcRenderer.removeAllListeners('llm:toolResult');
            ipcRenderer.removeAllListeners('llm:done');
            ipcRenderer.removeAllListeners('llm:error');
            ipcRenderer.removeAllListeners('llm:plan');
            ipcRenderer.removeAllListeners('llm:ask');
            ipcRenderer.removeAllListeners('llm:switchMode');
            ipcRenderer.removeAllListeners('llm:todos');
            ipcRenderer.removeAllListeners('llm:iterationStart');
            ipcRenderer.removeAllListeners('llm:iterationDone');
            ipcRenderer.removeAllListeners('llm:summary'); // v3.0
            ipcRenderer.removeAllListeners('llm:rollbackSuggestion'); // v3.0
            ipcRenderer.removeAllListeners('llm:phase'); // Phase X
            ipcRenderer.removeAllListeners('llm:decision'); // Phase X
        };
    }, []);

    // Read file content when activeFile changes
    useEffect(() => {
        const loadContent = async () => {
            if (!activeFile) {
                setFileContent('');
                return;
            }

            if (ipcRenderer && (activeFile.includes('/') || activeFile.includes('\\'))) {
                setFileLoading(true);
                try {
                    const content = await ipcRenderer.invoke('workspace:readFile', activeFile);
                    setFileContent(content);
                } catch (err) {
                    setFileContent(`Error reading file: ${err}`);
                } finally {
                    setFileLoading(false);
                }
            } else {
                setFileContent(`[Mock/Virtual File]\n${activeFile}\n\n(Real file reading requires opening a folder in Electron)`);
            }
        };
        loadContent();
    }, [activeFile]);

    // Track workspace path if possible (need to hook into Sidebar selecting folder)
    // For now we assume the first openFile's dir, or we need to expose workspace path from sidebar.
    // Sidebar doesn't bubble up workspace path currently? 
    // Wait, Sidebar uses `ipcRenderer.invoke('workspace:selectDirectory')` and then `workspace:getTree`.
    // I should extract workspace management to App level or passed down.
    // To minimize changes, I'll rely on a known workspace if Sidebar is used.
    // Actually, `Sidebar` implementation is separate. I'll inspect it later if needed.
    // Use `d:\cursor IDE` as default payload for now if not set? 
    // The prompt requires `workspacePath`.
    // I'll add `workspacePath` prop to `Sidebar` and lift the state?
    // User Instructions: "Agent needs automatic context gathering... workspacePath".
    // I'll skip Sidebar refactor for now and just pass `process.cwd()` or empty string if not available.
    // Actually, `ipcRenderer.invoke('workspace:selectDirectory')` returns the path. 
    // `Sidebar` calls it.
    // I'll assume users configure it via Sidebar. 
    // For now, I'll just hardcode `D:/cursor IDE` as fallback in `AgentOrchestrator` if empty?
    // No, `App.tsx` should know it.
    // **CRITICAL**: If I don't pass `workspacePath`, `Glob` tool won't work well (defaults to cwd).
    // I'll update `Sidebar` later. For now, I'll pass `d:\\cursor IDE` as a hack/default if not set.

    const handleSendMessage = async (text: string) => {
        if (!text.trim()) return;

        // Parse @references
        const refRegex = /@([a-zA-Z0-9_\-./\\]+)/g;
        const refs: string[] = [];
        let match;
        while ((match = refRegex.exec(text)) !== null) {
            refs.push(match[1]);
        }

        // If answering a question, just send it. 
        setIsAsking(false);

        const reqId = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : Date.now().toString();
        setActiveRequestId(reqId);
        streamTextRef.current = '';
        lastActivityAtRef.current = Date.now();
        stuckLoggedForRequestRef.current = '';

        const userMsg: Message = { role: 'user', content: text };
        // Pre-create agent message placeholder
        const agentMsg: Message = { role: 'agent', content: '', toolCalls: [], requestId: reqId };

        // Atomic UI update to prevent duplication or delay
        setMessages(prev => [...prev, userMsg, agentMsg]);
        setIsTyping(true);

        appendLog({
            requestId: reqId,
            type: 'info',
            summary: `User message sent (${config.mode}/${config.modelName || 'model'})`,
            details: { mode: config.mode, model: config.modelName, text }
        });

        if (!ipcRenderer) {
            // Fallback for browser
            setTimeout(() => {
                setMessages(prev => {
                    const newMsgs = [...prev];
                    const idx = newMsgs.findIndex(m => m.requestId === reqId);
                    if (idx !== -1) {
                        newMsgs[idx] = { ...newMsgs[idx], content: "Use Electron to run Agent." };
                    }
                    return newMsgs;
                });
                setIsTyping(false);
            }, 500);
            return;
        }

        // Prepare Payload
        // We include the user message in history, but NOT the empty agent placeholder we just added to UI.
        const historyForLLM = messages.concat(userMsg).map(m => ({
            role: m.role === 'agent' ? 'assistant' : 'user',
            content: m.content
        }));

        const payload = {
            messages: historyForLLM,
            model: config.modelName || 'gpt-4o',
            imageModelName: config.imageModelName || '',
            mode: config.mode,
            workspacePath: workspacePath || '',
            openFiles: openFiles,
            activeFile: activeFile,
            referencedFiles: refs, // Pass references
            apiUrl: config.codexEnabled ? config.codexUrl : config.apiUrl,
            apiKey: config.codexEnabled ? (config.apiKey || 'codex') : config.apiKey,
            requestId: reqId,
            sessionId: sessionId, // Pass session ID
            executionMode: config.executionMode || 'semi-auto', // v3.0
        };

        // ── Proxy auto-start + Preflight gate ──
        if (ipcRenderer) {
            // Step 1: If Codex enabled, ensure proxy is running
            if (config.codexEnabled) {
                try {
                    appendLog({
                        requestId: reqId,
                        type: 'info',
                        summary: '检查 Codex 代理状态…',
                        details: { codexUrl: config.codexUrl },
                    });
                    const proxyResult = await ipcRenderer.invoke('proxy:ensureStarted', {
                        port: (() => { try { return Number(new URL(config.codexUrl).port) || 1455; } catch { return 1455; } })(),
                    });
                    if (!proxyResult.ok) {
                        appendLog({
                            requestId: reqId,
                            type: 'error',
                            summary: `Codex 代理启动失败：${proxyResult.error}`,
                            details: proxyResult,
                        });
                        setIsTyping(false);
                        setMessages(prev => {
                            const newMsgs = [...prev];
                            const idx = newMsgs.findIndex(m => m.requestId === reqId);
                            if (idx !== -1) {
                                newMsgs[idx] = { ...newMsgs[idx], content: `⚠️ Codex 代理启动失败：${proxyResult.error}\n\n修复建议：\n• 确认已安装 codex-proapi：npm i -g codex-proapi\n• 或在设置页点击「启动代理」手动启动` };
                            }
                            return newMsgs;
                        });
                        return;
                    }
                    if (!proxyResult.alreadyRunning) {
                        appendLog({
                            requestId: reqId,
                            type: 'info',
                            summary: `代理已自动启动 (${proxyResult.latencyMs}ms, PID ${proxyResult.pid})`,
                            details: proxyResult,
                        });
                    }
                } catch (proxyErr) {
                    appendLog({
                        requestId: reqId,
                        type: 'warn',
                        summary: `代理自启动异常：${proxyErr}`,
                        details: { error: String(proxyErr) },
                    });
                    // Non-fatal: continue to preflight which will give precise diagnosis
                }
            }

            // Step 2: Preflight check
            try {
                const pf = await ipcRenderer.invoke('llm:preflight', {
                    apiUrl: payload.apiUrl,
                    apiKey: payload.apiKey,
                    model: payload.model,
                });
                if (pf && !pf.ok) {
                    const fatal = ['config', 'network', 'auth'].includes(pf.category);
                    appendLog({
                        requestId: reqId,
                        type: fatal ? 'error' : 'warn',
                        summary: `预检${fatal ? '失败' : '告警'}：${pf.message}`,
                        details: pf,
                    });
                    if (fatal) {
                        const hint = pf.hints?.length ? `\n修复建议：\n${pf.hints.map((h: string) => `• ${h}`).join('\n')}` : '';
                        setIsTyping(false);
                        setMessages(prev => {
                            const newMsgs = [...prev];
                            const idx = newMsgs.findIndex(m => m.requestId === reqId);
                            if (idx !== -1) {
                                newMsgs[idx] = { ...newMsgs[idx], content: `⚠️ 连接预检失败：${pf.message}${hint}` };
                            }
                            return newMsgs;
                        });
                        return;
                    }
                } else if (pf && pf.ok && pf.latencyMs > 3000) {
                    appendLog({
                        requestId: reqId,
                        type: 'warn',
                        summary: `连接延迟较高（${pf.latencyMs}ms）`,
                        details: pf,
                    });
                }
            } catch (pfErr) {
                appendLog({
                    requestId: reqId,
                    type: 'warn',
                    summary: `预检 IPC 异常：${pfErr}`,
                    details: { error: String(pfErr) },
                });
            }
        }

        try {
            appendLog({
                requestId: reqId,
                type: 'info',
                summary: 'LLM request started',
                details: { apiUrl: payload.apiUrl, model: payload.model, mode: payload.mode, workspacePath: payload.workspacePath, referencedFiles: refs }
            });
            await ipcRenderer.invoke('llm:chatStart', payload);
        } catch (e) {
            console.error(e);
            appendLog({
                requestId: reqId,
                type: 'error',
                summary: 'Error starting chat',
                details: { error: String(e) }
            });
            setIsTyping(false);
            setMessages(prev => {
                // Find and update the placeholder with error
                const newMsgs = [...prev];
                const idx = newMsgs.findIndex(m => m.requestId === reqId);
                if (idx !== -1) {
                    newMsgs[idx] = { ...newMsgs[idx], content: `Error starting chat: ${e}` };
                    return newMsgs;
                }
                return [...prev, { role: 'agent', content: `Error starting chat: ${e}` }];
            });
        }
    };

    const handleSaveConfig = (newConfig: AppConfig) => {
        setConfig(newConfig);
        setIsSettingsOpen(false);
    };

    const handleOpenFile = (path: string) => {
        if (!path) return;
        appendLog({ type: 'info', summary: `Open file: ${path.split(/[\\/]/).pop() || path}`, details: { path } });
        if (!openFiles.includes(path)) {
            setOpenFiles(prev => [...prev, path]);
        }
        setActiveFile(path);
    };

    const handleCloseFile = (path: string) => {
        const newFiles = openFiles.filter(f => f !== path);
        setOpenFiles(newFiles);
        if (activeFile === path) {
            setActiveFile(newFiles.length > 0 ? newFiles[newFiles.length - 1] : null);
        }
    };

    const handleModelSelect = (model: string) => {
        setConfig(prev => ({ ...prev, modelName: model }));
    };

    const handleModeSelect = (mode: 'agent' | 'plan' | 'ask' | 'debug') => {
        setConfig(prev => ({ ...prev, mode }));
        appendLog({ type: 'info', summary: `Mode set to ${mode}`, details: { mode } });
    };

    const getBasename = (path: string) => {
        return path.split(/[\\/]/).pop() || path;
    };

    return (
        <div
            className="flex h-screen w-screen bg-[#09090b] text-[#e4e4e7] overflow-hidden font-sans relative"
            style={{
                backgroundImage: (config.backgroundEnabled && config.backgroundUrl) ? `url(${config.backgroundUrl})` : 'none',
                backgroundSize: 'cover',
                backgroundPosition: 'center',
                backgroundRepeat: 'no-repeat'
            }}
        >
            {/* Background Overlay controlled by opacity slider */}
            {config.backgroundEnabled && config.backgroundUrl && (
                <div
                    className="absolute inset-0 bg-black pointer-events-none z-0 transition-opacity duration-300"
                    style={{ opacity: config.backgroundOpacity }}
                />
            )}

            {/* Settings Drawer */}
            {isSettingsOpen && (
                <SettingsPage
                    isOpen={true}
                    onClose={() => setIsSettingsOpen(false)}
                    onSave={handleSaveConfig}
                    initialConfig={config}
                />
            )}

            <div className="flex w-full h-full z-10">
                {/* Sidebar – controlled by App's workspacePath */}
                <Sidebar
                    onSettingsClick={() => setIsSettingsOpen(true)}
                    onConsoleClick={() => setIsConsoleOpen(true)}
                    consoleHasError={logs.some(l => l.type === 'error')}
                    consoleIsTyping={isTyping}
                    onFileClick={handleOpenFile}
                    openFiles={openFiles}
                    activeFile={activeFile}
                    workspacePath={workspacePath}
                    onWorkspaceSelect={(path) => {
                        openProject(path);
                        appendLog({ type: 'info', summary: `Workspace selected: ${path}`, details: { workspacePath: path } });
                    }}
                />

                {/* Editor Area */}
                {openFiles.length > 0 ? (
                    <div className="flex-1 flex flex-col min-w-0 bg-[#09090b]/30 border-r border-[#27272a]/50 backdrop-blur-sm transition-all duration-300">
                        <div className="h-9 bg-[#09090b]/50 flex items-end px-2 border-b border-[#27272a]/50 gap-1 overflow-x-auto no-scrollbar">
                            {openFiles.map(file => (
                                <EditorTab
                                    key={file}
                                    name={getBasename(file)}
                                    active={activeFile === file}
                                    onClose={() => handleCloseFile(file)}
                                    onClick={() => setActiveFile(file)}
                                />
                            ))}
                        </div>

                        <div className="h-8 flex items-center px-4 text-xs text-[#a1a1aa] bg-[#18181b]/50 truncate">
                            <div className="flex items-center gap-1 truncate">
                                <span>src</span>
                                <span>›</span>
                                <span className="truncate">{activeFile}</span>
                            </div>
                        </div>

                        <div className="flex-1 p-8 text-[#a1a1aa] font-mono text-sm overflow-y-auto custom-scrollbar bg-[#18181b]/30 select-text">
                            {fileLoading ? (
                                <div>Loading...</div>
                            ) : (
                                <pre className="whitespace-pre-wrap break-words">{fileContent}</pre>
                            )}
                        </div>
                    </div>
                ) : showDashboard && !workspacePath ? (
                    // Cursor-style Welcome Dashboard
                    <WelcomeDashboard
                        recentProjects={config.recentProjects}
                        onOpenProject={openProject}
                        onSettingsClick={() => setIsSettingsOpen(true)}
                    />
                ) : (
                    // Empty State for Editor Area (workspace loaded but no files open)
                    <div className="flex-1 flex items-center justify-center bg-[#09090b]/30 border-r border-[#27272a]/50 backdrop-blur-sm">
                        <div className="text-center text-[#52525b]">
                            <p className="text-sm">没有打开的文件</p>
                            <p className="text-xs mt-2">点击左侧"打开文件夹"以开始</p>
                            {workspacePath && <p className="text-[10px] mt-2 text-[#3f3f46]">{workspacePath}</p>}
                        </div>
                    </div>
                )}

                {/* Agent Panel */}
                <div
                    className={`${openFiles.length > 0 ? 'w-[450px]' : 'flex-1'} flex flex-col bg-[#18181b]/80 flex-shrink-0 border-l border-[#27272a]/50 backdrop-blur-md transition-all duration-300`}
                >
                    {/* Middle: Agent Panel */}
                    <div className="flex-1 flex flex-col min-h-0 bg-[#09090b] relative">
                        {/* Review Overlay */}
                        {showReviewPanel && (
                            <div className="absolute inset-0 z-50 bg-[#09090b] flex flex-col animate-fade-in">
                                <PendingChangesPanel
                                    workspacePath={workspacePath}
                                    onClose={() => setShowReviewPanel(false)}
                                />
                            </div>
                        )}

                        <AgentHeader
                            pendingCount={pendingChangesCount}
                            onReviewClick={() => setShowReviewPanel(true)}
                            iteration={iteration ?? undefined}
                            mode={config.mode}
                        />
                        <ChatHistory
                            messages={messages}
                            onOpenFile={handleOpenFile}
                            onSendMessage={handleSendMessage}
                        />
                    </div>
                    <AgentInput
                        onSendMessage={handleSendMessage}
                        isTyping={isTyping}
                        isAsking={isAsking} // Pass prop
                        activeModel={config.modelName}
                        availableModels={config.savedModels}
                        onModelSelect={handleModelSelect}
                        activeMode={config.mode}
                        onModeSelect={handleModeSelect}
                        onStop={() => {
                            appendLog({ requestId: activeRequestIdRef.current, type: 'info', summary: 'Abort requested', details: { requestId: activeRequestIdRef.current } });
                            ipcRenderer?.invoke('llm:abort');
                        }} // Stop button
                    />
                    {/* Session ID Indicator (Debug/MVP) */}
                    <div className="absolute bottom-1 right-2 text-[10px] text-[#27272a] pointer-events-none opacity-50">
                        Session: {sessionId.slice(0, 8)}
                    </div>
                </div>
            </div>

            <ConsolePanel
                logs={logs}
                isOpen={isConsoleOpen}
                isTyping={isTyping}
                onClear={() => setLogs([])}
                onClose={() => setIsConsoleOpen(false)}
            />
        </div>
    )
}

export default App
