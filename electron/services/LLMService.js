import OpenAI from 'openai';
import fs from 'fs';

class LLMService {
    constructor() {
        this.openai = null;
        this.currentConfig = null;
        // Deterministic stub for regression tests (opt-in via env var)
        this.mock = {
            enabled: false,
            cursor: 0,
            responses: [],
        };
    }

    getConfig() {
        return this.currentConfig;
    }

    _mockAllowed() {
        return process.env.CURSOR_IDE_MOCK_LLM === '1';
    }

    configure(config) {
        const nextMock = config?.mock;
        if (this._mockAllowed() && nextMock && nextMock.enabled) {
            this.currentConfig = { ...config, apiKey: undefined };
            this.mock.enabled = true;
            this.mock.cursor = 0;
            this.mock.responses = Array.isArray(nextMock.responses) ? nextMock.responses : [];
            // In mock mode we do not require a real OpenAI client.
            this.openai = null;
            return;
        }

        // Disable mock if not explicitly enabled
        this.mock.enabled = false;
        this.mock.cursor = 0;
        this.mock.responses = [];

        if (
            this.currentConfig &&
            this.currentConfig.apiKey === config.apiKey &&
            this.currentConfig.baseUrl === config.baseUrl
        ) {
            return;
        }

        this.currentConfig = config;
        this.openai = new OpenAI({
            apiKey: config.apiKey || 'dummy',
            baseURL: config.baseUrl,
            dangerouslyAllowBrowser: true
        });
    }

