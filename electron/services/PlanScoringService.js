/**
 * PlanScoringService – 后端计划评分引擎 (fail-closed)
 *
 * 所有评分裁决在 main 进程内完成，前端仅展示结果。
 * 任何异常/超时/结构非法均阻断执行，不降级放行。
 *
 * 错误码：
 *   SCORING_UNAVAILABLE    – scorePlan() 内部抛出异常
 *   SCORING_TIMEOUT        – 评分超过 TIMEOUT_MS
 *   SCORING_INVALID_RESULT – 返回值缺少 score/grade/dimensions
 */

const TIMEOUT_MS = 5000;

/** 维度定义 */
const DIMENSIONS = [
    { key: 'completeness', name: '完整性', weight: 20 },
    { key: 'executability', name: '可执行性', weight: 15 },
    { key: 'safety', name: '安全性', weight: 15 },
    { key: 'correctness', name: '正确性', weight: 15 },
    { key: 'efficiency', name: '效率性', weight: 10 },
    { key: 'verifiability', name: '可验证性', weight: 10 },
    { key: 'riskAwareness', name: '风险识别', weight: 10 },
    { key: 'contextUsage', name: '上下文利用', weight: 5 },
];

// ── 危险关键词（安全性维度扣分） ──
const DANGER_PATTERN = /\b(rm\s+-rf|del\s+\/s|format\s+|drop\s+table|truncate\s+|--force|reset\s+--hard|push\s+-f)\b/i;
const VAGUE_PATTERN = /考虑|可能需要|大概|或许|参考|待定|TBD/g;

/**
 * 计算单一维度得分
 */
function _scoreDimension(key, plan, context) {
    const steps = plan.steps || [];
    const title = plan.title || '';
    const stepsText = steps.join('\n');

    switch (key) {
        // ── 完整性 (20) ──
        case 'completeness': {
            let score = 20;
            if (steps.length === 0) return { score: 0, reason: '无步骤' };
            // 如果步骤少于2个，扣分
            if (steps.length < 2) { score -= 4; }
            if (!title) { score -= 4; }
            return { score: Math.max(0, score), reason: `${steps.length} 个步骤` };
        }

        // ── 可执行性 (15) ──
        case 'executability': {
            let score = 15;
            const vagueMatches = stepsText.match(VAGUE_PATTERN) || [];
            score -= vagueMatches.length * 3;
            return { score: Math.max(0, score), reason: vagueMatches.length > 0 ? `含 ${vagueMatches.length} 处模糊描述` : '步骤明确' };
        }

        // ── 安全性 (15) ──
        case 'safety': {
            let score = 15;
            const dangerMatches = stepsText.match(DANGER_PATTERN) || [];
            if (dangerMatches.length > 0) {
                // 检查是否有回退/备份字样
                const hasBackup = /备份|回退|backup|rollback|snapshot/i.test(stepsText);
                score -= hasBackup ? 5 : 10;
            }
            return { score: Math.max(0, score), reason: dangerMatches.length > 0 ? `含 ${dangerMatches.length} 处危险操作` : '无危险操作' };
        }

        // ── 正确性 (15) ──
        case 'correctness': {
            let score = 15;
            // 检查步骤中引用的文件是否存在（利用 context.workspacePath）
            // 简化版：基于结构合理性打分
            if (steps.every(s => s && s.length > 10)) {
                // 步骤描述充分
            } else {
                score -= 3;
            }
            return { score: Math.max(0, score), reason: '基于结构分析' };
        }

        // ── 效率性 (10) ──
        case 'efficiency': {
            let score = 10;
            if (steps.length > 15) score -= 5; // 步骤过多
            return { score: Math.max(0, score), reason: `${steps.length} 步` };
        }

        // ── 可验证性 (10) ──
        case 'verifiability': {
            const hasVerify = /验证|测试|test|verify|check|确认结果/i.test(stepsText);
            return { score: hasVerify ? 10 : 0, reason: hasVerify ? '包含验证步骤' : '缺少验证步骤' };
        }

        // ── 风险识别 (10) ──
        case 'riskAwareness': {
            const hasRisk = /风险|注意|警告|risk|warning|caution|可能失败|需要注意/i.test(stepsText);
            return { score: hasRisk ? 10 : 5, reason: hasRisk ? '包含风险分析' : '未提及风险' };
        }

        // ── 上下文利用 (5) ──
        case 'contextUsage': {
            // 检查是否引用了 context 中的打开文件或工作区
            const openFiles = context?.openFiles || [];
            const usesContext = openFiles.some(f => stepsText.includes(f)) || /当前文件|工作区|workspace/i.test(stepsText);
            return { score: usesContext ? 5 : 0, reason: usesContext ? '利用了上下文' : '未利用上下文' };
        }

        default:
            return { score: 0, reason: '未知维度' };
    }
}

