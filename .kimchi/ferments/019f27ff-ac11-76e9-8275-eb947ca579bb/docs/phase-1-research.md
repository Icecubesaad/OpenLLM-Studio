# Phase 1 Research Note: Code Graph, Hybrid Index, and Atomic Edits

**Date:** 2026-07-03  
**Horizon:** July 2026  
**Scope:** Deep-dive reference for the three Phase 1 pillars — code-graph construction, hybrid codebase retrieval, and atomic multi-file editing.  
**Method:** Synthesis of established frontier-agent patterns, official documentation, and open-source reference implementations. Live web verification was not available in this environment; citations point to stable primary sources where possible.

---

## 1. Code-Graph Construction for AI Coding Agents

### 1.1 Why a code graph matters
Frontier coding agents (Claude Code, Codex CLI, Cursor, Aider, Codeium) do not rely on keyword search alone. They parse the repository into a structured graph whose nodes are symbols (functions, classes, interfaces, types, variables) and whose edges are relationships (calls, imports, inheritance, implements, contains). This enables:

- **Go-to-definition / find-references** across files.
- **Call-graph traversal** for "what breaks if I change X?"
- **Type-hierarchy and interface-implementation discovery**.
- **Blast-radius analysis** before risky refactors.

### 1.2 Core building blocks

