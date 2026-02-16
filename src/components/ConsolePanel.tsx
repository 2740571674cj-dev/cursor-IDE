import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Download, Trash2, ChevronDown, ChevronRight, X, Activity } from 'lucide-react';
import type { LogEntry } from '../types';

interface ConsolePanelProps {
    logs: LogEntry[];
    isOpen: boolean;
    isTyping?: boolean;
    onClear?: () => void;
    onClose?: () => void;
}

const formatTime = (ts: number) => {
    try {
        const d = new Date(ts);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        const ss = String(d.getSeconds()).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    } catch {
        return '';
    }
};

const safeStringify = (v: any) => {
    try {
        return JSON.stringify(v, null, 2);
    } catch {
        try { return String(v); } catch { return '[unserializable]'; }
    }
};

const downloadBlob = (content: string, filename: string, mime = 'text/plain') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
};

const badgeClass = (t: LogEntry['type']) => {
    if (t === 'error') return 'bg-red-500/15 text-red-300 border-red-500/20';
    if (t === 'warn') return 'bg-amber-500/15 text-amber-300 border-amber-500/20';
    if (t === 'tool-call') return 'bg-blue-500/15 text-blue-300 border-blue-500/20';
    if (t === 'tool-result') return 'bg-purple-500/15 text-purple-300 border-purple-500/20';
    if (t === 'plan') return 'bg-sky-500/15 text-sky-300 border-sky-500/20';
    if (t === 'agent-response') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/20';
    return 'bg-zinc-500/15 text-zinc-300 border-zinc-500/20';
};

const statusDotClass = (hasError: boolean, isTyping?: boolean) => {
    if (hasError) return 'bg-red-400 shadow-[0_0_0_3px_rgba(248,113,113,0.15)]';
    if (isTyping) return 'bg-yellow-400 shadow-[0_0_0_3px_rgba(250,204,21,0.15)]';
    return 'bg-emerald-400 shadow-[0_0_0_3px_rgba(52,211,153,0.15)]';
};

