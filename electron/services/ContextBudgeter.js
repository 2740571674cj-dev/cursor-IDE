// Lightweight context budgeting for chat.completions.
// We estimate tokens ~ chars/4 and trim history + truncate large system context blocks.

class ContextBudgeter {
    _approxTokensFromText(text) {
        const s = (text == null) ? '' : String(text);
        // Very rough heuristic but stable.
        return Math.ceil(s.length / 4);
    }

    _approxTokensForMessage(msg) {
        if (!msg) return 0;
        let t = 0;
        t += this._approxTokensFromText(msg.role);
        t += this._approxTokensFromText(msg.name);
        t += this._approxTokensFromText(msg.tool_call_id);
        t += this._approxTokensFromText(msg.content);
        try {
            if (msg.tool_calls) t += this._approxTokensFromText(JSON.stringify(msg.tool_calls));
        } catch {
            // ignore
        }
        return t;
    }

    _truncateTaggedBlock(text, maxChars) {
        const s = String(text || '');
        if (s.length <= maxChars) return s;

        let truncated = s.slice(0, Math.max(0, maxChars));
        truncated += '\n...(truncated due to context budget)\n';

        const maybeClose = (tag) => {
            const open = `<${tag}>`;
            const close = `</${tag}>`;
            if (s.includes(open) && !truncated.includes(close)) {
                truncated += `${close}\n`;
            }
        };

        maybeClose('referenced_files');
        maybeClose('retrieved_context');
        return truncated;
    }

    assemble({
        historyMessages = [],
        ephemeralMessages = [],
        budgetTokens = 12000,
        reserveTokens = 2000,
    }) {
        const totalBudget = Math.max(1000, Number(budgetTokens) - Number(reserveTokens || 0));

        // Keep leading system messages (system prompt) if present.
        const hist = Array.isArray(historyMessages) ? historyMessages : [];
        let sysCount = 0;
        while (sysCount < hist.length && hist[sysCount]?.role === 'system') sysCount++;
        const systemPrefix = hist.slice(0, sysCount);
        const rest = hist.slice(sysCount);

        // Prefer keeping ephemeral system context; trim history first.
        let remaining = totalBudget;
        const out = [];

        const pushIfFits = (msg) => {
            const cost = this._approxTokensForMessage(msg);
            if (cost <= remaining) {
                out.push(msg);
                remaining -= cost;
                return true;
            }
            return false;
        };

        for (const m of systemPrefix) pushIfFits(m);

        // Keep ephemeral messages with a soft cap (avoid dominating budget).
        const ephemerals = Array.isArray(ephemeralMessages) ? ephemeralMessages : [];
        const maxEphemeral = Math.max(500, Math.floor(totalBudget * 0.35));
        let remainingForEphemeral = Math.min(remaining, maxEphemeral);
        const keptEphemeral = [];
        for (const m of ephemerals) {
            const cost = this._approxTokensForMessage(m);
            if (cost <= remainingForEphemeral) {
                keptEphemeral.push(m);
                remainingForEphemeral -= cost;
                continue;
            }

            // Best-effort truncation for large system blocks.
            if (m?.role === 'system' && typeof m?.content === 'string') {
                const maxChars = Math.max(200, remainingForEphemeral * 4);
                if (maxChars > 200) {
                    const next = { ...m, content: this._truncateTaggedBlock(m.content, maxChars) };
                    const nextCost = this._approxTokensForMessage(next);
                    if (nextCost <= remainingForEphemeral) {
                        keptEphemeral.push(next);
                        remainingForEphemeral -= nextCost;
                        continue;
                    }
                }
            }
            // Skip if still too large.
        }

        // Allocate remaining budget to history (from the end).
        remaining = remaining - (Math.min(remaining, maxEphemeral) - remainingForEphemeral);
        const selected = [];
        for (let i = rest.length - 1; i >= 0; i--) {
            const m = rest[i];
            const cost = this._approxTokensForMessage(m);
            if (cost > remaining) continue;
            selected.push({ index: i, msg: m, cost });
            remaining -= cost;
        }
        selected.sort((a, b) => a.index - b.index);

        // Backfill: ensure tool messages have their triggering assistant message (best-effort).
        const includedIdx = new Set(selected.map(x => x.index));
        const toolCallIds = new Set();
        for (const { msg } of selected) {
            if (msg?.role === 'tool' && msg.tool_call_id) toolCallIds.add(msg.tool_call_id);
        }
        if (toolCallIds.size > 0) {
            // Map tool_call_id -> assistant index
            const neededAssistantIdx = new Set();
            for (let i = rest.length - 1; i >= 0; i--) {
                const m = rest[i];
                if (m?.role !== 'assistant' || !Array.isArray(m?.tool_calls)) continue;
                for (const tc of m.tool_calls) {
                    const id = tc?.id;
                    if (id && toolCallIds.has(id)) neededAssistantIdx.add(i);
                }
            }
            for (const idx of neededAssistantIdx) {
                if (includedIdx.has(idx)) continue;
                const m = rest[idx];
                const cost = this._approxTokensForMessage(m);
                if (cost > remaining) continue;
                selected.push({ index: idx, msg: m, cost });
                includedIdx.add(idx);
                remaining -= cost;
            }
            selected.sort((a, b) => a.index - b.index);
        }

        for (const x of selected) out.push(x.msg);
        for (const m of keptEphemeral) out.push(m);

        // Final sanity: avoid pathological growth due to duplicate system prefix.
        // (Do not attempt deep dedupe; keep ordering stable.)
        return out;
    }

    /**
     * Compress oversized tool results by keeping head + tail.
     * Inspired by Claude Code's context management for large outputs.
     * @param {object} msg – A message with role 'tool'
     * @param {number} maxChars – Maximum character budget for content
     * @returns {object} – The message, possibly with truncated content
     */
    compressToolResult(msg, maxChars = 3000) {
        if (msg?.role !== 'tool') return msg;
        const content = String(msg.content || '');
        if (content.length <= maxChars) return msg;

        const headBudget = Math.floor(maxChars * 0.6);
        const tailBudget = Math.floor(maxChars * 0.3);
        const head = content.slice(0, headBudget);
        const tail = content.slice(-tailBudget);
        const omitted = content.length - headBudget - tailBudget;
        return {
            ...msg,
            content: `${head}\n\n...[truncated ${omitted} characters]...\n\n${tail}`
        };
    }

    /**
     * Trim session.messages to prevent unbounded memory growth.
     * Keeps system messages + the most recent N messages.
     * @param {object} session – Session object with .messages array
     * @param {number} maxMessages – Maximum non-system messages to keep
     */
    trimSessionMessages(session, maxMessages = 200) {
        if (!session?.messages || session.messages.length <= maxMessages) return;
        const systemMsgs = session.messages.filter(m => m.role === 'system');
        const rest = session.messages.filter(m => m.role !== 'system');
        if (rest.length <= maxMessages) return;
        const kept = rest.slice(-maxMessages);
        session.messages = [...systemMsgs, ...kept];
    }
}

export default new ContextBudgeter();
