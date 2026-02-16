/**
 * PreflightService — Codex / LLM 连接预检服务
 *
 * 四阶段诊断：url → health → models → chat_probe（可选）
 * 输出统一 JSON 结构，前端 / Activity Console 直接消费。
 */

/**
 * @typedef {'url'|'health'|'models'|'chat_probe'} Stage
 * @typedef {'ok'|'config'|'network'|'auth'|'provider'|'unknown'} Category
 * @typedef {{
 *   ok: boolean;
 *   stage: Stage;
 *   category: Category;
 *   statusCode?: number;
 *   errorCode?: string;
 *   message: string;
 *   hints: string[];
 *   normalizedBaseUrl?: string;
 *   latencyMs?: number;
 * }} PreflightResult
 */

const DEFAULT_TIMEOUT = 4000;
const MAX_TIMEOUT = 8000;

// ── helpers ────────────────────────────────────────────
function isLocalhost1455(url) {
    try {
        const u = new URL(url);
        return u.hostname === 'localhost' && u.port === '1455';
    } catch { return false; }
}

function stripV1(baseUrl) {
    return baseUrl.replace(/\/v1\/?$/, '');
}

function classifyFetchError(err, url) {
    const code = err.cause?.code || err.code || '';
    const msg = err.message || '';
    const isLocal = isLocalhost1455(url);

    if (code === 'ECONNREFUSED' || msg.includes('ECONNREFUSED')) {
        return {
            category: 'network',
            errorCode: 'ECONNREFUSED',
            message: isLocal
                ? 'Codex Pro API 服务未启动（端口 1455 无监听）'
                : `连接被拒绝：${url}`,
            hints: isLocal
                ? [
                    '点击设置页「启动代理」按钮一键拉起',
                    '或手动运行：npx codex-proapi',
                    '检查防火墙/杀毒软件是否拦截了端口 1455',
                ]
                : ['检查服务是否已启动', '确认端口未被占用'],
        };
    }

    if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || msg.includes('ETIMEDOUT')) {
        return {
            category: 'network',
            errorCode: 'ETIMEDOUT',
            message: '连接超时',
            hints: ['检查网络连接', '确认目标服务可达'],
        };
    }

    if (code === 'ENOTFOUND' || msg.includes('ENOTFOUND')) {
        return {
            category: 'config',
            errorCode: 'ENOTFOUND',
            message: '域名无法解析',
            hints: ['检查 URL 是否拼写正确', '确认 DNS 可用'],
        };
    }

    if (msg.includes('fetch failed') || msg.includes('Failed to fetch')) {
        return {
            category: 'network',
            errorCode: 'FETCH_FAILED',
            message: isLocal
                ? 'Codex 代理无法访问上游 API（chatgpt.com 不可达）'
                : '网络请求失败',
            hints: isLocal
                ? ['检查代理服务器网络配置', '确认可以访问 chatgpt.com']
                : ['检查网络连接', '确认 URL 正确'],
        };
    }

    return {
        category: 'unknown',
        errorCode: code || 'UNKNOWN',
        message: msg || '未知错误',
        hints: ['检查 URL 和网络连接'],
    };
}

function classifyHttpError(status, url) {
    const isLocal = isLocalhost1455(url);
    switch (status) {
        case 401:
            return {
                category: 'auth',
                message: 'API Key 不匹配或未提供',
                hints: ['检查设置页 API Key 是否正确', '确认 Key 未过期'],
            };
        case 403:
            return {
                category: 'auth',
                message: '权限不足或地区限制',
                hints: ['确认账号有权访问该模型', '如使用 Codex 代理请在代理 Web 界面配置账号'],
            };
        case 404:
            return {
                category: 'config',
                message: 'API 路径不存在（可能缺少 /v1）',
                hints: ['检查 Base URL 是否以 /v1 结尾', '当前地址：' + url],
            };
        case 429:
            return {
                category: 'provider',
                message: '请求频率受限',
                hints: ['稍后重试', '考虑升级 API 配额'],
            };
        case 500:
        case 502:
        case 503:
            return {
                category: 'provider',
                message: isLocal ? 'Codex 代理内部错误' : `上游服务错误 (${status})`,
                hints: isLocal
                    ? ['检查 codexProapi 控制台日志', '确认账号已在代理 Web 界面添加']
                    : ['上游服务可能暂时不可用'],
            };
        default:
            return {
                category: 'unknown',
                message: `HTTP ${status}`,
                hints: [],
            };
    }
}

