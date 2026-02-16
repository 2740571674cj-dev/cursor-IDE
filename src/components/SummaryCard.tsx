import { Check, AlertTriangle, Lightbulb, FileText, Zap, Clock, XCircle, ListTodo } from 'lucide-react';
import type { SummaryData, StopReason } from '../types';

/**
 * SummaryCard – 标准化任务总结
 * Phase X: 支持 stopReason 差异化渲染 + pendingTodos 显示
 */

const STATUS_STYLES = {
    success: { bg: 'bg-emerald-500/10', border: 'border-emerald-500/30', text: 'text-emerald-400', icon: Check, label: '✅ 任务完成' },
    partial: { bg: 'bg-amber-500/10', border: 'border-amber-500/30', text: 'text-amber-400', icon: AlertTriangle, label: '⚠️ 部分完成' },
    failed: { bg: 'bg-red-500/10', border: 'border-red-500/30', text: 'text-red-400', icon: XCircle, label: '❌ 任务失败' },
};

const STOP_REASON_LABELS: Record<StopReason, string> = {
    goal_reached: '目标已达成',
    incomplete_todos: '存在未完成的任务项',
    incomplete_workflow: '工作流不完整（未创建任务清单）',
    guard_retry_exhausted: '完成判定重试已耗尽',
    preflight_auth_blocked: 'API 认证失败，无法启动',
    iteration_limit: '已达到最大迭代次数',
    user_abort: '用户手动中止',
    model_stop_without_content: '模型返回空回复',
    watchdog_timeout: '单次迭代超时（90s）',
};

