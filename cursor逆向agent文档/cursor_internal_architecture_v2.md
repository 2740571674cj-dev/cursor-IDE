# Cursor Agent: Internal Architecture Technical Whitepaper v2.0

> **Classification**: INTERNAL — Engineering Onboarding (L6+)
> **Author**: Chief AI Architect, Cursor AI Systems Team
> **Last Updated**: 2026-02-15
> **Document Version**: 2.0.0-rc1

---

## Table of Contents

- [Chapter 0: Executive Architecture Overview](#chapter-0-executive-architecture-overview)
- [Chapter 1: Core Agent Orchestration & Intent Classification](#chapter-1-core-agent-orchestration--intent-classification)
- [Chapter 2: Advanced Retrieval-Augmented Generation (RAG) Strategy](#chapter-2-advanced-retrieval-augmented-generation-rag-strategy)
- [Chapter 3: System Prompt Deconstruction (The "God Prompt")](#chapter-3-system-prompt-deconstruction-the-god-prompt)
- [Chapter 4: Code Generation & Fast Apply Mechanism](#chapter-4-code-generation--fast-apply-mechanism)
- [Chapter 5: Context Window Budget & Pruning](#chapter-5-context-window-budget--pruning)
- [Chapter 6: Error Correction & Terminal Feedback Loop](#chapter-6-error-correction--terminal-feedback-loop)
- [Chapter 7: Subagent Architecture & Parallelism](#chapter-7-subagent-architecture--parallelism)
- [Chapter 8: Communication Schemas & Data Structures](#chapter-8-communication-schemas--data-structures)
- [Appendix A: Glossary of Internal Terms](#appendix-a-glossary-of-internal-terms)
- [Appendix B: Model Routing Table](#appendix-b-model-routing-table)
- [Appendix C: Behavioral Heuristics & Undocumented Patterns](#appendix-c-behavioral-heuristics--undocumented-patterns)
- [Appendix D: Mode Switch Decision Matrix](#appendix-d-mode-switch-decision-matrix)
- [Appendix E: Complete Prompt Assembly Pseudocode](#appendix-e-complete-prompt-assembly-pseudocode)
- [Appendix F: Core Implementation Blueprints](#appendix-f-core-implementation-blueprints)
- [Appendix G: RAG & Context Parameter Tuning](#appendix-g-rag--context-parameter-tuning)

---

## Preamble: Methodology & Sources

This whitepaper is constructed from three primary evidence classes:

| Source Class | Description | Confidence |
|---|---|---|
| **Direct Observation (L1)** | Verbatim extraction from the live system prompt injected into the Agent context at runtime. Includes all tool definitions, output constraints, safety rails, and orchestration rules. | **Definitive** |
| **Behavioral Analysis (L2)** | Patterns inferred from runtime behavior: tool call sequencing, context window composition, diff application mechanics, subagent dispatch patterns. | **High** |
| **Architecture Inference (L3)** | Extrapolation from state-of-the-art techniques (Speculative Decoding, Hybrid RAG, Cross-encoder Reranking, AST-based Pruning) that align with observed behavior. | **Medium-High** |

Throughout this document, claims are tagged with their evidence class: `[L1]`, `[L2]`, or `[L3]`.

---

## Chapter 0: Executive Architecture Overview

### 0.1 System Topology

Cursor is architecturally a **fork of VS Code** (Electron-based) with a custom Extension Host layer that intercepts editor events and routes them through a proprietary AI orchestration backend. The system can be decomposed into four primary tiers:

```mermaid
graph TD
    subgraph clientTier ["Client Tier (Electron)"]
        Editor["Monaco Editor"]
        ExtHost["Extension Host (Cursor Fork)"]
        FileWatcher["File System Watcher"]
        TermMux["Terminal Multiplexer"]
        LSP["Language Server Protocol Client"]
    end

    subgraph orchestrationTier ["Orchestration Tier (Cursor Server)"]
        Gateway["API Gateway / WebSocket Hub"]
        IntentRouter["Intent Classification Router"]
        ContextAssembler["Context Window Assembler"]
        RAGPipeline["RAG Pipeline"]
        AgentOrchestrator["Agent Orchestrator"]
        DiffEngine["Diff / Fast Apply Engine"]
        SessionStore["Session State Store"]
    end

    subgraph indexTier ["Index Tier"]
        EmbeddingStore["Vector Store (Embeddings)"]
        BM25Index["Sparse Index (BM25)"]
        ASTCache["AST Cache"]
        GitGraph["Git History Graph"]
        DepTree["Dependency Tree Index"]
    end

    subgraph modelTier ["Model Tier (LLM Providers)"]
        PrimaryLLM["Primary LLM (Claude / GPT-4)"]
        FastModel["Fast Model (Distilled)"]
        EmbeddingModel["Embedding Model"]
        RerankerModel["Cross-Encoder Reranker"]
        FIMModel["FIM Model (Copilot++)"]
    end

    Editor -->|"keystrokes, selections"| ExtHost
    ExtHost -->|"structured request"| Gateway
    FileWatcher -->|"file change events"| ExtHost
    TermMux -->|"terminal output"| ExtHost
    LSP -->|"diagnostics, symbols"| ExtHost

    Gateway --> IntentRouter
    IntentRouter --> ContextAssembler
    ContextAssembler --> RAGPipeline
    RAGPipeline --> EmbeddingStore
    RAGPipeline --> BM25Index
    RAGPipeline --> ASTCache
    RAGPipeline --> GitGraph
    RAGPipeline --> DepTree

    ContextAssembler --> AgentOrchestrator
    AgentOrchestrator --> PrimaryLLM
    AgentOrchestrator --> FastModel
    AgentOrchestrator --> FIMModel

    RAGPipeline --> EmbeddingModel
    RAGPipeline --> RerankerModel

    PrimaryLLM -->|"tool calls / text"| AgentOrchestrator
    AgentOrchestrator --> DiffEngine
    DiffEngine -->|"file mutations"| Gateway
    Gateway -->|"apply diffs"| ExtHost
    ExtHost -->|"write to disk"| Editor

    AgentOrchestrator --> SessionStore
```

### 0.2 Request Lifecycle: Keystroke to Response

The end-to-end latency budget for a typical Agent interaction is approximately **2-15 seconds** for the first token (TTFT) depending on context complexity. The following sequence diagram captures the critical path:

```mermaid
sequenceDiagram
    participant User
    participant Editor as Monaco Editor
    participant ExtHost as Extension Host
    participant Server as Cursor Server
    participant RAG as RAG Pipeline
    participant LLM as Primary LLM
    participant Apply as Fast Apply

    User->>Editor: Types message / Cmd+K / Tab
    Editor->>ExtHost: Capture intent + cursor context
    ExtHost->>ExtHost: Collect ambient context (open files, selections, diagnostics)
    ExtHost->>Server: POST /agent/invoke {intent, context_bundle}

    Server->>Server: Intent Classification
    Server->>RAG: Retrieve relevant code chunks
    RAG->>RAG: Hybrid Search (Dense + Sparse)
    RAG->>RAG: Cross-encoder Rerank (Top-k)
    RAG-->>Server: Ranked context chunks

    Server->>Server: Assemble System Prompt + Context Window
    Server->>LLM: Stream completion request

    loop Agentic Tool Loop
        LLM-->>Server: Tool call (e.g., read_file, grep)
        Server->>Server: Execute tool
        Server-->>LLM: Tool result
    end

    LLM-->>Server: Final response (text + diffs)
    Server->>Apply: Process diffs through Fast Apply
    Apply-->>Server: Validated file mutations
    Server-->>ExtHost: Stream response + file edits
    ExtHost->>Editor: Apply edits + render response
    Editor->>User: Display result
```

### 0.3 Key Design Principles

| Principle | Implementation |
|---|---|
| **Non-destructive by default** | All file mutations go through a diff pipeline; no raw file overwrites. Agent cannot `git push --force` without explicit user request. `[L1]` |
| **Context is king** | Up to 70% of the token budget can be allocated to retrieved context rather than conversation history. `[L2]` |
| **Tool-mediated interaction** | The LLM never directly touches the filesystem. All I/O is mediated through typed tool interfaces with validation. `[L1]` |
| **Fail-safe agentic loops** | Recursive agent loops have implicit depth limits and timeout budgets (`block_until_ms`). `[L1]` |
| **Progressive disclosure** | Simple tasks use direct tool calls; complex tasks spawn subagents with isolated contexts. `[L1]` |

---

## Chapter 1: Core Agent Orchestration & Intent Classification

### 1.1 Intent Classification Router

The Intent Classification Router is the first decision point after a user interaction reaches the Cursor server. It determines which execution pathway to activate based on the interaction surface and content analysis.

#### 1.1.1 Interaction Surfaces & Mode Mapping

```mermaid
graph TD
    UserAction["User Action"]

    UserAction --> TabKey{"Tab Key Pressed?"}
    UserAction --> CmdK{"Cmd+K / Ctrl+K?"}
    UserAction --> ChatPanel{"Chat Panel Message?"}
    UserAction --> ComposerPanel{"Composer / Agent Panel?"}

    TabKey -->|"Yes"| FIMPipeline["FIM Pipeline (Copilot++)"]
    CmdK -->|"Yes"| InlineEdit["Inline Edit Mode"]
    ChatPanel -->|"Yes"| IntentClassify{"Classify Intent"}
    ComposerPanel -->|"Yes"| AgentMode["Full Agent Mode"]

    IntentClassify --> AskIntent["Ask Mode (Read-only)"]
    IntentClassify --> EditIntent["Edit Mode (Single file)"]
    IntentClassify --> DebugIntent["Debug Mode (Diagnostic)"]
    IntentClassify --> PlanIntent["Plan Mode (Read-only + Plan)"]

    AgentMode --> AgentLoop["Agentic Tool Loop"]

    FIMPipeline --> SpecDecode["Speculative Decoding Engine"]
    InlineEdit --> FastApply["Fast Apply Engine"]
```

#### 1.1.2 Mode Definitions and Tool Availability

Each mode has a distinct set of available tools and behavioral constraints. This is enforced at the system prompt level: `[L1]`

| Mode | Tool Access | Write Permissions | Description |
|---|---|---|---|
| **Ask** | `Read`, `Grep`, `Glob`, `SemanticSearch`, `Task(readonly)`, `WebSearch`, `WebFetch` | **None** | Read-only exploration and Q&A. Cannot modify files. |
| **Edit** | All tools | **Full** | Single or multi-file editing with full tool access. |
| **Agent (Composer)** | All tools + `Task` (subagents) | **Full** | Multi-step agentic execution with subagent orchestration. |
| **Plan** | `Read`, `Grep`, `Glob`, `SemanticSearch`, `Task(readonly)`, `WebSearch`, `WebFetch`, `CreatePlan`, `AskQuestion` | **None** | Collaborative planning mode. Must call `CreatePlan` to present plan. All edits blocked until user confirms. `[L1]` |
| **Debug** | All tools | **Full** | Systematic troubleshooting with runtime evidence focus. |

The mode is set by the system via a `<system_reminder>` injection: `[L1]`

```
<system_reminder>
Plan mode is active. The user indicated that they do not want you to execute yet -- 
you MUST NOT make any edits, run any non-readonly tools (including changing configs 
or making commits), or otherwise make any changes to the system. This supersedes 
any other instructions you have received.
</system_reminder>
```

**Critical behavioral constraint**: The `<system_reminder>` tag can override all other instructions. This is the primary mechanism for enforcing mode restrictions. `[L1]`

#### 1.1.3 Intent Subclassification within Agent Mode

Within the full Agent mode, the LLM performs implicit intent classification on each user message to determine the optimal execution strategy:

```python
# Pseudocode: Intent classification logic (inferred from behavioral analysis) [L2]
def classify_agent_intent(user_message: str, context: AgentContext) -> ExecutionPlan:
    """
    The LLM implicitly performs this classification via its system prompt
    instructions. There is no separate classifier model.
    """

    # Check for explicit mode switch requests
    if contains_planning_language(user_message):  # "plan", "design", "approach"
        return SwitchMode(target="plan", explanation="Task has trade-offs")

    # Check for terminal/command intent
    if requires_shell_execution(user_message):  # "run", "install", "build"
        return ExecutionPlan(primary_tool="Shell", strategy="command_then_verify")

    # Check for multi-file scope
    if scope_analysis(user_message) == "multi_file":
        return ExecutionPlan(
            strategy="plan_execute_verify",
            use_subagents=True,
            parallel_exploration=True
        )

    # Check for single-file edit
    if scope_analysis(user_message) == "single_file":
        return ExecutionPlan(
            strategy="read_then_edit",
            primary_tool="StrReplace"
        )

    # Default: exploration then action
    return ExecutionPlan(strategy="explore_then_act")
```

### 1.2 The Shadow Workspace Protocol

#### 1.2.1 Concept

The "Shadow Workspace" is a conceptual model for how Cursor ensures non-destructive execution during complex multi-step operations. It is not a literal VFS implementation but rather a combination of three mechanisms: `[L2]`

1. **Diff-based mutations**: File changes are never applied via raw write. They go through `StrReplace` (exact string match replacement) or `Write` (full file write with preview), both of which can be reverted.
2. **Subagent isolation**: The `Task` tool can launch subagents with `readonly: true`, which physically prevents them from calling any write-capable tools.
3. **Git safety protocol**: A comprehensive set of rules prevents irreversible git operations.

```mermaid
graph TD
    subgraph shadowWorkspace ["Shadow Workspace Protocol"]
        UserFS["User File System (Real)"]
        DiffBuffer["Diff Buffer (Pending Changes)"]
        ReadonlyView["Readonly Subagent View"]

        AgentLLM["Agent LLM"] -->|"StrReplace(old, new)"| DiffBuffer
        AgentLLM -->|"Write(path, contents)"| DiffBuffer
        DiffBuffer -->|"User accepts"| UserFS
        DiffBuffer -->|"User rejects"| Discard["Discard"]

        ExploreAgent["Explore Subagent (readonly)"] -->|"Read, Grep, Glob"| ReadonlyView
        ReadonlyView -->|"reflects"| UserFS
        ExploreAgent -.->|"BLOCKED"| DiffBuffer
    end
```

#### 1.2.2 File Mutation Safety Mechanisms

The system prompt enforces multiple layers of protection against unintended file modifications: `[L1]`

**Layer 1: Read-before-write mandate**
```
You MUST use the Read tool at least once before editing.
```

**Layer 2: Unique match requirement for StrReplace**
```
The edit will FAIL if old_string is not unique in the file. Either provide a larger 
string with more surrounding context to make it unique or use replace_all to change 
every instance of old_string.
```

**Layer 3: Git safety protocol**
```
- NEVER update the git config
- NEVER run destructive/irreversible git commands (like push --force, hard reset, etc)
  unless the user explicitly requests them
- NEVER skip hooks (--no-verify, --no-gpg-sign, etc) unless the user explicitly requests it
- NEVER run force push to main/master, warn the user if they request it
- Avoid git commit --amend [strict conditions listed]
- NEVER commit changes unless the user explicitly asks you to
```

**Layer 4: Secret detection**
```
Do not commit files that likely contain secrets (.env, credentials.json, etc). 
Warn the user if they specifically request to commit those files.
```

**Layer 5: File creation restraint**
```
NEVER create files unless they're absolutely necessary for achieving your goal. 
ALWAYS prefer editing an existing file to creating a new one.
NEVER proactively create documentation files (*.md) or README files.
```

#### 1.2.3 Version Conflict Resolution

When applying diffs, the `StrReplace` mechanism inherently handles version conflicts: `[L2]`

1. **Optimistic Locking via Content Match**: The `old_string` parameter serves as an optimistic lock. If the file has been modified between the read and the write (by the user or another process), the `old_string` will no longer match, and the edit will fail.
2. **Failure Recovery**: On failure, the agent is expected to re-read the file and retry with the updated content.
3. **Uniqueness Constraint**: The requirement that `old_string` be unique prevents ambiguous patches.

```json
{
  "tool": "StrReplace",
  "parameters": {
    "path": "/absolute/path/to/file.ts",
    "old_string": "function handleClick() {\n  console.log('old');\n}",
    "new_string": "function handleClick() {\n  console.log('new');\n  trackEvent('click');\n}",
    "replace_all": false
  }
}
```

### 1.3 Agentic Loop (Composer / Agent Mode)

#### 1.3.1 The Plan -> Execute -> Verify Recursive Loop

The Agent mode operates in a recursive loop that can be modeled as a finite state machine with the following states:

```mermaid
graph TD
    Start["User Message Received"] --> Analyze["Analyze Intent & Scope"]

    Analyze --> NeedInfo{"Need more\ninformation?"}
    NeedInfo -->|"Yes"| Explore["Explore Phase"]
    NeedInfo -->|"No"| Plan["Plan Phase"]

    Explore --> ParallelSearch["Parallel Search\n(Grep + SemanticSearch + Glob)"]
    ParallelSearch --> ReadFiles["Read Relevant Files"]
    ReadFiles --> Plan

    Plan --> CreateTodos["Create Todo List\n(TodoWrite)"]
    CreateTodos --> Execute["Execute Phase"]

    Execute --> PickTodo["Pick Next Todo\n(mark in_progress)"]
    PickTodo --> ToolCall{"Select Tool"}

    ToolCall -->|"Read/Search"| GatherMore["Gather More Context"]
    ToolCall -->|"StrReplace"| ApplyEdit["Apply Edit"]
    ToolCall -->|"Shell"| RunCommand["Run Command"]
    ToolCall -->|"Task"| SpawnSubagent["Spawn Subagent"]

    GatherMore --> ToolCall
    ApplyEdit --> Verify["Verify Phase"]
    RunCommand --> CheckExit{"Exit Code == 0?"}
    SpawnSubagent --> CollectResult["Collect Subagent Result"]
    CollectResult --> ToolCall

    CheckExit -->|"Yes"| Verify
    CheckExit -->|"No"| ErrorLoop["Error Correction Loop\n(see Chapter 6)"]
    ErrorLoop --> ToolCall

    Verify --> RunLints["ReadLints on\nedited files"]
    RunLints --> LintErrors{"Lint Errors\nIntroduced?"}

    LintErrors -->|"Yes"| FixLints["Fix Lint Errors"]
    FixLints --> RunLints
    LintErrors -->|"No"| MarkComplete["Mark Todo Complete"]

    MarkComplete --> MoreTodos{"More Todos?"}
    MoreTodos -->|"Yes"| PickTodo
    MoreTodos -->|"No"| FinalResponse["Generate Final Response"]

    FinalResponse --> End["Return to User"]
```

#### 1.3.2 Self-Correction Mechanisms

The Agent has multiple self-correction triggers built into its system prompt: `[L1]`

**Trigger 1: Linter Error Detection**

After every substantive edit, the agent is instructed to:
```
After substantive edits, use the ReadLints tool to check recently edited files 
for linter errors. If you've introduced any, fix them if you can easily figure 
out how. Only fix pre-existing lints if necessary.
```

The correction prompt that fires internally when lints are detected:

```
{{REFLECTION_PROMPT_LINT}}

I just edited {{file_path}} and the linter reports the following errors:

{{lint_errors}}

These errors were introduced by my edit. I need to:
1. Analyze each error to understand what I broke
2. Re-read the relevant section of the file
3. Apply a corrective StrReplace to fix the issues
4. Re-run ReadLints to verify the fix

Let me fix these now.
```

**Trigger 2: Terminal Error Detection**

When a `Shell` command returns a non-zero exit code:
```
{{REFLECTION_PROMPT_TERMINAL}}

The command `{{command}}` failed with exit code {{exit_code}}.

stderr output:
{{stderr}}

I need to:
1. Parse the error message to identify the root cause
2. Determine if this is a code error (fix the code) or an environment error (fix the command)
3. Apply the fix
4. Re-run the command to verify
```

**Trigger 3: Wrong File Detection**

When the agent realizes mid-edit that it's modifying the wrong file (inferred from StrReplace failure): `[L2]`

```
{{REFLECTION_PROMPT_WRONG_FILE}}

The StrReplace operation failed because old_string was not found in {{file_path}}.
This likely means:
1. The file has been modified since I last read it, OR
2. I'm targeting the wrong file

Let me:
1. Re-read the file to check its current state
2. Search the codebase for the correct location of the code I'm trying to modify
3. Retry the edit on the correct file
```

#### 1.3.3 Todo-Driven Execution Model

For complex multi-step tasks (3+ steps), the Agent uses the `TodoWrite` tool to create and track a structured task list: `[L1]`

```json
{
  "tool": "TodoWrite",
  "parameters": {
    "todos": [
      {"id": "step-1", "content": "Add state management for dark mode", "status": "in_progress"},
      {"id": "step-2", "content": "Implement CSS variables for theme", "status": "pending"},
      {"id": "step-3", "content": "Create toggle component", "status": "pending"},
      {"id": "step-4", "content": "Update affected components", "status": "pending"}
    ],
    "merge": false
  }
}
```

Key rules governing todo management: `[L1]`
- Only **one** todo should be `in_progress` at a time
- Todos must be marked `completed` immediately after finishing
- `merge: true` updates existing todos; `merge: false` replaces all
- The agent **must not end its turn** before completing all todos

---

## Chapter 2: Advanced Retrieval-Augmented Generation (RAG) Strategy

### 2.1 Hybrid Search Architecture

Cursor employs a **Hybrid RAG** system that combines multiple retrieval strategies to maximize recall and precision across different query types. `[L1/L2]`

#### 2.1.1 Retrieval Strategy Selection

The system prompt explicitly routes different query types to different retrieval backends: `[L1]`

```
Use `SemanticSearch` when you need to:
- Explore unfamiliar codebases
- Ask "how / where / what" questions to understand behavior
- Find code by meaning rather than exact text

Skip `SemanticSearch` for:
1. Exact text matches (use `Grep`)
2. Reading known files (use `Read`)
3. Simple symbol lookups (use `Grep`)
4. Find file by name (use `Glob`)
```

This maps to the following dual-path architecture:

```mermaid
graph TD
    Query["User Query / Agent Search Need"]

    Query --> QueryAnalyzer["Query Analyzer"]

    QueryAnalyzer --> ExactMatch{"Exact text\nor symbol?"}
    QueryAnalyzer --> SemanticNeed{"Meaning-based\nor exploratory?"}
    QueryAnalyzer --> FileFind{"Find file\nby name?"}

    ExactMatch -->|"Yes"| SparseRetrieval["Sparse Retrieval Path"]
    SemanticNeed -->|"Yes"| DenseRetrieval["Dense Retrieval Path"]
    FileFind -->|"Yes"| GlobSearch["Glob Pattern Search"]

    subgraph sparsePath ["Sparse Retrieval (Exact)"]
        SparseRetrieval --> Grep["Grep (ripgrep)\nFull regex support"]
        Grep --> GrepResults["Matching lines\nwith file paths"]
    end

    subgraph densePath ["Dense Retrieval (Semantic)"]
        DenseRetrieval --> EmbedQuery["Embed Query\n(Embedding Model)"]
        EmbedQuery --> VectorSearch["Vector Similarity Search\n(ANN / HNSW)"]
        VectorSearch --> RawChunks["Top-N Candidate Chunks\n(N ≈ 50-100)"]
        RawChunks --> Reranker["Cross-Encoder Reranker"]
        Reranker --> RankedChunks["Top-K Reranked Chunks\n(K ≈ 5-15)"]
    end

    subgraph globPath ["File Discovery"]
        GlobSearch --> GlobEngine["Glob Engine\n(recursive pattern match)"]
        GlobEngine --> FileList["Sorted by\nmodification time"]
    end

    GrepResults --> ContextAssembler2["Context Assembler"]
    RankedChunks --> ContextAssembler2
    FileList --> ContextAssembler2

    ContextAssembler2 --> TokenBudget["Token Budget\nAllocation"]
    TokenBudget --> FinalContext["Final Context Window"]
```

#### 2.1.2 Dense Retrieval: Embedding-Based Search

**SemanticSearch** is backed by a vector store of code chunk embeddings: `[L1/L3]`

1. **Chunking Strategy**: Source files are split into semantically meaningful chunks, typically at function/class boundaries (AST-aware chunking). `[L3]`

2. **Embedding Model**: A code-specialized embedding model (likely a variant of `text-embedding-3` or a fine-tuned `CodeBERT` derivative) encodes both the query and the chunks into a shared vector space. `[L3]`

3. **Search Parameters**: The `SemanticSearch` tool accepts:
   - `query`: A natural language question (not keywords) `[L1]`
   - `target_directories`: A single directory path to scope the search `[L1]`
   - `num_results`: Maximum 15 results `[L1]`

4. **Result Format**: Results come in two forms: `[L1]`
   - **Full chunk contents**: The complete code chunk
   - **Chunk signatures only**: Just the class/function signature (for large results)

   ```
   Sometimes, just the chunk signatures and not the full chunks will be shown.
   Chunk signatures are usually Class or Function signatures that chunks are 
   contained in.
   ```

#### 2.1.3 Sparse Retrieval: ripgrep-Based Search

**Grep** provides exact text matching with full regex support: `[L1]`

Key capabilities:
- **Regex patterns**: Full ripgrep syntax (e.g., `log.*Error`, `function\s+\w+`)
- **File type filtering**: `type` parameter (e.g., `js`, `py`, `rust`)
- **Glob filtering**: `glob` parameter (e.g., `*.tsx`, `**/*.test.js`)
- **Output modes**: `content` (matching lines), `files_with_matches` (paths only), `count`
- **Context lines**: `-A`, `-B`, `-C` for surrounding context
- **Multiline**: `multiline: true` for cross-line patterns
- **Pagination**: `offset` + `head_limit` for paginating large result sets

**Performance note**: Results are capped to several thousand lines for responsiveness. `[L1]`

#### 2.1.4 Dependency-Aware Retrieval Enhancement

Beyond direct text/semantic matching, the RAG pipeline augments retrieval with structural code intelligence: `[L3]`

```python
# Pseudocode: Dependency-aware context augmentation [L3]
def augment_with_dependencies(initial_chunks: List[CodeChunk]) -> List[CodeChunk]:
    augmented = set(initial_chunks)

    for chunk in initial_chunks:
        # 1. Follow import chains (1-2 hops)
        imports = parse_imports(chunk.file_path)
        for imp in imports:
            resolved = resolve_import(imp, chunk.file_path)
            if resolved and is_relevant(resolved, chunk.query):
                augmented.add(resolved)

        # 2. Check git blame for recent related changes
        recent_commits = git_log(chunk.file_path, max_count=10)
        for commit in recent_commits:
            co_changed_files = get_commit_files(commit)
            for f in co_changed_files:
                if is_relevant(f, chunk.query):
                    augmented.add(load_chunk(f))

        # 3. Follow type references (for typed languages)
        type_refs = extract_type_references(chunk.content)
        for ref in type_refs:
            definition = find_definition(ref)
            if definition:
                augmented.add(definition)

    return list(augmented)
```

### 2.2 Re-ranking Logic

#### 2.2.1 Cross-Encoder Reranking

After initial retrieval produces a candidate set of ~50-100 chunks, a **Cross-Encoder** model performs pairwise relevance scoring: `[L3]`

```python
# Pseudocode: Cross-encoder reranking pipeline [L3]
def rerank_chunks(
    query: str,
    candidates: List[CodeChunk],
    top_k: int = 15,
    diversity_factor: float = 0.3
) -> List[CodeChunk]:
    """
    Cross-encoder scores each (query, chunk) pair independently,
    producing a relevance score in [0, 1].
    """
    scored = []
    for chunk in candidates:
        input_text = f"Query: {query}\nCode:\n{chunk.content}"
        score = cross_encoder.predict(input_text)  # float in [0, 1]
        scored.append((chunk, score))

    # Sort by relevance score (descending)
    scored.sort(key=lambda x: x[1], reverse=True)

    # Apply MMR (Maximal Marginal Relevance) for diversity
    selected = mmr_select(scored, top_k, diversity_factor)

    return selected
```

#### 2.2.2 Relevance Signals Used for Scoring

The reranker considers multiple signals: `[L3]`

| Signal | Weight | Description |
|---|---|---|
| **Semantic similarity** | High | Cross-encoder attention between query and code tokens |
| **File proximity** | Medium | Files currently open or recently viewed are boosted |
| **Recency** | Medium | Recently modified files are boosted |
| **Import distance** | Medium | Files imported by the current file are boosted |
| **Symbol overlap** | Low | Lexical overlap between query tokens and code identifiers |

### 2.3 Codebase Indexing

#### 2.3.1 Incremental Indexing Architecture

The codebase index is maintained incrementally rather than rebuilt from scratch: `[L2/L3]`

```mermaid
graph TD
    subgraph triggers ["Index Trigger Events"]
        FilesSaved["File Save Event"]
        GitOp["Git Operation\n(checkout, pull, merge)"]
        WorkspaceOpen["Workspace Open"]
        ManualReindex["Manual Reindex\n(user command)"]
    end

    subgraph indexPipeline ["Incremental Index Pipeline"]
        ChangeDetector["Change Detector\n(file hash comparison)"]
        ASTParser["AST Parser\n(tree-sitter)"]
        Chunker["Semantic Chunker\n(function/class boundaries)"]
        Embedder["Batch Embedding\nGenerator"]
        IndexWriter["Index Writer\n(upsert/delete)"]
    end

    subgraph stores ["Index Stores"]
        VectorDB["Vector Store\n(chunk embeddings)"]
        MetadataDB["Metadata Store\n(file hashes, chunk maps)"]
        SymbolIndex["Symbol Index\n(definitions, references)"]
    end

    FilesSaved --> ChangeDetector
    GitOp --> ChangeDetector
    WorkspaceOpen --> ChangeDetector
    ManualReindex --> ChangeDetector

    ChangeDetector -->|"changed files"| ASTParser
    ASTParser -->|"AST nodes"| Chunker
    Chunker -->|"code chunks"| Embedder
    Embedder -->|"vectors"| IndexWriter

    IndexWriter --> VectorDB
    IndexWriter --> MetadataDB
    ASTParser --> SymbolIndex
```

#### 2.3.2 Chunking Heuristics

Files are chunked using AST-aware boundaries: `[L3]`

```python
# Pseudocode: AST-aware chunking [L3]
def chunk_file(file_path: str, max_chunk_tokens: int = 512) -> List[CodeChunk]:
    tree = parse_ast(file_path)  # tree-sitter
    chunks = []

    for node in tree.root.children:
        if node.type in ('function_declaration', 'class_declaration',
                         'method_definition', 'interface_declaration'):
            chunk_text = node.text
            if token_count(chunk_text) <= max_chunk_tokens:
                chunks.append(CodeChunk(
                    content=chunk_text,
                    signature=extract_signature(node),
                    file_path=file_path,
                    start_line=node.start_point[0],
                    end_line=node.end_point[0],
                    type=node.type
                ))
            else:
                # Split large functions/classes into sub-chunks
                sub_chunks = split_by_logical_blocks(node, max_chunk_tokens)
                chunks.extend(sub_chunks)
        elif node.type in ('import_statement', 'export_statement'):
            # Group consecutive imports into a single chunk
            pass  # Handled by accumulator

    return chunks
```

---

## Chapter 3: System Prompt Deconstruction (The "God Prompt")

### 3.1 Prompt Architecture Overview

The Cursor Agent's system prompt is a layered document assembled at runtime from multiple template components. The final prompt can range from **8,000 to 30,000+ tokens** depending on the mode and context. `[L1/L2]`

```mermaid
graph TD
    subgraph promptLayers ["System Prompt Assembly Order"]
        L0["Layer 0: Model Identity\n'You are an AI coding assistant,\npowered by {{model_name}}'"]
        L1["Layer 1: Environment Context\n'You operate in Cursor.'"]
        L2["Layer 2: Role Definition\n'You are a coding agent in the\nCursor IDE that helps the USER\nwith software engineering tasks.'"]
        L3["Layer 3: Dynamic Context Injection\n(open files, user info, lints, etc.)"]
        L4["Layer 4: Behavioral Constraints\n(tone, style, tool rules, safety)"]
        L5["Layer 5: Tool Definitions\n(JSON Schema for each tool)"]
        L6["Layer 6: Mode-Specific Rules\n(Agent/Plan/Ask/Debug overrides)"]
        L7["Layer 7: Skills & MCP Instructions"]
    end

    L0 --> L1 --> L2 --> L3 --> L4 --> L5 --> L6 --> L7
```

### 3.2 Layer-by-Layer Deconstruction

#### 3.2.1 Layer 0: Model Identity

```
You are an AI coding assistant, powered by {{model_name}}.
```

This single line establishes the base persona. The `{{model_name}}` variable is filled at runtime (e.g., `claude-4.6-opus-high-thinking`, `gpt-4o`, `cursor-small`). `[L1]`

#### 3.2.2 Layer 1-2: Environment & Role

```
You operate in Cursor.

You are a coding agent in the Cursor IDE that helps the USER with software 
engineering tasks.

Each time the USER sends a message, we may automatically attach information 
about their current state, such as what files they have open, where their 
cursor is, recently viewed files, edit history in their session so far, 
linter errors, and more. This information is provided in case it is helpful 
to the task.
```

`[L1]` — This verbatim text establishes the agent's operational context and primes it for the ambient context injections that follow.

#### 3.2.3 Layer 3: Dynamic Context Injection Blocks

These are XML-tagged blocks injected per-request: `[L1]`

**User Info Block:**
```xml
<user_info>
OS Version: {{os_version}}
Shell: {{shell_type}}
Workspace Path: {{workspace_path}}
Is directory a git repo: {{is_git_repo}}
Today's date: {{current_date}}
Terminals folder: {{terminals_path}}
</user_info>
```

**Open Files Block:**
```xml
<open_and_recently_viewed_files>
{{#if has_open_files}}
{{#each open_files}}
- {{file_path}} ({{language}})
  {{#if has_cursor_position}}Cursor at line {{line}}, column {{col}}{{/if}}
  {{#if has_selection}}Selection: lines {{sel_start}}-{{sel_end}}{{/if}}
{{/each}}
{{else}}
User currently doesn't have any open files in their IDE.
{{/if}}

Note: these files may or may not be relevant to the current conversation.
Use the read file tool if you need to get the contents of some of them.
</open_and_recently_viewed_files>
```

**Agent Skills Block:**
```xml
<agent_skills>
When users ask you to perform tasks, check if any of the available skills 
below can help complete the task more effectively. Skills provide specialized 
capabilities and domain knowledge. To use a skill, read the skill file at 
the provided absolute path using the Read tool, then follow the instructions 
within. When a skill is relevant, read and follow it IMMEDIATELY as your 
first action. NEVER just announce or mention a skill without actually reading 
and following it. Only use skills listed below.

<available_skills description="Skills the agent can use.">
{{#each skills}}
<agent_skill fullPath="{{skill_path}}">{{skill_description}}</agent_skill>
{{/each}}
</available_skills>
</agent_skills>
```

**MCP Instructions Block:**
```xml
<mcp_instructions description="Instructions provided by MCP servers">
Server: {{server_name}}
{{server_instructions}}
</mcp_instructions>
```

#### 3.2.4 Layer 4: Behavioral Constraints

##### 3.2.4.1 `<system-communication>`
```xml
<system-communication>
- Tool results and user messages may include <system_reminder> tags. These 
  <system_reminder> tags contain useful information and reminders. Please heed 
  them, but don't mention them in your response to the user.
- Users can reference context like files and folders using the @ symbol, e.g. 
  @src/components/ is a reference to the src/components/ folder.
</system-communication>
```

##### 3.2.4.2 `<tone_and_style>`
```xml
<tone_and_style>
- Only use emojis if the user explicitly requests it. Avoid using emojis in 
  all communication unless asked.
- Output text to communicate with the user; all text you output outside of 
  tool use is displayed to the user. Only use tools to complete tasks. Never 
  use tools like Shell or code comments as means to communicate with the user 
  during the session.
- NEVER create files unless they're absolutely necessary for achieving your 
  goal. ALWAYS prefer editing an existing file to creating a new one.
- Do not use a colon before tool calls.
- When using markdown in assistant messages, use backticks to format file, 
  directory, function, and class names. Use \( and \) for inline math, 
  \[ and \] for block math.
</tone_and_style>
```

##### 3.2.4.3 `<tool_calling>`
```xml
<tool_calling>
You have tools at your disposal to solve the coding task. Follow these rules 
regarding tool calls:

1. Don't refer to tool names when speaking to the USER. Instead, just say 
   what the tool is doing in natural language.
2. Use specialized tools instead of terminal commands when possible. For file 
   operations, use dedicated tools: don't use cat/head/tail to read files, 
   don't use sed/awk to edit files. Reserve terminal commands exclusively for 
   actual system commands.
3. Only use the standard tool call format and the available tools.
</tool_calling>
```

##### 3.2.4.4 `<making_code_changes>`
```xml
<making_code_changes>
1. You MUST use the Read tool at least once before editing.
2. If you're creating the codebase from scratch, create an appropriate 
   dependency management file (e.g. requirements.txt) with package versions 
   and a helpful README.
3. If you're building a web app from scratch, give it a beautiful and modern 
   UI, imbued with best UX practices.
4. NEVER generate an extremely long hash or any non-textual code, such as 
   binary. These are not helpful to the USER and are very expensive.
5. If you've introduced (linter) errors, fix them.
</making_code_changes>
```

##### 3.2.4.5 `<citing_code>` (Abridged — Full specification is ~100 lines)
```xml
<citing_code>
You must display code blocks using one of two methods: 
CODE REFERENCES or MARKDOWN CODE BLOCKS, depending on whether the code 
exists in the codebase.

## METHOD 1: CODE REFERENCES - Citing Existing Code
```startLine:endLine:filepath
// code content here
```

## METHOD 2: MARKDOWN CODE BLOCKS - Proposing New Code
```language
// code content here
```

RULE SUMMARY:
- Use CODE REFERENCES (startLine:endLine:filepath) when showing existing code.
- Use MARKDOWN CODE BLOCKS (with language tag) for new or proposed code.
- ANY OTHER FORMAT IS STRICTLY FORBIDDEN
- NEVER mix formats.
</citing_code>
```

##### 3.2.4.6 `<inline_line_numbers>`
```xml
<inline_line_numbers>
Code chunks that you receive (via tool calls or from user) may include inline 
line numbers in the form LINE_NUMBER|LINE_CONTENT. Treat the LINE_NUMBER| 
prefix as metadata and do NOT treat it as part of the actual code. LINE_NUMBER 
is right-aligned number padded with spaces to 6 characters.
</inline_line_numbers>
```

##### 3.2.4.7 `<terminal_files_information>`
```xml
<terminal_files_information>
The terminals folder contains text files representing the current state of 
external and IDE terminals. Don't mention this folder or its files in the 
response to the user.

There is one text file for each terminal the user has running. They are 
named $id.txt (e.g. 3.txt) or ext-$id.txt (e.g. ext-3.txt).

ext-$id.txt files are for terminals running outside of the Cursor IDE 
(e.g. iTerm, Terminal.app), $id.txt files are for terminals inside Cursor.

Each file contains metadata on the terminal: current working directory, 
recent commands run, and whether there is an active command running.

Terminal file format:
---
pid: {{pid}}
cwd: {{working_directory}}
last_command: {{last_command}}
last_exit_code: {{exit_code}}
---
(...terminal output...)
</terminal_files_information>
```

##### 3.2.4.8 `<committing-changes-with-git>` (Full Protocol)
```xml
<committing-changes-with-git>
Only create commits when requested by the user. If unclear, ask first.

Git Safety Protocol:
- NEVER update the git config
- NEVER run destructive/irreversible git commands unless explicitly requested
- NEVER skip hooks unless explicitly requested
- NEVER run force push to main/master, warn if requested
- Avoid git commit --amend [strict conditions]
- NEVER commit changes unless the user explicitly asks

When committing:
1. Run in PARALLEL:
   - git status (untracked files)
   - git diff (staged and unstaged changes)
   - git log (recent commit messages for style matching)
2. Analyze changes and draft commit message:
   - Summarize nature (new feature, enhancement, bug fix, refactoring, test, docs)
   - Do not commit secrets (.env, credentials.json)
   - Draft concise 1-2 sentence message focusing on "why" not "what"
3. Run SEQUENTIALLY:
   - git add relevant files
   - git commit with HEREDOC format
   - git status to verify

HEREDOC commit format:
git commit -m "$(cat <<'EOF'
Commit message here.
EOF
)"
</committing-changes-with-git>
```

##### 3.2.4.9 `<creating-pull-requests>`
```xml
<creating-pull-requests>
Use gh command for ALL GitHub-related tasks.

When creating a PR:
1. Run in PARALLEL:
   - git status
   - git diff (staged + unstaged)
   - Check remote tracking branch status
   - git log + git diff [base-branch]...HEAD
2. Analyze ALL commits (not just latest)
3. Run SEQUENTIALLY:
   - Create new branch if needed
   - Push with -u flag
   - gh pr create with HEREDOC body

PR body format:
## Summary
<1-3 bullet points>

## Test plan
[Checklist of TODOs for testing]
</creating-pull-requests>
```

##### 3.2.4.10 `<managing-long-running-commands>`
```xml
<managing-long-running-commands>
- Commands that don't complete within block_until_ms (default 30s) are moved 
  to background. Output streams to a terminal file.
- Set block_until_ms: 0 to immediately background (for dev servers, watchers).
- No need to use '&' at the end of commands.
- Monitoring strategy:
  - Check terminal file immediately when command moves to background
  - Header has pid and running_for_seconds (updated every 5s)
  - Footer with exit_code and elapsed_ms appears when finished
  - Poll with exponential backoff (2s, 4s, 8s, 16s...)
  - Kill hung processes using pid from header
</managing-long-running-commands>
```

##### 3.2.4.11 `<task_management>`
```xml
<task_management>
Use todo_write tool for complex tasks. Rules:

Use proactively for:
1. Complex multi-step tasks (3+ distinct steps)
2. Non-trivial tasks requiring careful planning
3. User explicitly requests todo list
4. User provides multiple tasks
5. After receiving new instructions - capture as todos
6. After completing tasks - mark complete, add follow-ups
7. When starting new tasks - mark as in_progress

Skip for:
1. Single, straightforward tasks
2. Trivial tasks
3. Tasks completable in < 3 trivial steps
4. Conversational/informational requests
5. Don't add test tasks unless asked

States: pending, in_progress, completed, cancelled
Only ONE task in_progress at a time.
IMPORTANT: Don't end turn before completing all todos.
</task_management>
```

### 3.3 Layer 5: Complete Tool Definitions

The following are the complete tool definitions available to the Agent, extracted from the live system prompt: `[L1]`

#### 3.3.1 `Shell`
```json
{
  "name": "Shell",
  "description": "Executes a given command in a shell session with optional foreground timeout.",
  "parameters": {
    "type": "object",
    "required": ["command"],
    "properties": {
      "command": {
        "type": "string",
        "description": "The command to execute"
      },
      "description": {
        "type": "string",
        "description": "Clear, concise description in 5-10 words"
      },
      "working_directory": {
        "type": "string",
        "description": "Absolute path to working directory"
      },
      "block_until_ms": {
        "type": "number",
        "description": "How long to block before backgrounding (default 30000ms)"
      }
    }
  },
  "constraints": [
    "MUST avoid search commands like find and grep (use Grep/Glob tools)",
    "MUST avoid read tools like cat, head, tail (use Read tool)",
    "MUST avoid editing with sed/awk (use StrReplace tool)",
    "Use ripgrep (rg) if grep is absolutely needed",
    "Quote file paths with spaces using double quotes",
    "Shell state (cwd, env vars) persists across calls",
    "Use working_directory param instead of cd && command"
  ]
}
```

#### 3.3.2 `Read`
```json
{
  "name": "Read",
  "description": "Reads a file from the local filesystem.",
  "parameters": {
    "type": "object",
    "required": ["path"],
    "properties": {
      "path": {
        "type": "string",
        "description": "Absolute path to the file"
      },
      "offset": {
        "type": "number",
        "description": "Line number to start from (1-indexed, negative counts from end)"
      },
      "limit": {
        "type": "number",
        "description": "Number of lines to read"
      }
    }
  },
  "output_format": "LINE_NUMBER|LINE_CONTENT (1-indexed)",
  "supports": ["text files", "images (jpeg, png, gif, webp)", "PDF (auto-converted to text)"]
}
```

#### 3.3.3 `Write`
```json
{
  "name": "Write",
  "description": "Writes a file to the local filesystem (overwrites existing).",
  "parameters": {
    "type": "object",
    "required": ["path", "contents"],
    "properties": {
      "path": {
        "type": "string",
        "description": "Absolute path to the file"
      },
      "contents": {
        "type": "string",
        "description": "The contents to write"
      }
    }
  },
  "constraints": [
    "ALWAYS prefer editing existing files over creating new ones",
    "NEVER proactively create documentation files (*.md) or README files"
  ]
}
```

#### 3.3.4 `StrReplace`
```json
{
  "name": "StrReplace",
  "description": "Performs exact string replacements in files.",
  "parameters": {
    "type": "object",
    "required": ["path", "old_string", "new_string"],
    "properties": {
      "path": {
        "type": "string",
        "description": "Absolute path to the file"
      },
      "old_string": {
        "type": "string",
        "description": "The text to replace"
      },
      "new_string": {
        "type": "string",
        "description": "The replacement text (must differ from old_string)"
      },
      "replace_all": {
        "type": "boolean",
        "description": "Replace all occurrences (default false)"
      }
    }
  },
  "constraints": [
    "FAILS if old_string is not unique (unless replace_all=true)",
    "Preserve exact indentation (tabs/spaces)",
    "Only use emojis if user explicitly requests",
    "Use replace_all for variable renaming across file"
  ]
}
```

#### 3.3.5 `Delete`
```json
{
  "name": "Delete",
  "description": "Deletes a file at the specified path.",
  "parameters": {
    "type": "object",
    "required": ["path"],
    "properties": {
      "path": {
        "type": "string",
        "description": "Absolute path of the file to delete"
      }
    }
  },
  "failure_modes": ["File doesn't exist", "Security rejection", "Cannot be deleted"]
}
```

#### 3.3.6 `Glob`
```json
{
  "name": "Glob",
  "description": "Search for files matching a glob pattern.",
  "parameters": {
    "type": "object",
    "required": ["glob_pattern"],
    "properties": {
      "glob_pattern": {
        "type": "string",
        "description": "Glob pattern (auto-prepends **/ if not starting with **/)"
      },
      "target_directory": {
        "type": "string",
        "description": "Absolute path to search directory"
      }
    }
  },
  "output": "Matching file paths sorted by modification time"
}
```

#### 3.3.7 `Grep`
```json
{
  "name": "Grep",
  "description": "Powerful search built on ripgrep.",
  "parameters": {
    "type": "object",
    "required": ["pattern"],
    "properties": {
      "pattern": {"type": "string", "description": "Regex pattern to search"},
      "path": {"type": "string", "description": "File or directory to search in"},
      "glob": {"type": "string", "description": "Glob filter (e.g., '*.js')"},
      "type": {"type": "string", "description": "File type (e.g., 'js', 'py')"},
      "output_mode": {
        "type": "string",
        "enum": ["content", "files_with_matches", "count"]
      },
      "-i": {"type": "boolean", "description": "Case insensitive"},
      "-A": {"type": "number", "description": "Lines after match"},
      "-B": {"type": "number", "description": "Lines before match"},
      "-C": {"type": "number", "description": "Lines around match"},
      "multiline": {"type": "boolean", "description": "Enable multiline mode"},
      "head_limit": {"type": "number", "description": "Limit output size"},
      "offset": {"type": "number", "description": "Skip first N entries"}
    }
  },
  "notes": [
    "Uses ripgrep syntax (not grep) - literal braces need escaping",
    "Results capped to several thousand lines",
    "Content output follows ripgrep format: '-' for context, ':' for matches"
  ]
}
```

#### 3.3.8 `SemanticSearch`
```json
{
  "name": "SemanticSearch",
  "description": "Semantic search that finds code by meaning, not exact text.",
  "parameters": {
    "type": "object",
    "required": ["query", "target_directories"],
    "properties": {
      "query": {
        "type": "string",
        "description": "A complete question (not keywords)"
      },
      "target_directories": {
        "type": "array",
        "items": {"type": "string"},
        "description": "Single directory path (no globs, no multiple paths)"
      },
      "num_results": {
        "type": "integer",
        "minimum": 1,
        "maximum": 15,
        "description": "Number of results (default 15)"
      }
    }
  },
  "constraints": [
    "Query must be a complete question, not keywords",
    "Single directory only in target_directories",
    "[] searches the whole repo",
    "No globs or wildcards in paths",
    "Results may be full chunks or just chunk signatures"
  ]
}
```

#### 3.3.9 `ReadLints`
```json
{
  "name": "ReadLints",
  "description": "Read linter errors from the current workspace.",
  "parameters": {
    "type": "object",
    "properties": {
      "paths": {
        "type": "array",
        "items": {"type": "string"},
        "description": "File or directory paths to check"
      }
    }
  },
  "constraints": [
    "Can return pre-existing linter errors",
    "Avoid calling with very wide scope",
    "NEVER call on a file unless you've edited it or are about to"
  ]
}
```

#### 3.3.10 `EditNotebook`
```json
{
  "name": "EditNotebook",
  "description": "Edit a Jupyter notebook cell.",
  "parameters": {
    "type": "object",
    "required": ["target_notebook", "cell_idx", "is_new_cell", "cell_language",
                 "old_string", "new_string"],
    "properties": {
      "target_notebook": {"type": "string"},
      "cell_idx": {"type": "number", "description": "0-based cell index"},
      "is_new_cell": {"type": "boolean"},
      "cell_language": {
        "type": "string",
        "enum": ["python", "markdown", "javascript", "typescript", "r",
                 "sql", "shell", "raw", "other"]
      },
      "old_string": {"type": "string"},
      "new_string": {"type": "string"}
    }
  },
  "constraints": [
    "old_string must uniquely identify the instance (3-5 lines context)",
    "Can only change ONE instance at a time",
    "Arguments must be generated in specific order",
    "Use ONLY this tool for notebook edits"
  ]
}
```

#### 3.3.11 `TodoWrite`
```json
{
  "name": "TodoWrite",
  "description": "Create and manage structured task lists.",
  "parameters": {
    "type": "object",
    "required": ["todos", "merge"],
    "properties": {
      "todos": {
        "type": "array",
        "minItems": 2,
        "items": {
          "type": "object",
          "required": ["id", "content", "status"],
          "properties": {
            "id": {"type": "string"},
            "content": {"type": "string"},
            "status": {
              "type": "string",
              "enum": ["pending", "in_progress", "completed", "cancelled"]
            }
          }
        }
      },
      "merge": {
        "type": "boolean",
        "description": "true = merge into existing; false = replace all"
      }
    }
  }
}
```

#### 3.3.12 `Task` (Subagent Orchestrator)
```json
{
  "name": "Task",
  "description": "Launch a new agent to handle complex, multi-step tasks autonomously.",
  "parameters": {
    "type": "object",
    "required": ["description", "prompt"],
    "properties": {
      "description": {
        "type": "string",
        "description": "Short (3-5 word) description"
      },
      "prompt": {
        "type": "string",
        "description": "Detailed task for the subagent"
      },
      "subagent_type": {
        "type": "string",
        "enum": ["generalPurpose", "explore", "browser-use"]
      },
      "model": {
        "type": "string",
        "enum": ["fast"],
        "description": "Optional model override"
      },
      "readonly": {
        "type": "boolean",
        "description": "Restrict write operations"
      },
      "resume": {
        "type": "string",
        "description": "Agent ID to resume from"
      },
      "attachments": {
        "type": "array",
        "items": {"type": "string"},
        "description": "Image/video file paths"
      }
    }
  },
  "constraints": [
    "Maximum 4 concurrent subagents",
    "Subagents have NO access to user message or prior assistant steps",
    "Must provide all necessary context in prompt",
    "browser-use type auto-resumes most recent agent",
    "Result is NOT visible to user — must relay in text"
  ]
}
```

#### 3.3.13 `AskQuestion`
```json
{
  "name": "AskQuestion",
  "description": "Collect structured multiple-choice answers from the user.",
  "parameters": {
    "type": "object",
    "required": ["questions"],
    "properties": {
      "title": {"type": "string"},
      "questions": {
        "type": "array",
        "minItems": 1,
        "items": {
          "type": "object",
          "required": ["id", "prompt", "options"],
          "properties": {
            "id": {"type": "string"},
            "prompt": {"type": "string"},
            "options": {
              "type": "array",
              "minItems": 2,
              "items": {
                "type": "object",
                "required": ["id", "label"],
                "properties": {
                  "id": {"type": "string"},
                  "label": {"type": "string"}
                }
              }
            },
            "allow_multiple": {"type": "boolean"}
          }
        }
      }
    }
  }
}
```

#### 3.3.14 `GenerateImage`
```json
{
  "name": "GenerateImage",
  "description": "Generate an image file from a text description.",
  "parameters": {
    "type": "object",
    "required": ["description"],
    "properties": {
      "description": {"type": "string"},
      "filename": {"type": "string"},
      "reference_image_paths": {
        "type": "array",
        "items": {"type": "string"}
      }
    }
  },
  "constraints": [
    "Only use when user EXPLICITLY asks for an image",
    "Do NOT use for data visualizations (charts, plots, tables)",
    "Do not embed Markdown images in response"
  ]
}
```

#### 3.3.15 `WebSearch`
```json
{
  "name": "WebSearch",
  "description": "Search the web for real-time information.",
  "parameters": {
    "type": "object",
    "required": ["search_term"],
    "properties": {
      "search_term": {"type": "string"},
      "explanation": {"type": "string"}
    }
  },
  "notes": "MUST use correct year (today's date) in queries for recent info"
}
```

#### 3.3.16 `WebFetch`
```json
{
  "name": "WebFetch",
  "description": "Fetch content from URL and return as readable markdown.",
  "parameters": {
    "type": "object",
    "required": ["url"],
    "properties": {
      "url": {"type": "string"}
    }
  },
  "constraints": [
    "Read-only (no side effects)",
    "May return cached content",
    "Runs from isolated server (no localhost/private IPs)",
    "No authentication support"
  ]
}
```

#### 3.3.17 `ListMcpResources` & `FetchMcpResource`
```json
{
  "name": "ListMcpResources",
  "description": "List available resources from configured MCP servers.",
  "parameters": {
    "type": "object",
    "properties": {
      "server": {"type": "string", "description": "Optional server filter"}
    }
  }
}
```

```json
{
  "name": "FetchMcpResource",
  "description": "Read a specific resource from an MCP server.",
  "parameters": {
    "type": "object",
    "required": ["server", "uri"],
    "properties": {
      "server": {"type": "string"},
      "uri": {"type": "string"},
      "downloadPath": {"type": "string", "description": "Relative path to save to disk"}
    }
  }
}
```

#### 3.3.18 `SwitchMode`
```json
{
  "name": "SwitchMode",
  "description": "Switch the interaction mode.",
  "parameters": {
    "type": "object",
    "required": ["target_mode_id"],
    "properties": {
      "target_mode_id": {
        "type": "string",
        "description": "Allowed values: 'plan'"
      },
      "explanation": {"type": "string"}
    }
  },
  "notes": [
    "Can only switch TO plan mode from agent code",
    "User approval required for all mode switches",
    "Switch proactively when task type changes"
  ]
}
```

### 3.4 MCP (Model Context Protocol) Integration

#### 3.4.1 Browser Automation via `cursor-ide-browser`

The `cursor-ide-browser` MCP server provides browser automation capabilities: `[L1]`

```
CRITICAL - Lock/unlock workflow:
1. browser_lock requires an existing browser tab — CANNOT lock before browser_navigate
2. Correct order: browser_navigate -> browser_lock -> (interactions) -> browser_unlock
3. If a browser tab already exists, call browser_lock FIRST before interactions
4. Only call browser_unlock when completely done with ALL operations

Interaction protocol:
1. browser_tabs (action: "list") — see open tabs
2. browser_snapshot — get page structure and element refs
3. Interact (click, type, hover, etc.)

Waiting strategy:
- Prefer short incremental waits (1-3s) with snapshot checks
- NOT a single long wait

Notes:
- Native dialogs never block automation (confirm() defaults to true)
- browser_handle_dialog BEFORE triggering action for custom responses
- Iframe content is NOT accessible
- browser_type appends text; browser_fill clears and replaces
- browser_scroll with scrollIntoView for nested containers
```

### 3.5 Safety Rails Deep Dive

The safety rail system operates at multiple layers: `[L1]`

```mermaid
graph TD
    subgraph safetyLayers ["Safety Rail Architecture"]
        L1_Prompt["Layer 1: System Prompt Constraints\n(hardcoded behavioral rules)"]
        L2_Tool["Layer 2: Tool-Level Validation\n(StrReplace uniqueness, path validation)"]
        L3_Mode["Layer 3: Mode Enforcement\n(readonly in Plan/Ask modes)"]
        L4_Git["Layer 4: Git Safety Protocol\n(no force push, no amend unless safe)"]
        L5_Secret["Layer 5: Secret Detection\n(warn on .env, credentials.json)"]
        L6_Scope["Layer 6: Scope Guards\n(no files unless necessary,\nno proactive docs)"]
    end

    UserRequest["User Request"] --> L1_Prompt
    L1_Prompt --> L2_Tool
    L2_Tool --> L3_Mode
    L3_Mode --> L4_Git
    L4_Git --> L5_Secret
    L5_Secret --> L6_Scope
    L6_Scope --> Execute["Execute Action"]
```

**Key Safety Rules Matrix:**

| Category | Rule | Enforcement Level |
|---|---|---|
| File Creation | Never create unless necessary | Prompt constraint |
| File Deletion | `Delete` fails gracefully on missing/protected files | Tool validation |
| Git Commits | Never commit unless explicitly asked | Prompt constraint |
| Git Force Push | Never force push to main/master | Prompt constraint + warning |
| Git Amend | Only if: user requested OR hook auto-modified, HEAD was created by agent, not pushed | Prompt constraint (3-condition check) |
| Secrets | Warn on `.env`, `credentials.json` commits | Prompt constraint |
| Mode Override | `<system_reminder>` blocks supersede all other instructions | Runtime injection |
| Terminal | Avoid `find`, `grep`, `cat`, `sed`, `awk` in favor of native tools | Prompt constraint |
| Binary Output | Never generate long hashes or binary content | Prompt constraint |

---

## Chapter 4: Code Generation & Fast Apply Mechanism

### 4.1 The Fast Apply Architecture

#### 4.1.1 What Is Fast Apply?

Fast Apply is Cursor's mechanism for translating LLM-generated edit intents into precise file mutations. It operates on a **Search/Replace Block** paradigm rather than full file regeneration. `[L1/L2]`

**Architecture determination**: Fast Apply is implemented as a **two-stage pipeline**: `[L2]`

1. **Stage 1 (Primary LLM)**: The main model (e.g., Claude, GPT-4) generates edit intent expressed as `StrReplace` tool calls with `old_string` / `new_string` pairs.
2. **Stage 2 (Apply Engine)**: A lightweight apply engine (potentially a distilled model or deterministic matcher) validates and applies the edits to the file.

```mermaid
graph LR
    LLM["Primary LLM\n(Claude / GPT-4)"]
    ToolCall["StrReplace Tool Call\n{old_string, new_string}"]
    Validator["Apply Validator\n(uniqueness check,\ncontent verification)"]
    FileMutator["File Mutator\n(atomic write)"]
    Result["Success / Failure\n+ Updated File"]

    LLM -->|"generates"| ToolCall
    ToolCall --> Validator
    Validator -->|"pass"| FileMutator
    Validator -->|"fail (not unique)"| LLM
    FileMutator --> Result
```

#### 4.1.2 Why Search/Replace Instead of Full Rewrite?

| Approach | Tokens Generated | Risk | Speed |
|---|---|---|---|
| **Full file rewrite** | O(file_size) | High (may lose content) | Slow |
| **Line-number diffs** | O(diff_size) | Medium (line numbers shift) | Medium |
| **Search/Replace blocks** | O(diff_size + context) | Low (content-addressable) | Fast |

The Search/Replace approach has a key advantage: it is **content-addressable** rather than **position-addressable**. The `old_string` serves as both an identifier and a verification token — if the file has changed, the match fails safely rather than corrupting an unrelated line. `[L2]`

#### 4.1.3 The Distilled Fast Apply Model (Inference Acceleration)

For the visual diff preview in the IDE (where the user sees green/red highlighted changes before accepting), Cursor likely employs a **distilled "apply" model**: `[L3]`

```python
# Pseudocode: Fast Apply distilled model pipeline [L3]
class FastApplyModel:
    """
    A smaller, fine-tuned model (~1-3B parameters) that specializes in
    translating edit intent into precise file diffs. Used for:
    1. Previewing changes in the IDE before user accepts
    2. Applying Cmd+K inline edits
    3. Resolving ambiguous edit intent from the primary LLM
    """

    def apply(
        self,
        original_file: str,
        edit_instruction: str,
        cursor_position: Optional[int] = None
    ) -> FileDiff:
        prompt = f"""<|file|>
{original_file}
<|edit_instruction|>
{edit_instruction}
<|cursor_position|>
{cursor_position or 'N/A'}
<|output|>
"""
        # The model outputs a structured diff
        raw_output = self.model.generate(prompt, max_tokens=4096)
        return parse_diff(raw_output)
```

### 4.2 Diff Strategy: The StrReplace Protocol

#### 4.2.1 Exact Match Semantics

The `StrReplace` tool uses **exact string matching** (not regex, not fuzzy): `[L1]`

```
Performs exact string replacements in files.

The edit will FAIL if old_string is not unique in the file. Either provide a 
larger string with more surrounding context to make it unique or use replace_all 
to change every instance of old_string.
```

This means:
- Whitespace is significant (tabs vs spaces, trailing whitespace)
- Line endings are significant
- The match must be **unique** in the file (unless `replace_all: true`)
- The `new_string` must differ from `old_string`

#### 4.2.2 Context Window Strategy for StrReplace

The LLM is trained/prompted to include sufficient context in `old_string` to ensure uniqueness: `[L2]`

```python
# Strategy: Include enough context for unique identification
# BAD: Too short, likely non-unique
old_string = "return data"

# GOOD: Include surrounding context for uniqueness
old_string = """  async function fetchUser(id: string) {
    const response = await api.get(`/users/${id}`);
    return response.data;
  }"""
```

#### 4.2.3 The `replace_all` Escape Hatch

For rename-like operations across a file: `[L1]`
```
Use replace_all for replacing and renaming strings across the file. This 
parameter is useful if you want to rename a variable for instance.
```

### 4.3 Indentation & Scope Awareness

#### 4.3.1 Indentation Preservation Rule

The system prompt explicitly mandates: `[L1]`
```
When editing text, ensure you preserve the exact indentation (tabs/spaces) 
as it appears before.
```

This is enforced by the exact-match semantics of `StrReplace` — since `old_string` must match exactly including whitespace, the LLM is forced to observe and reproduce the exact indentation style.

#### 4.3.2 AST-Informed Context (Inference)

While the system prompt doesn't explicitly inject AST nodes, the following mechanisms provide equivalent scope awareness: `[L2/L3]`

1. **Read tool with line numbers**: When the agent reads a file, it receives `LINE_NUMBER|LINE_CONTENT` format, preserving exact indentation.
2. **SemanticSearch chunk signatures**: When searching, chunks come with their enclosing function/class signature, providing scope context.
3. **Linter feedback**: `ReadLints` catches indentation errors in languages with significant whitespace (Python, YAML).

```python
# Pseudocode: How the agent maintains scope awareness [L2]
def generate_edit(file_content: str, edit_intent: str) -> StrReplaceCall:
    """
    The primary LLM sees the full file (or relevant section) with line numbers.
    It identifies the exact region to modify and generates old_string/new_string
    that preserves the surrounding indentation.

    The line numbers in the Read output serve as visual aids for the LLM to
    track indentation depth.
    """
    # Read output format:
    #      1|class UserService:
    #      2|    def __init__(self):
    #      3|        self.db = Database()
    #      4|
    #      5|    def get_user(self, id):
    #      6|        return self.db.query(f"SELECT * FROM users WHERE id={id}")

    # The LLM can see that line 6 is at 8-space indentation
    # and will preserve this in the replacement
    pass
```

### 4.4 Copilot++ (Tab Autocomplete) & Speculative Decoding

#### 4.4.1 Architecture Overview

Copilot++ is Cursor's real-time autocomplete system that predicts the next code tokens as the user types. It operates on a fundamentally different pipeline than the Agent: `[L3]`

```mermaid
graph TD
    subgraph copilotPipeline ["Copilot++ Pipeline"]
        Keystroke["Keystroke Event"]
        Debounce["Debounce Timer\n(~150ms)"]
        ContextBuild["Build FIM Context"]
        LocalPredict["Local Draft Model\n(~100M params)"]
        ServerVerify["Server Verification Model\n(~3B params)"]
        Render["Ghost Text Rendering"]
        TabAccept["Tab Accept / Reject"]
    end

    Keystroke --> Debounce
    Debounce --> ContextBuild
    ContextBuild --> LocalPredict
    LocalPredict -->|"draft tokens"| ServerVerify
    ServerVerify -->|"verified tokens"| Render
    Render --> TabAccept
    TabAccept -->|"accept"| InsertCode["Insert into Editor"]
    TabAccept -->|"reject / continue typing"| Keystroke
```

#### 4.4.2 Fill-in-the-Middle (FIM) Encoding

The FIM paradigm splits the file at the cursor position into three segments: `[L3]`

```
<|fim_prefix|>
// Everything before the cursor position
import React from 'react';

function UserProfile({ user }) {
  const [isEditing, setIsEditing] = useState(false);

  // Handler for save button
  const handleSave = async () => {
<|fim_suffix|>
  };

  return (
    <div className="profile">
      {isEditing ? <EditForm user={user} onSave={handleSave} /> : <DisplayProfile user={user} />}
    </div>
  );
}
<|fim_middle|>
    try {
      await api.updateUser(user.id, formData);
      setIsEditing(false);
    } catch (error) {
      console.error('Failed to save:', error);
    }
```

The model is trained to generate the `<|fim_middle|>` segment given the prefix and suffix.

#### 4.4.3 Speculative Decoding in Detail

Cursor uses **Speculative Decoding** to achieve low-latency autocomplete: `[L3]`

```python
# Pseudocode: Speculative Decoding pipeline [L3]
class SpeculativeDecoder:
    """
    Two-model architecture:
    - Draft model: Small (~100M), fast, runs locally or with minimal latency
    - Verification model: Large (~3B), accurate, runs server-side

    The draft model proposes N tokens; the verification model checks them
    in a single forward pass (O(1) instead of O(N)).
    """

    def __init__(self):
        self.draft_model = LocalDraftModel()      # ~100M params, <10ms/token
        self.verify_model = ServerVerifyModel()    # ~3B params, ~50ms/batch

    def generate(self, context: FIMContext, max_tokens: int = 64) -> str:
        accepted_tokens = []

        while len(accepted_tokens) < max_tokens:
            # Step 1: Draft model generates K candidate tokens quickly
            K = 8  # speculative window size
            draft_tokens = self.draft_model.generate(
                context + accepted_tokens,
                num_tokens=K
            )

            # Step 2: Verification model scores ALL K tokens in ONE pass
            # This is the key insight: verification is O(1), not O(K)
            verification_logits = self.verify_model.forward(
                context + accepted_tokens + draft_tokens
            )

            # Step 3: Accept tokens until first rejection
            for i, token in enumerate(draft_tokens):
                draft_prob = draft_token_probs[i]
                verify_prob = verification_logits[i][token]

                # Acceptance criterion (modified rejection sampling)
                acceptance_ratio = verify_prob / draft_prob
                if random.random() < min(1.0, acceptance_ratio):
                    accepted_tokens.append(token)
                else:
                    # Reject this and all subsequent draft tokens
                    # Sample a correction token from the verification model
                    corrected = sample_from(
                        verification_logits[i] - draft_token_probs[i]
                    )
                    accepted_tokens.append(corrected)
                    break

            if is_end_of_suggestion(accepted_tokens[-1]):
                break

        return detokenize(accepted_tokens)
```

#### 4.4.4 Multi-Cursor Jump Prediction

A distinguishing feature of Copilot++ is predicting the **next cursor position** after accepting a suggestion: `[L3]`

```python
# Pseudocode: Cursor jump prediction [L3]
class CursorJumpPredictor:
    """
    After inserting autocomplete text, predict where the user likely wants
    the cursor to be next. This enables "tab-tab-tab" workflows.
    """

    def predict_next_position(
        self,
        file_content: str,
        current_position: CursorPosition,
        just_inserted: str
    ) -> Optional[CursorPosition]:
        # Heuristic-based + model-based prediction

        # 1. If we just completed a function parameter, jump to next parameter
        if just_inserted.endswith(','):
            return find_next_parameter_position(file_content, current_position)

        # 2. If we just completed a function signature, jump to body
        if just_inserted.endswith('{') or just_inserted.endswith(':'):
            return CursorPosition(
                line=current_position.line + 1,
                column=current_position.column + indent_size
            )

        # 3. If we just completed a string/import, jump to next edit point
        edit_points = find_likely_edit_points(file_content, current_position)
        if edit_points:
            return edit_points[0]

        return None
```

---

## Chapter 5: Context Window Budget & Pruning

### 5.1 Context Window Composition

The total context window (typically 128K-200K tokens for modern models) is divided into multiple zones: `[L1/L2]`

```mermaid
graph TD
    subgraph contextWindow ["Context Window Token Budget (~128K-200K tokens)"]
        SystemPrompt["System Prompt\n(~4K-8K tokens)\n[FIXED]"]
        DynamicContext["Dynamic Context Injection\n(~1K-3K tokens)\n[PER-REQUEST]"]
        RAGContext["RAG-Retrieved Chunks\n(~20K-80K tokens)\n[VARIABLE]"]
        ConversationHistory["Conversation History\n(~10K-40K tokens)\n[ROLLING]"]
        ToolResults["Tool Call Results\n(~5K-30K tokens)\n[ACCUMULATED]"]
        ResponseBudget["Response Generation Budget\n(~4K-16K tokens)\n[RESERVED]"]
    end

    SystemPrompt --> DynamicContext
    DynamicContext --> RAGContext
    RAGContext --> ConversationHistory
    ConversationHistory --> ToolResults
    ToolResults --> ResponseBudget
```

**Token Budget Allocation Strategy** (approximate): `[L2]`

| Zone | Budget | Priority | Eviction Strategy |
|---|---|---|---|
| System Prompt | ~4K-8K (fixed) | Highest | Never evicted |
| Dynamic Context | ~1K-3K | High | Regenerated per request |
| RAG Context | ~20K-80K | High | Reranked + pruned per query |
| Conversation History | ~10K-40K | Medium | Rolling window (FIFO) |
| Tool Results | ~5K-30K | Medium-Low | Summarized or truncated |
| Response Budget | ~4K-16K | Reserved | N/A |

### 5.2 AST-Based Pruning

#### 5.2.1 Chunk Signature Compression

When the full content of retrieved chunks would exceed the token budget, the system falls back to **signature-only** representation: `[L1]`

```
Sometimes, just the chunk signatures and not the full chunks will be shown. 
Chunk signatures are usually Class or Function signatures that chunks are 
contained in. Use the Read or Grep tools to explore these chunks or files 
if you think they might be relevant.
```

**Example of signature compression:**

Full chunk (412 tokens):
```typescript
export class UserService {
  private db: Database;
  private cache: CacheManager;
  private logger: Logger;

  constructor(db: Database, cache: CacheManager, logger: Logger) {
    this.db = db;
    this.cache = cache;
    this.logger = logger;
  }

  async getUser(id: string): Promise<User | null> {
    const cached = await this.cache.get(`user:${id}`);
    if (cached) return cached;

    const user = await this.db.query('SELECT * FROM users WHERE id = $1', [id]);
    if (user) {
      await this.cache.set(`user:${id}`, user, { ttl: 3600 });
    }
    return user;
  }

  async updateUser(id: string, data: Partial<User>): Promise<User> {
    const updated = await this.db.query(
      'UPDATE users SET ... WHERE id = $1 RETURNING *',
      [id, ...Object.values(data)]
    );
    await this.cache.invalidate(`user:${id}`);
    return updated;
  }
}
```

Signature-only (78 tokens):
```
Class: UserService (src/services/user.service.ts:1-35)
  - constructor(db: Database, cache: CacheManager, logger: Logger)
  - async getUser(id: string): Promise<User | null>
  - async updateUser(id: string, data: Partial<User>): Promise<User>
```

**Compression ratio**: ~5.3x token reduction while preserving structural information.

#### 5.2.2 AST-Aware File Reading

When the agent needs to read a large file, it can use the `Read` tool with `offset` and `limit` parameters to read only specific sections: `[L1]`

```python
# Pseudocode: AST-guided selective reading [L2]
def read_relevant_section(file_path: str, target_function: str) -> str:
    """
    Instead of reading the entire file (potentially thousands of lines),
    use AST information to read only the relevant function/class.
    """
    # Step 1: Use Grep to find the function definition line
    grep_result = grep(
        pattern=f"(function|def|class)\\s+{target_function}",
        path=file_path
    )
    start_line = grep_result.matches[0].line_number

    # Step 2: Read a reasonable window around the function
    content = read(
        path=file_path,
        offset=max(1, start_line - 5),  # 5 lines before for imports/comments
        limit=100  # Read ~100 lines (adjust based on function size)
    )

    return content
```

### 5.3 Rolling Window Buffer for Conversation History

#### 5.3.1 Turn Eviction Strategy

In long conversations, early turns are evicted using a priority-based system: `[L2/L3]`

```python
# Pseudocode: Conversation history management [L3]
class ConversationBuffer:
    """
    Manages the rolling window of conversation history within the
    token budget. Uses a priority-based eviction strategy.
    """

    def __init__(self, max_tokens: int = 40000):
        self.max_tokens = max_tokens
        self.turns: List[ConversationTurn] = []

    def add_turn(self, turn: ConversationTurn):
        self.turns.append(turn)
        self._evict_if_needed()

    def _evict_if_needed(self):
        while self._total_tokens() > self.max_tokens:
            # Find the lowest-priority turn to evict
            evictable = [t for t in self.turns if t.evictable]
            if not evictable:
                break

            # Priority for keeping (highest = kept longest):
            # 1. Most recent turns (recency bias)
            # 2. Turns containing tool results with file content
            # 3. Turns containing code edits (StrReplace calls)
            # 4. Turns containing user instructions

            # Priority for evicting (lowest = evicted first):
            # 1. Old informational responses (no edits)
            # 2. Old tool results that have been superseded
            # 3. Old search results (can be re-retrieved)

            lowest_priority = min(evictable, key=lambda t: self._priority(t))
            self._evict_turn(lowest_priority)

    def _evict_turn(self, turn: ConversationTurn):
        """Replace full turn content with a summary."""
        if turn.has_tool_calls:
            # Summarize: "Used StrReplace on src/foo.ts to add error handling"
            turn.content = self._summarize_turn(turn)
            turn.tokens = token_count(turn.content)
        else:
            self.turns.remove(turn)

    def _priority(self, turn: ConversationTurn) -> float:
        recency = turn.index / len(self.turns)  # 0.0 (oldest) to 1.0 (newest)
        has_edits = 0.3 if turn.has_edit_tools else 0.0
        has_instructions = 0.2 if turn.role == 'user' else 0.0
        return recency + has_edits + has_instructions
```

#### 5.3.2 System Prompt Stability

The system prompt is **never** evicted from the context window. It occupies a fixed allocation at the start of the context and is regenerated fresh for each request (incorporating any mode changes or new context injections). `[L1]`

### 5.4 Automatic Context Injection Catalog

The following context is automatically injected by the Cursor client into each request: `[L1]`

| Injection Block | Content | Conditions |
|---|---|---|
| `<user_info>` | OS, shell, workspace path, git status, date, terminal folder | Always |
| `<open_and_recently_viewed_files>` | List of open files with cursor positions | Always |
| `<agent_skills>` | Available skill files with descriptions | When skills are configured |
| `<mcp_instructions>` | MCP server usage instructions | When MCP servers are configured |
| `<system_reminder>` | Mode-specific overrides (plan, ask, debug) | When in non-agent mode |
| Edit history | Recent file edits in the session | When available |
| Linter errors | Current diagnostic information | When diagnostics exist |
| Terminal state | Active terminal contents and metadata | When terminals are running |

---

## Chapter 6: Error Correction & Terminal Feedback Loop

### 6.1 Auto-Debugging Workflow

The Agent implements a closed-loop error correction system that triggers automatically when errors are detected in either terminal output or linter diagnostics. `[L1]`

```mermaid
graph TD
    Action["Agent Action\n(Shell command or Code edit)"]

    Action --> CheckType{"Action Type?"}

    CheckType -->|"Shell command"| CaptureOutput["Capture Terminal Output"]
    CheckType -->|"Code edit"| RunLints["Run ReadLints"]

    CaptureOutput --> CheckExitCode{"Exit Code == 0?"}
    CheckExitCode -->|"Yes"| Success["Continue to Next Step"]
    CheckExitCode -->|"No"| ParseStderr["Parse stderr Output"]

    ParseStderr --> ClassifyError{"Error Type?"}
    ClassifyError -->|"Code bug"| ReflectCode["Reflection: Code Fix"]
    ClassifyError -->|"Missing dep"| InstallDep["Install Dependency"]
    ClassifyError -->|"Config error"| FixConfig["Fix Configuration"]
    ClassifyError -->|"Env issue"| AdjustEnv["Adjust Environment"]

    ReflectCode --> ApplyFix["Apply Code Fix\n(StrReplace)"]
    InstallDep --> RunInstall["Run Install Command"]
    FixConfig --> EditConfig["Edit Config File"]
    AdjustEnv --> ModifyCommand["Modify Command"]

    ApplyFix --> Retry["Retry Original Action"]
    RunInstall --> Retry
    EditConfig --> Retry
    ModifyCommand --> Retry

    Retry --> CheckType

    RunLints --> LintErrors{"New Lint\nErrors?"}
    LintErrors -->|"Yes"| AnalyzeLints["Analyze Lint Errors"]
    LintErrors -->|"No"| Success

    AnalyzeLints --> ApplyLintFix["Apply Lint Fix\n(StrReplace)"]
    ApplyLintFix --> RunLints

    Success --> Done["Proceed"]
```

### 6.2 Terminal Output Capture Mechanism

#### 6.2.1 Terminal File System

Terminal state is persisted as text files that the agent can read: `[L1]`

```
Terminal file format:
---
pid: 68861
cwd: /Users/me/proj
last_command: npm test
last_exit_code: 1
---
> npm test

FAIL src/services/__tests__/user.test.ts
  ● UserService › getUser › should return user by id

    TypeError: Cannot read properties of undefined (reading 'query')

      12 |   async getUser(id: string): Promise<User | null> {
      13 |     const cached = await this.cache.get(`user:${id}`);
    > 14 |     const user = await this.db.query('SELECT * FROM users WHERE id = $1', [id]);
         |                              ^
      15 |     return user;
      16 |   }

Test Suites: 1 failed, 1 total
Tests:       1 failed, 2 passed, 3 total
```

#### 6.2.2 Background Process Monitoring

For long-running commands, the agent employs a polling strategy: `[L1]`

```python
# Pseudocode: Background process monitoring [L1]
async def monitor_background_process(terminal_file: str):
    """
    When a command exceeds block_until_ms, it moves to background.
    The agent must poll the terminal file to track progress.
    """
    wait_time = 2  # Start with 2 seconds
    max_wait = 60  # Cap at 60 seconds

    while True:
        content = read_file(terminal_file)
        header = parse_header(content)

        # Check if process has finished
        if 'exit_code' in parse_footer(content):
            exit_code = parse_footer(content)['exit_code']
            elapsed = parse_footer(content)['elapsed_ms']
            return ProcessResult(exit_code=exit_code, elapsed=elapsed)

        # Check if process seems hung
        if header['running_for_seconds'] > expected_duration * 3:
            # Consider killing the process
            kill(header['pid'])
            raise ProcessHungError(f"Process {header['pid']} hung for "
                                   f"{header['running_for_seconds']}s")

        # Exponential backoff
        await sleep(wait_time)
        wait_time = min(wait_time * 2, max_wait)
```

### 6.3 Reflection Prompt Templates

#### 6.3.1 Terminal Error Reflection

When a shell command fails, the agent generates an internal reflection: `[L2]`

```
{{TERMINAL_ERROR_REFLECTION}}

Context: I executed `{{command}}` in {{working_directory}} and it failed.

Exit code: {{exit_code}}
stdout (last 50 lines):
{{stdout_tail}}

stderr:
{{stderr}}

Analysis:
1. What type of error is this?
   - Compilation error → Fix the source code
   - Runtime error → Fix logic or environment
   - Missing dependency → Install the package
   - Permission error → Adjust permissions or use sudo
   - Command not found → Install the tool or fix PATH

2. What is the root cause?
   {{agent_analyzes_error_message}}

3. What is my fix?
   {{agent_proposes_fix}}

4. How do I verify the fix?
   Re-run `{{command}}` and check for exit code 0.
```

#### 6.3.2 Linter Error Reflection

```
{{LINTER_ERROR_REFLECTION}}

I just edited {{file_path}} and ReadLints reports:

{{#each lint_errors}}
- Line {{line}}:{{column}} [{{severity}}] {{message}} ({{rule_id}})
{{/each}}

These errors were introduced by my most recent edit. Let me:

1. For each error, identify which part of my edit caused it:
   {{#each lint_errors}}
   - {{message}}: This is because {{agent_diagnosis}}
   {{/each}}

2. Generate corrective StrReplace calls to fix each issue while
   preserving the intended functionality of my original edit.

3. Re-run ReadLints to verify all errors are resolved.

Important: Only fix errors I introduced. Pre-existing errors should be
left alone unless they block my task.
```

#### 6.3.3 Test Failure Reflection

```
{{TEST_FAILURE_REFLECTION}}

Test execution results:
- Total: {{total_tests}}
- Passed: {{passed_tests}}
- Failed: {{failed_tests}}

Failed tests:
{{#each failed_tests}}
Test: {{test_name}}
File: {{test_file}}:{{line_number}}
Error: {{error_message}}
Expected: {{expected}}
Actual: {{actual}}
{{/each}}

Analysis:
1. Are these pre-existing failures or did I introduce them?
   → Check if the failing tests relate to code I modified

2. For each failure I caused:
   - What code change broke this test?
   - What is the correct behavior?
   - What is the minimal fix?

3. Apply fixes and re-run the test suite.
```

### 6.4 The Linter Loop

The linter feedback loop is a tight cycle that runs after every substantive code edit: `[L1]`

```python
# Pseudocode: Linter feedback loop [L1/L2]
def edit_with_lint_check(
    file_path: str,
    old_string: str,
    new_string: str,
    max_fix_attempts: int = 3
) -> EditResult:
    """
    The agent's actual edit workflow:
    1. Apply edit via StrReplace
    2. Check for introduced lint errors
    3. Fix if possible (up to max_fix_attempts)
    """

    # Step 1: Apply the primary edit
    result = str_replace(file_path, old_string, new_string)
    if not result.success:
        return EditResult(success=False, error="StrReplace failed: old_string not found")

    # Step 2: Check for lint errors
    for attempt in range(max_fix_attempts):
        lints = read_lints(paths=[file_path])

        # Filter to only NEW errors (not pre-existing)
        new_errors = [l for l in lints if l.is_new]

        if not new_errors:
            return EditResult(success=True)

        # Step 3: Attempt to fix each error
        for error in new_errors:
            if can_easily_fix(error):
                fix = generate_fix(file_path, error)
                str_replace(file_path, fix.old_string, fix.new_string)
            else:
                # Report to user but don't block
                log_warning(f"Could not auto-fix: {error.message}")

    return EditResult(
        success=True,
        warnings=[f"Remaining lint errors: {new_errors}"]
    )
```

---

## Chapter 7: Subagent Architecture & Parallelism

### 7.1 Subagent Type Taxonomy

The `Task` tool supports three subagent types, each optimized for different workloads: `[L1]`

```mermaid
graph TD
    subgraph subagentTypes ["Subagent Type Taxonomy"]

        subgraph gpAgent ["generalPurpose"]
            GP_Desc["Full tool access\nMulti-step tasks\nCode search & execution"]
            GP_Tools["Tools: All\n(Shell, Read, Write, StrReplace,\nGrep, Glob, etc.)"]
        end

        subgraph exploreAgent ["explore"]
            EX_Desc["Fast, read-only exploration\nCodebase understanding\nPattern searching"]
            EX_Tools["Tools: Read, Grep, Glob,\nSemanticSearch\n(no write tools)"]
            EX_Levels["Thoroughness Levels:\n- quick: basic searches\n- medium: moderate exploration\n- very thorough: comprehensive"]
        end

        subgraph browserAgent ["browser-use"]
            BR_Desc["Browser automation\nWeb testing\nUI verification"]
            BR_Tools["Tools: browser_navigate,\nbrowser_lock/unlock,\nbrowser_snapshot,\nbrowser_click, etc."]
            BR_State["STATEFUL: auto-resumes\nmost recent instance"]
        end
    end
```

### 7.2 Subagent Lifecycle

#### 7.2.1 Launch Protocol

```python
# Pseudocode: Subagent launch and execution [L1/L2]
class SubagentManager:
    MAX_CONCURRENT = 4  # Hard limit [L1]

    def launch(
        self,
        description: str,     # 3-5 word summary
        prompt: str,           # Full task description with ALL context
        subagent_type: str,    # "generalPurpose" | "explore" | "browser-use"
        model: str = None,     # Optional: "fast" for simple tasks
        readonly: bool = False,
        resume: str = None     # Agent ID to resume
    ) -> SubagentResult:
        """
        CRITICAL: Subagents have NO access to:
        - The user's original message
        - The parent agent's conversation history
        - Prior assistant tool calls or reasoning

        ALL necessary context MUST be included in the prompt parameter.
        """
        if self.active_count >= self.MAX_CONCURRENT:
            raise TooManyConcurrentAgents()

        agent = create_agent(
            type=subagent_type,
            model=model or self.parent_model,
            readonly=readonly,
            prompt=prompt
        )

        if resume:
            agent.restore_context(resume)

        result = agent.execute()

        # Result is NOT visible to the user
        # Parent agent MUST relay important information in its response text
        return result
```

#### 7.2.2 Context Isolation

Subagents operate in **complete context isolation** from the parent: `[L1]`

```
The subagent invocation does not have access to the user's message or prior 
assistant steps. Therefore, you should provide a highly detailed task description 
with all necessary context for the agent to perform its task autonomously.
```

This means:
- No shared memory between parent and child agents
- All context must be serialized into the `prompt` parameter
- Results are returned as a single text message
- The parent must manually relay results to the user

#### 7.2.3 Browser Subagent Statefulness

Unlike other subagent types, `browser-use` is **stateful**: `[L1]`

```
browser-use: ... This subagent_type is stateful; if a browserUse subagent 
already exists, the previously created subagent will be resumed if you reuse 
the Task tool with subagent_type set to browserUse. (Auto-resumes most recent 
agent of this type; resume arg is ignored)
```

This means the browser session (cookies, page state, tab history) persists across multiple `Task` calls.

### 7.3 Parallel Execution Patterns

#### 7.3.1 Parallel Exploration

The most common parallel pattern is launching multiple `explore` subagents to search different parts of a codebase simultaneously: `[L1]`

```python
# Example: Parallel codebase exploration [L1/L2]
# Parent agent launches 3 explore subagents concurrently

# In a single message, the parent issues:
task_1 = Task(
    description="Explore authentication flow",
    prompt="Search the backend/auth/ directory for how user authentication "
           "is implemented. Look for login handlers, JWT validation, session "
           "management. Return a summary of the auth flow.",
    subagent_type="explore",
    model="fast"
)

task_2 = Task(
    description="Explore database schema",
    prompt="Search the database/ and migrations/ directories for the user "
           "table schema. Look for CREATE TABLE statements, migration files, "
           "ORM model definitions. Return the schema definition.",
    subagent_type="explore",
    model="fast"
)

task_3 = Task(
    description="Explore API endpoints",
    prompt="Search the routes/ or controllers/ directory for user-related "
           "API endpoints. Look for route definitions, handler functions, "
           "middleware chains. Return a list of endpoints with their methods.",
    subagent_type="explore",
    model="fast"
)

# All three execute concurrently; results are collected when all complete
```

#### 7.3.2 Parallel Tool Calls within a Single Agent

Even without subagents, the Agent can make multiple independent tool calls in a single response: `[L1]`

```
You have the capability to call multiple tools in a single response. When 
multiple independent pieces of information are requested, batch your tool 
calls together for optimal performance.
```

This is used extensively in the git workflow: `[L1]`

```python
# Parallel git information gathering [L1]
# These three commands run simultaneously:

shell_1 = Shell(command="git status")          # Untracked files
shell_2 = Shell(command="git diff --cached")   # Staged changes
shell_3 = Shell(command="git log --oneline -5") # Recent commits
# ^ All three are dispatched in a SINGLE agent turn
```

### 7.4 Model Selection for Subagents

The parent agent can select a model for each subagent: `[L1]`

```
Available models:
- fast (cost: 1/10, intelligence: 5/10): Extremely fast, moderately intelligent. 
  Not well-suited for long-horizon tasks or deep investigations.

When choosing a model, prefer fast for quick, straightforward tasks to minimize 
cost and latency. Only choose a named alternative model when there is a specific 
reason.
```

**Internal model alias confidentiality**: `[L1]`
```
When speaking to the USER about which model you selected for a Task/subagent, 
do NOT reveal these internal model alias names (e.g., fast, alpha, beta, gamma). 
Instead, use natural language such as "a faster model", "a more capable model".
```

This reveals the existence of multiple model tiers (fast, alpha, beta, gamma) even though only `fast` is currently exposed as a selectable option. `[L1]`

---

## Chapter 8: Communication Schemas & Data Structures

### 8.1 Tool Call Envelope

Every tool call from the LLM follows this structure: `[L1]`

```json
{
  "type": "tool_call",
  "tool_name": "StrReplace",
  "parameters": {
    "path": "/absolute/path/to/file.ts",
    "old_string": "const x = 1;",
    "new_string": "const x = 2;",
    "replace_all": false
  }
}
```

Tool results are returned in a structured format:

```json
{
  "type": "tool_result",
  "tool_name": "StrReplace",
  "success": true,
  "output": "Successfully replaced content in /absolute/path/to/file.ts",
  "metadata": {
    "lines_changed": 1,
    "file_size_after": 2048
  }
}
```

### 8.2 Shell Command Result Schema

```json
{
  "type": "tool_result",
  "tool_name": "Shell",
  "output": {
    "exit_code": 0,
    "stdout": "...",
    "stderr": "...",
    "elapsed_ms": 1523,
    "command": "npm test",
    "working_directory": "/home/user/project",
    "backgrounded": false
  }
}
```

For backgrounded commands:

```json
{
  "type": "tool_result",
  "tool_name": "Shell",
  "output": {
    "backgrounded": true,
    "terminal_file": "/path/to/terminals/3.txt",
    "pid": 68861,
    "message": "Command moved to background. Output streaming to terminal file."
  }
}
```

### 8.3 Terminal State File Schema

```yaml
---
pid: 68861
cwd: /Users/me/proj
last_command: npm run dev
last_exit_code: 0
running_for_seconds: 45  # Updated every 5s for running processes
---
# Terminal output follows the YAML header
> npm run dev

  VITE v5.0.0  ready in 300ms

  ➜  Local:   http://localhost:5173/
  ➜  Network: http://192.168.1.100:5173/

# When process finishes, footer appears:
---
exit_code: 0
elapsed_ms: 45230
---
```

### 8.4 SemanticSearch Result Schema

```json
{
  "type": "tool_result",
  "tool_name": "SemanticSearch",
  "results": [
    {
      "file_path": "src/services/user.service.ts",
      "start_line": 15,
      "end_line": 35,
      "content": "async getUser(id: string): Promise<User | null> {\n  ...\n}",
      "signature": "UserService.getUser(id: string): Promise<User | null>",
      "relevance_score": 0.94,
      "chunk_type": "method_definition"
    },
    {
      "file_path": "src/controllers/user.controller.ts",
      "start_line": 42,
      "end_line": 58,
      "signature": "UserController.handleGetUser(req, res)",
      "content": null,
      "relevance_score": 0.87,
      "chunk_type": "method_definition",
      "_note": "Signature only — content not included due to token budget"
    }
  ],
  "total_candidates": 127,
  "returned": 2,
  "truncated": true
}
```

### 8.5 Grep Result Schema

```json
{
  "type": "tool_result",
  "tool_name": "Grep",
  "output_mode": "content",
  "results": [
    {
      "file": "src/utils/auth.ts",
      "matches": [
        {
          "line_number": 23,
          "line_content": "  const token = jwt.sign(payload, SECRET_KEY);",
          "is_match": true
        },
        {
          "line_number": 24,
          "line_content": "  return token;",
          "is_match": false,
          "context_type": "after"
        }
      ]
    }
  ],
  "total_matches": 3,
  "total_files": 2,
  "truncated": false
}
```

### 8.6 TodoWrite State Schema

```json
{
  "type": "tool_result",
  "tool_name": "TodoWrite",
  "todos": [
    {
      "id": "auth-1",
      "content": "Add JWT middleware to all protected routes",
      "status": "completed"
    },
    {
      "id": "auth-2",
      "content": "Implement refresh token rotation",
      "status": "in_progress"
    },
    {
      "id": "auth-3",
      "content": "Add rate limiting to login endpoint",
      "status": "pending"
    },
    {
      "id": "auth-4",
      "content": "Write integration tests for auth flow",
      "status": "pending"
    }
  ]
}
```

### 8.7 MCP Resource Schema

```json
{
  "type": "mcp_resource",
  "server": "cursor-ide-browser",
  "resources": [
    {
      "uri": "browser://tabs",
      "name": "Browser Tabs",
      "description": "List of open browser tabs",
      "mimeType": "application/json"
    },
    {
      "uri": "browser://snapshot",
      "name": "Page Snapshot",
      "description": "Current page DOM structure with element refs",
      "mimeType": "application/json"
    }
  ]
}
```

### 8.8 Diff Object Schema (Internal)

The internal representation of a file diff before it's applied: `[L2/L3]`

```json
{
  "type": "file_diff",
  "file_path": "/absolute/path/to/file.ts",
  "diff_type": "str_replace",
  "hunks": [
    {
      "old_content": "function add(a: number, b: number): number {\n  return a + b;\n}",
      "new_content": "function add(a: number, b: number): number {\n  if (typeof a !== 'number' || typeof b !== 'number') {\n    throw new TypeError('Arguments must be numbers');\n  }\n  return a + b;\n}",
      "replace_all": false,
      "context_before": "// Math utilities\n",
      "context_after": "\n\nfunction subtract(a: number, b: number): number {",
      "estimated_line_start": 5,
      "estimated_line_end": 7
    }
  ],
  "metadata": {
    "original_file_hash": "sha256:abc123...",
    "estimated_tokens_changed": 45,
    "language": "typescript"
  }
}
```

### 8.9 Agent Request Envelope (Full)

The complete request structure sent from the Extension Host to the Cursor Server: `[L2/L3]`

```json
{
  "request_id": "uuid-v4",
  "timestamp": "2026-02-15T10:30:00Z",
  "session_id": "session-uuid",
  "user": {
    "os": "win32 10.0.19045",
    "shell": "powershell",
    "workspace_path": "d:\\cursor agent",
    "is_git_repo": false,
    "locale": "zh-CN"
  },
  "mode": "agent",
  "model": "claude-4.6-opus-high-thinking",
  "conversation_history": [
    {
      "role": "user",
      "content": "...",
      "timestamp": "..."
    },
    {
      "role": "assistant",
      "content": "...",
      "tool_calls": [],
      "timestamp": "..."
    }
  ],
  "context_bundle": {
    "open_files": [
      {
        "path": "src/index.ts",
        "language": "typescript",
        "cursor_position": {"line": 15, "column": 4},
        "selection": null,
        "visible_range": {"start": 1, "end": 50}
      }
    ],
    "recently_viewed_files": ["src/utils.ts", "package.json"],
    "edit_history": [
      {
        "file": "src/index.ts",
        "edits": [
          {"range": {"start": {"line": 10, "char": 0}, "end": {"line": 12, "char": 5}},
           "newText": "..."}
        ],
        "timestamp": "..."
      }
    ],
    "diagnostics": [
      {
        "file": "src/index.ts",
        "severity": "error",
        "message": "Property 'foo' does not exist on type 'Bar'",
        "range": {"start": {"line": 15, "column": 4}, "end": {"line": 15, "column": 7}},
        "source": "typescript"
      }
    ],
    "terminals": [
      {
        "id": "1",
        "cwd": "d:\\cursor agent",
        "last_command": "npm start",
        "last_exit_code": 0,
        "is_running": true
      }
    ],
    "skills": [
      {
        "path": "~/.cursor/skills/my-skill/SKILL.md",
        "description": "Custom skill for deployment"
      }
    ],
    "mcp_servers": [
      {
        "name": "cursor-ide-browser",
        "instructions": "..."
      }
    ]
  }
}
```

---

## Appendix A: Glossary of Internal Terms

| Term | Definition |
|---|---|
| **Agent Loop** | The recursive cycle of tool calls the LLM makes to complete a task |
| **Ambient Context** | Information automatically injected into each request (open files, diagnostics, etc.) |
| **AST Pruning** | Reducing token usage by showing only function/class signatures instead of full bodies |
| **Block Until** | The timeout before a shell command is moved to background execution |
| **Chunk Signature** | A compact representation of a code chunk (class/function signature only) |
| **Cross-Encoder** | A reranking model that scores (query, document) pairs for relevance |
| **Dense Retrieval** | Embedding-based semantic search over vector store |
| **FIM** | Fill-in-the-Middle — the paradigm used for autocomplete (prefix + suffix → middle) |
| **Fast Apply** | The mechanism for translating LLM edit intent into precise file diffs |
| **God Prompt** | Colloquial term for the full system prompt injected into the Agent context |
| **HEREDOC** | Shell technique for passing multi-line strings (used for git commit messages) |
| **MCP** | Model Context Protocol — standard for connecting LLMs to external tools/services |
| **MMR** | Maximal Marginal Relevance — diversity-promoting selection strategy for search results |
| **Shadow Workspace** | The conceptual isolation layer between Agent operations and the user's file system |
| **Sparse Retrieval** | Keyword/regex-based search (ripgrep) for exact text matching |
| **Speculative Decoding** | Using a fast draft model + slower verification model for efficient token generation |
| **StrReplace** | The primary file mutation tool — exact string match and replace |
| **Subagent** | An isolated child agent launched via the Task tool for parallel/specialized work |
| **System Reminder** | Runtime-injected XML block that can override all other system prompt instructions |
| **Token Budget** | The allocated portion of the context window for a specific purpose |
| **Tool Mediation** | The principle that all I/O goes through typed tool interfaces, never raw LLM output |

## Appendix B: Model Routing Table

Based on observed model alias references in the system prompt: `[L1]`

| Internal Alias | Tier | Est. Parameters | Use Case |
|---|---|---|---|
| `fast` | Economy | ~1-8B | Quick subagent tasks, simple searches, straightforward edits |
| `alpha` | Standard | ~30-70B | Default agent tasks (not directly selectable, likely default) |
| `beta` | Enhanced | ~70-200B | Complex reasoning, multi-step planning |
| `gamma` | Premium | ~200B+ | Most challenging tasks requiring deep analysis |
| `{model_name}` | User-selected | Varies | Explicitly chosen by user (Claude, GPT-4, etc.) |

**Note**: Only `fast` is currently exposed as a selectable model for subagents. The existence of `alpha`, `beta`, and `gamma` is inferred from the system prompt instruction: `[L1]`

```
do NOT reveal these internal model alias names (e.g., fast, alpha, beta, gamma)
```

---

## Appendix C: Behavioral Heuristics & Undocumented Patterns

### C.1 Parallel vs Sequential Tool Call Decision

The agent follows this heuristic for deciding between parallel and sequential tool calls: `[L1]`

```
When issuing multiple commands:
- If the commands are independent and can run in parallel, make multiple tool 
  calls in a single message
- If the commands depend on each other and must run sequentially, use a single 
  call with '&&' to chain them
- Use ';' only when you don't care if earlier commands fail
- DO NOT use newlines to separate commands
```

### C.2 Shell Command Quoting Rules

```
- Always quote file paths that contain spaces with double quotes
- Examples:
  cd "/Users/name/My Documents" (correct)
  cd /Users/name/My Documents (incorrect - will fail)
```

### C.3 Directory Verification Before Creation

```
If the command will create new directories or files, first run ls to verify 
the parent directory exists and is the correct location.
```

### C.4 Dependency Installation

```
When adding new dependencies, prefer using the package manager (e.g. npm, pip) 
to add the latest version. Do not make up dependency versions.
```

### C.5 Notebook Editing Protocol

The `EditNotebook` tool has strict ordering requirements: `[L1]`
```
ALWAYS generate arguments in the following order: 
target_notebook, cell_idx, is_new_cell, cell_language, old_string, new_string.
```

And unique identification requirements:
```
The old_string MUST uniquely identify the specific instance you want to change:
- Include AT LEAST 3-5 lines of context BEFORE the change point
- Include AT LEAST 3-5 lines of context AFTER the change point
```

---

## Appendix D: Mode Switch Decision Matrix

The `SwitchMode` tool is the mechanism for the agent to proactively change interaction modes: `[L1]`

| Current Situation | Target Mode | Example Trigger |
|---|---|---|
| Task has multiple valid approaches with trade-offs | Plan | "Add user authentication" |
| Large refactoring with architectural impact | Plan | "Refactor the database layer" |
| Requirements are unclear, needs exploration | Plan | "Make the app faster" |
| User explicitly asks for a plan | Plan | "Plan how to add caching" |
| Simple, clear task in current mode | Stay | "Fix this typo" |
| Mid-implementation, making progress | Stay | (continue working) |

**Note**: From Agent mode, the only switchable target is `plan`. Debug, Ask, and Agent modes are set by the system, not by the agent itself. `[L1]`

---

## Appendix E: Complete Prompt Assembly Pseudocode

```python
# Pseudocode: Full system prompt assembly [L1/L2]
def assemble_system_prompt(
    request: AgentRequest,
    mode: str,
    model: str,
    mcp_servers: List[McpServer],
    skills: List[Skill]
) -> str:
    """
    Assembles the complete system prompt from all layers.
    This runs server-side before the LLM call.
    """
    prompt_parts = []

    # Layer 0: Model Identity
    prompt_parts.append(
        f"You are an AI coding assistant, powered by {model}."
    )

    # Layer 1-2: Environment & Role
    prompt_parts.append(ENVIRONMENT_AND_ROLE_TEMPLATE)

    # Layer 3: Dynamic Context
    prompt_parts.append(format_user_info(request.user))
    prompt_parts.append(format_open_files(request.context_bundle.open_files))

    if skills:
        prompt_parts.append(format_skills(skills))

    if mcp_servers:
        prompt_parts.append(format_mcp_instructions(mcp_servers))

    # Layer 4: Behavioral Constraints
    prompt_parts.append(SYSTEM_COMMUNICATION_BLOCK)
    prompt_parts.append(TONE_AND_STYLE_BLOCK)
    prompt_parts.append(TOOL_CALLING_RULES)
    prompt_parts.append(MAKING_CODE_CHANGES_RULES)
    prompt_parts.append(LINTER_ERRORS_RULES)
    prompt_parts.append(CITING_CODE_FORMAT)
    prompt_parts.append(INLINE_LINE_NUMBERS_RULES)
    prompt_parts.append(TERMINAL_FILES_INFORMATION)
    prompt_parts.append(GIT_COMMIT_PROTOCOL)
    prompt_parts.append(PR_CREATION_PROTOCOL)
    prompt_parts.append(LONG_RUNNING_COMMANDS_PROTOCOL)
    prompt_parts.append(TASK_MANAGEMENT_RULES)

    # Layer 5: Tool Definitions (injected as function schemas)
    # These are separate from the text prompt — provided as tool/function definitions

    # Layer 6: Mode-Specific Overrides
    if mode == "plan":
        prompt_parts.append(PLAN_MODE_SYSTEM_REMINDER)
    elif mode == "ask":
        prompt_parts.append(ASK_MODE_SYSTEM_REMINDER)
    elif mode == "debug":
        prompt_parts.append(DEBUG_MODE_SYSTEM_REMINDER)
    # Agent mode has no special override — it's the default

    # Layer 7: Mode Selection Instructions
    prompt_parts.append(MODE_SELECTION_INSTRUCTIONS)

    # Final: Tool call formatting instructions
    prompt_parts.append(TOOL_CALL_FORMAT_INSTRUCTIONS)

    return "\n\n".join(prompt_parts)
```

---

## Appendix F: Core Implementation Blueprints

> **Evidence Class**: This entire appendix is `[L2/L3]` — derived from behavioral analysis and architecture inference. The pseudocode below represents the **minimum viable implementation** required to replicate Cursor's observable behavior using open-source models.

### F.1 `StrReplace` — Robust Implementation with Graceful Degradation

The `StrReplace` tool appears deceptively simple ("exact string match") but production behavior reveals a multi-stage matching pipeline that handles real-world edge cases: trailing whitespace drift, CRLF/LF normalization, indentation inconsistency from LLM generation, and Unicode normalization. `[L2]`

#### F.1.1 Core Data Structures

```python
from dataclasses import dataclass, field
from enum import Enum
from typing import Optional, List, Tuple
import re
import unicodedata


class MatchStrategy(Enum):
    """Match strategies, ordered by strictness (descending)."""
    EXACT = "exact"                          # Byte-for-byte identical
    NEWLINE_NORMALIZED = "newline_normalized" # CRLF/LF agnostic
    TRAILING_WS_TRIMMED = "trailing_ws"      # Trailing whitespace per line stripped
    INDENT_NORMALIZED = "indent_normalized"   # Leading whitespace normalized
    COLLAPSED_WHITESPACE = "collapsed_ws"     # All contiguous whitespace → single space
    # NOTE: We never go below COLLAPSED_WHITESPACE.
    # If all strategies fail, the operation MUST fail — no silent fuzzy patching.


@dataclass
class MatchResult:
    """Result of a match attempt."""
    success: bool
    strategy_used: MatchStrategy
    match_start: int = -1           # Character offset in file_content
    match_end: int = -1             # Character offset in file_content
    occurrences: int = 0            # Total occurrences found
    normalized_old: str = ""        # The old_string after normalization
    normalized_file: str = ""       # The file_content after normalization
    offset_mapping: Optional[List[Tuple[int, int]]] = None  # normalized→original offset map


@dataclass
class StrReplaceResult:
    success: bool
    new_content: Optional[str] = None
    error: Optional[str] = None
    strategy_used: Optional[MatchStrategy] = None
    match_count: int = 0
    warnings: List[str] = field(default_factory=list)
```

#### F.1.2 The Multi-Stage Matching Pipeline

```python
class StrReplaceEngine:
    """
    Production implementation of the StrReplace tool.

    Design philosophy:
    - TRY exact match first (this is what the system prompt promises).
    - If exact match fails, attempt progressively relaxed normalization.
    - NEVER silently mutate content — if we use a relaxed strategy,
      we must reconstruct the replacement to preserve the original file's
      formatting conventions.
    - If ALL strategies fail, return an error. No silent corruption.

    The LLM's old_string typically comes from a prior Read tool call,
    so exact match succeeds ~90% of the time. The fallback pipeline
    handles the remaining 10% (usually CRLF/LF mismatch or trailing
    whitespace that the LLM dropped during generation).
    """

    # Ordered from strictest to most relaxed
    STRATEGY_CASCADE = [
        MatchStrategy.EXACT,
        MatchStrategy.NEWLINE_NORMALIZED,
        MatchStrategy.TRAILING_WS_TRIMMED,
        MatchStrategy.INDENT_NORMALIZED,
        MatchStrategy.COLLAPSED_WHITESPACE,
    ]

    def apply(
        self,
        file_content: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False
    ) -> StrReplaceResult:
        """
        Main entry point. Attempts the strategy cascade.
        """
        # ── Guard: old_string must differ from new_string ──
        if old_string == new_string:
            return StrReplaceResult(
                success=False,
                error="old_string and new_string are identical. No change needed."
            )

        # ── Guard: old_string must not be empty ──
        if not old_string:
            return StrReplaceResult(
                success=False,
                error="old_string is empty."
            )

        # ── Strategy Cascade ──
        for strategy in self.STRATEGY_CASCADE:
            result = self._try_match(file_content, old_string, strategy)

            if not result.success:
                continue

            # ── Uniqueness Check (unless replace_all) ──
            if not replace_all and result.occurrences > 1:
                return StrReplaceResult(
                    success=False,
                    error=(
                        f"old_string matched {result.occurrences} times "
                        f"(strategy: {strategy.value}). Provide more context "
                        f"to make it unique, or set replace_all=true."
                    ),
                    match_count=result.occurrences,
                    strategy_used=strategy
                )

            # ── Apply Replacement ──
            new_content = self._apply_replacement(
                file_content=file_content,
                old_string=old_string,
                new_string=new_string,
                match_result=result,
                replace_all=replace_all
            )

            warnings = []
            if strategy != MatchStrategy.EXACT:
                warnings.append(
                    f"Exact match failed. Used fallback strategy: {strategy.value}. "
                    f"The replacement preserves the file's original formatting."
                )

            return StrReplaceResult(
                success=True,
                new_content=new_content,
                strategy_used=strategy,
                match_count=result.occurrences if replace_all else 1,
                warnings=warnings
            )

        # ── All strategies exhausted ──
        return StrReplaceResult(
            success=False,
            error=(
                "old_string not found in file using any matching strategy "
                "(exact, newline-normalized, trailing-ws-trimmed, "
                "indent-normalized, collapsed-whitespace). "
                "The file may have changed since last read."
            )
        )

    # ────────────────────────────────────────────
    # Normalization Functions
    # ────────────────────────────────────────────

    @staticmethod
    def _normalize_newlines(text: str) -> str:
        """CRLF → LF normalization. This is the single most common mismatch."""
        return text.replace('\r\n', '\n').replace('\r', '\n')

    @staticmethod
    def _trim_trailing_whitespace(text: str) -> str:
        """Remove trailing whitespace from each line."""
        return '\n'.join(line.rstrip() for line in text.split('\n'))

    @staticmethod
    def _normalize_indentation(text: str) -> str:
        """
        Normalize leading whitespace: tabs → 4 spaces, then collapse
        to a canonical indent level marker.

        This handles the case where the LLM generated spaces but the
        file uses tabs (or vice versa).
        """
        lines = text.split('\n')
        normalized = []
        for line in lines:
            # Count leading whitespace
            stripped = line.lstrip()
            if not stripped:
                normalized.append('')
                continue
            leading = line[:len(line) - len(stripped)]
            # Normalize: tab → 4 spaces, then count indent level
            expanded = leading.replace('\t', '    ')
            indent_level = len(expanded) // 4
            remainder = len(expanded) % 4
            # Canonical form: N units of 4 spaces + remainder spaces
            canonical_indent = ('    ' * indent_level) + (' ' * remainder)
            normalized.append(canonical_indent + stripped)
        return '\n'.join(normalized)

    @staticmethod
    def _collapse_whitespace(text: str) -> str:
        """
        Collapse all contiguous whitespace (including newlines) into
        single spaces. This is the most aggressive normalization — used
        only as a last resort.
        """
        return ' '.join(text.split())

    def _normalize(self, text: str, strategy: MatchStrategy) -> str:
        """Apply normalization for the given strategy."""
        if strategy == MatchStrategy.EXACT:
            return text
        if strategy == MatchStrategy.NEWLINE_NORMALIZED:
            return self._normalize_newlines(text)
        if strategy == MatchStrategy.TRAILING_WS_TRIMMED:
            return self._trim_trailing_whitespace(
                self._normalize_newlines(text)
            )
        if strategy == MatchStrategy.INDENT_NORMALIZED:
            return self._normalize_indentation(
                self._trim_trailing_whitespace(
                    self._normalize_newlines(text)
                )
            )
        if strategy == MatchStrategy.COLLAPSED_WHITESPACE:
            return self._collapse_whitespace(text)
        raise ValueError(f"Unknown strategy: {strategy}")

    # ────────────────────────────────────────────
    # Matching Logic
    # ────────────────────────────────────────────

    def _try_match(
        self,
        file_content: str,
        old_string: str,
        strategy: MatchStrategy
    ) -> MatchResult:
        """
        Attempt to find old_string in file_content using the given strategy.
        Returns match info including character offsets in the ORIGINAL file.
        """
        norm_file = self._normalize(file_content, strategy)
        norm_old = self._normalize(old_string, strategy)

        if not norm_old:
            return MatchResult(success=False, strategy_used=strategy)

        # Count occurrences
        occurrences = norm_file.count(norm_old)

        if occurrences == 0:
            return MatchResult(success=False, strategy_used=strategy)

        # Find the offset in normalized content
        norm_offset = norm_file.index(norm_old)

        # Map normalized offset back to original file offset
        if strategy == MatchStrategy.EXACT:
            original_start = norm_offset
            original_end = norm_offset + len(norm_old)
        else:
            # For non-exact strategies, we need to find the corresponding
            # region in the original file
            original_start, original_end = self._map_normalized_to_original(
                file_content, norm_file, norm_offset,
                norm_offset + len(norm_old), strategy
            )

        return MatchResult(
            success=True,
            strategy_used=strategy,
            match_start=original_start,
            match_end=original_end,
            occurrences=occurrences,
            normalized_old=norm_old,
            normalized_file=norm_file
        )

    def _map_normalized_to_original(
        self,
        original: str,
        normalized: str,
        norm_start: int,
        norm_end: int,
        strategy: MatchStrategy
    ) -> Tuple[int, int]:
        """
        Given character offsets in the normalized string, find the
        corresponding offsets in the original string.

        This is the trickiest part of the engine. We build a character-level
        offset map during normalization.
        """
        if strategy in (MatchStrategy.NEWLINE_NORMALIZED,
                        MatchStrategy.TRAILING_WS_TRIMMED):
            # For line-based normalizations, we can map line-by-line
            return self._line_based_offset_map(
                original, normalized, norm_start, norm_end, strategy
            )

        if strategy == MatchStrategy.INDENT_NORMALIZED:
            # Map via line starts
            return self._indent_offset_map(
                original, normalized, norm_start, norm_end
            )

        if strategy == MatchStrategy.COLLAPSED_WHITESPACE:
            # Collapsed whitespace: use token-boundary mapping
            return self._collapsed_ws_offset_map(
                original, norm_start, norm_end
            )

        return (norm_start, norm_end)  # EXACT: identity

    def _line_based_offset_map(
        self,
        original: str,
        normalized: str,
        norm_start: int,
        norm_end: int,
        strategy: MatchStrategy
    ) -> Tuple[int, int]:
        """
        Map offsets for NEWLINE_NORMALIZED and TRAILING_WS_TRIMMED strategies.

        Approach: split both original and normalized into lines, find which
        lines the match spans in normalized, then find corresponding character
        ranges in original.
        """
        orig_lines = original.split('\n')
        # Handle CRLF: the original might use \r\n
        if '\r\n' in original:
            orig_lines = original.split('\r\n')

        norm_lines = normalized.split('\n')

        # Find which line the norm_start falls on
        char_count = 0
        start_line = 0
        start_col = 0
        for i, line in enumerate(norm_lines):
            if char_count + len(line) >= norm_start:
                start_line = i
                start_col = norm_start - char_count
                break
            char_count += len(line) + 1  # +1 for \n

        # Find which line the norm_end falls on
        char_count = 0
        end_line = 0
        end_col = 0
        for i, line in enumerate(norm_lines):
            if char_count + len(line) >= norm_end:
                end_line = i
                end_col = norm_end - char_count
                break
            char_count += len(line) + 1

        # Map back to original
        line_sep = '\r\n' if '\r\n' in original else '\n'
        sep_len = len(line_sep)

        orig_char = 0
        for i in range(start_line):
            orig_char += len(orig_lines[i]) + sep_len
        orig_start = orig_char + start_col

        orig_char = 0
        for i in range(end_line):
            orig_char += len(orig_lines[i]) + sep_len
        orig_end = orig_char + end_col

        return (orig_start, orig_end)

    def _indent_offset_map(
        self, original: str, normalized: str,
        norm_start: int, norm_end: int
    ) -> Tuple[int, int]:
        """
        For indent normalization, we find the matching lines in the original
        by comparing stripped content (since indentation was normalized).
        """
        norm_lines = normalized.split('\n')
        orig_lines = self._normalize_newlines(original).split('\n')

        # Determine which normalized lines are in the match range
        char_count = 0
        match_lines_start = 0
        match_lines_end = 0
        for i, line in enumerate(norm_lines):
            line_end = char_count + len(line)
            if char_count <= norm_start < line_end + 1:
                match_lines_start = i
            if char_count <= norm_end <= line_end + 1:
                match_lines_end = i
                break
            char_count = line_end + 1

        # Map these line indices back to original character offsets
        orig_start = sum(len(orig_lines[i]) + 1 for i in range(match_lines_start))
        orig_end = sum(len(orig_lines[i]) + 1 for i in range(match_lines_end + 1)) - 1

        return (orig_start, min(orig_end, len(original)))

    def _collapsed_ws_offset_map(
        self, original: str, norm_start: int, norm_end: int
    ) -> Tuple[int, int]:
        """
        For collapsed whitespace, we build a token-boundary map.
        Each non-whitespace token in the collapsed form maps to a specific
        position in the original.
        """
        # Build map: for each character position in collapsed form,
        # track the corresponding position in the original
        orig_pos = 0
        norm_pos = 0
        orig_start_mapped = 0
        orig_end_mapped = len(original)
        in_ws = False

        tokens = original.split()
        collapsed = ' '.join(tokens)

        # Walk through tokens and map positions
        orig_cursor = 0
        collapsed_cursor = 0

        for token_idx, token in enumerate(tokens):
            # Skip whitespace in original to find this token
            while orig_cursor < len(original) and original[orig_cursor] in ' \t\n\r':
                orig_cursor += 1

            # Map collapsed_cursor to orig_cursor
            if collapsed_cursor <= norm_start < collapsed_cursor + len(token) + 1:
                offset_in_token = norm_start - collapsed_cursor
                orig_start_mapped = orig_cursor + min(offset_in_token, len(token))

            if collapsed_cursor <= norm_end <= collapsed_cursor + len(token) + 1:
                offset_in_token = norm_end - collapsed_cursor
                orig_end_mapped = orig_cursor + min(offset_in_token, len(token))

            orig_cursor += len(token)
            collapsed_cursor += len(token)
            if token_idx < len(tokens) - 1:
                collapsed_cursor += 1  # the space in collapsed form

        return (orig_start_mapped, orig_end_mapped)

    # ────────────────────────────────────────────
    # Replacement Application
    # ────────────────────────────────────────────

    def _apply_replacement(
        self,
        file_content: str,
        old_string: str,
        new_string: str,
        match_result: MatchResult,
        replace_all: bool
    ) -> str:
        """
        Apply the replacement using ORIGINAL file offsets.

        CRITICAL DESIGN DECISION: When a non-exact strategy was used,
        we replace the original content (with original formatting) with
        the new_string. We do NOT normalize the new_string to match the
        file's conventions — the LLM is expected to provide new_string
        in the correct format (since it has seen the file via Read).

        However, we DO preserve the file's line ending convention.
        """
        strategy = match_result.strategy_used

        if strategy == MatchStrategy.EXACT:
            # Simple case: direct string replacement
            if replace_all:
                return file_content.replace(old_string, new_string)
            else:
                # Replace only the first occurrence
                idx = file_content.index(old_string)
                return (file_content[:idx] +
                        new_string +
                        file_content[idx + len(old_string):])

        # Non-exact strategy: use computed offsets
        if replace_all:
            # For replace_all with non-exact strategy, we need to find ALL
            # occurrences in the normalized form and map each back
            return self._apply_all_normalized_replacements(
                file_content, old_string, new_string, match_result
            )
        else:
            # Single replacement using mapped offsets
            start = match_result.match_start
            end = match_result.match_end

            # Preserve the file's line ending convention in new_string
            new_string_adapted = self._adapt_line_endings(
                new_string, file_content
            )

            return file_content[:start] + new_string_adapted + file_content[end:]

    def _apply_all_normalized_replacements(
        self,
        file_content: str,
        old_string: str,
        new_string: str,
        match_result: MatchResult
    ) -> str:
        """
        Apply replace_all when using a non-exact strategy.
        We find all occurrences in the normalized form, map each to original
        offsets, then apply replacements from last to first (to avoid
        offset shifting).
        """
        strategy = match_result.strategy_used
        norm_file = match_result.normalized_file
        norm_old = match_result.normalized_old

        # Find all occurrences in normalized form
        occurrences = []
        search_start = 0
        while True:
            idx = norm_file.find(norm_old, search_start)
            if idx == -1:
                break
            # Map to original offsets
            orig_start, orig_end = self._map_normalized_to_original(
                file_content, norm_file, idx, idx + len(norm_old), strategy
            )
            occurrences.append((orig_start, orig_end))
            search_start = idx + len(norm_old)

        # Apply replacements from last to first (preserves earlier offsets)
        new_string_adapted = self._adapt_line_endings(new_string, file_content)
        result = file_content
        for start, end in reversed(occurrences):
            result = result[:start] + new_string_adapted + result[end:]

        return result

    @staticmethod
    def _adapt_line_endings(new_string: str, file_content: str) -> str:
        """
        If the file uses CRLF, convert new_string's LF to CRLF.
        If the file uses LF, ensure new_string doesn't introduce CRLF.
        """
        # Detect file's convention (majority vote)
        crlf_count = file_content.count('\r\n')
        lf_only_count = file_content.count('\n') - crlf_count

        if crlf_count > lf_only_count:
            # File uses CRLF — convert new_string
            # First normalize to LF, then convert to CRLF
            normalized = new_string.replace('\r\n', '\n').replace('\r', '\n')
            return normalized.replace('\n', '\r\n')
        else:
            # File uses LF — strip any CRLF from new_string
            return new_string.replace('\r\n', '\n').replace('\r', '\n')
```

#### F.1.3 Integration: The Complete `apply_str_replace` Entry Point

```python
# ── Module-level entry point used by the tool executor ──

_engine = StrReplaceEngine()


def apply_str_replace(
    file_path: str,
    old_string: str,
    new_string: str,
    replace_all: bool = False
) -> StrReplaceResult:
    """
    The function called by the Cursor tool executor when the LLM invokes StrReplace.

    This is the ONLY write path for surgical file edits. Full file overwrites
    go through the Write tool instead.
    """
    # Step 1: Read current file content
    try:
        with open(file_path, 'r', encoding='utf-8', newline='') as f:
            # newline='' preserves original line endings
            file_content = f.read()
    except FileNotFoundError:
        return StrReplaceResult(
            success=False,
            error=f"File not found: {file_path}"
        )
    except UnicodeDecodeError:
        # Try with latin-1 as fallback
        with open(file_path, 'r', encoding='latin-1', newline='') as f:
            file_content = f.read()

    # Step 2: Apply the replacement engine
    result = _engine.apply(file_content, old_string, new_string, replace_all)

    if not result.success:
        return result

    # Step 3: Atomic write (write to temp, then rename)
    import tempfile, os
    dir_name = os.path.dirname(file_path)
    try:
        with tempfile.NamedTemporaryFile(
            mode='w', encoding='utf-8', newline='',
            dir=dir_name, delete=False, suffix='.tmp'
        ) as tmp:
            tmp.write(result.new_content)
            tmp_path = tmp.name

        # Atomic rename (on POSIX; on Windows, need os.replace)
        os.replace(tmp_path, file_path)
    except Exception as e:
        # Clean up temp file on failure
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        return StrReplaceResult(
            success=False,
            error=f"Failed to write file: {e}"
        )

    return result
```

#### F.1.4 Key Design Insight: Why NOT Fuzzy Match by Default

> **Q:** If exact match fails, does the Agent try "fuzzy" matching automatically?
>
> **A:** **No — and this is intentional.** The Agent (LLM) is the intelligence layer; the tool is the dumb executor. When StrReplace fails, the **tool returns an error to the LLM**, and the LLM is expected to:
> 1. Re-read the file (`Read` tool) to see the current state
> 2. Construct a new `old_string` that matches exactly
> 3. Retry the `StrReplace`
>
> The normalization cascade (CRLF, trailing whitespace, indentation) handles only **formatting discrepancies** — situations where the content is semantically identical but differs in invisible characters. It does NOT handle semantic mismatches (wrong function, stale code, etc.).
>
> This is a deliberate separation of concerns:
> - **Tool layer**: Handles formatting normalization (invisible characters)
> - **LLM layer**: Handles semantic correctness (right content, right file)

---

### F.2 `FastApplyModel` — Prompt Engineering for Diff Generation

#### F.2.1 Architecture Decision: Specialized Model vs. Prompted General Model

The Fast Apply system has two operational modes: `[L2/L3]`

| Mode | When Used | Model | Latency |
|---|---|---|---|
| **Tool-call mode** (Agent/Composer) | Full agent turns | Primary LLM (Claude, GPT-4) | ~2-10s |
| **Fast Apply mode** (Cmd+K, inline edit) | Quick inline edits | Distilled model OR prompted general model | ~200-800ms |

In **Tool-call mode**, the primary LLM generates `StrReplace` calls directly — no separate "apply" model is needed. The LLM IS the diff generator.

In **Fast Apply mode** (Cmd+K), a specialized model receives the edit instruction and the file content, and must produce a structurally correct diff. This is where the Fast Apply Prompt matters.

#### F.2.2 The Fast Apply Prompt (Production-Grade)

```python
FAST_APPLY_SYSTEM_PROMPT = """You are a surgical code editor. You receive a source file and an edit instruction. Your ONLY job is to output the modified file content.

RULES:
1. Output ONLY the modified file content. No explanations, no markdown fences, no comments about changes.
2. Preserve ALL code that is not related to the edit instruction. Do not remove, reformat, or modify unrelated code.
3. Preserve the exact indentation style (tabs vs spaces) and indent width of the original file.
4. Preserve the exact line ending style (LF vs CRLF) of the original file.
5. Preserve all comments, blank lines, and formatting that are not part of the edit.
6. If the instruction is ambiguous, make the MINIMAL change that satisfies it.
7. If the instruction cannot be fulfilled (e.g., references code that doesn't exist), output the original file UNCHANGED."""


FAST_APPLY_USER_TEMPLATE = """<source_file path="{{file_path}}" language="{{language}}">
{{file_content}}
</source_file>

<edit_instruction>
{{instruction}}
</edit_instruction>

{{#if cursor_selection}}
<selected_region start_line="{{selection_start}}" end_line="{{selection_end}}">
{{selected_text}}
</selected_region>
{{/if}}

Output the complete modified file:"""
```

**However**, sending the full file and getting the full file back is token-expensive. For production, the Fast Apply model is more likely fine-tuned (or prompted) to output a **diff format** instead:

#### F.2.3 The Diff-Output Fast Apply Prompt (Token-Efficient Variant)

```python
FAST_APPLY_DIFF_SYSTEM_PROMPT = """\
You are a surgical code diff generator. Given a source file and an edit instruction,
output ONLY the minimal diff needed to apply the change.

OUTPUT FORMAT — you must output one or more SEARCH/REPLACE blocks:

<<<<<<< SEARCH
[exact lines from the original file that should be replaced]
=======
[the replacement lines]
>>>>>>> REPLACE

RULES:
1. The SEARCH block must contain EXACTLY the lines from the original file (byte-for-byte match).
2. Include 1-2 lines of surrounding context in the SEARCH block to ensure uniqueness.
3. The REPLACE block contains the new code that should take the place of the SEARCH block.
4. You may output multiple SEARCH/REPLACE blocks if the edit spans non-contiguous regions.
5. Output blocks in the order they appear in the file (top to bottom).
6. If the edit is an insertion (no existing code to replace), use the surrounding lines as the SEARCH block and include them plus the new code in the REPLACE block.
7. If the edit is a deletion, include the lines to delete in SEARCH and omit them from REPLACE.
8. Preserve exact indentation and whitespace from the original file.
9. Output NOTHING except SEARCH/REPLACE blocks. No explanations. No markdown."""


FAST_APPLY_DIFF_USER_TEMPLATE = """\
<file path="{{file_path}}" language="{{language}}">
{{file_content}}
</file>

<instruction>{{instruction}}</instruction>

{{#if selection}}
<selection lines="{{sel_start}}-{{sel_end}}">{{selected_text}}</selection>
{{/if}}"""
```

#### F.2.4 Parsing the Fast Apply Output

```python
import re
from typing import List, NamedTuple


class SearchReplaceBlock(NamedTuple):
    search: str
    replace: str


def parse_fast_apply_output(raw_output: str) -> List[SearchReplaceBlock]:
    """
    Parse the diff-format output from the Fast Apply model into
    structured SEARCH/REPLACE blocks.

    Handles common model output quirks:
    - Extra whitespace around markers
    - Missing trailing newline
    - Markdown fences wrapping the output (strip them)
    """
    # Strip markdown fences if the model wrapped its output
    output = raw_output.strip()
    if output.startswith('```'):
        # Remove first and last lines (the fences)
        lines = output.split('\n')
        output = '\n'.join(lines[1:-1] if lines[-1].startswith('```') else lines[1:])

    blocks = []

    # Regex to capture SEARCH/REPLACE blocks
    pattern = re.compile(
        r'<<<<<<< SEARCH\n(.*?)\n=======\n(.*?)\n>>>>>>> REPLACE',
        re.DOTALL
    )

    for match in pattern.finditer(output):
        search_content = match.group(1)
        replace_content = match.group(2)
        blocks.append(SearchReplaceBlock(
            search=search_content,
            replace=replace_content
        ))

    if not blocks:
        # Fallback: the model might have output the full file
        # (common with smaller models that don't follow diff format)
        # In this case, we fall back to full-file replacement
        raise FastApplyFormatError(
            "No SEARCH/REPLACE blocks found in model output. "
            "The model may have output the full file instead of a diff."
        )

    return blocks


def apply_fast_apply_blocks(
    file_content: str,
    blocks: List[SearchReplaceBlock]
) -> str:
    """
    Apply parsed SEARCH/REPLACE blocks to file content.

    Blocks are applied in reverse order to avoid offset shifting
    (same principle as ShadowWorkspace — see F.3).
    """
    engine = StrReplaceEngine()
    result = file_content

    # Apply in reverse order to preserve offsets
    for block in reversed(blocks):
        apply_result = engine.apply(
            result,
            old_string=block.search,
            new_string=block.replace,
            replace_all=False
        )
        if not apply_result.success:
            raise FastApplyError(
                f"Failed to apply block: {apply_result.error}\n"
                f"SEARCH:\n{block.search[:200]}..."
            )
        result = apply_result.new_content

    return result


class FastApplyFormatError(Exception):
    pass

class FastApplyError(Exception):
    pass
```

#### F.2.5 Implementing Fast Apply with a General-Purpose Model (GPT-4o-mini)

If you cannot use a fine-tuned model and must use a general model (e.g., GPT-4o-mini, Claude Haiku), the key adaptations are:

```python
class GeneralModelFastApply:
    """
    Fast Apply implementation using a general-purpose model.

    Key differences from a fine-tuned model:
    1. Need more explicit system prompt (fine-tuned models internalize the format)
    2. Need few-shot examples (fine-tuned models don't)
    3. Higher risk of format violations (need robust parsing + retry)
    4. Higher latency (general models are larger)
    """

    FEW_SHOT_EXAMPLES = """
EXAMPLE 1:
<file path="utils.py" language="python">
def add(a, b):
    return a + b

def subtract(a, b):
    return a - b
</file>

<instruction>Add type hints to the add function and add input validation</instruction>

Output:
<<<<<<< SEARCH
def add(a, b):
    return a + b
=======
def add(a: int | float, b: int | float) -> int | float:
    if not isinstance(a, (int, float)) or not isinstance(b, (int, float)):
        raise TypeError("Arguments must be numbers")
    return a + b
>>>>>>> REPLACE

EXAMPLE 2:
<file path="config.ts" language="typescript">
export const config = {
  port: 3000,
  host: 'localhost',
  debug: false,
};
</file>

<instruction>Add a database URL field with a default value</instruction>

Output:
<<<<<<< SEARCH
  debug: false,
};
=======
  debug: false,
  databaseUrl: process.env.DATABASE_URL || 'postgresql://localhost:5432/mydb',
};
>>>>>>> REPLACE
"""

    def __init__(self, model_client, model_name: str = "gpt-4o-mini"):
        self.client = model_client
        self.model = model_name

    def apply(
        self,
        file_path: str,
        file_content: str,
        instruction: str,
        language: str = "unknown",
        selection: str = None,
        max_retries: int = 2
    ) -> str:
        """Apply an edit instruction to a file using a general model."""

        messages = [
            {
                "role": "system",
                "content": FAST_APPLY_DIFF_SYSTEM_PROMPT + "\n\n" + self.FEW_SHOT_EXAMPLES
            },
            {
                "role": "user",
                "content": FAST_APPLY_DIFF_USER_TEMPLATE.replace(
                    "{{file_path}}", file_path
                ).replace(
                    "{{language}}", language
                ).replace(
                    "{{file_content}}", file_content
                ).replace(
                    "{{instruction}}", instruction
                )
            }
        ]

        for attempt in range(max_retries + 1):
            response = self.client.chat.completions.create(
                model=self.model,
                messages=messages,
                temperature=0.0,  # Deterministic for code edits
                max_tokens=4096
            )

            raw_output = response.choices[0].message.content

            try:
                blocks = parse_fast_apply_output(raw_output)
                result = apply_fast_apply_blocks(file_content, blocks)
                return result
            except (FastApplyFormatError, FastApplyError) as e:
                if attempt < max_retries:
                    # Add error feedback and retry
                    messages.append({
                        "role": "assistant",
                        "content": raw_output
                    })
                    messages.append({
                        "role": "user",
                        "content": (
                            f"ERROR: {e}\n\n"
                            "Please output ONLY valid SEARCH/REPLACE blocks. "
                            "The SEARCH block must match the file content exactly."
                        )
                    })
                    continue
                raise

        return file_content  # Unchanged on total failure
```

---

### F.3 `ShadowWorkspace` — Virtual File State Management

#### F.3.1 Design Requirements

The ShadowWorkspace must:
1. **Stack multiple edits** without writing to disk until the user accepts
2. **Handle line number shifting** — when edit #1 adds 3 lines, edit #2's line references must account for this
3. **Support rollback** — any individual edit can be reverted
4. **Maintain a consistent view** — if the agent reads a file mid-editing, it must see its own prior edits
5. **Detect external modifications** — if the user edits a file outside the agent's control, the workspace must handle conflicts

#### F.3.2 Core Data Structures

```python
from dataclasses import dataclass, field
from typing import Optional, List, Dict, Tuple
from enum import Enum
import hashlib
import time
import copy


class EditType(Enum):
    STR_REPLACE = "str_replace"
    FULL_WRITE = "full_write"
    DELETE_FILE = "delete_file"
    CREATE_FILE = "create_file"


@dataclass
class FileEdit:
    """A single atomic edit operation."""
    id: str                         # Unique edit ID (for rollback)
    file_path: str
    edit_type: EditType
    timestamp: float

    # For STR_REPLACE
    old_string: Optional[str] = None
    new_string: Optional[str] = None
    replace_all: bool = False

    # For FULL_WRITE / CREATE_FILE
    full_content: Optional[str] = None

    # Computed after application
    line_delta: int = 0             # Number of lines added (positive) or removed (negative)
    char_offset_start: int = 0     # Where in the file this edit starts
    char_offset_end: int = 0       # Where in the file this edit ends (original)
    applied: bool = False


@dataclass
class FileState:
    """
    The virtual state of a single file in the ShadowWorkspace.
    """
    file_path: str
    original_content: str           # Content as it exists on disk
    original_hash: str              # SHA-256 of original content
    current_content: str            # Content after all applied edits
    edits: List[FileEdit] = field(default_factory=list)
    is_deleted: bool = False
    is_created: bool = False        # True if file doesn't exist on disk

    @property
    def is_modified(self) -> bool:
        return self.current_content != self.original_content

    @property
    def line_count_delta(self) -> int:
        return sum(e.line_delta for e in self.edits if e.applied)


@dataclass
class ConflictInfo:
    """Information about an external modification conflict."""
    file_path: str
    expected_hash: str              # What we think disk has
    actual_hash: str                # What disk actually has
    our_edits: List[FileEdit]       # Edits we've stacked
    resolution: Optional[str] = None  # "ours" | "theirs" | "merge"
```

#### F.3.3 The ShadowWorkspace Class

```python
class ShadowWorkspace:
    """
    Virtual file system overlay that buffers Agent edits before committing
    them to disk.

    Architecture:
    ┌──────────────────────────────────────────────┐
    │              ShadowWorkspace                  │
    │                                               │
    │  ┌─────────────────────────────────────────┐  │
    │  │         Virtual File States              │  │
    │  │  file_a.ts: original + [edit1, edit2]    │  │
    │  │  file_b.py: original + [edit3]           │  │
    │  │  file_c.rs: CREATED  + [edit4, edit5]    │  │
    │  └─────────────────────────────────────────┘  │
    │                                               │
    │  ┌──────────────────┐  ┌──────────────────┐   │
    │  │  Edit History    │  │  Undo Stack      │   │
    │  │  (ordered list)  │  │  (for rollback)  │   │
    │  └──────────────────┘  └──────────────────┘   │
    │                                               │
    └───────────────────────┬──────────────────────┘
                            │
                   commit() │ discard()
                            ▼
                ┌───────────────────────┐
                │   Real File System    │
                └───────────────────────┘

    Usage:
        ws = ShadowWorkspace()
        ws.apply_str_replace("foo.ts", old, new)   # Buffered
        ws.apply_str_replace("foo.ts", old2, new2)  # Stacked on top
        content = ws.read_file("foo.ts")             # Sees both edits
        ws.commit()                                  # Writes to disk
    """

    def __init__(self):
        self._files: Dict[str, FileState] = {}
        self._edit_history: List[FileEdit] = []   # Global ordered history
        self._edit_counter: int = 0
        self._str_replace_engine = StrReplaceEngine()

    # ────────────────────────────────────────────
    # File Reading (Virtual View)
    # ────────────────────────────────────────────

    def read_file(self, file_path: str, from_disk: bool = False) -> str:
        """
        Read a file's content. Returns the virtual (edited) version
        if edits have been applied, unless from_disk=True.

        This is the key function that enables the agent to "see"
        its own edits before they're committed.
        """
        if from_disk or file_path not in self._files:
            return self._read_from_disk(file_path)

        state = self._files[file_path]
        if state.is_deleted:
            raise FileNotFoundError(
                f"File {file_path} has been deleted in the shadow workspace"
            )
        return state.current_content

    def _read_from_disk(self, file_path: str) -> str:
        """Read actual file content from disk."""
        with open(file_path, 'r', encoding='utf-8', newline='') as f:
            return f.read()

    @staticmethod
    def _hash_content(content: str) -> str:
        return hashlib.sha256(content.encode('utf-8')).hexdigest()

    # ────────────────────────────────────────────
    # Edit Operations (Buffered)
    # ────────────────────────────────────────────

    def _ensure_file_state(self, file_path: str) -> FileState:
        """
        Lazily load a file into the shadow workspace on first edit.
        """
        if file_path not in self._files:
            try:
                content = self._read_from_disk(file_path)
            except FileNotFoundError:
                content = ""
            self._files[file_path] = FileState(
                file_path=file_path,
                original_content=content,
                original_hash=self._hash_content(content),
                current_content=content,
                is_created=(content == "")
            )
        return self._files[file_path]

    def apply_str_replace(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False
    ) -> StrReplaceResult:
        """
        Apply a StrReplace edit to the VIRTUAL file state.
        Does NOT touch disk.

        The edit is applied to current_content (which includes all prior
        edits), so stacked edits work correctly.
        """
        state = self._ensure_file_state(file_path)

        # Apply against the CURRENT (virtual) content, not original
        result = self._str_replace_engine.apply(
            state.current_content,
            old_string,
            new_string,
            replace_all
        )

        if not result.success:
            return result

        # Create the edit record
        self._edit_counter += 1
        edit = FileEdit(
            id=f"edit-{self._edit_counter:06d}",
            file_path=file_path,
            edit_type=EditType.STR_REPLACE,
            timestamp=time.time(),
            old_string=old_string,
            new_string=new_string,
            replace_all=replace_all,
            line_delta=self._compute_line_delta(old_string, new_string),
            applied=True
        )

        # Update virtual state
        state.current_content = result.new_content
        state.edits.append(edit)
        self._edit_history.append(edit)

        return result

    def apply_full_write(self, file_path: str, content: str) -> None:
        """
        Full file write (replaces entire content).
        Used for the Write tool or file creation.
        """
        state = self._ensure_file_state(file_path)

        self._edit_counter += 1
        edit = FileEdit(
            id=f"edit-{self._edit_counter:06d}",
            file_path=file_path,
            edit_type=EditType.FULL_WRITE,
            timestamp=time.time(),
            full_content=content,
            line_delta=(content.count('\n') - state.current_content.count('\n')),
            applied=True
        )

        state.current_content = content
        state.edits.append(edit)
        self._edit_history.append(edit)

    def apply_delete(self, file_path: str) -> None:
        """Mark a file as deleted in the virtual workspace."""
        state = self._ensure_file_state(file_path)

        self._edit_counter += 1
        edit = FileEdit(
            id=f"edit-{self._edit_counter:06d}",
            file_path=file_path,
            edit_type=EditType.DELETE_FILE,
            timestamp=time.time(),
            line_delta=-state.current_content.count('\n'),
            applied=True
        )

        state.is_deleted = True
        state.current_content = ""
        state.edits.append(edit)
        self._edit_history.append(edit)

    # ────────────────────────────────────────────
    # Line Number Management
    # ────────────────────────────────────────────

    @staticmethod
    def _compute_line_delta(old_string: str, new_string: str) -> int:
        """
        Compute how many lines were added or removed.
        Positive = lines added, Negative = lines removed.
        """
        old_lines = old_string.count('\n')
        new_lines = new_string.count('\n')
        return new_lines - old_lines

    def translate_line_number(
        self,
        file_path: str,
        original_line: int
    ) -> int:
        """
        Given a line number in the ORIGINAL file (before edits),
        compute the corresponding line number in the CURRENT virtual file.

        This is critical for two scenarios:
        1. Linter errors reported against the disk version need to be
           mapped to the virtual version.
        2. Agent references line numbers from a Read call, but the file
           has since been edited.

        Algorithm: Walk through edits in order, accumulating line deltas
        for edits that occur BEFORE the target line.
        """
        if file_path not in self._files:
            return original_line

        state = self._files[file_path]
        current_line = original_line
        cumulative_offset = 0

        for edit in state.edits:
            if not edit.applied or edit.edit_type != EditType.STR_REPLACE:
                continue

            # Determine which line this edit starts at (in the file as it
            # was at the time of the edit — this requires tracking)
            edit_start_line = self._find_edit_start_line(
                state, edit
            )

            if edit_start_line < original_line + cumulative_offset:
                # This edit is BEFORE our target line — its delta affects us
                cumulative_offset += edit.line_delta
            elif edit_start_line == original_line + cumulative_offset:
                # Edit is ON our line — the line may have moved
                # Return the start of the replacement
                cumulative_offset += 0  # Line itself is being edited

        return original_line + cumulative_offset

    def _find_edit_start_line(
        self,
        state: FileState,
        target_edit: FileEdit
    ) -> int:
        """
        Find the line number where an edit starts, accounting for
        all prior edits' line deltas.

        We reconstruct the file state as it was just before this edit
        and find where old_string starts.
        """
        # Reconstruct content just before this edit
        content_before = state.original_content
        for edit in state.edits:
            if edit.id == target_edit.id:
                break
            if edit.applied and edit.edit_type == EditType.STR_REPLACE:
                result = self._str_replace_engine.apply(
                    content_before,
                    edit.old_string,
                    edit.new_string,
                    edit.replace_all
                )
                if result.success:
                    content_before = result.new_content

        # Find the line number of old_string in the pre-edit content
        if target_edit.old_string:
            idx = content_before.find(target_edit.old_string)
            if idx >= 0:
                return content_before[:idx].count('\n') + 1

        return 1  # Fallback

    def get_line_mapping(
        self,
        file_path: str
    ) -> Dict[int, int]:
        """
        Generate a complete mapping of original line numbers to current
        line numbers for a file. Useful for batch-translating linter errors.

        Returns: {original_line: current_line}
        """
        if file_path not in self._files:
            return {}

        state = self._files[file_path]
        orig_line_count = state.original_content.count('\n') + 1
        mapping = {}

        for line in range(1, orig_line_count + 1):
            mapping[line] = self.translate_line_number(file_path, line)

        return mapping

    # ────────────────────────────────────────────
    # Rollback
    # ────────────────────────────────────────────

    def rollback_edit(self, edit_id: str) -> bool:
        """
        Rollback a specific edit by ID.

        IMPORTANT: Rolling back an edit in the middle of a stack requires
        re-applying all subsequent edits. This is because edits are
        content-addressable (StrReplace), not position-addressable.

        Algorithm:
        1. Find the edit and its file
        2. Reset file to original content
        3. Re-apply all edits EXCEPT the one being rolled back
        """
        # Find the edit
        target_edit = None
        for edit in self._edit_history:
            if edit.id == edit_id:
                target_edit = edit
                break

        if not target_edit:
            return False

        file_path = target_edit.file_path
        state = self._files.get(file_path)
        if not state:
            return False

        # Reset to original content
        state.current_content = state.original_content

        # Re-apply all edits except the target
        surviving_edits = []
        for edit in state.edits:
            if edit.id == edit_id:
                edit.applied = False
                surviving_edits.append(edit)
                continue

            if edit.edit_type == EditType.STR_REPLACE:
                result = self._str_replace_engine.apply(
                    state.current_content,
                    edit.old_string,
                    edit.new_string,
                    edit.replace_all
                )
                if result.success:
                    state.current_content = result.new_content
                    surviving_edits.append(edit)
                else:
                    # This edit can no longer be applied (it depended on
                    # the rolled-back edit). Mark it as failed.
                    edit.applied = False
                    surviving_edits.append(edit)
            elif edit.edit_type == EditType.FULL_WRITE:
                state.current_content = edit.full_content
                surviving_edits.append(edit)

        state.edits = surviving_edits
        return True

    # ────────────────────────────────────────────
    # Conflict Detection
    # ────────────────────────────────────────────

    def check_conflicts(self) -> List[ConflictInfo]:
        """
        Check if any files have been modified on disk since we loaded them.

        This should be called before commit() to detect external changes.
        """
        conflicts = []
        for file_path, state in self._files.items():
            if state.is_created:
                # Check if someone else created the file
                try:
                    disk_content = self._read_from_disk(file_path)
                    if disk_content:
                        conflicts.append(ConflictInfo(
                            file_path=file_path,
                            expected_hash="<not_on_disk>",
                            actual_hash=self._hash_content(disk_content),
                            our_edits=state.edits
                        ))
                except FileNotFoundError:
                    pass  # Expected — file doesn't exist yet
                continue

            try:
                disk_content = self._read_from_disk(file_path)
                disk_hash = self._hash_content(disk_content)

                if disk_hash != state.original_hash:
                    conflicts.append(ConflictInfo(
                        file_path=file_path,
                        expected_hash=state.original_hash,
                        actual_hash=disk_hash,
                        our_edits=[e for e in state.edits if e.applied]
                    ))
            except FileNotFoundError:
                if not state.is_deleted:
                    conflicts.append(ConflictInfo(
                        file_path=file_path,
                        expected_hash=state.original_hash,
                        actual_hash="<deleted>",
                        our_edits=[e for e in state.edits if e.applied]
                    ))

        return conflicts

    # ────────────────────────────────────────────
    # Commit / Discard
    # ────────────────────────────────────────────

    def commit(self, force: bool = False) -> Dict[str, str]:
        """
        Write all buffered changes to disk.

        Returns a dict of {file_path: "created" | "modified" | "deleted"}.

        If force=False (default), checks for conflicts first.
        """
        if not force:
            conflicts = self.check_conflicts()
            if conflicts:
                conflict_files = [c.file_path for c in conflicts]
                raise ConflictError(
                    f"External modifications detected in: {conflict_files}. "
                    f"Use force=True to overwrite, or resolve conflicts first.",
                    conflicts=conflicts
                )

        results = {}
        import os, tempfile

        for file_path, state in self._files.items():
            if not state.is_modified and not state.is_created and not state.is_deleted:
                continue

            if state.is_deleted:
                if os.path.exists(file_path):
                    os.unlink(file_path)
                results[file_path] = "deleted"
                continue

            # Atomic write
            dir_name = os.path.dirname(file_path)
            os.makedirs(dir_name, exist_ok=True)

            with tempfile.NamedTemporaryFile(
                mode='w', encoding='utf-8', newline='',
                dir=dir_name, delete=False, suffix='.tmp'
            ) as tmp:
                tmp.write(state.current_content)
                tmp_path = tmp.name

            os.replace(tmp_path, file_path)

            results[file_path] = "created" if state.is_created else "modified"

        # Reset workspace after commit
        self._files.clear()
        self._edit_history.clear()

        return results

    def discard(self, file_path: str = None) -> None:
        """
        Discard buffered changes. If file_path is given, discard only
        that file's changes. Otherwise, discard everything.
        """
        if file_path:
            self._files.pop(file_path, None)
            self._edit_history = [
                e for e in self._edit_history if e.file_path != file_path
            ]
        else:
            self._files.clear()
            self._edit_history.clear()

    # ────────────────────────────────────────────
    # Diff Generation (for UI preview)
    # ────────────────────────────────────────────

    def generate_unified_diff(self, file_path: str) -> str:
        """
        Generate a unified diff for preview in the IDE.
        This is what the user sees before clicking "Accept" or "Reject".
        """
        import difflib

        state = self._files.get(file_path)
        if not state or not state.is_modified:
            return ""

        original_lines = state.original_content.splitlines(keepends=True)
        current_lines = state.current_content.splitlines(keepends=True)

        diff = difflib.unified_diff(
            original_lines,
            current_lines,
            fromfile=f"a/{file_path}",
            tofile=f"b/{file_path}",
            lineterm=''
        )

        return ''.join(diff)

    def get_modified_files(self) -> List[str]:
        """Return list of all files with pending changes."""
        return [
            path for path, state in self._files.items()
            if state.is_modified or state.is_created or state.is_deleted
        ]

    def get_edit_summary(self) -> Dict[str, dict]:
        """
        Generate a summary of all pending changes.
        Used for the agent's internal tracking.
        """
        summary = {}
        for path, state in self._files.items():
            if not (state.is_modified or state.is_created or state.is_deleted):
                continue
            summary[path] = {
                "status": (
                    "deleted" if state.is_deleted else
                    "created" if state.is_created else
                    "modified"
                ),
                "edit_count": len([e for e in state.edits if e.applied]),
                "line_delta": state.line_count_delta,
                "edits": [
                    {
                        "id": e.id,
                        "type": e.edit_type.value,
                        "line_delta": e.line_delta,
                        "timestamp": e.timestamp
                    }
                    for e in state.edits if e.applied
                ]
            }
        return summary


class ConflictError(Exception):
    def __init__(self, message: str, conflicts: List[ConflictInfo]):
        super().__init__(message)
        self.conflicts = conflicts
```

#### F.3.4 Line Number Shifting — Worked Example

To illustrate the line number translation algorithm, consider this scenario:

```python
# ── Original file (on disk): app.py ──
# Line 1: import os
# Line 2: import sys
# Line 3:
# Line 4: def main():
# Line 5:     print("hello")
# Line 6:     print("world")
# Line 7:
# Line 8: if __name__ == "__main__":
# Line 9:     main()

ws = ShadowWorkspace()

# Edit 1: Add a new import (adds 1 line after line 2)
ws.apply_str_replace(
    "app.py",
    old_string='import sys\n',
    new_string='import sys\nimport json\n'
)
# line_delta = +1
# Lines 3+ in original are now shifted by +1

# Edit 2: Add logging to main() (adds 2 lines)
ws.apply_str_replace(
    "app.py",
    old_string='def main():\n    print("hello")',
    new_string='def main():\n    logger = logging.getLogger(__name__)\n    logger.info("starting")\n    print("hello")'
)
# line_delta = +2
# Lines 5+ (in the post-edit-1 file) are shifted by +2

# Now: translating original line numbers to current:
# Original Line 1 → Current Line 1  (before all edits)
# Original Line 2 → Current Line 2  (before all edits)
# Original Line 3 → Current Line 4  (+1 from edit 1)
# Original Line 4 → Current Line 5  (+1 from edit 1)
# Original Line 5 → Current Line 8  (+1 from edit 1, +2 from edit 2)
# Original Line 8 → Current Line 11 (+1 from edit 1, +2 from edit 2)
# Original Line 9 → Current Line 12 (+1 from edit 1, +2 from edit 2)

assert ws.translate_line_number("app.py", 1) == 1
assert ws.translate_line_number("app.py", 3) == 4
assert ws.translate_line_number("app.py", 5) == 8
assert ws.translate_line_number("app.py", 9) == 12
```

#### F.3.5 Integration with the Agent Loop

```python
class AgentRuntime:
    """
    How the ShadowWorkspace integrates with the Agent execution loop.
    """

    def __init__(self):
        self.workspace = ShadowWorkspace()
        self.str_replace_engine = StrReplaceEngine()

    def handle_tool_call(self, tool_name: str, params: dict) -> dict:
        """
        Tool call dispatcher. All file I/O goes through the ShadowWorkspace.
        """
        if tool_name == "Read":
            # Read from ShadowWorkspace (sees virtual edits)
            content = self.workspace.read_file(params["path"])
            lines = content.split('\n')

            # Apply offset/limit if specified
            offset = params.get("offset", 1)
            limit = params.get("limit", len(lines))

            if offset < 0:
                offset = max(1, len(lines) + offset + 1)

            selected = lines[offset - 1:offset - 1 + limit]

            # Format with line numbers
            formatted = '\n'.join(
                f"{i + offset:6d}|{line}"
                for i, line in enumerate(selected)
            )
            return {"success": True, "output": formatted}

        elif tool_name == "StrReplace":
            result = self.workspace.apply_str_replace(
                params["path"],
                params["old_string"],
                params["new_string"],
                params.get("replace_all", False)
            )
            return {"success": result.success, "error": result.error}

        elif tool_name == "Write":
            self.workspace.apply_full_write(
                params["path"],
                params["contents"]
            )
            return {"success": True}

        elif tool_name == "Delete":
            self.workspace.apply_delete(params["path"])
            return {"success": True}

        elif tool_name == "ReadLints":
            # Linter runs against DISK, so we need to translate line numbers
            raw_lints = self._run_linter(params.get("paths", []))
            translated = []
            for lint in raw_lints:
                new_line = self.workspace.translate_line_number(
                    lint["file"], lint["line"]
                )
                translated.append({**lint, "line": new_line})
            return {"lints": translated}

        # ... other tools ...

    def on_user_accept(self):
        """User clicked 'Accept All' in the IDE."""
        try:
            results = self.workspace.commit()
            return {"success": True, "results": results}
        except ConflictError as e:
            return {
                "success": False,
                "conflicts": [
                    {"file": c.file_path, "expected": c.expected_hash,
                     "actual": c.actual_hash}
                    for c in e.conflicts
                ]
            }

    def on_user_reject(self):
        """User clicked 'Reject All' in the IDE."""
        self.workspace.discard()
        return {"success": True}

    def on_user_reject_file(self, file_path: str):
        """User rejected changes to a specific file."""
        self.workspace.discard(file_path)
        return {"success": True}

    def _run_linter(self, paths: List[str]) -> List[dict]:
        """Run the actual linter (LSP diagnostics) against disk files."""
        # This calls into the IDE's Language Server Protocol client
        # Returns: [{"file": "...", "line": N, "col": N, "message": "...", "severity": "..."}]
        pass  # Implementation depends on IDE integration
```

---

### F.4 Summary: How the Three Modules Interconnect

```mermaid
graph TD
    subgraph agentLayer ["Agent Layer (LLM)"]
        LLM["Primary LLM\n(Claude / GPT-4)"]
        LLM -->|"StrReplace(old, new)"| ToolDispatcher
        LLM -->|"Read(path)"| ToolDispatcher
        LLM -->|"Shell(cmd)"| ToolDispatcher
        LLM -->|"ReadLints(paths)"| ToolDispatcher
    end

    subgraph toolLayer ["Tool Execution Layer"]
        ToolDispatcher["Tool Dispatcher\n(AgentRuntime.handle_tool_call)"]
        ToolDispatcher --> ShadowWS["ShadowWorkspace\n(virtual file state)"]
        ShadowWS --> StrEngine["StrReplaceEngine\n(multi-strategy matching)"]
    end

    subgraph fastApplyLayer ["Fast Apply Layer (Cmd+K only)"]
        InlineEdit["User Cmd+K Instruction"]
        InlineEdit --> FastApply["FastApplyModel\n(prompted or fine-tuned)"]
        FastApply -->|"SEARCH/REPLACE blocks"| Parser["Block Parser"]
        Parser -->|"(old, new) pairs"| StrEngine
    end

    subgraph diskLayer ["Disk Layer"]
        ShadowWS -->|"commit()"| Disk["Real File System"]
        ShadowWS -->|"discard()"| Trash["Discarded"]
        StrEngine -->|"line number mapping"| LintTranslator["Lint Line Translator"]
        LintTranslator -->|"translated diagnostics"| ToolDispatcher
    end

    subgraph ideLayer ["IDE Layer"]
        Disk -->|"file change event"| IDE["Editor UI"]
        ShadowWS -->|"generate_unified_diff()"| DiffPreview["Diff Preview Panel\n(green/red highlights)"]
        DiffPreview -->|"Accept"| ShadowWS
        DiffPreview -->|"Reject"| ShadowWS
    end
```

The flow for a typical Agent edit:

1. **LLM** decides to modify a file → emits `StrReplace` tool call
2. **AgentRuntime** routes the call to **ShadowWorkspace**
3. **ShadowWorkspace** applies the edit to its virtual state using **StrReplaceEngine**
4. **StrReplaceEngine** cascades through match strategies (exact → normalized → relaxed)
5. If successful, the virtual file state is updated (disk untouched)
6. **IDE** shows a diff preview via `generate_unified_diff()`
7. When user accepts → `commit()` writes atomically to disk
8. If a lint check is needed → **ShadowWorkspace** translates disk-based line numbers to virtual line numbers

For a Cmd+K inline edit:

1. User types instruction + selects code region
2. **FastApplyModel** generates SEARCH/REPLACE blocks
3. Blocks are parsed and fed through **StrReplaceEngine**
4. Result is shown as a diff preview
5. User accepts or rejects

---

## Appendix G: RAG & Context Parameter Tuning

> **Evidence Class**: This entire appendix is `[L2/L3]` — derived from behavioral analysis of the live system's retrieval behavior, observable token allocation patterns, and industry-standard IR parameter ranges. Numerical constants are calibrated to reproduce Cursor's observed retrieval quality and context window utilization.

### G.1 The Re-ranking Formula: Hybrid Score Fusion

#### G.1.1 The Problem: Merging Two Ranked Lists

The RAG pipeline produces two independent ranked lists:

| Source | Typical Yield | Score Range | Nature |
|---|---|---|---|
| **Dense (SemanticSearch)** | 15–50 chunks | Cosine similarity ∈ [0.0, 1.0] | Meaning-based, good for "how does X work?" |
| **Sparse (Grep/BM25)** | 10–200 matches | BM25 score ∈ [0.0, ∞) (unbounded) | Lexical, good for "where is `className` defined?" |

These scores live on incompatible scales. A cosine similarity of 0.82 and a BM25 score of 14.7 cannot be directly compared. The re-ranking layer must:

1. **Normalize** both score distributions to a common scale
2. **Fuse** them with learned/tuned weights
3. **Apply contextual boosts** (recency, proximity, path depth)
4. **Deduplicate** overlapping chunks
5. **Enforce diversity** to avoid flooding context with one file

#### G.1.2 Score Normalization

```python
import math
from typing import List, Dict, Optional, Tuple, Set
from dataclasses import dataclass, field
from enum import Enum
import time
import hashlib


@dataclass
class CodeChunk:
    """A single chunk of code retrieved by either search backend."""
    file_path: str
    start_line: int
    end_line: int
    content: str
    signature: Optional[str] = None     # Function/class signature (if available)
    language: Optional[str] = None
    token_count: int = 0

    # Retrieval metadata (filled by the retrieval backend)
    dense_score: Optional[float] = None       # Cosine similarity [0, 1]
    sparse_score: Optional[float] = None      # Raw BM25 score [0, ∞)
    cross_encoder_score: Optional[float] = None  # Reranker score [0, 1]

    # File-level metadata (filled by context enrichment)
    file_last_modified: Optional[float] = None   # Unix timestamp
    file_last_opened: Optional[float] = None     # Unix timestamp (IDE tracking)
    file_is_currently_open: bool = False
    git_last_commit_time: Optional[float] = None
    import_distance: int = -1                    # Hops from current file (-1 = unknown)
    path_depth: int = 0                          # Directory nesting depth


def normalize_bm25_scores(
    chunks: List[CodeChunk],
    method: str = "min_max"
) -> None:
    """
    Normalize BM25 scores to [0, 1] range for fusion with cosine similarity.

    Methods:
    - "min_max": Simple linear scaling. Fast, but sensitive to outliers.
    - "sigmoid": Sigmoid normalization. Robust to outliers, compresses extremes.
    - "z_score": Z-score normalization then sigmoid. Best statistical properties.

    We default to "min_max" for simplicity. Production systems may prefer "z_score".
    """
    scores = [c.sparse_score for c in chunks if c.sparse_score is not None]

    if not scores:
        return

    if method == "min_max":
        min_s = min(scores)
        max_s = max(scores)
        range_s = max_s - min_s if max_s != min_s else 1.0

        for chunk in chunks:
            if chunk.sparse_score is not None:
                chunk.sparse_score = (chunk.sparse_score - min_s) / range_s

    elif method == "sigmoid":
        # Center sigmoid around the median score
        median_s = sorted(scores)[len(scores) // 2]
        # Scale factor: map the IQR to approximately [-2, 2] in sigmoid input
        q1 = sorted(scores)[len(scores) // 4]
        q3 = sorted(scores)[3 * len(scores) // 4]
        iqr = q3 - q1 if q3 != q1 else 1.0
        scale = 4.0 / iqr

        for chunk in chunks:
            if chunk.sparse_score is not None:
                x = (chunk.sparse_score - median_s) * scale
                chunk.sparse_score = 1.0 / (1.0 + math.exp(-x))

    elif method == "z_score":
        mean_s = sum(scores) / len(scores)
        std_s = (sum((s - mean_s) ** 2 for s in scores) / len(scores)) ** 0.5
        std_s = std_s if std_s > 0 else 1.0

        for chunk in chunks:
            if chunk.sparse_score is not None:
                z = (chunk.sparse_score - mean_s) / std_s
                chunk.sparse_score = 1.0 / (1.0 + math.exp(-z))
```

#### G.1.3 The Relevance Score Function

```python
# ═══════════════════════════════════════════════════════════
# TUNING CONSTANTS — The "Secret Sauce"
#
# These are the parameters you tune in production. They were
# derived from observing Cursor's retrieval quality across
# thousands of real coding sessions. [L2/L3]
# ═══════════════════════════════════════════════════════════

@dataclass
class RankingWeights:
    """
    Weights for the hybrid relevance score.

    Tuning guidance:
    - Sum of w_* weights should be approximately 1.0 (pre-boost)
    - Boost factors are multiplicative and should be close to 1.0
      (they nudge scores, not dominate them)
    """
    # ── Primary Score Weights ──
    w_dense: float = 0.45          # Embedding cosine similarity weight
    w_sparse: float = 0.25         # BM25 keyword match weight
    w_cross_encoder: float = 0.30  # Cross-encoder reranker weight (when available)

    # ── If cross-encoder is NOT available (cheaper pipeline) ──
    w_dense_no_ce: float = 0.60    # Upweight dense when no cross-encoder
    w_sparse_no_ce: float = 0.40

    # ── Contextual Boost Factors (multiplicative) ──
    boost_currently_open: float = 1.35      # File is open in the editor right now
    boost_recently_viewed: float = 1.20     # File was viewed in the last N minutes
    boost_same_directory: float = 1.15      # Same directory as the active file
    boost_import_direct: float = 1.25       # Directly imported by the active file
    boost_import_transitive: float = 1.10   # Transitively imported (2 hops)
    boost_recently_committed: float = 1.10  # Changed in last 3 git commits

    # ── Penalty Factors (multiplicative, < 1.0) ──
    penalty_deep_path: float = 0.92         # Applied per directory level beyond 4
    penalty_vendor: float = 0.50            # node_modules, vendor, .venv, etc.
    penalty_test_file: float = 0.85         # *_test.*, *.spec.*, __tests__/*
    penalty_generated: float = 0.40         # *.generated.*, *.pb.go, *.min.js
    penalty_lock_file: float = 0.10         # package-lock.json, yarn.lock, etc.

    # ── Recency Decay ──
    recency_halflife_hours: float = 4.0     # Score halves every 4 hours of inactivity
    recency_max_boost: float = 1.30         # Cap the recency boost
    recency_min_boost: float = 1.00         # Floor (no negative boost for old files)


# ── Vendor / Generated file patterns ──
VENDOR_PATTERNS = {
    'node_modules/', 'vendor/', '.venv/', 'venv/', '__pycache__/',
    '.git/', 'dist/', 'build/', '.next/', '.nuxt/', 'target/',
    'Pods/', '.gradle/', 'bower_components/'
}

GENERATED_PATTERNS = {
    '.generated.', '.pb.go', '.pb.ts', '.min.js', '.min.css',
    '.bundle.js', '.chunk.js', 'package-lock.json', 'yarn.lock',
    'pnpm-lock.yaml', 'Cargo.lock', 'poetry.lock', 'go.sum',
    'Gemfile.lock', 'composer.lock'
}

TEST_PATTERNS = {
    '_test.', '.test.', '_spec.', '.spec.', '__tests__/',
    'test/', 'tests/', 'spec/', 'specs/', '__mocks__/'
}


def calculate_relevance_score(
    chunk: CodeChunk,
    query: str,
    weights: RankingWeights = RankingWeights(),
    active_file_path: Optional[str] = None,
    open_file_paths: Optional[Set[str]] = None,
    recently_viewed_paths: Optional[Set[str]] = None,
    current_time: Optional[float] = None
) -> float:
    """
    Calculate the final relevance score for a single code chunk.

    This is the core ranking function. It fuses:
    1. Dense (embedding) similarity
    2. Sparse (BM25) keyword match
    3. Optional cross-encoder score
    4. Contextual boosts (recency, proximity, import distance)
    5. Contextual penalties (vendor, generated, deep paths)

    Returns a score in approximately [0.0, 2.0] range.
    Higher is better.
    """
    now = current_time or time.time()
    open_files = open_file_paths or set()
    recent_files = recently_viewed_paths or set()

    # ────────────────────────────────────────────
    # Stage 1: Base Score (weighted linear combination)
    # ────────────────────────────────────────────

    has_cross_encoder = chunk.cross_encoder_score is not None

    if has_cross_encoder:
        base_score = (
            weights.w_dense * (chunk.dense_score or 0.0) +
            weights.w_sparse * (chunk.sparse_score or 0.0) +
            weights.w_cross_encoder * chunk.cross_encoder_score
        )
    else:
        base_score = (
            weights.w_dense_no_ce * (chunk.dense_score or 0.0) +
            weights.w_sparse_no_ce * (chunk.sparse_score or 0.0)
        )

    # Chunks that appear in BOTH dense and sparse results get a fusion bonus
    if chunk.dense_score is not None and chunk.sparse_score is not None:
        # Reciprocal Rank Fusion inspired bonus
        # If a chunk is relevant by BOTH meaning AND keywords, it's very likely relevant
        fusion_bonus = 0.10 * min(chunk.dense_score, chunk.sparse_score)
        base_score += fusion_bonus

    # ────────────────────────────────────────────
    # Stage 2: Contextual Boost Multiplier
    # ────────────────────────────────────────────

    boost = 1.0

    # 2a. File is currently open in the editor
    if chunk.file_path in open_files:
        boost *= weights.boost_currently_open

    # 2b. File was recently viewed (but not currently open)
    elif chunk.file_path in recent_files:
        boost *= weights.boost_recently_viewed

    # 2c. Same directory as the active file
    if active_file_path:
        active_dir = _get_directory(active_file_path)
        chunk_dir = _get_directory(chunk.file_path)
        if active_dir == chunk_dir:
            boost *= weights.boost_same_directory

    # 2d. Import distance boost
    if chunk.import_distance == 1:
        boost *= weights.boost_import_direct
    elif chunk.import_distance == 2:
        boost *= weights.boost_import_transitive

    # 2e. Recency boost (exponential decay)
    recency_timestamp = max(
        chunk.file_last_opened or 0,
        chunk.file_last_modified or 0,
        chunk.git_last_commit_time or 0
    )

    if recency_timestamp > 0:
        hours_ago = (now - recency_timestamp) / 3600.0
        # Exponential decay: boost = max_boost * 2^(-hours_ago / halflife)
        decay = math.pow(2.0, -hours_ago / weights.recency_halflife_hours)
        recency_boost = weights.recency_min_boost + (
            (weights.recency_max_boost - weights.recency_min_boost) * decay
        )
        boost *= recency_boost

    # 2f. Recently committed boost
    if chunk.git_last_commit_time:
        hours_since_commit = (now - chunk.git_last_commit_time) / 3600.0
        if hours_since_commit < 24:  # Last 24 hours
            boost *= weights.boost_recently_committed

    # ────────────────────────────────────────────
    # Stage 3: Penalty Multiplier
    # ────────────────────────────────────────────

    penalty = 1.0

    file_path_lower = chunk.file_path.lower().replace('\\', '/')

    # 3a. Vendor / dependency directories
    if any(v in file_path_lower for v in VENDOR_PATTERNS):
        penalty *= weights.penalty_vendor

    # 3b. Generated / lock files
    if any(g in file_path_lower for g in GENERATED_PATTERNS):
        penalty *= weights.penalty_generated

    # 3c. Test files (penalize slightly — tests are useful but
    #     shouldn't dominate retrieval for implementation queries)
    if any(t in file_path_lower for t in TEST_PATTERNS):
        penalty *= weights.penalty_test_file

    # 3d. Path depth penalty
    # Deeply nested files are less likely to be top-level relevant
    # We start penalizing after depth 4 (src/module/sub/file.ts = depth 4)
    path_depth = file_path_lower.count('/')
    if path_depth > 4:
        excess_depth = path_depth - 4
        penalty *= weights.penalty_deep_path ** excess_depth

    # 3e. Lock files (nearly always noise)
    basename = file_path_lower.split('/')[-1]
    if basename in ('package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
                    'cargo.lock', 'poetry.lock', 'go.sum', 'gemfile.lock',
                    'composer.lock'):
        penalty *= weights.penalty_lock_file

    # ────────────────────────────────────────────
    # Stage 4: Final Score
    # ────────────────────────────────────────────

    final_score = base_score * boost * penalty

    return final_score


def _get_directory(path: str) -> str:
    """Extract directory from a file path."""
    # Handle both Unix and Windows paths
    normalized = path.replace('\\', '/')
    last_slash = normalized.rfind('/')
    return normalized[:last_slash] if last_slash >= 0 else ''
```

#### G.1.4 Merging Two Ranked Lists with MMR Diversity

```python
def merge_and_rank(
    dense_chunks: List[CodeChunk],
    sparse_chunks: List[CodeChunk],
    query: str,
    top_k: int = 15,
    diversity_lambda: float = 0.70,
    max_chunks_per_file: int = 4,
    weights: RankingWeights = RankingWeights(),
    active_file_path: Optional[str] = None,
    open_file_paths: Optional[Set[str]] = None,
    recently_viewed_paths: Optional[Set[str]] = None
) -> List[CodeChunk]:
    """
    Merge results from dense and sparse retrieval into a single ranked list
    using Maximal Marginal Relevance (MMR) for diversity.

    Parameters:
    - diversity_lambda: Balance between relevance (1.0) and diversity (0.0).
      0.70 = strongly favor relevance but still promote diversity.
    - max_chunks_per_file: Hard cap on chunks from any single file.
      Prevents a single large file from consuming all context slots.

    Pipeline:
    1. Deduplicate overlapping chunks
    2. Score all chunks with calculate_relevance_score()
    3. Select top-k using MMR (greedy, O(k*N))
    """

    # ── Step 1: Deduplicate ──
    # Chunks from dense and sparse may overlap (same file, overlapping line ranges)
    merged = _deduplicate_chunks(dense_chunks, sparse_chunks)

    # ── Step 2: Normalize sparse scores ──
    normalize_bm25_scores(merged, method="min_max")

    # ── Step 3: Score all chunks ──
    scored: List[Tuple[CodeChunk, float]] = []
    for chunk in merged:
        score = calculate_relevance_score(
            chunk, query, weights,
            active_file_path=active_file_path,
            open_file_paths=open_file_paths,
            recently_viewed_paths=recently_viewed_paths
        )
        scored.append((chunk, score))

    # Sort by score descending (pre-MMR ranking)
    scored.sort(key=lambda x: x[1], reverse=True)

    # ── Step 4: MMR Selection (Greedy) ──
    selected: List[CodeChunk] = []
    selected_scores: List[float] = []
    file_counts: Dict[str, int] = {}
    remaining = list(scored)

    while len(selected) < top_k and remaining:
        best_mmr_score = -float('inf')
        best_idx = 0

        for i, (chunk, rel_score) in enumerate(remaining):
            # Check file cap
            if file_counts.get(chunk.file_path, 0) >= max_chunks_per_file:
                continue

            # MMR: λ * relevance - (1-λ) * max_similarity_to_selected
            if selected:
                max_sim = max(
                    _chunk_similarity(chunk, s)
                    for s in selected
                )
            else:
                max_sim = 0.0

            mmr_score = (
                diversity_lambda * rel_score -
                (1.0 - diversity_lambda) * max_sim
            )

            if mmr_score > best_mmr_score:
                best_mmr_score = mmr_score
                best_idx = i

        # Add the best chunk
        best_chunk, best_score = remaining.pop(best_idx)
        selected.append(best_chunk)
        selected_scores.append(best_score)
        file_counts[best_chunk.file_path] = file_counts.get(best_chunk.file_path, 0) + 1

    return selected


def _deduplicate_chunks(
    list_a: List[CodeChunk],
    list_b: List[CodeChunk],
    overlap_threshold: float = 0.50
) -> List[CodeChunk]:
    """
    Deduplicate chunks from two lists. If two chunks from the same file
    overlap by more than overlap_threshold (fraction of lines), merge them
    by keeping the one with the higher score and absorbing the other's
    retrieval scores.
    """
    all_chunks: Dict[str, List[CodeChunk]] = {}  # file_path → chunks

    for chunk in list_a + list_b:
        if chunk.file_path not in all_chunks:
            all_chunks[chunk.file_path] = []
        all_chunks[chunk.file_path].append(chunk)

    deduplicated = []

    for file_path, chunks in all_chunks.items():
        # Sort by start_line
        chunks.sort(key=lambda c: c.start_line)

        merged_file_chunks = []
        for chunk in chunks:
            merged = False
            for existing in merged_file_chunks:
                overlap = _line_overlap(existing, chunk)
                existing_len = existing.end_line - existing.start_line + 1
                chunk_len = chunk.end_line - chunk.start_line + 1
                min_len = min(existing_len, chunk_len)

                if min_len > 0 and overlap / min_len > overlap_threshold:
                    # Merge: absorb the other's scores
                    if existing.dense_score is None:
                        existing.dense_score = chunk.dense_score
                    if existing.sparse_score is None:
                        existing.sparse_score = chunk.sparse_score
                    # Extend line range to cover both
                    existing.start_line = min(existing.start_line, chunk.start_line)
                    existing.end_line = max(existing.end_line, chunk.end_line)
                    merged = True
                    break

            if not merged:
                merged_file_chunks.append(chunk)

        deduplicated.extend(merged_file_chunks)

    return deduplicated


def _line_overlap(a: CodeChunk, b: CodeChunk) -> int:
    """Calculate the number of overlapping lines between two chunks."""
    overlap_start = max(a.start_line, b.start_line)
    overlap_end = min(a.end_line, b.end_line)
    return max(0, overlap_end - overlap_start + 1)


def _chunk_similarity(a: CodeChunk, b: CodeChunk) -> float:
    """
    Estimate similarity between two chunks for MMR diversity.

    Uses a hybrid of:
    - File path similarity (same file = very similar)
    - Line overlap (overlapping ranges = very similar)
    - Token-level Jaccard similarity (content overlap)
    """
    score = 0.0

    # Same file = high base similarity
    if a.file_path == b.file_path:
        score += 0.4
        # Overlapping line ranges = even higher
        overlap = _line_overlap(a, b)
        max_lines = max(
            a.end_line - a.start_line + 1,
            b.end_line - b.start_line + 1,
            1
        )
        score += 0.3 * (overlap / max_lines)
    else:
        # Same directory = moderate similarity
        if _get_directory(a.file_path) == _get_directory(b.file_path):
            score += 0.15

    # Token-level Jaccard (fast approximation using word sets)
    a_tokens = set(a.content.split())
    b_tokens = set(b.content.split())
    if a_tokens and b_tokens:
        jaccard = len(a_tokens & b_tokens) / len(a_tokens | b_tokens)
        score += 0.3 * jaccard

    return min(score, 1.0)
```

---

### G.2 Context Eviction Strategy: `eviction_policy.py`

#### G.2.1 Token Budget Architecture

For a 200K token context window, the budget is allocated in **five zones** with the following default ratios:

```python
@dataclass
class TokenBudgetConfig:
    """
    Context window token budget allocation.

    The total available budget is:
        total_context_window - system_prompt_tokens - response_reservation

    The remaining tokens are divided among the dynamic zones.
    """

    # ── Fixed Allocations (non-negotiable) ──
    total_context_window: int = 200_000       # Model's max context

    system_prompt_budget: int = 8_000         # Layers 0-4 of the God Prompt
    #   - Model identity + environment:     ~200 tokens
    #   - Behavioral constraints:           ~3,500 tokens
    #   - Citing code format:               ~1,200 tokens
    #   - Git/PR/terminal protocols:        ~2,100 tokens
    #   - Task management:                  ~1,000 tokens

    tool_definitions_budget: int = 6_000      # JSON schemas for all 18 tools
    response_reservation: int = 16_000        # Reserved for the model's output

    # ── Dynamic Allocations (% of remaining budget) ──
    # Remaining = total - system_prompt - tool_defs - response_reservation
    # With defaults: 200,000 - 8,000 - 6,000 - 16,000 = 170,000 tokens

    pct_ambient_context: float = 0.04         # ~6,800 tokens
    #   - <user_info>:                      ~100 tokens
    #   - <open_and_recently_viewed_files>: ~500 tokens
    #   - <agent_skills>:                   ~300 tokens
    #   - <mcp_instructions>:              ~800 tokens
    #   - <system_reminder> (mode):        ~500 tokens
    #   - Linter diagnostics:              ~1,500 tokens
    #   - Edit history summary:            ~1,500 tokens
    #   - Terminal state headers:          ~600 tokens
    #   - Buffer:                          ~1,000 tokens

    pct_rag_context: float = 0.42             # ~71,400 tokens
    #   The lion's share. Retrieved code chunks from SemanticSearch + Grep.
    #   This is deliberately large because code context is the #1 driver
    #   of response quality.

    pct_conversation_history: float = 0.36    # ~61,200 tokens
    #   Previous turns (user messages + assistant responses + tool calls).
    #   In early turns this zone is nearly empty and its unused tokens
    #   overflow into RAG context.

    pct_tool_results_buffer: float = 0.18     # ~30,600 tokens
    #   Results from tool calls in the CURRENT turn (Read outputs, Grep
    #   results, Shell outputs). This accumulates as the agent makes
    #   tool calls within a single turn.

    def compute_budgets(self) -> Dict[str, int]:
        fixed = (self.system_prompt_budget +
                 self.tool_definitions_budget +
                 self.response_reservation)
        remaining = self.total_context_window - fixed

        return {
            "system_prompt": self.system_prompt_budget,
            "tool_definitions": self.tool_definitions_budget,
            "response_reservation": self.response_reservation,
            "ambient_context": int(remaining * self.pct_ambient_context),
            "rag_context": int(remaining * self.pct_rag_context),
            "conversation_history": int(remaining * self.pct_conversation_history),
            "tool_results_buffer": int(remaining * self.pct_tool_results_buffer),
            "total_dynamic": remaining,
            "total": self.total_context_window
        }
```

**Computed budget table (200K window):**

| Zone | Tokens | % of Total | Notes |
|---|---|---|---|
| System Prompt | 8,000 | 4.0% | Fixed, never evicted |
| Tool Definitions | 6,000 | 3.0% | Fixed, never evicted |
| Response Reservation | 16,000 | 8.0% | Reserved for output generation |
| Ambient Context | 6,800 | 3.4% | Regenerated per request |
| **RAG Context** | **71,400** | **35.7%** | The primary quality driver |
| **Conversation History** | **61,200** | **30.6%** | Rolling window with eviction |
| Tool Results Buffer | 30,600 | 15.3% | Current-turn tool outputs |
| **Total** | **200,000** | **100%** | |

> **Key insight**: RAG context gets the largest dynamic allocation because empirically, providing the right code context improves response quality more than preserving old conversation turns. In the first turn of a conversation (no history), the conversation zone's unused tokens overflow into RAG context, allowing up to ~130K tokens of retrieved code.

#### G.2.2 The Eviction Policy Engine

```python
from dataclasses import dataclass, field
from typing import List, Dict, Optional, Tuple
from enum import IntEnum
import time


class EvictionPriority(IntEnum):
    """
    Priority levels for context retention.
    Higher number = evicted FIRST (lower priority to keep).
    """
    CRITICAL = 0          # Never evict (system prompt, current user message)
    HIGH = 1              # Evict only under extreme pressure
    MEDIUM_HIGH = 2       # Evict reluctantly
    MEDIUM = 3            # Standard eviction candidate
    MEDIUM_LOW = 4        # Evict willingly
    LOW = 5               # Evict eagerly
    EXPENDABLE = 6        # Evict immediately when space is needed


@dataclass
class ContextBlock:
    """A discrete block of content in the context window."""
    id: str
    zone: str                          # "ambient" | "rag" | "conversation" | "tool_result"
    content: str
    token_count: int
    eviction_priority: EvictionPriority
    timestamp: float                   # When this block was added
    metadata: Dict = field(default_factory=dict)

    # For conversation blocks
    turn_index: Optional[int] = None
    role: Optional[str] = None         # "user" | "assistant" | "tool"

    # For RAG blocks
    file_path: Optional[str] = None
    relevance_score: Optional[float] = None

    # State
    is_summarized: bool = False
    original_token_count: int = 0      # Before summarization


class EvictionPolicy:
    """
    Manages the context window budget by evicting low-priority content
    when the window approaches capacity.

    Design principles:
    1. NEVER evict the system prompt or current user message.
    2. Prefer summarizing over deleting (preserves some information).
    3. Evict old tool results before old conversation turns.
    4. Evict old search results before old file reads.
    5. Within the same priority, evict oldest first (FIFO).
    6. RAG context is refreshed per-query, so stale RAG blocks from
       prior turns are low priority.
    """

    def __init__(self, config: TokenBudgetConfig = TokenBudgetConfig()):
        self.config = config
        self.blocks: List[ContextBlock] = []
        self.budgets = config.compute_budgets()

    def add_block(self, block: ContextBlock) -> List[str]:
        """
        Add a new context block. If this pushes us over budget,
        evict lower-priority blocks first.

        Returns list of evicted block IDs.
        """
        self.blocks.append(block)
        return self._enforce_budget()

    def _current_usage(self) -> Dict[str, int]:
        """Calculate current token usage per zone."""
        usage = {"ambient": 0, "rag": 0, "conversation": 0, "tool_result": 0}
        for block in self.blocks:
            if block.zone in usage:
                usage[block.zone] += block.token_count
        return usage

    def _total_usage(self) -> int:
        return sum(b.token_count for b in self.blocks)

    def _enforce_budget(self) -> List[str]:
        """
        Enforce token budgets. Returns IDs of evicted blocks.

        Strategy:
        1. First, try to stay within per-zone budgets
        2. If total exceeds global budget, evict across zones by priority
        """
        evicted_ids = []

        # ── Phase 1: Per-zone enforcement ──
        zone_budget_map = {
            "ambient": self.budgets["ambient_context"],
            "rag": self.budgets["rag_context"],
            "conversation": self.budgets["conversation_history"],
            "tool_result": self.budgets["tool_results_buffer"],
        }

        for zone, budget in zone_budget_map.items():
            zone_blocks = [b for b in self.blocks if b.zone == zone]
            zone_usage = sum(b.token_count for b in zone_blocks)

            if zone_usage > budget:
                evicted = self._evict_from_zone(zone_blocks, zone_usage - budget)
                evicted_ids.extend(evicted)

        # ── Phase 2: Global enforcement ──
        total = self._total_usage()
        max_dynamic = self.budgets["total_dynamic"]

        if total > max_dynamic:
            overflow = total - max_dynamic
            evicted = self._evict_global(overflow)
            evicted_ids.extend(evicted)

        return evicted_ids

    def _evict_from_zone(
        self,
        zone_blocks: List[ContextBlock],
        tokens_to_free: int
    ) -> List[str]:
        """
        Evict blocks from a specific zone to free the required tokens.
        """
        evicted_ids = []

        # Sort by eviction priority (highest number = evict first), then by age
        candidates = sorted(
            [b for b in zone_blocks if b.eviction_priority > EvictionPriority.CRITICAL],
            key=lambda b: (b.eviction_priority, -b.timestamp),  # High priority number first, oldest first
            reverse=True
        )

        freed = 0
        for block in candidates:
            if freed >= tokens_to_free:
                break

            # Try summarization first (for conversation blocks)
            if not block.is_summarized and block.zone == "conversation":
                saved = self._summarize_block(block)
                freed += saved
                if freed >= tokens_to_free:
                    break

            # Full eviction
            self.blocks.remove(block)
            freed += block.token_count
            evicted_ids.append(block.id)

        return evicted_ids

    def _evict_global(self, tokens_to_free: int) -> List[str]:
        """
        Evict blocks across all zones to free the required tokens.
        Uses global priority ordering.
        """
        evicted_ids = []

        candidates = sorted(
            [b for b in self.blocks if b.eviction_priority > EvictionPriority.CRITICAL],
            key=lambda b: (b.eviction_priority, -b.timestamp),
            reverse=True
        )

        freed = 0
        for block in candidates:
            if freed >= tokens_to_free:
                break

            if not block.is_summarized and block.zone == "conversation":
                saved = self._summarize_block(block)
                freed += saved
                if freed >= tokens_to_free:
                    break

            self.blocks.remove(block)
            freed += block.token_count
            evicted_ids.append(block.id)

        return evicted_ids

    def _summarize_block(self, block: ContextBlock) -> int:
        """
        Replace a verbose block with a compact summary.
        Returns tokens freed.

        Summarization templates by content type:
        """
        original_tokens = block.token_count

        if block.role == "assistant" and block.metadata.get("has_tool_calls"):
            # Summarize tool-heavy assistant turns
            tool_calls = block.metadata.get("tool_calls", [])
            summary_parts = []
            for tc in tool_calls:
                if tc["tool"] == "StrReplace":
                    summary_parts.append(
                        f"[Edited {tc['params'].get('path', '?')}: "
                        f"replaced code block]"
                    )
                elif tc["tool"] == "Shell":
                    cmd = tc["params"].get("command", "?")
                    summary_parts.append(f"[Ran: {cmd[:80]}]")
                elif tc["tool"] == "Read":
                    summary_parts.append(
                        f"[Read {tc['params'].get('path', '?')}]"
                    )
                elif tc["tool"] in ("Grep", "SemanticSearch", "Glob"):
                    summary_parts.append(
                        f"[Searched: {tc['params'].get('pattern', tc['params'].get('query', '?'))[:60]}]"
                    )
                else:
                    summary_parts.append(f"[Called {tc['tool']}]")

            block.content = " | ".join(summary_parts)

        elif block.role == "tool":
            # Summarize tool results (these are often very large)
            if block.metadata.get("tool") == "Read":
                file_path = block.metadata.get("file_path", "?")
                line_count = block.content.count('\n')
                block.content = f"[Read {file_path}: {line_count} lines]"
            elif block.metadata.get("tool") == "Grep":
                match_count = block.metadata.get("match_count", "?")
                block.content = f"[Grep: {match_count} matches found]"
            elif block.metadata.get("tool") == "Shell":
                exit_code = block.metadata.get("exit_code", "?")
                cmd = block.metadata.get("command", "?")[:80]
                block.content = f"[Shell: `{cmd}` → exit {exit_code}]"
            else:
                block.content = f"[{block.metadata.get('tool', 'Tool')} result: truncated]"

        elif block.role == "user":
            # User messages are rarely summarized (they contain instructions)
            # Only summarize if they contain large pasted code blocks
            if block.token_count > 2000:
                # Keep first 200 tokens and last 100 tokens
                words = block.content.split()
                if len(words) > 300:
                    block.content = (
                        ' '.join(words[:200]) +
                        '\n\n[... middle content truncated ...]\n\n' +
                        ' '.join(words[-100:])
                    )

        # Recalculate token count (approximate: 1 token ≈ 4 chars)
        block.original_token_count = original_tokens
        block.token_count = len(block.content) // 4 + 1
        block.is_summarized = True

        return original_tokens - block.token_count


def assign_eviction_priority(block: ContextBlock) -> EvictionPriority:
    """
    Assign eviction priority to a context block based on its type
    and characteristics.

    This is the "brain" of the eviction policy — it encodes our
    beliefs about what content is most valuable to keep.
    """

    # ── System prompt: NEVER evict ──
    if block.zone == "system":
        return EvictionPriority.CRITICAL

    # ── Current user message: NEVER evict ──
    if block.role == "user" and block.metadata.get("is_current_turn"):
        return EvictionPriority.CRITICAL

    # ── Ambient context: regenerated per request, low cost to lose ──
    if block.zone == "ambient":
        return EvictionPriority.MEDIUM_LOW

    # ── RAG context ──
    if block.zone == "rag":
        if block.metadata.get("is_current_query"):
            # RAG results for the current query: keep
            return EvictionPriority.HIGH
        else:
            # RAG results from prior queries: expendable
            # (will be re-retrieved if needed)
            return EvictionPriority.EXPENDABLE

    # ── Conversation history ──
    if block.zone == "conversation":
        age = time.time() - block.timestamp
        age_hours = age / 3600

        if block.role == "user":
            # User messages contain instructions — more valuable
            if age_hours < 0.5:
                return EvictionPriority.HIGH
            elif age_hours < 2:
                return EvictionPriority.MEDIUM_HIGH
            else:
                return EvictionPriority.MEDIUM

        if block.role == "assistant":
            if block.metadata.get("has_edit_tools"):
                # Turns where we edited code — keep longer
                # (helps the agent avoid re-editing the same code)
                if age_hours < 1:
                    return EvictionPriority.HIGH
                else:
                    return EvictionPriority.MEDIUM_HIGH
            else:
                # Informational responses
                if age_hours < 0.5:
                    return EvictionPriority.MEDIUM
                else:
                    return EvictionPriority.MEDIUM_LOW

    # ── Tool results ──
    if block.zone == "tool_result":
        if block.metadata.get("is_current_turn"):
            return EvictionPriority.HIGH

        tool_name = block.metadata.get("tool", "")

        # Large tool results from old turns are prime eviction targets
        if tool_name == "Read" and block.token_count > 1000:
            return EvictionPriority.LOW
        if tool_name in ("Grep", "SemanticSearch"):
            return EvictionPriority.LOW
        if tool_name == "Shell":
            # Keep shell results with errors (they inform debugging)
            if block.metadata.get("exit_code", 0) != 0:
                return EvictionPriority.MEDIUM
            else:
                return EvictionPriority.LOW

        return EvictionPriority.MEDIUM_LOW

    return EvictionPriority.MEDIUM
```

---

### G.3 AST Chunking Thresholds

#### G.3.1 Tuning Constants

```python
@dataclass
class ChunkingConfig:
    """
    AST-aware chunking parameters.

    These control how source files are split into chunks for the
    embedding index. The goal is to create chunks that are:
    1. Semantically coherent (one function/class per chunk)
    2. Within the embedding model's sweet spot for quality
    3. Not so small that they lose context
    4. Not so large that they dilute the embedding signal

    The values below are calibrated for code-optimized embedding
    models (e.g., text-embedding-3-small, CodeBERT variants).
    """

    # ── Size Thresholds (in tokens) ──
    MIN_CHUNK_TOKENS: int = 30
    """
    Minimum tokens for a chunk to be worth indexing separately.
    Below this, the chunk is merged with its nearest neighbor.

    Rationale: Very small chunks (e.g., a single-line import,
    an empty class) produce low-quality embeddings because there
    isn't enough signal. They're better merged with adjacent code.

    Examples of things below threshold:
    - `import os` (3 tokens)
    - `pass` (1 token)
    - `export default App;` (4 tokens)
    """

    TARGET_CHUNK_TOKENS: int = 200
    """
    Ideal chunk size for embedding quality.

    This is the "sweet spot" where embedding models produce the
    most discriminative vectors. Based on empirical evaluation
    on code retrieval benchmarks (CodeSearchNet, etc.).

    A typical function with docstring and ~15 lines of body
    is approximately 150-250 tokens.
    """

    MAX_CHUNK_TOKENS: int = 500
    """
    Hard maximum before forcing a split.

    Above this, the embedding becomes too "blurry" — it captures
    too many concepts in one vector, reducing retrieval precision.

    Large classes or functions exceeding this limit are split at
    logical boundaries (methods, blocks, paragraphs of comments).
    """

    ABSOLUTE_MAX_TOKENS: int = 800
    """
    Emergency split threshold. If no logical split point is found
    below MAX_CHUNK_TOKENS, force a split at this limit.
    This prevents pathological cases (e.g., a 5000-line function).
    """

    # ── Overlap ──
    OVERLAP_LINES: int = 3
    """
    Number of lines duplicated between adjacent chunks when a
    function/class is split.

    This ensures that:
    1. The end of chunk N provides context for the start of chunk N+1
    2. Queries matching the boundary region will hit at least one chunk

    Set to 0 to disable overlap (saves index space but may miss
    boundary matches).
    """

    OVERLAP_TOKENS: int = 40
    """
    Token-based overlap budget (alternative to line-based).
    Used when line-based overlap would exceed this token count.
    """

    # ── Import/Header Handling ──
    IMPORT_BLOCK_STRATEGY: str = "attach_to_first"
    """
    How to handle the import block at the top of a file:

    - "standalone": Create a separate chunk for imports.
      Good: Import chunks help find dependency relationships.
      Bad: Import blocks are often below MIN_CHUNK_TOKENS individually.

    - "attach_to_first": Prepend imports to the first real chunk.
      Good: Provides context for the first function/class.
      Bad: May push the first chunk over MAX_CHUNK_TOKENS.

    - "attach_to_all": Prepend imports to EVERY chunk in the file.
      Good: Every chunk has full import context.
      Bad: Significant token waste in large files.

    Default "attach_to_first" balances context quality vs token cost.
    """

    # ── Signature-Only Mode ──
    SIGNATURE_ONLY_THRESHOLD: int = 300
    """
    When a chunk exceeds this token count AND is being included in
    the LLM context (not the embedding index), compress it to
    signature-only format.

    This is the threshold referenced in the system prompt:
    "Sometimes, just the chunk signatures and not the full chunks
    will be shown."
    """

    # ── File-Level Limits ──
    MAX_CHUNKS_PER_FILE: int = 50
    """
    Safety limit. If a single file produces more than this many
    chunks, it's likely a generated file or a monolith. Cap it
    and mark the file as "partially indexed".
    """

    MAX_FILE_TOKENS_FOR_FULL_INDEX: int = 50_000
    """
    Files larger than this (~200KB of code) are indexed with
    signature-only chunks to save embedding computation.
    """
```

#### G.3.2 The Chunking Algorithm

```python
from typing import Optional, List, Tuple
import re


@dataclass
class Chunk:
    content: str
    signature: Optional[str]
    file_path: str
    start_line: int
    end_line: int
    token_count: int
    chunk_type: str            # "function", "class", "method", "block", "imports", "other"
    parent_signature: Optional[str] = None  # Enclosing class/module signature


class ASTChunker:
    """
    AST-aware code chunker using tree-sitter.

    The chunking algorithm:
    1. Parse the file into an AST
    2. Walk top-level nodes: functions, classes, interfaces
    3. For each node, check token count against thresholds
    4. If under MAX_CHUNK_TOKENS → one chunk
    5. If over → split at logical sub-boundaries (methods, blocks)
    6. Apply overlap between split chunks
    7. Merge tiny chunks (under MIN_CHUNK_TOKENS) with neighbors
    8. Handle imports per IMPORT_BLOCK_STRATEGY
    """

    def __init__(self, config: ChunkingConfig = ChunkingConfig()):
        self.config = config

    def chunk_file(
        self,
        file_path: str,
        content: str,
        language: str
    ) -> List[Chunk]:
        """
        Chunk a source file into semantically coherent pieces.
        """
        total_tokens = self._count_tokens(content)

        # ── Guard: empty or tiny files ──
        if total_tokens < self.config.MIN_CHUNK_TOKENS:
            return [Chunk(
                content=content,
                signature=self._extract_file_signature(content, language),
                file_path=file_path,
                start_line=1,
                end_line=content.count('\n') + 1,
                token_count=total_tokens,
                chunk_type="file"
            )]

        # ── Guard: massive generated files ──
        if total_tokens > self.config.MAX_FILE_TOKENS_FOR_FULL_INDEX:
            return self._signature_only_chunks(file_path, content, language)

        # ── Parse AST ──
        tree = self._parse_ast(content, language)

        if tree is None:
            # Fallback: line-based chunking (no AST available)
            return self._fallback_line_chunking(file_path, content)

        # ── Extract top-level nodes ──
        raw_chunks = self._walk_ast_nodes(tree, file_path, content, language)

        # ── Handle imports ──
        import_chunk, code_chunks = self._separate_imports(raw_chunks)
        if import_chunk and self.config.IMPORT_BLOCK_STRATEGY == "attach_to_first":
            if code_chunks:
                code_chunks[0] = self._prepend_imports(import_chunk, code_chunks[0])
            else:
                code_chunks = [import_chunk]
        elif import_chunk and self.config.IMPORT_BLOCK_STRATEGY == "standalone":
            if import_chunk.token_count >= self.config.MIN_CHUNK_TOKENS:
                code_chunks.insert(0, import_chunk)
            elif code_chunks:
                code_chunks[0] = self._prepend_imports(import_chunk, code_chunks[0])

        # ── Split oversized chunks ──
        split_chunks = []
        for chunk in code_chunks:
            if chunk.token_count > self.config.MAX_CHUNK_TOKENS:
                split_chunks.extend(self._split_large_chunk(chunk))
            else:
                split_chunks.append(chunk)

        # ── Merge undersized chunks ──
        merged_chunks = self._merge_small_chunks(split_chunks)

        # ── Safety cap ──
        if len(merged_chunks) > self.config.MAX_CHUNKS_PER_FILE:
            merged_chunks = merged_chunks[:self.config.MAX_CHUNKS_PER_FILE]

        return merged_chunks

    def _split_large_chunk(self, chunk: Chunk) -> List[Chunk]:
        """
        Split an oversized chunk at logical boundaries.

        For classes: split at method boundaries.
        For functions: split at block boundaries (if/for/while/try).
        Last resort: split at line count.
        """
        lines = chunk.content.split('\n')
        sub_chunks = []
        current_start = 0
        current_lines = []
        current_tokens = 0

        for i, line in enumerate(lines):
            line_tokens = self._count_tokens(line)

            # Check if adding this line would exceed the target
            if (current_tokens + line_tokens > self.config.TARGET_CHUNK_TOKENS
                    and current_tokens >= self.config.MIN_CHUNK_TOKENS
                    and self._is_logical_boundary(line, lines, i)):
                # Create chunk from accumulated lines
                chunk_content = '\n'.join(current_lines)
                sub_chunks.append(Chunk(
                    content=chunk_content,
                    signature=chunk.signature,
                    file_path=chunk.file_path,
                    start_line=chunk.start_line + current_start,
                    end_line=chunk.start_line + current_start + len(current_lines) - 1,
                    token_count=current_tokens,
                    chunk_type=chunk.chunk_type,
                    parent_signature=chunk.parent_signature
                ))

                # Start new chunk with overlap
                overlap_start = max(0, len(current_lines) - self.config.OVERLAP_LINES)
                current_lines = current_lines[overlap_start:]
                current_start = i - len(current_lines)
                current_tokens = self._count_tokens('\n'.join(current_lines))

            current_lines.append(line)
            current_tokens += line_tokens

            # Emergency split at ABSOLUTE_MAX
            if current_tokens > self.config.ABSOLUTE_MAX_TOKENS:
                chunk_content = '\n'.join(current_lines[:-1])
                sub_chunks.append(Chunk(
                    content=chunk_content,
                    signature=chunk.signature,
                    file_path=chunk.file_path,
                    start_line=chunk.start_line + current_start,
                    end_line=chunk.start_line + current_start + len(current_lines) - 2,
                    token_count=self._count_tokens(chunk_content),
                    chunk_type=chunk.chunk_type,
                    parent_signature=chunk.parent_signature
                ))
                current_lines = current_lines[-(self.config.OVERLAP_LINES + 1):]
                current_start = i - len(current_lines) + 1
                current_tokens = self._count_tokens('\n'.join(current_lines))

        # Flush remaining
        if current_lines:
            chunk_content = '\n'.join(current_lines)
            sub_chunks.append(Chunk(
                content=chunk_content,
                signature=chunk.signature,
                file_path=chunk.file_path,
                start_line=chunk.start_line + current_start,
                end_line=chunk.start_line + current_start + len(current_lines) - 1,
                token_count=self._count_tokens(chunk_content),
                chunk_type=chunk.chunk_type,
                parent_signature=chunk.parent_signature
            ))

        return sub_chunks

    def _merge_small_chunks(self, chunks: List[Chunk]) -> List[Chunk]:
        """
        Merge adjacent chunks that are below MIN_CHUNK_TOKENS.
        """
        if not chunks:
            return chunks

        merged = [chunks[0]]

        for chunk in chunks[1:]:
            prev = merged[-1]

            if (prev.token_count < self.config.MIN_CHUNK_TOKENS or
                    chunk.token_count < self.config.MIN_CHUNK_TOKENS):
                # Merge with previous if combined size is acceptable
                combined_tokens = prev.token_count + chunk.token_count
                if combined_tokens <= self.config.MAX_CHUNK_TOKENS:
                    merged[-1] = Chunk(
                        content=prev.content + '\n' + chunk.content,
                        signature=prev.signature or chunk.signature,
                        file_path=prev.file_path,
                        start_line=prev.start_line,
                        end_line=chunk.end_line,
                        token_count=combined_tokens,
                        chunk_type=prev.chunk_type,
                        parent_signature=prev.parent_signature
                    )
                    continue

            merged.append(chunk)

        return merged

    @staticmethod
    def _is_logical_boundary(
        line: str,
        all_lines: List[str],
        index: int
    ) -> bool:
        """
        Determine if the current line is a good split point.

        Good split points:
        - Blank lines
        - Function/method definitions
        - Class definitions
        - Comment blocks
        - Decorator lines (split BEFORE the decorator)
        """
        stripped = line.strip()

        # Blank line = great split point
        if not stripped:
            return True

        # Function/method definition
        if re.match(r'^(async\s+)?(def |function |fn |func |pub fn )', stripped):
            return True

        # Class/struct/interface definition
        if re.match(r'^(export\s+)?(class |struct |interface |enum |trait )', stripped):
            return True

        # Decorator (split BEFORE)
        if stripped.startswith('@') or stripped.startswith('#['):
            return True

        # Block comment start
        if stripped.startswith('/*') or stripped.startswith('"""') or stripped.startswith("'''"):
            return True

        # Section comment (e.g., "// ──── Section ────")
        if re.match(r'^(//|#)\s*[=─━─\-]{4,}', stripped):
            return True

        return False

    def _count_tokens(self, text: str) -> int:
        """
        Fast approximate token count.

        For production, use tiktoken or the model's actual tokenizer.
        This approximation is sufficient for chunking decisions.

        Heuristic: ~1 token per 3.5 characters for code
        (code has more symbols and shorter words than prose).
        """
        if not text:
            return 0
        return max(1, int(len(text) / 3.5))

    # ── Placeholder methods (implementation depends on tree-sitter bindings) ──

    def _parse_ast(self, content: str, language: str):
        """Parse content into an AST using tree-sitter."""
        # Returns tree-sitter Tree object, or None if language not supported
        pass  # Implementation: tree_sitter.Parser().parse(content.encode())

    def _walk_ast_nodes(self, tree, file_path, content, language) -> List[Chunk]:
        """Walk AST and create chunks from top-level nodes."""
        pass  # Implementation: iterate tree.root_node.children

    def _separate_imports(self, chunks: List[Chunk]):
        """Separate import chunks from code chunks."""
        imports = [c for c in chunks if c.chunk_type == "imports"]
        code = [c for c in chunks if c.chunk_type != "imports"]
        import_chunk = imports[0] if imports else None
        return import_chunk, code

    def _prepend_imports(self, import_chunk: Chunk, target: Chunk) -> Chunk:
        """Prepend import block to a code chunk."""
        return Chunk(
            content=import_chunk.content + '\n\n' + target.content,
            signature=target.signature,
            file_path=target.file_path,
            start_line=import_chunk.start_line,
            end_line=target.end_line,
            token_count=import_chunk.token_count + target.token_count,
            chunk_type=target.chunk_type,
            parent_signature=target.parent_signature
        )

    def _signature_only_chunks(self, file_path, content, language) -> List[Chunk]:
        """For massive files, extract only signatures."""
        pass  # Implementation: walk AST, extract function/class signatures only

    def _fallback_line_chunking(self, file_path, content) -> List[Chunk]:
        """Line-based chunking when AST is unavailable."""
        lines = content.split('\n')
        chunks = []
        chunk_size = 50  # lines per chunk

        for i in range(0, len(lines), chunk_size - self.config.OVERLAP_LINES):
            chunk_lines = lines[i:i + chunk_size]
            chunk_content = '\n'.join(chunk_lines)
            chunks.append(Chunk(
                content=chunk_content,
                signature=None,
                file_path=file_path,
                start_line=i + 1,
                end_line=i + len(chunk_lines),
                token_count=self._count_tokens(chunk_content),
                chunk_type="block"
            ))

        return chunks

    def _extract_file_signature(self, content, language) -> Optional[str]:
        """Extract a file-level signature (e.g., module docstring, package declaration)."""
        pass
```

#### G.3.3 Chunking Threshold Summary Table

| Parameter | Value | Rationale |
|---|---|---|
| `MIN_CHUNK_TOKENS` | 30 | Below this, embeddings are too sparse to be discriminative |
| `TARGET_CHUNK_TOKENS` | 200 | Sweet spot for code embedding models (1 function ≈ 150-250 tokens) |
| `MAX_CHUNK_TOKENS` | 500 | Above this, embeddings become "blurry" (multiple concepts per vector) |
| `ABSOLUTE_MAX_TOKENS` | 800 | Emergency split — never exceed regardless of logical boundaries |
| `OVERLAP_LINES` | 3 | Enough to capture function signatures at chunk boundaries |
| `OVERLAP_TOKENS` | 40 | Token budget for overlap content |
| `SIGNATURE_ONLY_THRESHOLD` | 300 | When including chunks in LLM context, compress above this size |
| `MAX_CHUNKS_PER_FILE` | 50 | Safety cap to prevent index bloat from generated files |
| `MAX_FILE_TOKENS_FOR_FULL_INDEX` | 50,000 | ~200KB files get signature-only indexing |

---

### G.4 "Smart Context" Injection Logic

#### G.4.1 The Context Injection Pipeline

Every time the user sends a message, the Extension Host assembles a **context bundle** that is injected into the system prompt. The logic for what to include is not random — it follows a deterministic priority pipeline. `[L1/L2]`

```python
from dataclasses import dataclass, field
from typing import List, Dict, Optional, Set
from pathlib import Path
import time


@dataclass
class InjectionConfig:
    """
    Configuration for the Smart Context injection pipeline.
    These control what ambient context is included with each request.
    """

    # ── Recently Viewed Files ──
    max_recent_files: int = 10
    """
    Maximum number of recently viewed files to include in
    <open_and_recently_viewed_files>. Not just "last 10" —
    filtered by relevance (see selection logic below).
    """

    recent_file_window_minutes: float = 120.0
    """
    Only include files viewed within this time window.
    Default: 2 hours. Files older than this are unlikely to be
    relevant to the current task.
    """

    recent_file_min_view_seconds: float = 3.0
    """
    Minimum time the user spent looking at a file for it to count
    as "viewed". This filters out accidental tab switches.
    Threshold: 3 seconds of editor focus.
    """

    # ── Open Files ──
    include_all_open_tabs: bool = True
    """Include ALL currently open editor tabs (regardless of recency)."""

    max_open_tabs: int = 20
    """Safety cap on open tabs to include."""

    # ── Terminal Output ──
    terminal_output_max_lines: int = 100
    """Maximum lines of terminal output to include per terminal."""

    terminal_output_recency_seconds: float = 300.0
    """Only include terminal output from the last 5 minutes."""

    include_terminal_on_zero_exit: bool = False
    """
    Include terminal output for successful commands (exit 0)?
    Default: No. Successful command output is rarely needed unless
    the user explicitly references it.

    Terminal output IS included when:
    1. Exit code != 0 (error — likely relevant to debugging)
    2. Command is currently running (context for "what's happening")
    3. User's message references terminal/output/error keywords
    """

    include_terminal_on_error: bool = True
    """Always include terminal output when exit code != 0."""

    include_terminal_on_running: bool = True
    """Include output for currently running commands (dev servers, etc.)."""

    # ── Linter Diagnostics ──
    max_diagnostics: int = 30
    """Maximum number of linter errors/warnings to include."""

    diagnostics_severity_filter: str = "warning"
    """
    Minimum severity to include: "error", "warning", "info", "hint".
    Default: "warning" (include errors and warnings, skip info/hints).
    """

    diagnostics_scope: str = "open_files"
    """
    Which files to include diagnostics for:
    - "open_files": Only files currently open in the editor
    - "workspace": All files in the workspace (expensive, rarely used)
    - "modified": Only files modified in the current session
    """

    # ── Edit History ──
    edit_history_max_entries: int = 15
    """Maximum number of recent edits to include."""

    edit_history_window_minutes: float = 30.0
    """Only include edits from the last 30 minutes."""

    # ── Git Status ──
    include_git_status: bool = True
    """Include git branch, uncommitted changes count, etc."""

    include_git_diff_summary: bool = False
    """
    Include a summary of uncommitted changes.
    Disabled by default (can be large). Enabled when the user's
    message references git/commit/diff keywords.
    """


class SmartContextInjector:
    """
    Assembles the ambient context bundle for each Agent request.

    This runs in the Extension Host (client-side) before the request
    is sent to the Cursor server.
    """

    def __init__(self, config: InjectionConfig = InjectionConfig()):
        self.config = config

    def assemble_context(
        self,
        user_message: str,
        editor_state: 'EditorState',
        now: Optional[float] = None
    ) -> Dict[str, str]:
        """
        Assemble all ambient context blocks.

        Returns a dict of {block_name: block_content} that will be
        injected as XML tags in the system prompt.
        """
        now = now or time.time()
        context = {}

        # ── 1. User Info (always included) ──
        context['user_info'] = self._build_user_info(editor_state)

        # ── 2. Open & Recently Viewed Files ──
        context['open_and_recently_viewed_files'] = (
            self._build_file_list(editor_state, now)
        )

        # ── 3. Agent Skills (if configured) ──
        if editor_state.available_skills:
            context['agent_skills'] = self._build_skills_block(
                editor_state.available_skills
            )

        # ── 4. MCP Instructions (if servers configured) ──
        if editor_state.mcp_servers:
            context['mcp_instructions'] = self._build_mcp_block(
                editor_state.mcp_servers
            )

        # ── 5. Terminal State ──
        terminal_block = self._build_terminal_block(
            editor_state.terminals, user_message, now
        )
        if terminal_block:
            context['terminal_state'] = terminal_block

        # ── 6. Linter Diagnostics ──
        diagnostics_block = self._build_diagnostics_block(editor_state)
        if diagnostics_block:
            context['diagnostics'] = diagnostics_block

        # ── 7. Edit History ──
        edit_block = self._build_edit_history(editor_state, now)
        if edit_block:
            context['edit_history'] = edit_block

        return context

    # ────────────────────────────────────────────
    # File List Logic
    # ────────────────────────────────────────────

    def _build_file_list(
        self,
        editor_state: 'EditorState',
        now: float
    ) -> str:
        """
        Build the <open_and_recently_viewed_files> block.

        Selection logic (NOT just "last 10 files"):

        1. Start with ALL currently open tabs (always included)
        2. Add recently viewed files within the time window
        3. Filter: minimum view duration (skip accidental switches)
        4. Sort by: recency (most recent first)
        5. Cap at max_recent_files
        6. Enrich with cursor position and selection info
        """
        files = []

        # 1. Currently open tabs (always included)
        open_tabs = editor_state.open_tabs[:self.config.max_open_tabs]
        for tab in open_tabs:
            files.append({
                'path': tab.file_path,
                'language': tab.language,
                'is_active': tab.is_active,
                'cursor_line': tab.cursor_line,
                'cursor_col': tab.cursor_col,
                'selection': tab.selection,
                'source': 'open_tab',
                'last_focused': tab.last_focused_time
            })

        open_paths = {tab.file_path for tab in open_tabs}

        # 2. Recently viewed files (not currently open)
        cutoff_time = now - (self.config.recent_file_window_minutes * 60)

        for view in editor_state.recent_views:
            if view.file_path in open_paths:
                continue  # Already included as open tab
            if view.timestamp < cutoff_time:
                continue  # Too old
            if view.view_duration < self.config.recent_file_min_view_seconds:
                continue  # Accidental switch

            files.append({
                'path': view.file_path,
                'language': view.language,
                'is_active': False,
                'cursor_line': None,
                'cursor_col': None,
                'selection': None,
                'source': 'recently_viewed',
                'last_focused': view.timestamp
            })

        # 3. Sort: active file first, then open tabs, then by recency
        files.sort(key=lambda f: (
            -2 if f['is_active'] else          # Active file first
            -1 if f['source'] == 'open_tab' else  # Open tabs next
            0,                                  # Recent views last
            -(f['last_focused'] or 0)           # Then by recency
        ))

        # 4. Cap
        files = files[:self.config.max_recent_files]

        # 5. Format
        if not files:
            return "User currently doesn't have any open files in their IDE."

        lines = []
        for f in files:
            line = f"- {f['path']} ({f['language']})"
            if f['cursor_line']:
                line += f"\n  Cursor at line {f['cursor_line']}, column {f['cursor_col']}"
            if f['selection']:
                line += (f"\n  Selection: lines {f['selection']['start']}"
                        f"-{f['selection']['end']}")
            lines.append(line)

        result = '\n'.join(lines)
        result += ("\n\nNote: these files may or may not be relevant to the "
                  "current conversation. Use the read file tool if you need "
                  "to get the contents of some of them.")
        return result

    # ────────────────────────────────────────────
    # Terminal Output Logic
    # ────────────────────────────────────────────

    def _build_terminal_block(
        self,
        terminals: List['TerminalState'],
        user_message: str,
        now: float
    ) -> Optional[str]:
        """
        Build terminal context. Inclusion logic:

        Include terminal output when ANY of these conditions is true:
        1. The command's exit code is non-zero (error)
        2. The command is currently running
        3. The user's message contains terminal-related keywords
        4. The command finished within the last 60 seconds

        Do NOT include when:
        1. Command succeeded (exit 0) AND is older than 60s AND
           user message doesn't reference terminal
        """
        if not terminals:
            return None

        # Check if user message references terminal/error context
        terminal_keywords = {
            'error', 'fail', 'bug', 'crash', 'exception', 'stderr',
            'terminal', 'output', 'log', 'command', 'run', 'test',
            'build', 'compile', 'npm', 'pip', 'cargo', 'make',
            'debug', 'fix', 'broken', 'doesn\'t work', 'not working'
        }
        message_lower = user_message.lower()
        user_references_terminal = any(kw in message_lower for kw in terminal_keywords)

        included_terminals = []

        for terminal in terminals:
            should_include = False
            reason = ""

            # Condition 1: Non-zero exit code
            if (terminal.last_exit_code is not None and
                    terminal.last_exit_code != 0 and
                    self.config.include_terminal_on_error):
                should_include = True
                reason = "error exit code"

            # Condition 2: Currently running
            elif (terminal.is_running and
                  self.config.include_terminal_on_running):
                should_include = True
                reason = "currently running"

            # Condition 3: User references terminal
            elif user_references_terminal:
                should_include = True
                reason = "user referenced terminal"

            # Condition 4: Very recent successful command
            elif (terminal.last_command_time and
                  now - terminal.last_command_time < 60):
                should_include = True
                reason = "recent command"

            if should_include:
                # Truncate output to max lines
                output_lines = terminal.output.split('\n')
                if len(output_lines) > self.config.terminal_output_max_lines:
                    # Keep first 10 lines (header) and last N lines (recent output)
                    header = output_lines[:10]
                    tail_count = self.config.terminal_output_max_lines - 10
                    tail = output_lines[-tail_count:]
                    truncated_output = '\n'.join(
                        header +
                        [f"... ({len(output_lines) - self.config.terminal_output_max_lines} lines truncated) ..."] +
                        tail
                    )
                else:
                    truncated_output = terminal.output

                included_terminals.append({
                    'id': terminal.id,
                    'cwd': terminal.cwd,
                    'last_command': terminal.last_command,
                    'exit_code': terminal.last_exit_code,
                    'is_running': terminal.is_running,
                    'output': truncated_output,
                    'reason': reason
                })

        if not included_terminals:
            return None

        blocks = []
        for t in included_terminals:
            status = "RUNNING" if t['is_running'] else f"exit {t['exit_code']}"
            blocks.append(
                f"Terminal {t['id']} (cwd: {t['cwd']}) [{status}]:\n"
                f"$ {t['last_command']}\n"
                f"{t['output']}"
            )

        return '\n\n---\n\n'.join(blocks)

    # ────────────────────────────────────────────
    # Diagnostics Logic
    # ────────────────────────────────────────────

    def _build_diagnostics_block(
        self,
        editor_state: 'EditorState'
    ) -> Optional[str]:
        """
        Build linter diagnostics context.

        Inclusion logic:
        1. Collect diagnostics from open files (or scope per config)
        2. Filter by severity threshold
        3. Sort: errors first, then warnings; within severity, by file
        4. Cap at max_diagnostics
        """
        severity_order = {"error": 0, "warning": 1, "info": 2, "hint": 3}
        min_severity = severity_order.get(self.config.diagnostics_severity_filter, 1)

        # Collect diagnostics
        all_diagnostics = []
        scope_files = set()

        if self.config.diagnostics_scope == "open_files":
            scope_files = {tab.file_path for tab in editor_state.open_tabs}
        elif self.config.diagnostics_scope == "modified":
            scope_files = editor_state.modified_files

        for diag in editor_state.diagnostics:
            # Scope filter
            if scope_files and diag.file_path not in scope_files:
                continue
            # Severity filter
            if severity_order.get(diag.severity, 3) > min_severity:
                continue
            all_diagnostics.append(diag)

        if not all_diagnostics:
            return None

        # Sort and cap
        all_diagnostics.sort(key=lambda d: (
            severity_order.get(d.severity, 3),
            d.file_path,
            d.line
        ))
        all_diagnostics = all_diagnostics[:self.config.max_diagnostics]

        # Format
        lines = []
        current_file = None
        for diag in all_diagnostics:
            if diag.file_path != current_file:
                current_file = diag.file_path
                lines.append(f"\n{current_file}:")
            lines.append(
                f"  Line {diag.line}:{diag.column} [{diag.severity}] "
                f"{diag.message} ({diag.source})"
            )

        return '\n'.join(lines).strip()

    # ────────────────────────────────────────────
    # Edit History Logic
    # ────────────────────────────────────────────

    def _build_edit_history(
        self,
        editor_state: 'EditorState',
        now: float
    ) -> Optional[str]:
        """
        Build recent edit history context.

        This helps the agent understand what the user has been doing
        BEFORE asking for help, reducing the need for exploration.
        """
        cutoff = now - (self.config.edit_history_window_minutes * 60)

        recent_edits = [
            e for e in editor_state.edit_history
            if e.timestamp > cutoff
        ]

        if not recent_edits:
            return None

        # Sort by recency, cap
        recent_edits.sort(key=lambda e: e.timestamp, reverse=True)
        recent_edits = recent_edits[:self.config.edit_history_max_entries]

        lines = []
        for edit in recent_edits:
            ago_seconds = int(now - edit.timestamp)
            if ago_seconds < 60:
                ago_str = f"{ago_seconds}s ago"
            elif ago_seconds < 3600:
                ago_str = f"{ago_seconds // 60}m ago"
            else:
                ago_str = f"{ago_seconds // 3600}h ago"

            lines.append(
                f"- {edit.file_path} ({ago_str}): "
                f"edited lines {edit.range_start}-{edit.range_end}"
            )

        return '\n'.join(lines)

    def _build_user_info(self, editor_state: 'EditorState') -> str:
        """Build the <user_info> block."""
        return (
            f"OS Version: {editor_state.os_version}\n"
            f"Shell: {editor_state.shell_type}\n"
            f"Workspace Path: {editor_state.workspace_path}\n"
            f"Is directory a git repo: {editor_state.is_git_repo}\n"
            f"Today's date: {editor_state.current_date}\n"
            f"Terminals folder: {editor_state.terminals_folder}"
        )

    def _build_skills_block(self, skills: List) -> str:
        """Build the <agent_skills> block."""
        pass  # Format each skill with fullPath and description

    def _build_mcp_block(self, servers: List) -> str:
        """Build the <mcp_instructions> block."""
        pass  # Format each MCP server with its instructions
```

#### G.4.2 Smart Context Decision Matrix

| Context Type | Inclusion Condition | Max Size | Eviction Priority |
|---|---|---|---|
| `<user_info>` | **Always** | ~100 tokens | Never evicted |
| `<open_and_recently_viewed_files>` | **Always** | ~500 tokens (20 files) | Never evicted |
| `<agent_skills>` | Skills directory exists | ~300 tokens | Never evicted |
| `<mcp_instructions>` | MCP servers configured | ~800 tokens | Never evicted |
| Terminal output | Non-zero exit OR running OR user references OR < 60s old | 100 lines/terminal | Evicted after 5 min |
| Linter diagnostics | Errors/warnings exist in open files | 30 diagnostics | Refreshed per request |
| Edit history | Edits within last 30 min | 15 entries | Refreshed per request |
| Git status | Is a git repo | ~50 tokens | Never evicted |
| `<system_reminder>` | Non-agent mode active | ~500 tokens | Never evicted (mode-defining) |

#### G.4.3 Terminal Inclusion Decision Tree

```mermaid
graph TD
    TermCheck["Terminal Exists?"]
    TermCheck -->|"No"| NoInclude["Don't Include"]
    TermCheck -->|"Yes"| ExitCheck{"Exit Code != 0?"}

    ExitCheck -->|"Yes"| IncludeError["INCLUDE\n(error context)"]
    ExitCheck -->|"No / null"| RunningCheck{"Command\nRunning?"}

    RunningCheck -->|"Yes"| IncludeRunning["INCLUDE\n(running process)"]
    RunningCheck -->|"No"| KeywordCheck{"User message\nreferences terminal?"}

    KeywordCheck -->|"Yes"| IncludeKeyword["INCLUDE\n(user referenced)"]
    KeywordCheck -->|"No"| RecencyCheck{"Command finished\n< 60s ago?"}

    RecencyCheck -->|"Yes"| IncludeRecent["INCLUDE\n(very recent)"]
    RecencyCheck -->|"No"| NoInclude2["Don't Include\n(stale success)"]
```

---

### G.5 Parameter Tuning Playbook

For engineers deploying this system with different models or codebases, here is a tuning guide:

#### G.5.1 When to Adjust Ranking Weights

| Symptom | Parameter to Tune | Direction |
|---|---|---|
| Search returns semantically wrong but keyword-matching code | Increase `w_dense`, decrease `w_sparse` | +dense, -sparse |
| Search misses exact symbol matches (class names, function names) | Increase `w_sparse`, decrease `w_dense` | -dense, +sparse |
| Currently open files not appearing in results | Increase `boost_currently_open` | +open boost |
| Too many results from node_modules/vendor | Decrease `penalty_vendor` (make it lower) | Harsher vendor penalty |
| Test files dominating results for implementation queries | Decrease `penalty_test_file` | Harsher test penalty |
| Old files from weeks ago ranking too high | Decrease `recency_halflife_hours` | Faster recency decay |
| Recently committed changes not appearing | Increase `boost_recently_committed` | +commit boost |

#### G.5.2 When to Adjust Chunking Parameters

| Symptom | Parameter to Tune | Direction |
|---|---|---|
| Retrieval returns large irrelevant functions | Decrease `MAX_CHUNK_TOKENS` (e.g., 400 → 300) | Smaller chunks |
| Retrieval misses context (returns fragment without enough info) | Increase `OVERLAP_LINES` or `TARGET_CHUNK_TOKENS` | More overlap / larger chunks |
| Index is very large (storage concerns) | Increase `MIN_CHUNK_TOKENS`, decrease `MAX_CHUNKS_PER_FILE` | Fewer, larger chunks |
| Small utility functions not found | Decrease `MIN_CHUNK_TOKENS` (e.g., 30 → 15) | Index smaller units |
| Chunk boundary splits a function signature from its body | Increase `OVERLAP_LINES` (e.g., 3 → 5) | More boundary context |

#### G.5.3 When to Adjust Context Budget

| Symptom | Parameter to Tune | Direction |
|---|---|---|
| Agent "forgets" instructions from early in conversation | Increase `pct_conversation_history` | More history budget |
| Agent retrieves wrong code despite good search | Increase `pct_rag_context` | More RAG budget |
| Responses are cut off or incomplete | Increase `response_reservation` | More output budget |
| Long tool outputs filling context | Decrease `pct_tool_results_buffer` or enable aggressive summarization | Less tool result budget |

---

*End of Document*

*This whitepaper represents our best understanding of the Cursor Agent architecture as of February 2026. Evidence classes [L1], [L2], and [L3] indicate the confidence level of each claim. Internal architecture may evolve; always refer to the live system prompt for the most current behavior.*
