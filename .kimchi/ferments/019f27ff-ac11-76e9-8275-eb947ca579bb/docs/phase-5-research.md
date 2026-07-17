# Phase 5 Research Note: Memory + Model Routing

**Date:** 2026-07-03  
**Horizon:** July 2026  
**Scope:** Long-term agent memory (gap 8) and multi-provider model routing with cost telemetry (gap 9).

## 1. Agent Memory Patterns in 2026

Production agents rely on a **two-tier memory model**:

1. **Working memory** — in-context facts, recent tool outputs, and conversation history within the active session.
2. **Long-term memory** — facts, preferences, and relationships that survive across sessions.

The dominant long-term memory architecture is a **knowledge graph** (triples of entities, relations, and observations) rather than a flat vector store. A graph captures structured, editable, and recallable facts such as:

- `user` --prefers--> `dark mode`
- `project/foo` --uses--> `vitest`
- ` rejected-edit` --on--> `src/lib/coding/tools.ts`

Graph memory enables:
- Exact lookup by entity/relation.
- Traversal across related facts.
- Easy deletion or correction of individual facts.
- Compact context injection via `memory_recall(query)`.

### Key references

- Mem0 and Zep maintain per-user and per-project knowledge graphs.
- Claude Code's `.claude.md` and Cursor's `.cursorrules` are project-specific memory files.
- Aider's `CONVENTIONS.md` acts as repo-scoped memory.
- OpenLLM already has a simple memory module; Phase 5 should upgrade it to a graph + global profile store.

## 2. MemoryStore Design

Recommended interface:

```ts
interface MemoryStore {
  // Per-repo knowledge graph
  addObservation(entity: string, relation: string, observation: string, tags?: string[]): Promise<void>;
  recall(query: string, limit?: number): Promise<MemoryFact[]>;
  forget(filters: Partial<MemoryFact>): Promise<number>;

  // Global user profile
  setProfile(key: string, value: unknown): Promise<void>;
  getProfile(key: string): Promise<unknown>;
}
```

Storage options:
- **JSON file** on disk (`~/.openllm/memory.json`) for local-first apps.
- **SQLite** for larger graphs.
- **Vector + keyword index** on observations for fuzzy recall.

For OpenLLM, a JSON-backed graph is sufficient for Phase 5. The store should:
- Load lazily.
- Persist after each write.
- Be keyed by `workspaceRoot` for project-specific facts and by a global key for user profile.

## 3. Memory Tools

Expose three tools to the agent:

- `memory_store(entity, relation, observation, tags?)` — adds a fact.
- `memory_recall(query)` — returns relevant facts.
- `memory_forget(entity?, relation?, observation?)` — removes matching facts.

These tools are wired into `tools.ts` and invoked by the `ToolExecutor`. Because memory content enters the context, it must be redacted by the safety module if it contains secrets.

## 4. Model Routing Patterns

Frontier agents route requests across providers based on:

1. **Capability matching** — e.g. coding tasks → Claude Sonnet, cheap summarization → local model.
2. **Latency** — streaming endpoints preferred for chat.
3. **Cost** — cheaper model for simple tasks.
4. **Reliability** — fallback on provider failure.
5. **User preference** — default provider/model.

A production `ModelRouter` has:

```ts
interface ModelRouter {
  registerProvider(name: string, provider: Provider): void;
  route(request: RouteRequest): Promise<RouteResult>; // chosen model + provider
  complete(request: CompletionRequest): Promise<CompletionResult>; // route + call + telemetry
}
```

Routing strategies include:
- `static` — always use configured model.
- `capability` — choose model by task tags.
- `cost` — minimize estimated cost.
- `fallback` — retry next provider on failure.

## 5. Cost Telemetry

Each routed call records:
- Provider/model name.
- Input/output tokens.
- Estimated cost in USD.
- Latency.
- Success/failure.

Telemetry is aggregated per session and persisted to a lightweight log file. The router uses recent failure rates to avoid unhealthy providers.

## 6. Recommended Architecture for OpenLLM

```
src/lib/coding/memoryStore.ts
├── MemoryStore class (per-repo graph + global profile)
├── JSON file persistence
└── recall via exact/keyword search

src/lib/coding/modelRouter.ts
├── Provider registry
├── Routing strategies
├── Fallback loop
└── Cost telemetry

src/lib/coding/tools.ts
├── memory_store, memory_recall, memory_forget definitions
└── model_select tool
```

## 7. Implementation Gotchas

- Memory facts should not grow unbounded; cap per repo and global profile.
- Model routing must not leak API keys into telemetry.
- Telemetry should be optional and disabled when no provider is configured.
- Routing decisions should be explainable (return chosen model + reason).

## 8. References

- Mem0 memory platform: https://docs.mem0.ai/
- Zep memory: https://www.getzep.com/
- Anthropic model routing: https://docs.anthropic.com/en/api/routing
- LiteLLM router: https://docs.litellm.ai/docs/routing
- OpenRouter model routing: https://openrouter.ai/docs
