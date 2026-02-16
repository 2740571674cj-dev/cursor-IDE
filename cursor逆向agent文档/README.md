# OpenCursor: The Unofficial Agent Architecture Reference

> A reverse-engineered technical specification of the Cursor AI IDE's internal Agent architecture, prompt engineering, RAG pipeline, and code generation mechanisms.

**Evidence-graded** -- every claim is tagged `[L1]` (direct observation), `[L2]` (behavioral analysis), or `[L3]` (architecture inference) so you know exactly what is verified versus extrapolated.

---

## Manifest

| File | Size | Description |
|---|---|---|
| [`cursor_internal_architecture_v2.md`](cursor_internal_architecture_v2.md) | ~260 KB | **The Whitepaper.** 7,000+ line technical specification covering 9 chapters and 7 appendices. Contains every observable system prompt block, all 19 tool JSON schemas, Mermaid architecture diagrams, and production-grade pseudocode for core subsystems. |
| [`generate_cursor_prompt.py`](generate_cursor_prompt.py) | ~55 KB | **The Prompt Assembler.** Standalone Python script that reconstructs the full Cursor Agent system prompt from its constituent layers. Supports all 4 interaction modes (Agent, Plan, Ask, Debug). Zero dependencies beyond Python 3.8+ stdlib. |
| `cursor_system_prompt_dump.txt` | ~29 KB | Pre-generated dump of the complete Agent-mode system prompt. Ready to inspect or paste into any LLM API. |
| `cursor_system_prompt_plan_mode.txt` | ~30 KB | Pre-generated dump of the Plan-mode system prompt, including the `<system_reminder>` override block that enforces read-only behavior. |

---

## Usage Guide

### Generating the System Prompt

```bash
# Generate the default Agent-mode prompt
python generate_cursor_prompt.py

# Generate for a specific mode
python generate_cursor_prompt.py --mode plan
python generate_cursor_prompt.py --mode ask
python generate_cursor_prompt.py --mode debug

# Use a different model identity
python generate_cursor_prompt.py --model gpt-4o

# Custom output file
python generate_cursor_prompt.py --output my_prompt.txt

# Exclude tool schemas (for a leaner prompt)
python generate_cursor_prompt.py --no-tools

# View token budget allocation
python generate_cursor_prompt.py --stats
```

### Using the Prompt with Other LLMs

**With the OpenAI API:**

```python
import openai

# Read the generated prompt
with open("cursor_system_prompt_dump.txt") as f:
    system_prompt = f.read()

client = openai.OpenAI()
response = client.chat.completions.create(
    model="gpt-4o",
    messages=[
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "Refactor the database module to use connection pooling."}
    ],
    # In production, also pass the tool schemas from TOOL_DEFINITIONS
    # via the tools= parameter for actual tool-call support
)
```

**With the Anthropic API:**

```python
import anthropic

with open("cursor_system_prompt_dump.txt") as f:
    system_prompt = f.read()

client = anthropic.Anthropic()
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    system=system_prompt,
    max_tokens=8192,
    messages=[
        {"role": "user", "content": "Add authentication middleware to all API routes."}
    ]
)
```

**Important**: The generated prompt is the *text* system prompt only. For full Cursor-like behavior, you also need to register the 19 tool definitions (available as `TOOL_DEFINITIONS` in the script) via your LLM provider's tool/function-calling API, and implement the tool execution backends (file I/O, shell, search).

---

## Key Findings

### 1. The Shadow Workspace Protocol (Ch. 1.2, Appendix F.3)

Cursor does not write edits directly to disk. All file mutations are buffered in a `ShadowWorkspace` -- an in-memory virtual file state overlay. The agent's `Read` calls see its own prior edits (virtual view), while the real filesystem remains untouched until the user clicks "Accept." The `StrReplace` tool's `old_string` parameter acts as an **optimistic lock**: if the file changed externally, the exact match fails safely rather than corrupting unrelated code. Appendix F.3 provides a full 350-line `ShadowWorkspace` class with edit stacking, line-number shift translation, rollback, and conflict detection.