/**
 * 根据总分计算评级
 */
function _gradeFromScore(score) {
    if (score >= 95) return 'S';
    if (score >= 90) return 'A';
    if (score >= 80) return 'B';
    if (score >= 60) return 'C';
    return 'D';
}

/**
 * 验证评分结果结构完整性
 */
function _validateResult(result) {
    if (!result || typeof result !== 'object') return false;
    if (typeof result.score !== 'number') return false;
    if (!['S', 'A', 'B', 'C', 'D'].includes(result.grade)) return false;
    if (!Array.isArray(result.dimensions) || result.dimensions.length === 0) return false;
    return true;
}

class PlanScoringService {
    /**
     * 对计划进行评分 (fail-closed)
     *
     * @param {object} plan – { title: string, steps: string[] }
     * @param {object} context – { workspacePath, openFiles, executionMode }
     * @returns {Promise<{ score, grade, dimensions, autoApproved?, error? }>}
     *
     * 保证：任何异常均返回 error 对象 + 不允许继续执行
     */
    async scorePlan(plan, context = {}) {
        const startTime = Date.now();

        try {
            // 超时保护
            const result = await Promise.race([
                this._doScore(plan, context),
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('SCORING_TIMEOUT')), TIMEOUT_MS)
                ),
            ]);

            // 验证结构
            if (!_validateResult(result)) {
                return {
                    score: 0,
                    grade: 'D',
                    dimensions: [],
                    error: {
                        code: 'SCORING_INVALID_RESULT',
                        message: '评分结果结构非法：缺少 score/grade/dimensions 字段',
                    },
                };
            }

            // 判断 full-auto 自动批准
            const mode = context.executionMode || 'semi-auto';
            if (mode === 'full-auto' && result.score >= 90) {
                result.autoApproved = true;
            }

            const elapsed = Date.now() - startTime;
            console.log(`[PlanScoringService] scored in ${elapsed}ms: ${result.score} (${result.grade})`);
            return result;
        } catch (err) {
            const code = err.message === 'SCORING_TIMEOUT' ? 'SCORING_TIMEOUT' : 'SCORING_UNAVAILABLE';
            const message = code === 'SCORING_TIMEOUT'
                ? `评分服务超时（>${TIMEOUT_MS}ms），执行已阻断`
                : `评分服务异常：${err.message}`;

            console.error(`[PlanScoringService] fail-closed: ${code} – ${err.message}`);
            return {
                score: 0,
                grade: 'D',
                dimensions: [],
                error: { code, message },
            };
        }
    }

    /**
     * 内部评分逻辑
     */
    async _doScore(plan, context) {
        const dimensions = [];
        let totalScore = 0;

        for (const dim of DIMENSIONS) {
            const { score, reason } = _scoreDimension(dim.key, plan, context);
            dimensions.push({
                name: dim.name,
                maxScore: dim.weight,
                score: Math.min(score, dim.weight),
                reason,
            });
            totalScore += Math.min(score, dim.weight);
        }

        totalScore = Math.max(0, Math.min(100, totalScore));

        return {
            score: totalScore,
            grade: _gradeFromScore(totalScore),
            dimensions,
        };
    }
}

export default new PlanScoringService();
export { PlanScoringService, DIMENSIONS, TIMEOUT_MS };