    async generateImage({ prompt, model = 'gpt-image-1', size = '1024x1024' }) {
        if (this.mock.enabled) throw new Error('LLMService.generateImage is not available in mock mode');
        if (!this.openai) throw new Error('LLMService not configured');

        // Try OpenAI SDK first.
        try {
            const res = await this.openai.images.generate({
                model,
                prompt,
                size,
                // Prefer base64 to avoid network fetch + expiring URLs.
                response_format: 'b64_json',
            });
            return res;
        } catch (e) {
            // Fallback to raw fetch for some OpenAI-compatible gateways.
            const cfg = this.currentConfig;
            const base = (cfg?.baseUrl || '').replace(/\/+$/, '');
            if (!base) throw e;

            const url = `${base}/images/generations`;
            const r = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(cfg?.apiKey ? { 'Authorization': `Bearer ${cfg.apiKey}` } : {}),
                },
                body: JSON.stringify({
                    model,
                    prompt,
                    size,
                    response_format: 'b64_json',
                }),
            });
            const txt = await r.text();
            if (!r.ok) {
                throw new Error(`Image generation failed: HTTP ${r.status} ${r.statusText}\n${txt}`);
            }
            try {
                return JSON.parse(txt);
            } catch {
                throw new Error(`Image generation returned non-JSON: ${txt.slice(0, 500)}`);
            }
        }
    }

    async editImage({ prompt, model = 'gpt-image-1', imagePaths = [], size = '1024x1024' }) {
        if (this.mock.enabled) throw new Error('LLMService.editImage is not available in mock mode');
        if (!this.openai) throw new Error('LLMService not configured');
        if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
            throw new Error('editImage requires at least one image path');
        }

        const images = imagePaths.map(p => fs.createReadStream(p));
        return await this.openai.images.edit({
            model,
            prompt,
            image: images.length === 1 ? images[0] : images,
            size,
        });
    }

    async createVariationImage({ model = 'gpt-image-1', imagePath, size = '1024x1024' }) {
        if (this.mock.enabled) throw new Error('LLMService.createVariationImage is not available in mock mode');
        if (!this.openai) throw new Error('LLMService not configured');
        if (!imagePath) throw new Error('createVariationImage requires imagePath');

        const image = fs.createReadStream(imagePath);
        // `createVariation` has no prompt parameter.
        return await this.openai.images.createVariation({
            model,
            image,
            size,
            response_format: 'b64_json',
        });
    }

    // ── Retry / Watchdog helpers ──────────────────────────────────────
    static _isRetryable(err) {
        if (!err) return false;
        if (String(err.code || '').toUpperCase() === 'STREAM_IDLE_TIMEOUT') return true;
        const msg = String(err.message || err.code || '');
        if (/ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR_SOCKET|socket hang up/i.test(msg)) return true;
        const status = err.status || err.statusCode || 0;
        if ([502, 503, 504, 429].includes(status)) return true;
        if (/502|503|504|too many requests|rate limit/i.test(msg)) return true;
        return false;
    }

    static _getIdleTimeoutMs() {
        const env = parseInt(process.env.CURSOR_IDE_STREAM_IDLE_TIMEOUT_MS || '', 10);
        // Default a bit higher to avoid false positives on long-thinking models/providers.
        return Number.isFinite(env) && env > 0 ? env : 90000;
    }

    static _getMaxRetries() {
        const env = parseInt(process.env.CURSOR_IDE_STREAM_MAX_RETRIES || '', 10);
        return Number.isFinite(env) && env >= 0 ? env : 2;
    }

    async streamChat({ messages, model, tools, signal, onChunk, onToolCall, onError }) {
        if (this.mock.enabled) {
            try {
                const idx = this.mock.cursor++;
                const resp = this.mock.responses[idx];
                if (!resp) {
                    onChunk('[MOCK_LLM] No more scripted responses.\n');
                    return;
                }

                const chunks = Array.isArray(resp.chunks) ? resp.chunks : [];
                for (const c of chunks) {
                    if (signal?.aborted) break;
                    if (c) onChunk(String(c));
                }

                const tcs = Array.isArray(resp.tool_calls) ? resp.tool_calls : [];
                if (tcs.length > 0) {
                    const normalized = tcs.map((tc, i) => ({
                        index: Number.isFinite(tc?.index) ? tc.index : i,
                        id: tc?.id || '',
                        type: 'function',
                        function: {
                            name: tc?.function?.name || '',
                            arguments: tc?.function?.arguments || '',
                        },
                    }));
                    onToolCall(normalized);
                }
                return;
            } catch (e) {
                onError(e);
                return;
            }
        }

        if (!this.openai) {
            throw new Error('LLMService not configured');
        }

        const maxRetries = LLMService._getMaxRetries();
        let lastError = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (signal?.aborted) return;

            // Exponential backoff for retries
            if (attempt > 0) {
                const delayMs = Math.min(500 * Math.pow(3, attempt - 1), 5000);
                console.warn(`[LLMService] Retry ${attempt}/${maxRetries} after ${delayMs}ms (last error: ${lastError?.message || 'idle timeout'})`);
                await new Promise(r => setTimeout(r, delayMs));
                if (signal?.aborted) return;
            }

            try {
                const result = await this._streamOnce({ messages, model, tools, signal, onChunk });

                // Finalize tool calls
                const finalToolCalls = Object.values(result.toolCalls).map((tc, i) => {
                    if (!tc.id) tc.id = `toolcall-${i}-${Date.now()}`;
                    return tc;
                });
                if (finalToolCalls.length > 0) {
                    onToolCall(finalToolCalls);
                }
                return; // Success – exit retry loop

            } catch (error) {
                if (error.name === 'AbortError') return; // User-initiated abort
                lastError = error;

                if (LLMService._isRetryable(error) && attempt < maxRetries) {
                    continue; // Retry
                }

                // Final failure – propagate
                error.retryable = LLMService._isRetryable(error);
                error.attempts = attempt + 1;
                onError(error);
                return;
            }
        }
    }

    /**
     * Single stream attempt with idle-timeout watchdog.
     * Returns { toolCalls } on success; throws on error or idle timeout.
     */
    async _streamOnce({ messages, model, tools, signal, onChunk }) {
        const idleTimeoutMs = LLMService._getIdleTimeoutMs();
        // Per-attempt warning guard (avoid log spam).
        this._warnedMissingToolIndex = false;

        const params = {
            model,
            messages,
            stream: true,
        };
        if (tools && tools.length > 0) {
            params.tools = tools;
        }

        // Create a child AbortController so we can abort on idle without affecting the parent
        const childAc = new AbortController();
        const onParentAbort = () => childAc.abort();
        if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

        let idleTimer = null;
        const resetIdleTimer = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                childAc.abort();
            }, idleTimeoutMs);
        };

        try {
            const stream = await this.openai.chat.completions.create(params, { signal: childAc.signal });

            const currentToolCalls = {};
            // Some OpenAI-compatible gateways omit tc.index or send non-numeric indexes.
            // If we keyed by "undefined", multiple calls would merge and break the loop.
            const idToIndex = new Map();
            let nextSyntheticIndex = 0;
            resetIdleTimer();

            for await (const chunk of stream) {
                if (signal?.aborted) break;
                resetIdleTimer(); // Reset watchdog on every chunk

                const delta = chunk.choices?.[0]?.delta;
                if (!delta) continue;

                if (delta.content) {
                    onChunk(delta.content);
                }

                // ── Standard tool_calls aggregation (with backfill) ──
                if (delta.tool_calls) {
                    for (const tc of delta.tool_calls) {
                        let index = (Number.isFinite(tc.index) ? tc.index : null);
                        if (index == null) {
                            const id = tc.id || '';
                            if (id && idToIndex.has(id)) {
                                index = idToIndex.get(id);
                            } else {
                                index = nextSyntheticIndex++;
                                if (id) idToIndex.set(id, index);
                                // Avoid log spam: only warn once per stream attempt.
                                if (!this._warnedMissingToolIndex) {
                                    this._warnedMissingToolIndex = true;
                                    console.warn('[LLMService] tool_call missing/invalid index; using synthetic indexes');
                                }
                            }
                        }
                        if (!currentToolCalls[index]) {
                            currentToolCalls[index] = {
                                index,
                                id: tc.id || '',
                                type: 'function',
                                function: {
                                    name: tc.function?.name || '',
                                    arguments: tc.function?.arguments || ''
                                }
                            };
                        } else {
                            // Backfill id/name from later chunks if initially empty
                            if (tc.id && !currentToolCalls[index].id) {
                                currentToolCalls[index].id = tc.id;
                            }
                            if (tc.function?.name && !currentToolCalls[index].function.name) {
                                currentToolCalls[index].function.name = tc.function.name;
                            }
                            if (tc.function?.arguments) {
                                currentToolCalls[index].function.arguments += tc.function.arguments;
                            }
                        }
                    }
                }

                // ── Legacy function_call support (some providers) ──
                if (delta.function_call) {
                    if (!currentToolCalls[0]) {
                        currentToolCalls[0] = {
                            index: 0,
                            id: '',
                            type: 'function',
                            function: { name: '', arguments: '' }
                        };
                    }
                    if (delta.function_call.name && !currentToolCalls[0].function.name) {
                        currentToolCalls[0].function.name = delta.function_call.name;
                    }
                    if (delta.function_call.arguments) {
                        currentToolCalls[0].function.arguments += delta.function_call.arguments;
                    }
                }
            }

            if (idleTimer) clearTimeout(idleTimer);

            // If the child was aborted due to idle (not parent), treat as retryable error
            if (childAc.signal.aborted && !signal?.aborted) {
                const err = new Error(`Stream idle timeout (${idleTimeoutMs}ms with no data)`);
                err.code = 'STREAM_IDLE_TIMEOUT';
                throw err;
            }

            return { toolCalls: currentToolCalls };

        } finally {
            if (idleTimer) clearTimeout(idleTimer);
            if (signal) signal.removeEventListener('abort', onParentAbort);
        }
    }

    async chat({ messages, model, tools, signal }) {
        if (this.mock.enabled) throw new Error('LLMService.chat is not available in mock mode');
        if (!this.openai) throw new Error('LLMService not configured');

        return await this.openai.chat.completions.create({
            model,
            messages,
            tools: tools && tools.length > 0 ? tools : undefined,
            stream: false
        }, { signal });
    }
}

export default new LLMService();