### 2. The Hybrid RAG Scoring Formula (Ch. 2, Appendix G.1)

Retrieval uses a dual-path architecture: dense embeddings (`SemanticSearch`) for meaning-based queries and sparse ripgrep (`Grep`) for exact symbol lookup. The system prompt explicitly routes query types to the appropriate backend. The re-ranking formula fuses normalized scores with calibrated weights (`w_dense=0.45, w_sparse=0.25, w_cross_encoder=0.30`), applies multiplicative boosts for open files (+35%), direct imports (+25%), and recency (exponential decay, 4-hour half-life), and applies penalties for vendor directories (-50%), generated files (-60%), and path depth (-8% per level beyond 4). MMR diversity selection with `lambda=0.70` prevents any single file from dominating the context. Appendix G.1 provides the complete `calculate_relevance_score()` function with all 15+ tunable parameters.

### 3. The Multi-Strategy StrReplace Engine (Ch. 4.1, Appendix F.1)

The `StrReplace` tool appears to do "exact string matching" but is backed by a **5-level strategy cascade**: exact match, CRLF/LF normalization, trailing whitespace trimming, indentation normalization, and collapsed whitespace. Each level preserves a mapping from normalized offsets back to original file positions, ensuring replacements land in the correct location regardless of which normalization was needed. The cascade handles the real-world gap between what the LLM generates (often with subtly different whitespace) and what exists on disk -- without ever doing unsafe fuzzy patching. If all strategies fail, the error is returned to the LLM, which re-reads the file and retries.

---

## Document Structure

```
cursor_internal_architecture_v2.md
├── Chapter 0:  Executive Architecture Overview (system topology, request lifecycle)
├── Chapter 1:  Core Agent Orchestration (intent router, shadow workspace, agentic loop)
├── Chapter 2:  Advanced RAG Strategy (hybrid search, reranking, incremental indexing)
├── Chapter 3:  System Prompt Deconstruction (all XML blocks, all 19 tool schemas, safety rails)
├── Chapter 4:  Code Generation & Fast Apply (diff strategy, speculative decoding, Copilot++)
├── Chapter 5:  Context Window Budget & Pruning (AST compression, rolling buffer, token allocation)
├── Chapter 6:  Error Correction & Terminal Loop (auto-debug workflow, reflection prompts)
├── Chapter 7:  Subagent Architecture (types, lifecycle, browser automation, parallelism)
├── Chapter 8:  Communication Schemas (JSON schemas for all internal data structures)
├── Appendix A: Glossary of Internal Terms
├── Appendix B: Model Routing Table (fast, alpha, beta, gamma tiers)
├── Appendix C: Behavioral Heuristics & Undocumented Patterns
├── Appendix D: Mode Switch Decision Matrix
├── Appendix E: Complete Prompt Assembly Pseudocode
├── Appendix F: Core Implementation Blueprints (StrReplace engine, Fast Apply prompt, ShadowWorkspace)
└── Appendix G: RAG & Context Parameter Tuning (ranking weights, eviction policy, chunking thresholds)
```

---

## Disclaimer

This is an **independent reverse-engineering research artifact**. It is not affiliated with, endorsed by, or sourced from Cursor, Inc. or Anysphere, Inc.

The contents were derived from:
- Direct observation of the system prompt visible to the AI agent during normal operation (`[L1]`)
- Behavioral analysis of the agent's runtime patterns (`[L2]`)
- Architecture inference based on state-of-the-art techniques in the field (`[L3]`)

No proprietary source code was accessed, decompiled, or exfiltrated. All implementation pseudocode is original work written to reproduce the *observable behavior* of the system.

This material is intended for educational and research purposes. Use it to understand how modern AI-powered IDEs work, to build your own, or to contribute to the open-source ecosystem.

---

*Generated February 2026.*
