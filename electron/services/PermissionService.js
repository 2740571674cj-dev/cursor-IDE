/**
 * PermissionService – Granular permission control for Agent tools.
 *
 * v3.0 changes:
 *   - executionMode support (strict / semi-auto / full-auto)
 *   - full-auto: no approval popups; dangerous commands hard-blocked
 *   - Shell safety whitelist + danger blacklist
 */

const LEVELS = { read: 0, write: 1, execute: 2, external: 3 };

// ── Dangerous command patterns (hard-block in full-auto, approval-required otherwise) ──
const DANGER_PATTERNS = [
    /\brm\s+-rf\b/i,
    /\bdel\s+\/s/i,
    /\bformat\s+[a-z]:/i,
    /\bdrop\s+table\b/i,
    /\btruncate\s+/i,
    /--force\b/,
    /\breset\s+--hard\b/,
    /\bpush\s+-f\b/,
    /\bgit\s+push\s+.*--force/i,
];

// ── Safe commands whitelist (allowed without confirmation in full-auto) ──
const SAFE_COMMANDS = [
    /^npm\s+(test|run\s+lint|run\s+test|run\s+check)/i,
    /^npx\s+(tsc|eslint|prettier)/i,
    /^tsc\s+--noEmit/i,
    /^git\s+(status|diff|log|branch|show)/i,
    /^node\s+--version/i,
    /^(cat|type|echo|pwd|ls|dir)\b/i,
];

/**
 * Check if a shell command contains dangerous patterns.
 * @returns {{ dangerous: boolean, pattern?: string }}
 */
function checkDangerousCommand(command) {
    if (!command || typeof command !== 'string') return { dangerous: false };
    for (const pat of DANGER_PATTERNS) {
        if (pat.test(command)) {
            return { dangerous: true, pattern: pat.source };
        }
    }
    return { dangerous: false };
}

/**
 * Check if a shell command is in the safe whitelist.
 */
function isSafeCommand(command) {
    if (!command || typeof command !== 'string') return false;
    const trimmed = command.trim();
    return SAFE_COMMANDS.some(pat => pat.test(trimmed));
}

class PermissionService {
    constructor() {
        /** Currently granted permission ceiling. */
        this._grantedLevel = 'execute'; // default
        /** Optional per-session overrides. */
        this._sessionOverrides = new Map();
    }

    /**
     * Maps a tool name to its permission level.
     */
    levelForTool(toolName, toolDef) {
        if (toolDef?.permissionLevel) return toolDef.permissionLevel;

        const mapping = {
            // read-level
            Read: 'read', Glob: 'read', Grep: 'read', SemanticSearch: 'read',
            ReadLints: 'read', ListMcpResources: 'read',
            // write-level
            Write: 'write', StrReplace: 'write', Delete: 'write', EditNotebook: 'write',
            // execute-level
            Shell: 'execute',
            // external-level
            WebSearch: 'external', WebFetch: 'external',
            FetchMcpResource: 'external', GenerateImage: 'external',
            // meta (always allowed)
            CreatePlan: 'read', AskQuestion: 'read', SwitchMode: 'read',
            TodoWrite: 'read', Task: 'read', Think: 'read',
        };
        return mapping[toolName] || 'read';
    }

    /**
     * Check if a tool is allowed under current permission + executionMode.
     *
     * @param {string} toolName
     * @param {object} toolDef
     * @param {object} context – { readonly, sessionId, executionMode, shellCommand }
     * @returns {{ allowed: boolean, blocked?: boolean, needsApproval?: boolean, reason?: string }}
     *
     * `blocked` = hard-block (full-auto dangerous cmd); won't prompt user.
     * `needsApproval` = needs user popup (strict/semi-auto).
     */
    check(toolName, toolDef, context) {
        const level = this.levelForTool(toolName, toolDef);
        const numLevel = LEVELS[level] ?? 0;
        const mode = context?.executionMode || 'semi-auto';

        // In readonly mode, only read-level tools are allowed.
        if (context?.readonly && numLevel > LEVELS.read) {
            return {
                allowed: false,
                reason: `Tool "${toolName}" requires "${level}" permission but session is readonly.`,
            };
        }

        // ── full-auto mode: zero popups, hard-block dangerous ──
        if (mode === 'full-auto') {
            // Shell commands: check danger blacklist, then safe whitelist
            if (toolName === 'Shell' && context?.shellCommand) {
                const { dangerous, pattern } = checkDangerousCommand(context.shellCommand);
                if (dangerous) {
                    return {
                        allowed: false,
                        blocked: true,
                        reason: `[HARD-BLOCK] Dangerous command pattern detected (${pattern}). Command: "${String(context.shellCommand).slice(0, 100)}"`,
                    };
                }
            }
            // full-auto: everything else is auto-allowed (no popups)
            return { allowed: true };
        }

        // ── strict / semi-auto modes ──

        // Shell commands: dangerous commands always require approval (any non-full-auto mode)
        if (toolName === 'Shell' && context?.shellCommand) {
            const { dangerous, pattern } = checkDangerousCommand(context.shellCommand);
            if (dangerous) {
                return {
                    allowed: false,
                    needsApproval: true,
                    reason: `Dangerous command detected (${pattern}). Requires manual approval.`,
                };
            }
        }

        // strict: write and above require approval
        if (mode === 'strict' && numLevel >= LEVELS.write) {
            return {
                allowed: false,
                needsApproval: true,
                reason: `[strict] Tool "${toolName}" (${level}) requires approval.`,
            };
        }

        // semi-auto: read/write auto; execute/external require approval
        if (mode === 'semi-auto' && numLevel >= LEVELS.execute) {
            return {
                allowed: false,
                needsApproval: true,
                reason: `[semi-auto] Tool "${toolName}" (${level}) requires approval.`,
            };
        }

        // Check session-specific override.
        const sid = context?.sessionId;
        if (sid && this._sessionOverrides.has(sid)) {
            const ceiling = this._sessionOverrides.get(sid);
            if (numLevel > (LEVELS[ceiling] ?? 0)) {
                return {
                    allowed: false,
                    needsApproval: true,
                    reason: `Tool "${toolName}" needs "${level}" permission (session ceiling: "${ceiling}").`,
                };
            }
        }

        // Check global ceiling.
        if (numLevel > (LEVELS[this._grantedLevel] ?? 0)) {
            return {
                allowed: false,
                needsApproval: true,
                reason: `Tool "${toolName}" needs "${level}" permission (granted: "${this._grantedLevel}").`,
            };
        }

        return { allowed: true };
    }

    /** Grant a new global ceiling. */
    grant(level) {
        if (!(level in LEVELS)) throw new Error(`Unknown permission level: ${level}`);
        this._grantedLevel = level;
    }

    /** Set a per-session ceiling. */
    setSessionCeiling(sessionId, level) {
        if (!(level in LEVELS)) throw new Error(`Unknown permission level: ${level}`);
        this._sessionOverrides.set(sessionId, level);
    }

    /** Remove per-session override. */
    clearSessionCeiling(sessionId) {
        this._sessionOverrides.delete(sessionId);
    }

    /** Get current state for debugging / UI. */
    getStatus() {
        return {
            globalCeiling: this._grantedLevel,
            sessionOverrides: Object.fromEntries(this._sessionOverrides),
        };
    }
}

export default new PermissionService();
export { PermissionService, LEVELS, checkDangerousCommand, isSafeCommand, DANGER_PATTERNS, SAFE_COMMANDS };