const ConsolePanel = ({ logs, isTyping, onClear, isOpen, onClose }: ConsolePanelProps) => {
    const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());
    const scrollRef = useRef<HTMLDivElement>(null);
    const lastRef = useRef<HTMLDivElement>(null);

    const hasError = useMemo(() => logs.some(l => l.type === 'error'), [logs]);

    useEffect(() => {
        if (!isOpen) return;
        lastRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, [isOpen, logs.length]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose?.();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, onClose]);

    const copyAll = async () => {
        const payload = logs.map(l => ({
            timestamp: l.timestamp,
            time: formatTime(l.timestamp),
            type: l.type,
            requestId: l.requestId,
            summary: l.summary,
            details: l.details,
        }));
        const text = payload.map(p => {
            const header = `[${p.time}] ${p.type.toUpperCase()}${p.requestId ? ` (${p.requestId})` : ''}: ${p.summary}`;
            if (p.details == null) return header;
            return `${header}\n${safeStringify(p.details)}`;
        }).join('\n\n');

        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
    };

    const exportJson = () => {
        const payload = {
            exportedAt: new Date().toISOString(),
            logs,
        };
        const name = `activity-log-${Date.now()}.json`;
        downloadBlob(safeStringify(payload), name, 'application/json');
    };

    const exportText = () => {
        const lines = logs.map(l => {
            const header = `[${formatTime(l.timestamp)}] ${l.type.toUpperCase()}${l.requestId ? ` (${l.requestId})` : ''}: ${l.summary}`;
            if (l.details == null) return header;
            return `${header}\n${safeStringify(l.details)}`;
        }).join('\n\n');
        const name = `activity-log-${Date.now()}.log`;
        downloadBlob(lines, name, 'text/plain');
    };

    const toggleOpen = (id: string) => {
        setOpenIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    if (!isOpen) return null;

    // Use a portal so the modal isn't constrained by any transformed/filtered ancestor.
    return createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
            <button
                className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
                onClick={() => onClose?.()}
                aria-label="Close activity console"
            />

            <div
                className="relative w-[860px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] rounded-xl border border-[#27272a]/80 bg-[#09090b]/95 backdrop-blur-md shadow-2xl overflow-hidden"
                role="dialog"
                aria-modal="true"
                aria-label="Activity Console"
            >
                <div className="flex items-center justify-between px-3 py-2 border-b border-[#27272a]/70 bg-[#18181b]/60">
                    <div className="flex items-center gap-2">
                        <span className={`w-2.5 h-2.5 rounded-full ${statusDotClass(hasError, isTyping)}`} />
                        <div className="text-xs font-semibold text-[#e4e4e7] flex items-center gap-2">
                            <Activity className="w-3.5 h-3.5 text-[#a1a1aa]" />
                            Activity Console
                        </div>
                        <div className="text-[10px] text-[#71717a]">{logs.length} entries</div>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            className="text-[11px] px-2 py-1 rounded border border-[#27272a] text-[#a1a1aa] hover:text-[#e4e4e7] hover:bg-[#27272a] transition-colors flex items-center gap-1"
                            onClick={copyAll}
                            title="Copy all logs"
                        >
                            <Copy className="w-3.5 h-3.5" />
                            Copy
                        </button>
                        <button
                            className="text-[11px] px-2 py-1 rounded border border-[#27272a] text-[#a1a1aa] hover:text-[#e4e4e7] hover:bg-[#27272a] transition-colors flex items-center gap-1"
                            onClick={exportText}
                            title="Export as .log"
                        >
                            <Download className="w-3.5 h-3.5" />
                            Export
                        </button>
                        <button
                            className="text-[11px] px-2 py-1 rounded border border-[#27272a] text-[#a1a1aa] hover:text-[#e4e4e7] hover:bg-[#27272a] transition-colors"
                            onClick={exportJson}
                            title="Export as JSON"
                        >
                            JSON
                        </button>
                        <button
                            className="text-[11px] px-2 py-1 rounded border border-[#27272a] text-[#a1a1aa] hover:text-[#e4e4e7] hover:bg-[#27272a] transition-colors flex items-center gap-1"
                            onClick={onClear}
                            title="Clear logs"
                        >
                            <Trash2 className="w-3.5 h-3.5" />
                            Clear
                        </button>
                        <button
                            className="p-1.5 rounded hover:bg-[#27272a] text-[#a1a1aa] hover:text-[#e4e4e7] transition-colors"
                            onClick={() => onClose?.()}
                            title="Close"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                </div>

                <div
                    ref={scrollRef}
                    className="overflow-y-auto custom-scrollbar p-2"
                    style={{ maxHeight: 'calc(100vh - 180px)' }}
                >
                    {logs.length === 0 ? (
                        <div className="p-6 text-center text-sm text-[#52525b]">
                            No activity yet.
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {logs.map((l) => {
                                const isOpen = openIds.has(l.id);
                                return (
                                    <div
                                        key={l.id}
                                        className={`rounded-lg border border-[#27272a]/70 bg-[#18181b]/40 hover:bg-[#18181b]/60 transition-colors`}
                                    >
                                        <button
                                            className="w-full text-left px-3 py-2 flex items-start gap-2"
                                            onClick={() => toggleOpen(l.id)}
                                        >
                                            <div className="pt-0.5 text-[#71717a]">
                                                {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span className="text-[10px] font-mono text-[#71717a] shrink-0">{formatTime(l.timestamp)}</span>
                                                    <span className={`text-[10px] px-2 py-0.5 rounded-full border shrink-0 ${badgeClass(l.type)}`}>
                                                        {l.type}
                                                    </span>
                                                    {l.requestId && (
                                                        <span className="text-[10px] font-mono text-[#52525b] shrink-0">
                                                            {l.requestId.slice(0, 8)}
                                                        </span>
                                                    )}
                                                    <span className={`text-xs text-[#e4e4e7] truncate ${l.type === 'error' ? 'text-red-200' : ''}`}>
                                                        {l.summary}
                                                    </span>
                                                </div>
                                                {isOpen && (
                                                    <pre className={`mt-2 text-[11px] whitespace-pre-wrap break-words rounded bg-[#09090b] border border-[#27272a]/70 p-2 text-[#a1a1aa] ${l.type === 'error' ? 'border-red-500/20' : ''}`}>
                                                        {l.details == null ? '(no details)' : safeStringify(l.details)}
                                                    </pre>
                                                )}
                                            </div>
                                        </button>
                                    </div>
                                );
                            })}
                            <div ref={lastRef} />
                        </div>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
};

export default ConsolePanel;
