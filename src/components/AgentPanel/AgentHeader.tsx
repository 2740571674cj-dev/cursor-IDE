import { FileDiff, Sparkles, Map, MessageCircleQuestion, Bug, Activity, Shield, Zap, Bot, AlertTriangle } from 'lucide-react';
import type { ExecutionMode } from '../../types';

interface AgentHeaderProps {
    pendingCount?: number;
    onReviewClick?: () => void;
    iteration?: { current: number; max: number };
    mode?: string;
    executionMode?: ExecutionMode;
    phase?: 'idle' | 'understanding' | 'planning' | 'scoring' | 'executing' | 'summarizing';
    hasError?: boolean;
    errorMessage?: string;
}

const MODE_BADGE: Record<string, { label: string; icon: typeof Sparkles; color: string }> = {
    agent: { label: 'Agent', icon: Sparkles, color: 'bg-purple-500/15 text-purple-400 border-purple-500/30' },
    plan: { label: 'Plan', icon: Map, color: 'bg-blue-500/15 text-blue-400 border-blue-500/30' },
    ask: { label: 'Ask', icon: MessageCircleQuestion, color: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30' },
    debug: { label: 'Debug', icon: Bug, color: 'bg-red-500/15 text-red-400 border-red-500/30' },
};

const EXEC_MODE_BADGE: Record<string, { label: string; icon: typeof Shield; color: string }> = {
    'strict': { label: '严格', icon: Shield, color: 'bg-orange-500/15 text-orange-400 border-orange-500/30' },
    'semi-auto': { label: '半自动', icon: Zap, color: 'bg-blue-500/15 text-blue-400 border-blue-500/30' },
    'full-auto': { label: '全自动', icon: Bot, color: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' },
};

const PHASE_LABEL: Record<string, { label: string; animate: boolean }> = {
    idle: { label: '', animate: false },
    understanding: { label: '理解中...', animate: true },
    planning: { label: '规划中...', animate: true },
    scoring: { label: '评分中...', animate: true },
    executing: { label: '执行中...', animate: true },
    summarizing: { label: '总结中...', animate: true },
};

const AgentHeader = ({
    pendingCount = 0,
    onReviewClick,
    iteration,
    mode,
    executionMode,
    phase = 'idle',
    hasError = false,
    errorMessage,
}: AgentHeaderProps) => {
    const modeBadge = mode ? MODE_BADGE[mode] || MODE_BADGE.agent : null;
    const ModeIcon = modeBadge?.icon;
    const execBadge = executionMode ? EXEC_MODE_BADGE[executionMode] : null;
    const ExecIcon = execBadge?.icon;
    const phaseInfo = PHASE_LABEL[phase] || PHASE_LABEL.idle;

    return (
        <div className={`h-10 border-b flex items-center justify-between px-4 select-none flex-shrink-0 backdrop-blur-sm transition-colors duration-300 ${hasError
                ? 'border-red-500/40 bg-red-500/5'
                : 'border-[#27272a]/50 bg-[#18181b]/50'
            }`}>
            <div className="flex items-center gap-3">
                <span className="text-sm font-medium text-[#e4e4e7]">Agent</span>

                {/* Mode badge */}
                {modeBadge && ModeIcon && (
                    <span className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium border ${modeBadge.color}`}>
                        <ModeIcon className="w-3 h-3" />
                        {modeBadge.label}
                    </span>
                )}

                {/* v3.0: Execution mode badge */}
                {execBadge && ExecIcon && (
                    <span className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium border ${execBadge.color}`}>
                        <ExecIcon className="w-3 h-3" />
                        {execBadge.label}
                    </span>
                )}

                {/* Iteration progress */}
                {iteration && iteration.current > 0 && (
                    <div className="flex items-center gap-2">
                        <Activity className="w-3 h-3 text-[#71717a]" />
                        <span className="text-[10px] font-mono text-[#71717a]">
                            {iteration.current}/{iteration.max}
                        </span>
                        {/* Micro progress bar */}
                        <div className="w-16 h-1.5 bg-[#27272a] rounded-full overflow-hidden">
                            <div
                                className={`h-full rounded-full transition-all duration-300 ${hasError
                                        ? 'bg-red-500'
                                        : 'bg-gradient-to-r from-blue-500 to-purple-500'
                                    }`}
                                style={{ width: `${Math.min(100, (iteration.current / iteration.max) * 100)}%` }}
                            />
                        </div>
                    </div>
                )}

                {/* v3.0: Phase label */}
                {phaseInfo.label && (
                    <span className={`text-[10px] text-[#a1a1aa] ${phaseInfo.animate ? 'animate-pulse' : ''}`}>
                        {phaseInfo.label}
                    </span>
                )}

                {/* v3.0: Error indicator */}
                {hasError && (
                    <span className="flex items-center gap-1 text-[10px] text-red-400" title={errorMessage}>
                        <AlertTriangle className="w-3 h-3" />
                        {errorMessage ? errorMessage.slice(0, 40) : '异常'}
                    </span>
                )}
            </div>

            {pendingCount > 0 && (
                <button
                    onClick={onReviewClick}
                    className="flex items-center gap-1.5 px-2 py-1 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 rounded text-xs transition-colors font-medium animate-pulse"
                >
                    <FileDiff className="w-3.5 h-3.5" />
                    Review ({pendingCount})
                </button>
            )}
        </div>
    );
};

export default AgentHeader;
