import type { PlanScoreResult, PlanScoreDimension } from '../types';

/**
 * ScoreBar – 计划评分条
 * 显示总分、评级、8维度细分、和自动批准/错误状态。
 */

const GRADE_COLORS: Record<string, { bg: string; text: string; border: string }> = {
    S: { bg: 'bg-emerald-500/15', text: 'text-emerald-400', border: 'border-emerald-500/30' },
    A: { bg: 'bg-emerald-500/10', text: 'text-emerald-400', border: 'border-emerald-500/20' },
    B: { bg: 'bg-amber-500/10', text: 'text-amber-400', border: 'border-amber-500/20' },
    C: { bg: 'bg-red-500/10', text: 'text-red-400', border: 'border-red-500/20' },
    D: { bg: 'bg-red-500/15', text: 'text-red-400', border: 'border-red-500/30' },
};

interface ScoreBarProps {
    scoreResult: PlanScoreResult;
}

const DimensionBar = ({ dim }: { dim: PlanScoreDimension }) => {
    const pct = dim.maxScore > 0 ? (dim.score / dim.maxScore) * 100 : 0;
    const color = pct >= 80 ? 'bg-emerald-500' : pct >= 50 ? 'bg-amber-500' : 'bg-red-500';

    return (
        <div className="flex items-center gap-2 text-[11px]">
            <span className="text-[#a1a1aa] w-16 text-right truncate" title={dim.name}>{dim.name}</span>
            <div className="flex-1 h-1.5 bg-[#27272a] rounded-full overflow-hidden">
                <div className={`h-full rounded-full transition-all duration-500 ${color}`}
                    style={{ width: `${pct}%` }} />
            </div>
            <span className="text-[#71717a] w-8 text-right font-mono">{dim.score}/{dim.maxScore}</span>
        </div>
    );
};

const ScoreBar = ({ scoreResult }: ScoreBarProps) => {
    const { score, grade, dimensions, autoApproved, error } = scoreResult;
    const colors = GRADE_COLORS[grade] || GRADE_COLORS.D;

    // Error state
    if (error) {
        return (
            <div className="mt-2 p-3 bg-red-500/10 border border-red-500/20 rounded-lg">
                <div className="flex items-center gap-2">
                    <span className="text-red-400 text-sm font-medium">❌ 评分失败</span>
                    <code className="text-[10px] text-red-400/70 font-mono">{error.code}</code>
                </div>
                <p className="text-[11px] text-red-400/80 mt-1">{error.message}</p>
            </div>
        );
    }

    return (
        <div className={`mt-2 p-3 ${colors.bg} border ${colors.border} rounded-lg space-y-2`}>
            {/* Header: Score + Grade */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <span className={`text-lg font-bold ${colors.text}`}>{score}</span>
                    <span className="text-[#71717a] text-xs">/100</span>
                    <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${colors.bg} ${colors.text} border ${colors.border}`}>
                        {grade}
                    </span>
                </div>
                {autoApproved && (
                    <span className="text-[11px] text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20 animate-pulse">
                        ✅ 已自动批准
                    </span>
                )}
            </div>

            {/* Dimension bars */}
            {dimensions && dimensions.length > 0 && (
                <div className="space-y-1 pt-1">
                    {dimensions.map((dim, i) => (
                        <DimensionBar key={i} dim={dim} />
                    ))}
                </div>
            )}
        </div>
    );
};

export default ScoreBar;
