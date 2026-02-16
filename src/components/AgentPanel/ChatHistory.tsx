import { useRef, useEffect, useState } from 'react';
import {
    Copy, Check, ChevronDown, ChevronRight, Terminal, Loader2, Map,
    MessageCircleQuestion, ListTodo, FileText, Search, Globe, Plug,
    GitBranch, Sparkles, ImageIcon, Clock
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import remarkGfm from 'remark-gfm';
import type { Message, ToolCall, PlanScoreResult } from '../../types';
import ScoreBar from '../ScoreBar';
import SummaryCard from '../SummaryCard';

interface ChatHistoryProps {
    messages: Message[];
    onOpenFile?: (filename: string) => void;
    onSendMessage?: (text: string) => void;
}

// ─── Tool icon/color mapping ───────────────────────────────────────
const TOOL_THEME: Record<string, { icon: any; color: string; bg: string }> = {
    Read: { icon: FileText, color: 'text-purple-400', bg: 'bg-purple-500/10' },
    Write: { icon: FileText, color: 'text-purple-400', bg: 'bg-purple-500/10' },
    StrReplace: { icon: FileText, color: 'text-purple-400', bg: 'bg-purple-500/10' },
    Delete: { icon: FileText, color: 'text-red-400', bg: 'bg-red-500/10' },
    Glob: { icon: FileText, color: 'text-purple-400', bg: 'bg-purple-500/10' },
    Grep: { icon: Search, color: 'text-blue-400', bg: 'bg-blue-500/10' },
    SemanticSearch: { icon: Search, color: 'text-blue-400', bg: 'bg-blue-500/10' },
    Shell: { icon: Terminal, color: 'text-orange-400', bg: 'bg-orange-500/10' },
    WebSearch: { icon: Globe, color: 'text-cyan-400', bg: 'bg-cyan-500/10' },
    WebFetch: { icon: Globe, color: 'text-cyan-400', bg: 'bg-cyan-500/10' },
    ListMcpResources: { icon: Plug, color: 'text-[#a1a1aa]', bg: 'bg-[#27272a]/50' },
    FetchMcpResource: { icon: Plug, color: 'text-[#a1a1aa]', bg: 'bg-[#27272a]/50' },
    Task: { icon: GitBranch, color: 'text-green-400', bg: 'bg-green-500/10' },
    GenerateImage: { icon: ImageIcon, color: 'text-pink-400', bg: 'bg-pink-500/10' },
    EditNotebook: { icon: FileText, color: 'text-amber-400', bg: 'bg-amber-500/10' },
    Think: { icon: Sparkles, color: 'text-indigo-400', bg: 'bg-indigo-500/10' },
};
const DEFAULT_THEME = { icon: Sparkles, color: 'text-yellow-400', bg: 'bg-yellow-500/10' };

function getToolTheme(name: string) {
    return TOOL_THEME[name] || DEFAULT_THEME;
}

/** Summarize tool args into a short label for the collapsed header */
function argsSummary(name: string, args: any): string {
    if (!args || typeof args !== 'object') return '';
    if (name === 'Read' || name === 'Write' || name === 'Delete') {
        const p = args.file_path || args.filePath || args.path || '';
        if (p) {
            const parts = String(p).replace(/\\/g, '/').split('/');
            return parts[parts.length - 1] || '';
        }
    }
    if (name === 'Glob') return args.pattern || '';
    if (name === 'Grep' || name === 'SemanticSearch') return args.pattern || args.query || '';
    if (name === 'Shell') return args.command ? String(args.command).slice(0, 40) : '';
    if (name === 'StrReplace') {
        const p = args.file_path || args.path || '';
        const parts = String(p).replace(/\\/g, '/').split('/');
        return parts[parts.length - 1] || '';
    }
    if (name === 'WebSearch') return args.search_term || args.query || '';
    if (name === 'WebFetch') return args.url ? String(args.url).slice(0, 40) : '';
    if (name === 'Task') return args.description || '';
    if (name === 'GenerateImage') return args.prompt ? String(args.prompt).slice(0, 30) : '';
    return '';
}

/** Sanitize tool args for display — strip large content fields */
function sanitizeArgsForDisplay(name: string, args: any): any {
    if (!args || typeof args !== 'object') return args;

    if (name === 'Write') {
        const contents = String(args.contents || '');
        const lines = contents.split('\n').length;
        const bytes = contents.length;
        return { path: args.path, _摘要: `${lines} 行, ${bytes} 字节` };
    }

    if (name === 'StrReplace') {
        const oldStr = String(args.old_string || '');
        const newStr = String(args.new_string || '');
        return {
            path: args.path,
            old_string: oldStr.length > 200 ? oldStr.slice(0, 200) + '…' : oldStr,
            new_string: newStr.length > 200 ? newStr.slice(0, 200) + '…' : newStr,
            ...(args.replace_all != null ? { replace_all: args.replace_all } : {}),
        };
    }

    // Generic: truncate any string value > 500 chars
    const sanitized: Record<string, any> = {};
    for (const [k, v] of Object.entries(args)) {
        if (typeof v === 'string' && v.length > 500) {
            sanitized[k] = v.slice(0, 500) + `… (${v.length} chars)`;
        } else {
            sanitized[k] = v;
        }
    }
    return sanitized;
}

// ─── ToolCallItem ──────────────────────────────────────────────────
const ToolCallItem = ({ tool, onOpenFile }: { tool: ToolCall; onOpenFile?: (filename: string) => void }) => {
    const [expanded, setExpanded] = useState(tool.status !== 'done');

    useEffect(() => {
        if (tool.status === 'running') setExpanded(true);
    }, [tool.status]);

    const theme = getToolTheme(tool.name);
    const Icon = theme.icon;
    const summary = argsSummary(tool.name, tool.args);
    const timeMs = tool.execution_time_ms;

    const renderResult = () => {
        if (!tool.result) return null;

        let isJson = false;
        let structured: any = null;

        try {
            structured = JSON.parse(tool.result);
            if (structured && typeof structured === 'object') isJson = true;
        } catch { /* ignore */ }

        if (isJson && structured) {
            if (structured.success === true) {
                return (
                    <div className="space-y-2">
                        <div className="flex items-center gap-2 text-green-400">
                            <Check className="w-3 h-3" />
                            <span>Success</span>
                        </div>
                        {structured.message && <div className="text-xs">{structured.message}</div>}

                        {/* Terminal Log */}
                        {(tool.name === 'Shell' && structured.terminal_file) && (
                            <div className="bg-[#1f1f22] p-2 rounded border border-[#27272a] mt-2">
                                <div className="text-xs text-[#a1a1aa] mb-1">
                                    {structured.backgrounded ? 'Process Backgrounded' : 'Terminal Log'}
                                    {structured.pid ? ` (PID: ${structured.pid})` : ''}
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        className="text-xs font-mono text-blue-400 truncate hover:underline"
                                        title={structured.terminal_file}
                                        onClick={() => onOpenFile?.(structured.terminal_file)}
                                    >
                                        {structured.terminal_file}
                                    </button>
                                    <button
                                        className="text-[10px] px-2 py-1 rounded border border-[#3f3f46] text-[#a1a1aa] hover:bg-[#27272a]"
                                        onClick={() => onOpenFile?.(structured.terminal_file)}
                                    >
                                        Open
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* WebSearch results */}
                        {tool.name === 'WebSearch' && structured.results && Array.isArray(structured.results) && (
                            <div className="space-y-2">
                                {structured.results.map((r: any, i: number) => (
                                    <div key={i} className="bg-[#1f1f22] p-2 rounded border border-[#27272a]">
                                        <div className="text-blue-400 font-medium truncate"><a href={r.url} target="_blank">{r.title}</a></div>
                                        <div className="text-[#a1a1aa] mt-1 line-clamp-2">{r.snippet}</div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Task (Subagent) */}
                        {tool.name === 'Task' && structured.output && typeof structured.output === 'object' && (
                            <div className="space-y-2">
                                <div className="text-xs text-[#a1a1aa]">
                                    Task: <span className="font-mono">{structured.output.task_id || structured.output.resume || 'unknown'}</span>
                                    {typeof structured.output.subagent_type === 'string' && (
                                        <span> · {structured.output.subagent_type}</span>
                                    )}
                                    {structured.output.readonly === true && <span> · readonly</span>}
                                </div>
                                {structured.output.artifact_path && (
                                    <div className="text-[10px] text-[#a1a1aa]">
                                        Report:{' '}
                                        <button
                                            className="font-mono text-blue-400 hover:underline"
                                            onClick={() => onOpenFile?.(String(structured.output.artifact_path))}
                                        >
                                            {String(structured.output.artifact_path)}
                                        </button>
                                    </div>
                                )}
                                {structured.output.summary && (
                                    <pre className="text-[#e4e4e7] whitespace-pre-wrap break-words bg-[#18181b] p-2 rounded max-h-60 overflow-y-auto custom-scrollbar text-[10px]">
                                        {structured.output.summary}
                                    </pre>
                                )}
                                {Array.isArray(structured.output.key_findings) && structured.output.key_findings.length > 0 && (
                                    <div className="text-[10px] text-[#a1a1aa]">
                                        Key findings:
                                        <ul className="list-disc pl-4 mt-1 space-y-1">
                                            {structured.output.key_findings.slice(0, 10).map((f: any, i: number) => (
                                                <li key={i} className="font-mono text-[#a1a1aa]">
                                                    <button className="hover:underline" onClick={() => onOpenFile?.(String(f))}>
                                                        {String(f)}
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                                {Array.isArray(structured.output.next_actions) && structured.output.next_actions.length > 0 && (
                                    <div className="text-[10px] text-[#a1a1aa]">
                                        Next actions:
                                        <ul className="list-disc pl-4 mt-1 space-y-1">
                                            {structured.output.next_actions.slice(0, 10).map((a: any, i: number) => (
                                                <li key={i}>{String(a)}</li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Standard Output (truncate Read tool output) */}
                        {(structured.stdout || structured.output || structured.result || structured.markdown) && (() => {
                            const rawText: string = structured.stdout
                                || (typeof structured.output === 'string' ? structured.output : null)
                                || (typeof structured.markdown === 'string' ? structured.markdown : null)
                                || JSON.stringify(structured.output || structured.result || structured.markdown, null, 2);

                            // Read tool: truncate long file content
                            if (tool.name === 'Read' && typeof rawText === 'string') {
                                const lines = rawText.split('\n');
                                if (lines.length > 20) {
                                    const preview = lines.slice(0, 10).join('\n');
                                    return (
                                        <div>
                                            <pre className="text-[#a1a1aa] whitespace-pre-wrap break-all bg-[#18181b] p-2 rounded text-[10px]">
                                                {preview}
                                            </pre>
                                            <div className="text-[10px] text-[#71717a] mt-1 px-2">
                                                ... 已省略 {lines.length - 10} 行（共 {lines.length} 行）
                                            </div>
                                        </div>
                                    );
                                }
                            }

                            return (
                                <pre className="text-[#a1a1aa] whitespace-pre-wrap break-all bg-[#18181b] p-2 rounded max-h-60 overflow-y-auto custom-scrollbar text-[10px]">
                                    {rawText}
                                </pre>
                            );
                        })()}

                        {/* StrReplace Diff Preview (Module 7) */}
                        {tool.name === 'StrReplace' && tool.args?.old_string && tool.args?.new_string && (
                            <div className="bg-[#1f1f22] p-2 rounded border border-[#27272a] mt-2 font-mono text-[10px] max-h-48 overflow-y-auto custom-scrollbar">
                                <div className="text-[#a1a1aa] mb-1 text-[9px]">Diff Preview</div>
                                {String(tool.args.old_string).split('\n').map((line: string, i: number) => (
                                    <div key={`old-${i}`} className="text-red-400/80 whitespace-pre-wrap break-all">
                                        <span className="select-none text-red-500/50 mr-1">−</span>{line}
                                    </div>
                                ))}
                                {String(tool.args.new_string).split('\n').map((line: string, i: number) => (
                                    <div key={`new-${i}`} className="text-green-400/80 whitespace-pre-wrap break-all">
                                        <span className="select-none text-green-500/50 mr-1">+</span>{line}
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Metadata/Preview */}
                        {structured.previewPath && (
                            <div className="mt-2">
                                <img src={`file://${structured.previewPath}`} alt="Preview" className="max-w-full h-auto rounded border border-[#27272a]" />
                            </div>
                        )}
                    </div>
                );
            }
            if (structured.success === false || structured.error) {
                return (
                    <div className="space-y-2 text-red-400">
                        <div>Error: {structured.error || 'Unknown error'}</div>
                        {structured.stderr && <pre className="text-[#a1a1aa] whitespace-pre-wrap break-all bg-[#18181b] p-2 rounded">{structured.stderr}</pre>}
                    </div>
                );
            }
            // Generic JSON
            return (
                <pre className="text-[#a1a1aa] whitespace-pre-wrap break-all bg-[#18181b] p-2 rounded max-h-60 overflow-y-auto custom-scrollbar text-[10px]">
                    {JSON.stringify(structured, null, 2)}
                </pre>
            );
        }

        // Fallback text
        return (
            <pre className="text-[#a1a1aa] whitespace-pre-wrap break-all bg-[#18181b] p-2 rounded max-h-60 overflow-y-auto custom-scrollbar text-[10px]">
                {tool.result}
            </pre>
        );
    };

    return (
        <div className={`border border-[#27272a] rounded-md overflow-hidden text-xs my-2 ${theme.bg}`}>
            <div
                className="flex items-center justify-between px-3 py-2 bg-[#18181b]/80 cursor-pointer hover:bg-[#27272a]/80 transition-colors"
                onClick={() => setExpanded(!expanded)}
            >
                <div className="flex items-center gap-2 min-w-0">
                    {expanded ? <ChevronDown className="w-3 h-3 text-[#a1a1aa] flex-shrink-0" /> : <ChevronRight className="w-3 h-3 text-[#a1a1aa] flex-shrink-0" />}
                    <Icon className={`w-3.5 h-3.5 flex-shrink-0 ${theme.color}`} />
                    <span className="font-mono font-medium text-[#e4e4e7]">{tool.name}</span>
                    {/* Collapsed summary */}
                    {!expanded && summary && (
                        <span className="text-[#71717a] truncate text-[10px] ml-1 max-w-[200px]">{summary}</span>
                    )}
                </div>
                <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                    {/* Execution time badge */}
                    {typeof timeMs === 'number' && tool.status === 'done' && (
                        <span className="flex items-center gap-1 text-[10px] text-[#71717a] bg-[#27272a]/60 px-1.5 py-0.5 rounded font-mono">
                            <Clock className="w-2.5 h-2.5" />
                            {timeMs < 1000 ? `${timeMs}ms` : `${(timeMs / 1000).toFixed(1)}s`}
                        </span>
                    )}
                    {tool.status === 'running' && <Loader2 className="w-3.5 h-3.5 animate-spin text-yellow-500" />}
                    {tool.status === 'done' && <Check className="w-3.5 h-3.5 text-green-500" />}
                    {tool.status === 'error' && <span className="text-red-500 text-[10px] font-medium">Error</span>}
                </div>
            </div>

            {expanded && (
                <div className="p-3 border-t border-[#27272a]/50 space-y-2 font-mono bg-[#09090b]/50">
                    <div>
                        <div className="text-[#52525b] mb-1">Arguments:</div>
                        <pre className="text-[#a1a1aa] whitespace-pre-wrap break-all bg-[#18181b] p-2 rounded text-[10px]">
                            {JSON.stringify(sanitizeArgsForDisplay(tool.name, tool.args), null, 2)}
                        </pre>
                    </div>
                    <div>
                        <div className="text-[#52525b] mb-1">Result:</div>
                        {renderResult()}
                    </div>
                </div>
            )}
        </div>
    );
};

// ─── PlanCard ──────────────────────────────────────────────────────
const PlanCard = ({ title, steps, scoreResult, onApprove }: { title: string; steps: string[]; scoreResult?: PlanScoreResult; onApprove?: (approved: boolean) => void }) => {
    const [approved, setApproved] = useState<boolean | null>(null);

    const handleApprove = () => {
        setApproved(true);
        onApprove?.(true);
    };
    const handleReject = () => {
        setApproved(false);
        onApprove?.(false);
    };

    return (
        <div className="border border-blue-500/30 rounded-lg bg-blue-500/5 overflow-hidden my-4 animate-fade-in">
            <div className="px-4 py-3 bg-blue-500/10 border-b border-blue-500/20 flex items-center gap-2">
                <Map className="w-4 h-4 text-blue-400" />
                <h3 className="text-sm font-medium text-blue-100">{title}</h3>
            </div>
            <div className="p-4">
                <ul className="space-y-2">
                    {steps.map((step, idx) => (
                        <li key={idx} className="flex items-start gap-3 text-sm text-[#e4e4e7]">
                            <span className="flex-shrink-0 w-5 h-5 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-mono">
                                {idx + 1}
                            </span>
                            <span className="leading-5 pt-0.5">{step}</span>
                        </li>
                    ))}
                </ul>

                {/* v3.0: Plan Score */}
                {scoreResult && <ScoreBar scoreResult={scoreResult} />}

                {/* Approve / Reject */}
                <div className="flex items-center gap-3 mt-4 pt-3 border-t border-blue-500/15">
                    {approved === true ? (
                        <div className="flex items-center gap-2 text-green-400 text-xs font-medium">
                            <Check className="w-3.5 h-3.5" />
                            已批准
                        </div>
                    ) : approved === false ? (
                        <div className="flex items-center gap-2 text-red-400 text-xs font-medium">
                            已拒绝
                        </div>
                    ) : (
                        <>
                            <button
                                onClick={handleApprove}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-green-500/10 hover:bg-green-500/20 text-green-400 rounded-md text-xs transition-colors font-medium border border-green-500/20"
                            >
                                <Check className="w-3 h-3" />
                                Approve
                            </button>
                            <button
                                onClick={handleReject}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-md text-xs transition-colors font-medium border border-red-500/20"
                            >
                                Reject
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

// ─── TodosCard ─────────────────────────────────────────────────────
const todoBadge = (status: string) => {
    switch (status) {
        case 'completed': return 'bg-green-500/15 text-green-400 border-green-500/30';
        case 'in_progress': return 'bg-blue-500/15 text-blue-400 border-blue-500/30 animate-pulse';
        case 'error': return 'bg-red-500/15 text-red-400 border-red-500/30';
        default: return 'bg-[#27272a]/50 text-[#a1a1aa] border-[#3f3f46]';
    }
};

const TodosCard = ({ todos, message }: { todos: any[]; message?: string }) => {
    return (
        <div className="border border-emerald-500/30 rounded-lg bg-emerald-500/5 overflow-hidden my-4 animate-fade-in">
            <div className="px-4 py-3 bg-emerald-500/10 border-b border-emerald-500/20 flex items-center gap-2">
                <ListTodo className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-medium text-emerald-100">Todos</h3>
            </div>
            <div className="p-4 space-y-2">
                {message && <div className="text-xs text-[#a1a1aa]">{message}</div>}
                <div className="space-y-1.5">
                    {(todos || []).map((t: any) => (
                        <div key={t.id} className="flex items-center gap-2 text-sm">
                            <span className="font-mono text-[10px] text-[#a1a1aa] w-6 text-right flex-shrink-0">{t.id}</span>
                            <span className="text-[#e4e4e7] flex-1 min-w-0">{t.content}</span>
                            <span className={`ml-auto text-[10px] px-2 py-0.5 rounded border flex-shrink-0 ${todoBadge(t.status)}`}>
                                {t.status}
                            </span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

// ─── QuestionCard ──────────────────────────────────────────────────
const QuestionCard = ({ questionData, onAnswer }: { questionData: any; onAnswer?: (text: string) => void }) => {
    const [selectedId, setSelectedId] = useState<string | null>(null);
    let title = "Clarification Needed";
    let questions: any[] = [];

    if (typeof questionData.question === 'string') {
        questions.push({ id: 'default', prompt: questionData.question, options: [] });
    } else if (Array.isArray(questionData.question)) {
        questions = questionData.question;
        title = questionData.title || title;
    } else if (questionData.questions) {
        questions = questionData.questions;
        title = questionData.title || title;
    }

    const handleSelect = (optId: string, label: string) => {
        setSelectedId(optId);
        onAnswer?.(label);
    };

    return (
        <div className="border border-yellow-500/30 rounded-lg bg-yellow-500/5 overflow-hidden my-4 animate-fade-in">
            <div className="px-4 py-3 bg-yellow-500/10 border-b border-yellow-500/20 flex items-center gap-2">
                <MessageCircleQuestion className="w-4 h-4 text-yellow-400" />
                <h3 className="text-sm font-medium text-yellow-100">{title}</h3>
            </div>
            <div className="p-4 space-y-4">
                {questions.map((q: any, idx: number) => (
                    <div key={q.id || idx} className="space-y-2">
                        <div className="text-sm text-[#e4e4e7] font-medium">{q.prompt}</div>
                        {q.options && q.options.length > 0 && (
                            <div className="flex flex-wrap gap-2">
                                {q.options.map((opt: any) => {
                                    const isSelected = selectedId === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            onClick={() => handleSelect(opt.id, opt.label)}
                                            disabled={selectedId !== null}
                                            className={`px-3 py-1.5 rounded text-xs transition-all border font-medium flex items-center gap-1.5 ${isSelected
                                                ? 'bg-blue-500/20 border-blue-500/60 text-blue-300 ring-1 ring-blue-500/30'
                                                : selectedId !== null
                                                    ? 'bg-[#27272a]/50 border-[#3f3f46]/50 text-[#71717a] cursor-not-allowed'
                                                    : 'bg-[#27272a] hover:bg-[#3f3f46] border-[#3f3f46] text-[#e4e4e7]'
                                                }`}
                                        >
                                            {isSelected && <Check className="w-3 h-3" />}
                                            {opt.label}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
};

// ─── ChatHistory ───────────────────────────────────────────────────
const ChatHistory = ({ messages, onOpenFile, onSendMessage }: ChatHistoryProps) => {
    const bottomRef = useRef<HTMLDivElement>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    const copyToClipboard = async (text: string, key: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedKey(key);
            window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1200);
        } catch { /* Fallback omitted for brevity */ }
    };

    const renderContent = (msg: Message) => {
        if (msg.role === 'user') {
            return (
                <div className="bg-[#27272a] p-3 rounded-lg rounded-tl-none self-start max-w-[90%] text-[#e4e4e7] text-sm leading-relaxed whitespace-pre-wrap">
                    {msg.content}
                </div>
            );
        }

        if (msg.type === 'plan' && msg.planData) {
            return (
                <PlanCard
                    title={msg.planData.title}
                    steps={msg.planData.steps}
                    scoreResult={msg.planData.scoreResult}
                    onApprove={(approved) => {
                        onSendMessage?.(approved ? 'Approved. Please proceed.' : 'Rejected. Please revise the plan.');
                    }}
                />
            );
        }

        if (msg.type === 'todos' && msg.todosData) {
            return <TodosCard todos={msg.todosData.todos} message={msg.todosData.message} />;
        }

        if (msg.type === 'question' && msg.questionData) {
            return <QuestionCard questionData={msg.questionData} onAnswer={onSendMessage} />;
        }

        if (msg.type === 'summary' && msg.summaryData) {
            return <SummaryCard data={msg.summaryData} />;
        }

        const files = msg.files;
        const toolCalls = msg.toolCalls;

        return (
            <div className="border border-[#27272a] rounded-lg bg-[#18181b] overflow-hidden w-full select-text max-w-full">
                {/* Text Content */}
                <div className="p-4 text-[#e4e4e7] text-sm leading-relaxed space-y-3">
                    <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                            code({ node: _node, inline, className, children, ...props }: any) {
                                const match = /language-(\w+)/.exec(className || '');
                                return !inline && match ? (
                                    <div className="relative group my-4 rounded-md overflow-hidden border border-[#27272a] bg-[#09090b]">
                                        <div className="bg-[#27272a] px-3 py-1.5 flex justify-between items-center text-xs text-[#a1a1aa] border-b border-[#27272a]">
                                            <span>{match[1]}</span>
                                            <button
                                                type="button"
                                                className="flex items-center gap-1 cursor-pointer hover:text-white"
                                                onClick={() => copyToClipboard(String(children).replace(/\n$/, ''), `code:${match[1]}`)}
                                            >
                                                {copiedKey?.startsWith('code:') ? (
                                                    <><Check className="w-3 h-3" /><span>Copied</span></>
                                                ) : (
                                                    <><Copy className="w-3 h-3" /><span>Copy</span></>
                                                )}
                                            </button>
                                        </div>
                                        <SyntaxHighlighter
                                            style={vscDarkPlus}
                                            language={match[1]}
                                            PreTag="div"
                                            customStyle={{ margin: 0, padding: '1rem', background: 'transparent' }}
                                            {...props}
                                        >
                                            {String(children).replace(/\n$/, '')}
                                        </SyntaxHighlighter>
                                    </div>
                                ) : (
                                    <code className={`${className} bg-[#27272a] px-1.5 py-0.5 rounded text-[#e4e4e7] font-mono text-xs`} {...props}>
                                        {children}
                                    </code>
                                );
                            },
                            p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
                            ul: ({ children }) => <ul className="list-disc pl-4 mb-2 space-y-1">{children}</ul>,
                            ol: ({ children }) => <ol className="list-decimal pl-4 mb-2 space-y-1">{children}</ol>,
                            a: ({ href, children }) => <a href={href} className="text-blue-400 hover:underline" target="_blank" rel="noopener noreferrer">{children}</a>,
                        }}
                    >
                        {msg.content || (msg.toolCalls?.length ? '' : 'Thinking...')}
                    </ReactMarkdown>
                </div>

                {/* Tool Calls Visualization */}
                {toolCalls && toolCalls.length > 0 && (
                    <div className="px-4 pb-4 border-t border-[#27272a]/50 pt-2 bg-[#09090b]/30">
                        {toolCalls.map((tc) => (
                            <ToolCallItem key={tc.id} tool={tc} onOpenFile={onOpenFile} />
                        ))}
                    </div>
                )}

                {/* Legacy Data */}
                {msg.codeBlock && (
                    <div className="mx-4 mb-4 rounded-md overflow-hidden border border-[#27272a] bg-[#09090b]">
                        {/* ... (Legacy code block render if needed) */}
                    </div>
                )}

                {/* Files attached */}
                {files && files.length > 0 && (
                    <div className="px-4 pb-4">
                        <div className="bg-[#09090b] rounded-md border border-[#27272a] overflow-hidden">
                            {/* ... (Legacy file table) */}
                        </div>
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="flex-1 overflow-y-auto p-4 space-y-6 custom-scrollbar pb-10">
            {messages.length === 0 && (
                <div className="h-full flex flex-col items-center justify-center text-[#52525b] text-sm">
                    Connect an API to start.
                </div>
            )}
            {messages.map((msg, idx) => (
                <div key={idx} className="flex flex-col gap-1 w-full animate-fade-in">
                    {renderContent(msg)}
                </div>
            ))}
            <div ref={bottomRef} className="h-4" />
        </div>
    );
};

export default ChatHistory;
