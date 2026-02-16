class SessionStore {
    constructor() {
        this.sessions = new Map();
    }

    /**
     * Get or create a session.
     * @param {string} sessionId 
     * @param {Object} context - initial context like workspacePath, mode
     */
    getOrCreate(sessionId, context = {}) {
        if (!this.sessions.has(sessionId)) {
            this.sessions.set(sessionId, {
                messages: [], // Chat history
                todos: [], // TodoWrite state (Cursor-like)
                workspacePath: context.workspacePath,
                mode: context.mode,
                promptMode: context.mode, // Track which mode's prompt is loaded
                createdAt: Date.now(),
                lastActiveAt: Date.now()
            });
        }
        const session = this.sessions.get(sessionId);
        // Update context if changed
        if (context.workspacePath) session.workspacePath = context.workspacePath;
        // Note: We do NOT automatically update 'mode' here anymore, 
        // to allow AgentOrchestrator to detect mode changes vs promptMode.

        session.lastActiveAt = Date.now();

        return session;
    }

    getSession(sessionId) {
        return this.sessions.get(sessionId);
    }

    addMessage(sessionId, message) {
        const session = this.sessions.get(sessionId);
        if (session) {
            session.messages.push(message);
            session.lastActiveAt = Date.now();
        }
    }

    clearSession(sessionId) {
        if (this.sessions.has(sessionId)) {
            const session = this.sessions.get(sessionId);
            session.messages = []; // Clear messages but keep config
            session.todos = [];
            session.lastActiveAt = Date.now();
        }
    }

    /**
     * 获取未完成的 todos（pending / in_progress）。
     * 支持传入 sessionId 查 store，也支持直接传 session 对象。
     */
    getPendingTodos(sessionId, sessionOverride) {
        const session = sessionOverride || this.sessions.get(sessionId);
        if (!session || !Array.isArray(session.todos)) return [];
        return session.todos.filter(t => t.status === 'pending' || t.status === 'in_progress');
    }

    /**
     * 检查会话历史中是否有 CreatePlan 工具的成功调用。
     */
    hasPlanInHistory(sessionId, sessionOverride) {
        const session = sessionOverride || this.sessions.get(sessionId);
        if (!session || !Array.isArray(session.messages)) return false;
        return session.messages.some(m => {
            if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) return false;
            return m.tool_calls.some(tc => tc.function?.name === 'CreatePlan');
        });
    }

    deleteSession(sessionId) {
        this.sessions.delete(sessionId);
    }
}

export default new SessionStore();