const SummaryCard = ({ data }: { data: SummaryData }) => {
    const style = STATUS_STYLES[data.status] || STATUS_STYLES.success;
    const StatusIcon = style.icon;

    const formatDuration = (ms: number) => {
        if (ms < 1000) return `${ms}ms`;
        if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
        return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
    };

    const stopReasonLabel = data.stopReason ? STOP_REASON_LABELS[data.stopReason] || data.stopReason : null;
    const showStopReason = data.stopReason && data.stopReason !== 'goal_reached';
    const hasPendingTodos = data.pendingTodos && data.pendingTodos.length > 0;

    return (
        <div className={`${style.bg} border ${style.border} rounded-lg overflow-hidden my-4 animate-fade-in`}>
            {/* ── 分隔线 ── */}
            <div className="h-px bg-gradient-to-r from-transparent via-[#3f3f46] to-transparent" />

            {/* ── 头部 ── */}
            <div className={`px-4 py-3 flex items-center gap-2 border-b ${style.border}`}>
                <StatusIcon className={`w-4 h-4 ${style.text}`} />
                <h3 className={`text-sm font-medium ${style.text}`}>{style.label}</h3>
                {showStopReason && (
                    <span className="ml-auto text-[11px] text-[#71717a] bg-[#27272a]/60 px-2 py-0.5 rounded">
                        {stopReasonLabel}
                    </span>
                )}
            </div>

            <div className="p-4 space-y-4">
                {/* ── ⛔ 停止原因（非 success 时醒目展示）── */}
                {showStopReason && (
                    <div className={`flex items-start gap-2 p-3 rounded-md ${data.status === 'failed' ? 'bg-red-500/10 border border-red-500/20' : 'bg-amber-500/10 border border-amber-500/20'
                        }`}>
                        <AlertTriangle className={`w-4 h-4 mt-0.5 flex-shrink-0 ${data.status === 'failed' ? 'text-red-400' : 'text-amber-400'
                            }`} />
                        <div className="text-xs">
                            <div className={`font-medium ${data.status === 'failed' ? 'text-red-300' : 'text-amber-300'}`}>
                                停止原因：{stopReasonLabel}
                            </div>
                            {data.guardAttempts != null && data.guardAttempts > 0 && (
                                <div className="text-[#a1a1aa] mt-1">
                                    Guard 重试 {data.guardAttempts} 次
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* ── 📋 执行摘要 ── */}
                <div>
                    <div className="text-[11px] text-[#71717a] uppercase tracking-wider mb-2 flex items-center gap-1">
                        <Zap className="w-3 h-3" /> 执行摘要
                    </div>
                    <div className="flex flex-wrap gap-3 text-xs">
                        <span className="flex items-center gap-1 bg-[#27272a]/60 px-2 py-1 rounded text-[#a1a1aa]">
                            迭代 <span className="font-mono text-[#e4e4e7]">{data.iterations}</span>
                        </span>
                        <span className="flex items-center gap-1 bg-[#27272a]/60 px-2 py-1 rounded text-[#a1a1aa]">
                            工具调用 <span className="font-mono text-[#e4e4e7]">{data.toolCalls}</span>
                        </span>
                        <span className="flex items-center gap-1 bg-[#27272a]/60 px-2 py-1 rounded text-[#a1a1aa]">
                            <FileText className="w-3 h-3" /> 文件变更 <span className="font-mono text-[#e4e4e7]">{data.filesChanged}</span>
                        </span>
                        {data.durationMs && (
                            <span className="flex items-center gap-1 bg-[#27272a]/60 px-2 py-1 rounded text-[#a1a1aa]">
                                <Clock className="w-3 h-3" /> {formatDuration(data.durationMs)}
                            </span>
                        )}
                    </div>
                </div>

                {/* ── 📋 未完成 Todos ── */}
                {hasPendingTodos && (
                    <div>
                        <div className="text-[11px] text-amber-400/80 uppercase tracking-wider mb-2 flex items-center gap-1">
                            <ListTodo className="w-3 h-3" /> 未完成任务项 ({data.pendingTodos!.length})
                        </div>
                        <div className="space-y-1">
                            {data.pendingTodos!.slice(0, 10).map((t, i) => (
                                <div key={i} className="flex items-start gap-2 text-xs">
                                    <span className={`flex-shrink-0 mt-0.5 w-4 h-4 rounded border flex items-center justify-center text-[10px] ${t.status === 'in_progress' ? 'border-blue-400/50 text-blue-400' : 'border-amber-400/50 text-amber-400'
                                        }`}>
                                        {t.status === 'in_progress' ? '◐' : '○'}
                                    </span>
                                    <span className="text-[#a1a1aa]">{t.content}</span>
                                </div>
                            ))}
                            {data.pendingTodos!.length > 10 && (
                                <div className="text-[11px] text-[#71717a] pl-6">
                                    ... 还有 {data.pendingTodos!.length - 10} 项
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* ── 📝 关键变更 ── */}
                {data.changes.length > 0 && (
                    <div>
                        <div className="text-[11px] text-[#71717a] uppercase tracking-wider mb-2 flex items-center gap-1">
                            <FileText className="w-3 h-3" /> 关键变更
                        </div>
                        <div className="space-y-1">
                            {data.changes.map((c, i) => (
                                <div key={i} className="flex items-start gap-2 text-xs">
                                    <span className="text-blue-400 font-mono flex-shrink-0">{c.file}</span>
                                    <span className="text-[#a1a1aa]">{c.desc}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* ── ⚠️ 注意事项 ── */}
                {data.warnings.length > 0 && (
                    <div>
                        <div className="text-[11px] text-amber-400/80 uppercase tracking-wider mb-2 flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" /> 注意事项
                        </div>
                        <ul className="space-y-1 text-xs text-amber-400/70">
                            {data.warnings.map((w, i) => (
                                <li key={i} className="flex items-start gap-1.5">
                                    <span className="mt-0.5 flex-shrink-0">•</span>
                                    <span>{w}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {/* ── 💡 后续建议 ── */}
                {data.suggestions.length > 0 && (
                    <div>
                        <div className="text-[11px] text-[#71717a] uppercase tracking-wider mb-2 flex items-center gap-1">
                            <Lightbulb className="w-3 h-3" /> 后续建议
                        </div>
                        <ul className="space-y-1 text-xs text-[#a1a1aa]">
                            {data.suggestions.map((s, i) => (
                                <li key={i} className="flex items-start gap-1.5">
                                    <span className="mt-0.5 flex-shrink-0">💡</span>
                                    <span>{s}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>

            {/* ── 底部分隔线 ── */}
            <div className="h-px bg-gradient-to-r from-transparent via-[#3f3f46] to-transparent" />
        </div>
    );
};

export default SummaryCard;
