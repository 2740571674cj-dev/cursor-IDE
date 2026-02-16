# Progress: Cursor IDE Clone (Agent + UI)

Last updated: 2026-02-16

This document tracks what has been implemented in `D:\cursor IDE`, what is verified, and what remains to reach a closer 1:1 Cursor-like Agent experience.

## Current Status (High Level)

- Frontend (React + Vite) UI is interactive: workspace explorer, editor preview, agent panel, settings drawer.
- Electron main process provides IPC for:
  - Workspace folder selection + file tree + disk file read
  - LLM orchestration (OpenAI-compatible `chat.completions`) with streaming + tool calling
  - Shadow workspace review/apply/discard
- Agent has:
  - Streaming output + Stop
  - Tool-call visualization
  - Plan cards + blocking Ask UI
  - Shadow edits (do not write to disk until user applies)
  - Session memory across turns (backend SessionStore)

Build verification:
- `npm run build`: PASS
- `npm run build:electron`: PASS (NSIS)
- `npm run selftest:tools`: PASS
- `npm run selftest:e2e`: PASS (mock LLM, deterministic end-to-end Agent loop)
- `npm run selftest:electron`: PASS (Electron smoke test: IPC + renderer routing + mock agent turn)

## Architecture Snapshot

### Frontend

- `src/App.tsx`
  - Manages UI state: messages, request routing, workspacePath, openFiles/activeFile, pending changes count, settings drawer, review panel.
  - Parses `@file` references from input and sends `referencedFiles`.
  - Generates `requestId` per turn and routes IPC events to the correct placeholder agent message.
  - Holds `sessionId` for backend session memory.
  - Activity Console logs (in-memory): records llm/tool events, highlights errors/hangs, supports copy/export.

- `src/components/Sidebar.tsx`
  - Real workspace tree via IPC: `workspace:selectDirectory`, `workspace:getTree`
  - Persists last workspace path: `localStorage['last-workspace-path']`

- `src/components/AgentPanel/ChatHistory.tsx`
  - Markdown rendering + code highlighting
  - Tool-call cards
  - Plan card and Question card rendering (message types)

- `src/components/AgentPanel/AgentInput.tsx`
  - Mode selector (agent/plan/ask/debug)
  - Model selector
  - Stop button
  - "Ask" placeholder when awaiting user clarification

- `src/components/SettingsPage.tsx`
  - Drawer-based settings UI
  - Background image upload (data URL) + overlay opacity
  - Python SDK snippet parsing for base_url / api_key / model
  - API Key input is present; persistence is blocked at App-level storage (see below)

- `src/components/PendingChangesPanel.tsx`
  - "Review Changes" overlay panel with diff view
  - Uses IPC:
    - `shadow:getPendingChanges`
    - `shadow:commit`
    - `shadow:discard`

- `src/components/ConsolePanel.tsx`
  - Right-bottom floating "Activity Console" (expand/collapse)
  - Color-coded entries for tool calls/results, plans, responses, errors
  - Copy all + Export `.log` / `.json` + Clear

### Electron (main + services)

- `electron/main.cjs`
  - `workspace:*` IPC:
    - `workspace:selectDirectory`
    - `workspace:getTree`
    - `workspace:readFile` (disk read only)
  - LLM IPC:
    - `llm:chatStart`
    - `llm:abort`
    - `llm:resetSession`
  - Shadow IPC:
    - `shadow:getPendingChanges`
    - `shadow:commit`
    - `shadow:discard`
  - App IPC:
    - `app:quitWithCode` (used by automated smoke test)

- `electron/services/LLMService.js`
  - OpenAI-compatible chat.completions streaming
  - Aggregates streaming `delta.tool_calls` and guarantees a non-empty tool_call id if missing
  - Deterministic mock mode for regression tests (enabled only when `CURSOR_IDE_MOCK_LLM=1`)

- `electron/services/SessionRunner.js`
  - Runs the iterative tool loop (stream -> tool calls -> tool results -> repeat)
  - Normalizes *all* tool results into JSON strings (for stable frontend rendering and consistent tool messages)
  - Applies context budgeting (approx token estimation + trimming) to support larger workspaces without prompt bloat

- `electron/services/ContextBudgeter.js`
  - Approximates token usage and trims history + truncates large system context blocks
  - Prioritizes ephemeral IDE context and recent history within a budget

