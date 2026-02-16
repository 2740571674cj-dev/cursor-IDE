// Shared Types

export type ExecutionMode = 'strict' | 'semi-auto' | 'full-auto';

export interface PlanScoreDimension {
    name: string;
    maxScore: number;
    score: number;
    reason: string;
}

export interface PlanScoreResult {
    score: number;
    grade: 'S' | 'A' | 'B' | 'C' | 'D';
    dimensions: PlanScoreDimension[];
    autoApproved?: boolean;
    error?: { code: string; message: string };
}

export interface Message {
    role: 'user' | 'agent';
    content: string;
    codeBlock?: { filename: string; language: string; code: string };
    files?: { name: string; size: string; desc: string }[];
    toolCalls?: ToolCall[];
    requestId?: string; // New: For event routing
    type?: 'text' | 'plan' | 'question' | 'todos' | 'summary'; // New: Message type (v3.0: + summary)
    planData?: { title: string; steps: string[]; scoreResult?: PlanScoreResult }; // New: For plan card (v3.0: include score)
    questionData?: { question: string; toolCallId: string }; // New: For question card
    todosData?: { todos: Todo[]; message?: string }; // New: For todos card
    summaryData?: SummaryData; // v3.0: For summary card
}

export interface ToolCall {
    id: string;
    name: string;
    args: any;
    result?: string;
    status: 'running' | 'done' | 'error';
    execution_time_ms?: number;
}

export interface LogEntry {
    id: string;
    timestamp: number;
    requestId?: string;
    type: 'info' | 'warn' | 'tool-call' | 'tool-result' | 'error' | 'plan' | 'agent-response';
    summary: string;
    details?: any;
}

// v3.0: Todo item
export interface Todo {
    id: string;
    content: string;
    status: 'pending' | 'in_progress' | 'completed' | 'error';
}

// Phase X: Stop reason enumeration
export type StopReason =
    | 'goal_reached'
    | 'incomplete_todos'
    | 'incomplete_workflow'
    | 'guard_retry_exhausted'
    | 'preflight_auth_blocked'
    | 'iteration_limit'
    | 'user_abort'
    | 'model_stop_without_content'
    | 'watchdog_timeout';

// v3.0: Summary data for SummaryCard (Phase X: extended)
export interface SummaryData {
    status: 'success' | 'partial' | 'failed';
    stopReason?: StopReason;
    iterations: number;
    toolCalls: number;
    filesChanged: number;
    durationMs?: number;
    changes: { file: string; desc: string }[];
    pendingTodos?: { id: string; content: string; status: string }[];
    guardAttempts?: number;
    warnings: string[];
    suggestions: string[];
}

export interface AppConfig {
    backgroundUrl: string;
    backgroundEnabled: boolean; // New: Master switch
    backgroundOpacity: number;  // New: Overlay opacity (0-1)
    modelName: string;
    imageModelName: string; // New: Image generation model
    mode: 'agent' | 'plan' | 'ask' | 'debug'; // New: Agent mode
    apiUrl: string;
    savedModels: string[];
    apiKey: string; // New: OpenAI API Key
    codexEnabled: boolean; // Codex proxy toggle
    codexUrl: string; // Codex proxy base URL (e.g. http://localhost:1455/v1)
    startupBehavior: 'lastProject' | 'dashboard'; // Startup behavior
    recentProjects: { name: string; path: string }[]; // Recent projects list
    executionMode: ExecutionMode; // Agent execution mode
}

export const DEFAULT_CONFIG: AppConfig = {
    backgroundUrl: '',
    backgroundEnabled: true,
    backgroundOpacity: 0.7, // Default 70% black overlay
    modelName: '',
    imageModelName: '',
    mode: 'agent',
    apiUrl: '',
    savedModels: ['Claude 3.5 Sonnet', 'GPT-4o', 'DeepSeek-V3'],
    apiKey: '',
    codexEnabled: false,
    codexUrl: 'http://localhost:1455/v1',
    startupBehavior: 'dashboard',
    recentProjects: [],
    executionMode: 'semi-auto',
};

export const CONFIG_KEY = 'cursor-clone-config-v2';

// File System Types
export interface WorkspaceNode {
    name: string;
    type: 'file' | 'folder';
    path: string; // Absolute path
    children?: WorkspaceNode[];
}