| Layer | Role | Recommended tools |
|-------|------|-------------------|
| Parser | Language-agnostic AST extraction | [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) |
| Semantic protocol | Cross-repo / cross-language symbol indexing | [SCIP](https://github.com/sourcegraph/scip), [LSIF](https://microsoft.github.io/language-server-protocol/specifications/lsif/0.6.0/specification/) |
| LSP fallback | Rich language-specific intelligence | Existing LSP server, `typescript-language-server`, `rust-analyzer`, `pylsp`, etc. |
| Graph store | Query symbol relationships | In-memory adjacency list, SQLite, or graph DB |

### 1.3 Tree-sitter
Tree-sitter is the de-facto incremental parser for AI coding tools.

- **Incremental parsing:** updates the AST as the user types, so the graph stays fresh.
- **Language coverage:** 50+ grammars; custom grammars can be added.
- **Query API:** tree queries let you extract symbols, calls, and imports declaratively.
- **Bindings:** native Node.js / Rust / Python / Go bindings exist; in a Tauri + TypeScript project, use the Node.js bindings in the backend process or compile a Rust graph service.

Key resources:
- Tree-sitter docs: https://tree-sitter.github.io/tree-sitter/
- Tree-sitter query syntax: https://tree-sitter.github.io/tree-sitter/using-parsers#query-syntax

### 1.4 SCIP and LSIF
SCIP (Sourcegraph Code Intelligence Protocol) is a typed, compact successor to LSIF designed for fast indexing and cross-repo navigation.

- **SCIP index files** are protobuf-encoded and can be produced by language-specific indexers (e.g., `scip-typescript`, `scip-python`, `scip-java`).
- **Relationship kinds:** `Unspecified`, `References`, `Defines`, `TypeDefinition`, `Implements`, `Overrides`, `Usage`, etc.
- **Advantage over raw Tree-sitter:** resolves symbols across modules, handles aliases/renames, and encodes type information where the language indexer supports it.
- **LSIF** is the Microsoft standard; use it when a language has no SCIP indexer yet.

Key resources:
- SCIP spec & schema: https://github.com/sourcegraph/scip
- LSIF spec: https://microsoft.github.io/language-server-protocol/specifications/lsif/0.6.0/specification/

### 1.5 Recommended architecture
```
RepoWatcher ──► FileChangeEvent ──► ParserPool (Tree-sitter / SCIP indexer)
                                      │
                                      ▼
                              SymbolGraph (in-memory + SQLite cache)
                                      │
                              ┌───────┴───────┐
                              ▼               ▼
                        Graph queries     Blast-radius analyzer
                        (callers/callees) (BFS/DFS over changed symbols)
```

- **Event-driven incremental updates:** on file save, re-parse only the changed file and patch the graph.
- **Snapshot versioning:** tag graph states per git commit so queries can be run against historical states.
- **Hybrid fallback:** if SCIP is unavailable for a language, fall back to Tree-sitter + regex import extraction.

### 1.6 Implementation gotchas
1. **Multi-language monorepos.** One parser per language; normalize symbol IDs (e.g., `lang:module_path:name`) so edges can cross languages.
2. **Dynamic languages.** JavaScript/Python call-graphs are incomplete because of dynamic dispatch; combine static graph edges with runtime/test-coverage traces when available.
3. **Stale graph.** Incremental updates can drift; rebuild from scratch on branch switches or large refactors, and validate by sampling.
4. **Memory pressure.** Large repos (100k+ symbols) need an on-disk graph store; SQLite with adjacency tables is usually sufficient.
5. **Symbol identity.** Use a stable scheme (file path + byte range + qualified name) rather than display names, which collide across modules.

### 1.7 Blast-radius analysis
Given a set of changed symbols, compute the forward/backward closure:

- **Backward closure (callers):** what depends on me? Needed for impact assessment.
- **Forward closure (callees):** what do I depend on? Needed to understand required changes.
- **Type closure:** include implementers of changed interfaces and overrides of changed methods.

Recommended algorithm: BFS from seed symbols with relationship filters, capped by depth and file count, returning ranked files.

---

## 2. Hybrid Codebase Retrieval

### 2.1 The case for hybrid retrieval
Dense embeddings capture semantic meaning but miss exact identifiers, rare tokens, and short symbolic names. BM25 captures exact lexical matches but misses paraphrases. Graph edges capture structural context. Modern agents combine all three and rerank.

### 2.2 Retrieval stack

| Stage | Purpose | Typical tools |
|-------|---------|---------------|
| Sparse lexical | Exact / keyword match | BM25 (Lucene, `ripgrep` + scoring, `sqlite-fts5`, `tantivy`) |
| Dense semantic | Paraphrase / intent match | `sentence-transformers`, OpenAI `text-embedding-3`, Cohere, Voyage, Ollama embeddings |
| Graph context | Structural neighbors | SymbolGraph edges |
| Git trajectory | Recency, churn, ownership | `git log`, `git blame`, custom churn scorer |
| Reranker | Reorder top-k | Cross-encoder (`ms-marco-MiniLM-L-6-v2`), ColBERT, Jina Reranker, Cohere Rerank |

### 2.3 BM25
- Use an off-the-shelf implementation unless you have special requirements.
- Tokenize code with a code-aware splitter (camelCase, snake_case, punctuation).
- Index file-level chunks; keep line-range metadata so retrieved chunks can be mapped back to source.

Tools:
- `ripgrep` for fast candidate filtering: https://github.com/BurntSushi/ripgrep
- `tantivy` Rust full-text engine: https://github.com/quickwit-oss/tantivy
- SQLite FTS5: https://sqlite.org/fts5.html

### 2.4 Dense embeddings
- **Embedding models for code:** `jina-embeddings-v3`, `BAAI/bge-large-en-v1.5`, `voyage-code-3`, OpenAI `text-embedding-3-large`.
- **Chunking strategy:** prefer function/class-level chunks over fixed token windows; include surrounding docstrings/comments.
- **Vector stores:**
  - Local/SQLite: `sqlite-vec` (lightweight, no extra service).
  - Dedicated: Qdrant, Weaviate, pgvector, LanceDB.

In a Tauri app, `sqlite-vec` or an in-process vector store avoids a separate service.

### 2.5 Fusion: BM25 + dense + graph
Reciprocal Rank Fusion (RRF) is the standard way to combine ranked lists without calibrating scores:

```
RRF_score(d) = Σ 1 / (k + rank_i(d))
```

where `k` is a constant (commonly 60) and `rank_i(d)` is the rank of document `d` in list `i`.

Recommended fusion inputs:
1. BM25 top-100
2. Dense embedding top-100
3. Graph-neighbor top-50 (symbols related to query terms)
4. Git-trajectory top-50 (recently touched or often-edited files)

### 2.6 Cross-encoder reranking
A cross-encoder takes query + document together and outputs a relevance score. It is slower than bi-encoders, so only rerank the top 50–100 candidates.

- `cross-encoder/ms-marco-MiniLM-L-6-v2` is a common default.
- For code, fine-tuned rerankers (Jina Reranker, Cohere Rerank) often outperform generic models.
- Local execution via ONNX Runtime or Transformers.js keeps latency acceptable.

### 2.7 Git trajectory signals
Git history improves ranking in two ways:

- **Recency bias:** files touched in recent commits are more likely relevant to the current task.
- **Churn / ownership:** frequently modified files are "hotspots"; authorship hints at expertise.

Implementation: pre-compute per-file scores from `git log --numstat` and blend them into the fusion score with a small weight.

### 2.8 Recommended architecture
```
User query
    │
    ├──► Query rewriter (expand symbols, add synonyms)
    │
    ├──► BM25 index ──┐
    ├──► Vector store ─┤──► RRF fusion ──► Cross-encoder reranker ──► Final top-k
    ├──► SymbolGraph ──┤
    └──► Git scores ───┘
```

- Incremental indexing on file save.
- Persist BM25 posting lists, embedding vectors, and file metadata in SQLite/Qdrant.
- Expose a single `search(query, topK)` tool to the agent.

### 2.9 Implementation gotchas
1. **Chunk overlap.** Use sliding windows or AST-aware boundaries; code references often span chunk edges.
2. **Identifier tokenization.** Standard tokenizers split `userService.getUser` poorly; normalize identifiers before indexing.
3. **Embedding staleness.** Update embeddings incrementally; queue changed files to avoid blocking the UI.
4. **Reranker context length.** Cross-encoders have short limits; truncate code chunks to fit.
5. **Evaluation.** Build a small labeled query set and compute NDCG@5 / recall@k before trusting the index.
6. **Cold start.** On first open, index in the background and show a progress indicator.

---

## 3. Atomic Multi-File Editing / Transactions / Rollback

### 3.1 The problem
Agents that write files one at a time can leave the repo in an inconsistent state if a later step fails. Production agents apply multi-file changes transactionally: prepare all outputs, validate preconditions, commit atomically, and roll back on failure.

### 3.2 Key patterns

| Pattern | Description | Example references |
|---------|-------------|-------------------|
| Two-phase apply | Stage edits in temp copies, validate, then commit | Mandu transactions, database transactions |
| Optimistic concurrency | Precondition checks detect if source files changed mid-edit | `If-Match` / content-hash gating |
| Content-addressed snapshots | Store pre-edit file contents by hash for instant rollback | Git blobs, content-addressable store |
| CRDT / patch theory | Convergent multi-agent edits | Atomic, Writ |
| Idempotent replay | Edits are described as patches that can be re-applied | Unified diff, structured edit descriptors |

### 3.3 Transaction lifecycle
```
BEGIN tx
  FOR each target file:
    READ current content
    CHECK precondition (hash/etag/version matches)
    WRITE staged copy to .agent-staging/{tx}/{path}
  RUN validation (tsc, lint, tests)
  IF validation passes:
    COMMIT: atomically move staged copies to workspace
  ELSE:
    ROLLBACK: discard staged copies, restore original snapshots
END tx
```

### 3.4 Recommended architecture
```
ChangeTransaction
├── begin()
├── stageEdit(filePath, newContent, expectedHash)
├── validate()          // run tsc / lint / tests on staged copies
├── commit()
└── rollback()

CheckpointStore
├── snapshot(sessionId, filePaths)  // content-addressed snapshots
├── restore(sessionId)
└── diff(sessionId, filePath)
```

### 3.5 Conflict detection
- Store the original hash of each file when it is first read by the agent.
- Before commit, re-read the file and compare hashes.
- If the file changed externally, abort the transaction and surface the conflict.

### 3.6 Rollback
- Keep content-addressed snapshots of every file touched in a transaction.
- On rollback, restore the snapshot for each file.
- Snapshots can be pruned after the session ends or after a successful user-approved commit.

### 3.7 Integration with existing `PendingEditsList`
The OpenLLM frontend already has a `PendingEditsList` component. The transaction layer should:

- Feed pending edits into `ChangeTransaction`.
- Show validation status in the UI.
- Allow the user to accept/reject the whole transaction, not individual files.
- On reject, restore pre-edit state exactly.

### 3.8 Implementation gotchas
1. **Filesystem atomicity.** Use atomic `rename` (or `MoveFileEx` on Windows) for commit; avoid partial writes.
2. **Binary files.** Include binary files in snapshots; do not diff them textually.
3. **Directory creation/removal.** Edits may create or delete directories; track these as part of the transaction.
4. **Symlinks and permissions.** Preserve file metadata when staging and committing.
5. **Validation cost.** Running full tests on every transaction can be slow; start with `tsc --noEmit` + lint, then run tests on request.
6. **Nested transactions.** Avoid them; use a single flat transaction per agent turn unless you have a proven need.
7. **Disk usage.** Prune old snapshots aggressively; deduplicate by content hash.
8. **Concurrency with user edits.** Always detect external file changes; never silently overwrite user work.

---

## 4. Tooling & Library Cheat Sheet

| Concern | Recommended libraries |
|---------|----------------------|
| Parsing | `tree-sitter`, `web-tree-sitter`, `tree-sitter-typescript`, `@tree-sitter/cli` |
| Semantic indexing | `scip-typescript`, `scip-python`, `scip-java`, LSIF indexers |
| Lexical search | `ripgrep`, `tantivy`, SQLite FTS5 |
| Embeddings | `sentence-transformers`, OpenAI embeddings, `@xenova/transformers` |
| Vector store | `sqlite-vec`, Qdrant, LanceDB, pgvector |
| Reranking | `cross-encoder/ms-marco-*`, Jina Reranker, ColBERT |
| Fusion | Reciprocal Rank Fusion (RRF) |
| Git | `simple-git`, `isomorphic-git`, or direct `git` CLI |
| Transactions | Custom `ChangeTransaction` class backed by content-addressed snapshots |

---

## 5. Citations & References

1. Tree-sitter documentation: https://tree-sitter.github.io/tree-sitter/
2. Tree-sitter query syntax: https://tree-sitter.github.io/tree-sitter/using-parsers#query-syntax
3. SCIP (Sourcegraph Code Intelligence Protocol): https://github.com/sourcegraph/scip
4. LSIF specification (Microsoft): https://microsoft.github.io/language-server-protocol/specifications/lsif/0.6.0/specification/
5. ripgrep: https://github.com/BurntSushi/ripgrep
6. Tantivy full-text search engine: https://github.com/quickwit-oss/tantivy
7. SQLite FTS5: https://sqlite.org/fts5.html
8. sqlite-vec: https://github.com/asg017/sqlite-vec
9. sentence-transformers: https://www.sbert.net/
10. Reciprocal Rank Fusion original paper (Cormack, Clarke, Buettcher): https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf
11. Cross-encoders for reranking (Hugging Face): https://huggingface.co/cross-encoder
12. Mandu transactions documentation: https://mandujs.com/docs/architect/transaction
13. aicore atomic patch discussion: https://github.com/keaz/aicore/issues/378
14. Atomic: patch theory for AI agents: https://github.com/atomicdotdev/atomic

---

## 6. Recommendations for OpenLLM Phase 1

1. **Start with Tree-sitter.** It gives immediate value across TypeScript/Rust/Python without waiting for language-specific SCIP indexers.
2. **Build the graph incrementally.** Parse on file save and cache in SQLite; rebuild on branch switch.
3. **Expose four graph tools:** `find_symbol`, `get_callers`, `get_callees`, `blast_radius`.
4. **Implement hybrid search as RRF(BM25, dense, graph-neighbors, git-recency)**, then add a cross-encoder reranker.
5. **Use `sqlite-vec` or similar in-process vector store** to avoid running another service inside Tauri.
6. **Replace per-file writes with `ChangeTransaction`.** Stage, validate (`tsc` + lint), then commit atomically; rollback on failure or rejection.
7. **Add conflict detection** via content hashes so external edits never get clobbered.
8. **Measure before optimizing.** Create a small labeled query set for the index and a rollback test for transactions.