- `electron/services/ToolRegistry.js`
  - Tool set (Cursor-aligned names):
    - `Shell` (supports background + terminal file)
    - `Read` (text + images + PDF text extraction)
    - `Write`, `StrReplace`, `Delete` (Shadow workspace; Apply required)
    - `Glob`, `Grep` (ripgrep-backed), `SemanticSearch` (BM25 chunks)
    - `ReadLints`, `EditNotebook`, `TodoWrite`, `Task` (subagent)
    - `AskQuestion`, `SwitchMode`, `GenerateImage`, `WebSearch`, `WebFetch`
    - `ListMcpResources`, `FetchMcpResource`
  - Workspace boundary enforcement for tool paths via `_assertInsideWorkspace()`
  - Readonly mode enforcement (Plan / readonly Task): blocks edit tools defensively

- `electron/services/ShadowManager.js`
  - In-memory overlay per workspacePath
  - `readFile()` returns shadow content if present, else disk content
  - `writeFileInWorkspace()` writes to shadow overlay only
  - `getPendingChanges()` returns pending file changes list
  - `commit()` writes changes to disk, then clears shadow
  - `discard()` clears shadow without writing

- `electron/services/SessionStore.js`
  - `Map<sessionId, session>`
  - Persists `session.messages` across turns (backend-controlled memory)

- `electron/services/AgentOrchestrator.js`
  - Initializes session with system prompt (prompt file stored in `electron/resources`)
  - Injects IDE state per turn
  - Injects referenced file contents (Shadow-first) via a `<referenced_files>` block
  - Adds lightweight retrieval (`<retrieved_context>`) for large tasks (BM25 over file chunks via SemanticIndex)
  - Runs a tool loop: stream -> detect tool calls -> execute tools -> feed tool results -> repeat
  - Emits UI events:
    - `llm:chunk`, `llm:toolCall`, `llm:toolResult`, `llm:plan`, `llm:ask`, `llm:done`, `llm:error`

## Security & Data Handling Notes

- API Key persistence:
  - `src/App.tsx` strips `apiKey` from the object persisted under `CONFIG_KEY` in localStorage.
  - NOTE: The API Key still lives in renderer memory (React state) and is sent to the Electron main process in the LLM payload.
- Tool path boundary:
  - ToolRegistry enforces workspace boundary for tool-executed file operations.
- Referenced file injection (`@files`):
  - AgentOrchestrator enforces workspace boundary before reading any referenced file content.
  - Outside-workspace paths are replaced with `[Access denied (outside workspace)]` placeholders.
- Context bloat:
  - IDE state snapshot and referenced file blocks are injected as per-turn ephemeral messages (not persisted into session history).
  - SessionRunner applies budget-based trimming to keep prompts bounded on large repos.
- Mode switching:
  - Sessions track `promptMode`; switching modes reloads the correct system prompt and clears session history to ensure constraints (e.g. Plan readonly) apply.

## How To Run

Development:
1. `npm run dev`
2. In another terminal: `npm run electron:dev`

Build:
- `npm run build`
- `npm run build:electron`

Automated checks:
- `npm run selftest:tools`
- `npm run selftest:e2e`
- `npm run selftest:electron`

## Acceptance Tests (Manual)

1. Workspace
   - Open folder in Sidebar
   - Click a file -> editor shows disk content

2. Agent streaming & routing
   - Send a message -> streaming output appears in the correct agent placeholder
   - Send quickly twice / Stop then send -> no cross-talk between requests

3. Tool calls
   - Ask a question that triggers Grep/Read
   - Verify tool cards show correct args/results and do not "cross" when tools repeat

4. Ask mode
   - Trigger `AskQuestion`
   - UI shows QuestionCard and input placeholder switches
   - Reply continues the flow

5. Plan mode
   - Switch to Plan mode
   - Request an edit; verify it does not create shadow edits and yields a plan

6. Shadow edits
   - In Agent mode, ask for an edit -> pending changes count increases
   - Click Review -> view diff
   - Apply -> disk changes appear
   - Discard -> pending changes cleared without disk changes

## Open TODOs (Highest Priority)

1. Shell tool result schema completeness.
   - For foreground (non-backgrounded) commands, consider including `pid` and `terminal_file` in the returned JSON for UI parity.

2. Electron-level E2E (optional but ideal).
   - Current `selftest:e2e` validates the backend loop deterministically (mock LLM) in Node.
   - Consider adding a minimal packaged/unpacked Electron smoke test to validate IPC wiring and renderer event routing.

3. WebSearch robustness / provider strategy.
   - Current implementation can be blocked by HTML changes or rate limits; consider a key-based provider option and clear UI fallback messaging.

## Known Non-Goals (For Now)

- SemanticSearch / embeddings / reranking
- Terminal loop tooling (Shell allowlist, debug loop, etc.)
- Cursor-grade StrReplace multi-strategy matching cascade and conflict recovery
- Hunk-level accept/reject and advanced diff UX