// ── core preflight ─────────────────────────────────────
async function preflight({ apiUrl, apiKey, model, deepProbe = false, timeout = DEFAULT_TIMEOUT }) {
    const effectiveTimeout = Math.min(Math.max(timeout, 1000), MAX_TIMEOUT);
    const t0 = Date.now();

    // Stage 1: URL validation
    let baseUrl;
    try {
        const u = new URL(String(apiUrl || '').trim());
        if (!/^https?:$/i.test(u.protocol)) {
            return /** @type {PreflightResult} */ ({
                ok: false,
                stage: 'url',
                category: 'config',
                message: `不支持的协议：${u.protocol}`,
                hints: ['URL 必须以 http:// 或 https:// 开头'],
                latencyMs: Date.now() - t0,
            });
        }
        baseUrl = u.href.replace(/\/+$/, '');
    } catch {
        return /** @type {PreflightResult} */ ({
            ok: false,
            stage: 'url',
            category: 'config',
            message: `无效的 URL：${apiUrl}`,
            hints: ['请填写完整地址，如 http://localhost:1455/v1'],
            latencyMs: Date.now() - t0,
        });
    }

    const headers = {};
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    // Stage 2: Health check
    const origin = stripV1(baseUrl);
    const healthUrl = `${origin}/health`;
    try {
        const resp = await fetch(healthUrl, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(effectiveTimeout),
        });
        if (!resp.ok && resp.status !== 404) {
            // Health endpoint returned error — not fatal, proceed to next stage
        }
    } catch (err) {
        const info = classifyFetchError(err, baseUrl);
        return /** @type {PreflightResult} */ ({
            ok: false,
            stage: 'health',
            category: info.category,
            errorCode: info.errorCode,
            message: info.message,
            hints: info.hints,
            normalizedBaseUrl: baseUrl,
            latencyMs: Date.now() - t0,
        });
    }

    // Stage 3: Models endpoint
    const modelsUrl = `${baseUrl}/models`;
    try {
        const resp = await fetch(modelsUrl, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(effectiveTimeout),
        });
        if (!resp.ok) {
            const info = classifyHttpError(resp.status, baseUrl);
            return /** @type {PreflightResult} */ ({
                ok: false,
                stage: 'models',
                category: info.category,
                statusCode: resp.status,
                message: info.message,
                hints: info.hints,
                normalizedBaseUrl: baseUrl,
                latencyMs: Date.now() - t0,
            });
        }
    } catch (err) {
        const info = classifyFetchError(err, baseUrl);
        return /** @type {PreflightResult} */ ({
            ok: false,
            stage: 'models',
            category: info.category,
            errorCode: info.errorCode,
            message: info.message,
            hints: info.hints,
            normalizedBaseUrl: baseUrl,
            latencyMs: Date.now() - t0,
        });
    }

    // Stage 4 (optional): Chat probe
    if (deepProbe && model) {
        const chatUrl = `${baseUrl}/chat/completions`;
        try {
            const resp = await fetch(chatUrl, {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model,
                    messages: [{ role: 'user', content: 'hi' }],
                    max_tokens: 1,
                    stream: false,
                }),
                signal: AbortSignal.timeout(effectiveTimeout * 2),
            });
            if (!resp.ok) {
                const info = classifyHttpError(resp.status, baseUrl);
                return /** @type {PreflightResult} */ ({
                    ok: false,
                    stage: 'chat_probe',
                    category: info.category,
                    statusCode: resp.status,
                    message: `模型 ${model} 调用失败：${info.message}`,
                    hints: info.hints,
                    normalizedBaseUrl: baseUrl,
                    latencyMs: Date.now() - t0,
                });
            }
        } catch (err) {
            const info = classifyFetchError(err, baseUrl);
            return /** @type {PreflightResult} */ ({
                ok: false,
                stage: 'chat_probe',
                category: info.category,
                errorCode: info.errorCode,
                message: info.message,
                hints: info.hints,
                normalizedBaseUrl: baseUrl,
                latencyMs: Date.now() - t0,
            });
        }
    }

    // All checks passed
    return /** @type {PreflightResult} */ ({
        ok: true,
        stage: deepProbe ? 'chat_probe' : 'models',
        category: 'ok',
        message: '连接正常',
        hints: [],
        normalizedBaseUrl: baseUrl,
        latencyMs: Date.now() - t0,
    });
}

export default { preflight };
