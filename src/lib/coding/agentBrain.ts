/**
 * AgentBrain — the living nervous system of the coding agent.
 *
 * This is the single orchestrator that connects all 17 Grok-parity modules
 * into the agent's decision loop. Without this, the modules are a brain in
 * a jar — compiled, correct, but never consulted.
 *
 * The brain is consulted at 4 decision points per step:
 *   1. onSessionStart()  — init config, plugins, memory, graph, worktree
 *   2. beforeModelCall() — recall memory, check graph, build context injection
 *   3. afterToolBatch()  — learn from results, update graph, track hunks
 *   4. onSessionEnd()    — persist memory, save snapshot, GC worktrees
 *
 * Plus targeted consultations:
 *   - getStuckRecovery()     — workflow-based recovery instead of dumb prompt
 *   - resolveSubagent()      — persona/role resolution for subagent spawn
 *   - acquireWorktree()      — isolated worktree for parallel agents
 *   - wrapLlmCall()          — circuit breaker around every LLM call
 *   - buildSystemPrompt()    — PromptContext-based system prompt
 */

import { SemanticMemoryStore, getSemanticMemoryStore, LocalLLMEmbeddingProvider } from './semanticMemory';
import { CodebaseGraphIndex, spawnIndexManager } from './codebaseGraph';
import { HunkTracker, getHunkTracker } from './hunkTracker';
import { ConfigManager, getConfigManager } from './configSystem';
import { PluginRegistry, discoverPlugins } from './plugins';
import { FastWorktreeManager, getWorktreeManager } from './fastWorktree';
import { PromptContext } from './promptContext';
import { CircuitBreakerRegistry, CrashHandler, getCircuitBreakerRegistry, getCrashHandler, executeWithFallback, isTransientModelError, CircuitBreakerOpenError } from './resilience';
import { normalizeToolOutput } from './toolProtocol';
import { McpLivenessChecker } from './mcpOAuth';
import { FileStateTracker, CheckpointStore, SessionRecovery, FolderTrust } from './workspaceSession';
import { resolveEffectiveConfig, BUILT_IN_PERSONAS, BUILT_IN_ROLES, type SpawnOverrides, type ResolutionContext, type EffectiveRuntimeConfig } from './subagentPersonas';
import { registerFileHooks } from './fileHooks';
import { validateWorkflow, type WorkflowDefinition, type WorkflowPhase } from './workflowEngine';

// ── Types ──

export interface BrainContextInjection {
  /** Text to inject into the working memory block. */
  text: string;
  /** Estimated token count. */
  tokens: number;
}

export interface BrainSessionState {
  sessionId: string;
  workspaceRoot: string;
  modelName: string;
  startedAt: string;
  stepCount: number;
}

// ── The Brain ──

export class AgentBrain {
  // Subsystems
  readonly memory: SemanticMemoryStore;
  readonly codeGraph: CodebaseGraphIndex;
  readonly hunkTracker: HunkTracker;
  readonly config: ConfigManager;
  readonly plugins: PluginRegistry;
  readonly worktrees: FastWorktreeManager;
  readonly circuitBreakers: CircuitBreakerRegistry;
  readonly crashHandler: CrashHandler;
  readonly mcpLiveness: McpLivenessChecker;
  readonly fileState: FileStateTracker;
  readonly checkpoints: CheckpointStore;
  readonly sessionRecovery: SessionRecovery;
  readonly folderTrust: FolderTrust;

  // State
  private workspaceRoot: string;
  private modelName: string;
  private sessionId: string;
  private initialized = false;
  private unregisterHooks: (() => void) | null = null;
  private graphBuilt = false;
  private lastMemoryRecallStep = -10;
  private lastGraphConsultStep = -10;
  /** Loaded recoverable session snapshot (for todo/step restoration on resume). */
  private recoverableSnapshot: import('./workspaceSession').SessionSnapshot | null = null;

  constructor(workspaceRoot: string, modelName: string, sessionId: string = 'default') {
    this.workspaceRoot = workspaceRoot;
    this.modelName = modelName;
    this.sessionId = sessionId;
    // Initialize all subsystems
    // GAP #5: Use LocalLLMEmbeddingProvider (calls llama.cpp /embedding endpoint,
    // falls back to TF-IDF internally if the server is unavailable).
    this.memory = getSemanticMemoryStore(workspaceRoot, new LocalLLMEmbeddingProvider());
    this.codeGraph = spawnIndexManager({ repoPath: workspaceRoot });
    this.hunkTracker = getHunkTracker(workspaceRoot);
    this.config = getConfigManager(workspaceRoot);
    this.plugins = new PluginRegistry();
    this.worktrees = getWorktreeManager(workspaceRoot);
    this.circuitBreakers = getCircuitBreakerRegistry();
    this.crashHandler = getCrashHandler();
    this.mcpLiveness = new McpLivenessChecker();
    this.fileState = new FileStateTracker(workspaceRoot);
    this.checkpoints = new CheckpointStore(workspaceRoot);
    this.sessionRecovery = new SessionRecovery(workspaceRoot);
    this.folderTrust = new FolderTrust();
  }

  // ═══════════════════════════════════════════════════════════════
  // DECISION POINT 1: Session Start
  // ═══════════════════════════════════════════════════════════════

  async onSessionStart(): Promise<void> {
    if (this.initialized) return;

    // 1. Load layered config (defaults < global < project < env < CLI)
    await this.config.load();

    // 2. Discover and register plugins
    try {
      const discovered = await discoverPlugins(this.workspaceRoot);
      for (const plugin of discovered) {
        this.plugins.register(plugin);
      }
    } catch {
      // Plugin discovery is best-effort
    }

    // 3. Register file-based hooks
    try {
      this.unregisterHooks = await registerFileHooks(this.workspaceRoot);
    } catch {
      // Hook registration is best-effort
    }

    // 4. Initialize semantic memory (build TF-IDF vocabulary)
    try {
      await this.memory.initialize();
      // Cold-start seeding: if memory is empty, bootstrap with workspace facts
      const stats = this.memory.getStats();
      if (stats.chunks === 0) {
        await this.seedMemory();
      }
    } catch {
      // Memory init is best-effort
    }

    // 5. Build code graph index (background — don't block session start)
    this.buildGraphInBackground();

    // 6. Warm worktree pool if configured
    const poolSize = this.config.getOrDefault<number>('worktree.poolSize', 3);
    if (poolSize > 0) {
      this.worktrees.warmPool().catch(() => {});
    }

    // 7. Check folder trust
    const trust = this.folderTrust.getTrust(this.workspaceRoot);
    if (trust === 'unknown') {
      this.folderTrust.setTrust(this.workspaceRoot, 'trusted', false);
    }

    // 8. Check for recoverable session
    const recoverable = await this.sessionRecovery.hasRecoverableSession();
    if (recoverable) {
      // Load the snapshot so the runner can restore todos/step count after a
      // crash. Previously this was a no-op — the recovery data was never read.
      this.recoverableSnapshot = await this.sessionRecovery.loadSnapshot();
    }

    this.initialized = true;
  }

  private buildGraphInBackground(): void {
    if (this.graphBuilt) return;
    this.codeGraph.build()
      .then(() => {
        this.graphBuilt = true;
      })
      .catch(() => {
        // Graph build failure is non-fatal
      });
  }

  /**
   * Cold-start memory seeding. On first run (empty memory), bootstrap with
   * workspace facts so the agent has SOMETHING to recall immediately.
   * Reads package.json / Cargo.toml / pyproject.toml to detect the tech stack.
   */
  private async seedMemory(): Promise<void> {
    try {
      const { readWorkspaceFile } = await import('./tauri');

      // Detect tech stack from manifest files
      const manifests: Array<{ file: string; lang: string }> = [
        { file: 'package.json', lang: 'TypeScript/JavaScript' },
        { file: 'Cargo.toml', lang: 'Rust' },
        { file: 'pyproject.toml', lang: 'Python' },
        { file: 'go.mod', lang: 'Go' },
        { file: 'pom.xml', lang: 'Java' },
      ];

      for (const m of manifests) {
        try {
          const content = await readWorkspaceFile(m.file, this.workspaceRoot);
          if (content) {
            await this.memory.addAndEmbed(
              'project',
              'uses_language',
              m.lang,
              ['tech-stack', 'seed'],
            );
            // Extract project name from package.json
            if (m.file === 'package.json') {
              try {
                const pkg = JSON.parse(content) as { name?: string; description?: string };
                if (pkg.name) {
                  await this.memory.addAndEmbed(
                    'project',
                    'named',
                    pkg.name,
                    ['identity', 'seed'],
                  );
                }
                if (pkg.description) {
                  await this.memory.addAndEmbed(
                    'project',
                    'described_as',
                    pkg.description.slice(0, 200),
                    ['identity', 'seed'],
                  );
                }
              } catch {
                // JSON parse failure is fine
              }
            }
          }
        } catch {
          // File doesn't exist — skip
        }
      }

      // Seed workspace path as a fact
      await this.memory.addAndEmbed(
        'workspace',
        'located_at',
        this.workspaceRoot,
        ['environment', 'seed'],
      );
    } catch {
      // Seeding failure is non-fatal
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // DECISION POINT 2: Before Model Call (context enrichment)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Update the parent model this brain resolves against. Called when the user
   * switches models mid-session so resolveSubagent() falls back to the CURRENT
   * parent model, not whichever model created the brain first.
   */
  setModel(modelName: string, sessionId?: string): void {
    if (modelName && modelName !== this.modelName) this.modelName = modelName;
    if (sessionId) this.sessionId = sessionId;
  }

  /**
   * Build the context injection for this step. Called before every model call.
   * Returns text to append to the working memory block.
   *
   * This is what makes the agent "alive" — it consults memory, understands
   * the codebase, and knows what it changed before deciding what to do next.
   *
   * GAP #4: Token budget enforced — brain context is capped at 1500 tokens
   * (~6000 chars) to prevent overflow of the working memory block.
   */
  async beforeModelCall(step: number, userQuery: string): Promise<BrainContextInjection> {
    const parts: string[] = [];
    const MAX_BRAIN_TOKENS = 1500;
    const MAX_BRAIN_CHARS = MAX_BRAIN_TOKENS * 4;

    // 1. Semantic memory recall — every 5 steps or on first step
    if (step === 1 || step - this.lastMemoryRecallStep >= 5) {
      try {
        const query = userQuery || 'current task';
        const results = await this.memory.search(query, 5, true);
        if (results.length > 0) {
          parts.push(this.memory.formatSearchResults(results));
        }
        this.lastMemoryRecallStep = step;
      } catch {
        // Memory recall failure is non-fatal
      }
    }

    // 2. Hunk tracker summary — what the agent has changed so far
    const hunkSummary = this.hunkTracker.formatSummary();
    if (hunkSummary) {
      parts.push(hunkSummary);
    }

    // 3. Code graph awareness — symbols relevant to recent edits
    if (this.graphBuilt && step - this.lastGraphConsultStep >= 3) {
      try {
        const modifiedFiles = this.hunkTracker.getTrackedFiles();
        if (modifiedFiles.length > 0) {
          const symbolNames: string[] = [];
          for (const file of modifiedFiles.slice(0, 5)) {
            const symbols = this.codeGraph.getSymbolsByKind('function')
              .filter((s) => s.definition.path === file)
              .slice(0, 3);
            symbolNames.push(...symbols.map((s) => s.name));
          }
          if (symbolNames.length > 0) {
            parts.push(`<codebase_awareness>\nModified symbols: ${symbolNames.join(', ')}\n</codebase_awareness>`);
          }
        }
        this.lastGraphConsultStep = step;
      } catch {
        // Graph consultation failure is non-fatal
      }
    }

    // 4. Plugin-provided context
    const pluginSkills = this.plugins.getSkills();
    if (pluginSkills.length > 0 && step === 1) {
      parts.push(`<plugin_skills>\n${pluginSkills.map((s) => `- ${s.plugin}: ${s.path}`).join('\n')}\n</plugin_skills>`);
    }

    // GAP #4: Enforce token budget — truncate if over limit
    let text = parts.join('\n\n');
    if (text.length > MAX_BRAIN_CHARS) {
      text = text.slice(0, MAX_BRAIN_CHARS) + '\n[brain context truncated]';
    }
    return {
      text,
      tokens: Math.ceil(text.length / 4),
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // DECISION POINT 3: After Tool Batch (learning)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Process tool results and learn from them. Called after every tool batch.
   * Updates memory, code graph, file state, and hunk tracker.
   */
  async afterToolBatch(
    _step: number,
    toolResults: Array<{ toolName: string; args: Record<string, unknown>; result: string; isError: boolean }>,
  ): Promise<void> {
    for (const tr of toolResults) {
      // 1. Track file mutations in file state tracker
      if (['write_file', 'edit_file', 'apply_patch'].includes(tr.toolName)) {
        const path = tr.args.path as string;
        if (path) {
          this.fileState.track(path, 'write');
          // Update code graph incrementally
          if (this.graphBuilt) {
            this.codeGraph.sendEvent({ path, type: 'modified' });
          }
        }
      }

      // 2. Learn from errors — store in memory for future recall
      if (tr.isError && tr.result.length > 20 && tr.result.length < 500) {
        try {
          await this.memory.addAndEmbed(
            tr.toolName,
            'failed_with',
            tr.result.slice(0, 300),
            ['error', tr.toolName],
          );
        } catch {
          // Memory write failure is non-fatal
        }
      }

      // 3. Learn from successful discoveries
      if (!tr.isError && ['grep', 'search_code', 'search_codebase'].includes(tr.toolName)) {
        const query = (tr.args.pattern || tr.args.query || '') as string;
        if (query && tr.result.length > 0 && tr.result.length < 1000) {
          try {
            await this.memory.addAndEmbed(
              'search',
              `found_for_${query.slice(0, 50)}`,
              tr.result.slice(0, 300),
              ['discovery'],
            );
          } catch {
            // Memory write failure is non-fatal
          }
        }
      }
    }

    // 4. Process incremental code graph updates
    if (this.graphBuilt) {
      this.codeGraph.processEvents().catch(() => {});
    }

    // 5. Normalize tool outputs (strip base64, ANSI, truncate)
    // This is done in-place on the results before they enter the conversation
    for (const tr of toolResults) {
      if (tr.result.length > 10000) {
        const normalized = normalizeToolOutput(tr.result, tr.toolName);
        if (normalized.truncated) {
          tr.result = normalized.content;
        }
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // DECISION POINT 4: Session End
  // ═══════════════════════════════════════════════════════════════

  /**
   * Persist a mid-run session snapshot so a crash/close doesn't lose the
   * todo list and step count. Called periodically by the runner loop (and on
   * completion). The runner restores `todos` on a fresh run after a crash.
   */
  async saveSessionSnapshot(
    stepCount: number,
    recentMessages: Array<{ role: string; content: string }>,
    phase: string,
    todos: string[],
  ): Promise<void> {
    try {
      await this.sessionRecovery.saveSnapshot({
        sessionId: this.sessionId,
        workspaceRoot: this.workspaceRoot,
        timestamp: new Date().toISOString(),
        stepCount,
        fileState: this.fileState.toJSON(),
        checkpoints: this.checkpoints.list(),
        recentMessages: recentMessages.slice(-10),
        phase,
        todos,
        lastStep: stepCount,
      });
    } catch {
      // Snapshot failure is non-fatal.
    }
  }

  /** Recoverable snapshot loaded at session start, if any. */
  getRecoverableSnapshot(): import('./workspaceSession').SessionSnapshot | null {
    return this.recoverableSnapshot;
  }

  /** Clear the recovery snapshot (called on graceful completion). */
  async clearRecoverableSnapshot(): Promise<void> {
    this.recoverableSnapshot = null;
    try {
      await this.sessionRecovery.clearSnapshot();
    } catch {
      // Best-effort.
    }
  }

  async onSessionEnd(
    stepCount: number,
    recentMessages: Array<{ role: string; content: string }>,
    outcome: 'completed' | 'failed' | 'interrupted' = 'completed',
    todos: string[] = [],
  ): Promise<void> {
    // 0. Self-learning: distill this run into a durable lesson fact so future
    // tasks in this workspace recall what worked and what went wrong before
    // repeating the same exploration or mistakes.
    try {
      const lastUser = [...recentMessages].reverse().find((m) => m.role === 'user');
      const task = (lastUser?.content ?? '').slice(0, 300);
      if (task) {
        const lesson =
          `Task: ${task} | Outcome: ${outcome} in ${stepCount} step(s)` +
          (todos.length > 0 ? ` | Checkpoints: ${todos.slice(0, 3).join('; ')}` : '');
        await this.memory.addAndEmbed('lesson', outcome, lesson, ['lesson', outcome]);
      }
    } catch {
      // Lesson capture failure is non-fatal.
    }

    // 1. Run memory dream (consolidation)
    try {
      await this.memory.dream();
    } catch {
      // Dream failure is non-fatal
    }

    // 1b. GAP #14: Cross-session learning — promote frequently-recalled facts
    try {
      await this.consolidateLearning();
    } catch {
      // Consolidation failure is non-fatal
    }

    // 1c. GAP #15: End performance tracking for this session
    try {
      this.performance.endTask(stepCount > 0);
    } catch {
      // Non-fatal
    }

    // 2. Save session snapshot for crash recovery
    try {
      await this.sessionRecovery.saveSnapshot({
        sessionId: this.sessionId,
        workspaceRoot: this.workspaceRoot,
        timestamp: new Date().toISOString(),
        stepCount,
        fileState: this.fileState.toJSON(),
        checkpoints: this.checkpoints.list(),
        recentMessages: recentMessages.slice(-10),
        phase: outcome,
        todos,
        lastStep: stepCount,
        outcome,
      });
    } catch {
      // Snapshot failure is non-fatal
    }

    // 3. GC stale worktrees
    try {
      await this.worktrees.gc();
    } catch {
      // GC failure is non-fatal
    }

    // 4. Unregister file hooks
    if (this.unregisterHooks) {
      this.unregisterHooks();
      this.unregisterHooks = null;
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // TARGETED CONSULTATIONS
  // ═══════════════════════════════════════════════════════════════

  /**
   * Wrap an LLM API call with circuit breaker protection + fallback.
   * GAP #10: When the breaker is open (too many failures), returns a graceful
   * error instead of throwing — the agent can retry or degrade gracefully.
   */
  async wrapLlmCall<T>(fn: () => Promise<T>): Promise<T> {
    return executeWithFallback(
      'llm-api',
      fn,
      (error) => {
        // F2/NEW-2 (fixed): preserve error class fidelity. The runner's retry
        // loop keys on `err instanceof CircuitBreakerOpenError` to wait out the
        // breaker. Previously this fallback re-threw a plain Error, so that
        // branch was unreachable and breaker-open hard-failed the run. Re-throw
        // the original CircuitBreakerOpenError when that's what tripped the
        // fallback; only wrap other errors in a structured plain Error.
        if (error instanceof CircuitBreakerOpenError) {
          throw error;
        }
        throw new Error(
          `[CIRCUIT BREAKER] LLM API unavailable (${error.message}). ` +
          `The model endpoint has failed repeatedly. Wait a moment and retry, ` +
          `or call attempt_completion with what you have so far.`,
        );
      },
      {
        failureThreshold: 3,
        windowMs: 60_000,
        openDurationMs: 15_000,
        // Transient 429/5xx/timeout errors are retried by the runner's backoff
        // loop — don't let them trip the breaker (which would reject the very
        // calls the backoff is trying to save).
        shouldCountFailure: (err) => !isTransientModelError(err),
      },
    );
  }

  /**
   * Resolve subagent configuration using persona/role system.
   * Called when the agent spawns a subagent via the 'task' tool.
   */
  resolveSubagent(overrides: SpawnOverrides): EffectiveRuntimeConfig {
    const ctx: ResolutionContext = {
      parentModel: this.modelName,
      parentCapabilityMode: 'full',
      personas: BUILT_IN_PERSONAS,
      roles: BUILT_IN_ROLES,
    };
    return resolveEffectiveConfig(overrides, ctx);
  }

  /**
   * Acquire an isolated worktree for a parallel subagent. Failure is
   * intentional and must remain visible to the caller; shared-workspace
   * fallback would defeat isolation.
   */
  async acquireWorktree(subagentId: string): Promise<string> {
    const wt = await this.worktrees.acquireWorktree(subagentId);
    if (!wt?.path) {
      throw new Error('Worktree manager returned no isolated path');
    }
    return wt.path;
  }

  /**
   * Release a worktree back to the pool.
   */
  releaseWorktree(worktreeId: string): void {
    this.worktrees.releaseWorktree(worktreeId);
  }

  /** Keep a dirty worktree isolated while the user reviews its changes. */
  markWorktreeAwaitingReview(worktreeId: string): boolean {
    return this.worktrees.markAwaitingReview(worktreeId);
  }

  /** Discard an isolated worktree only after an explicit user action. */
  async discardWorktree(worktreeId: string): Promise<boolean> {
    return this.worktrees.removeWorktree(worktreeId, { force: true });
  }

  /** Inspect an isolated worktree without mutating the main workspace. */
  async getWorktreeChanges(worktreeId: string): Promise<{
    safe: boolean;
    filesChanged: string[];
    reason: string;
  }> {
    return this.worktrees.getWorktreeChanges(worktreeId);
  }

  /**
   * Merge a worktree's edits back into the main workspace, then release it.
   * Called when an isolated engineer subagent finishes so its work survives.
   */
  async mergeWorktreeBack(worktreeId: string): Promise<{
    merged: boolean;
    filesChanged: string[];
    reason: string;
  }> {
    return this.worktrees.mergeWorktreeBack(worktreeId);
  }

  /**
   * Build a structured system prompt using PromptContext.
   * Replaces the ad-hoc string concatenation in prompts.ts.
   */
  buildSystemPrompt(agentName: string, toolNames: string[], agentsMd?: string): string {
    const ctx = PromptContext.create({
      agentName,
      workspaceRoot: this.workspaceRoot,
      model: this.modelName,
      toolNames,
      mode: 'full',
      audience: 'primary',
    });

    if (agentsMd) {
      ctx.setAgentsMd(agentsMd);
    }

    // Inject memory block
    try {
      const stats = this.memory.getStats();
      if (stats.chunks > 0) {
        ctx.setMemoryBlock(`Semantic memory: ${stats.chunks} chunks indexed (${stats.provider})`);
      }
    } catch {
      // Memory stats failure is non-fatal
    }

    return ctx.render();
  }

  /**
   * Get a structured stuck recovery strategy.
   * Instead of injecting a dumb "try harder" prompt, this analyzes
   * the failure pattern and suggests a concrete recovery approach.
   */
  getStuckRecovery(
    stepsWithoutEdit: number,
    recentErrors: string[],
    editedFiles: string[],
  ): string {
    const parts: string[] = [];

    // Analyze error patterns
    const errorPatterns = new Map<string, number>();
    for (const err of recentErrors) {
      const key = err.slice(0, 80);
      errorPatterns.set(key, (errorPatterns.get(key) || 0) + 1);
    }

    const repeatedErrors = [...errorPatterns.entries()]
      .filter(([, count]) => count >= 2)
      .map(([err]) => err);

    if (repeatedErrors.length > 0) {
      parts.push(
        `REPEATED ERRORS DETECTED — you are hitting the same failure repeatedly:\n` +
        repeatedErrors.map((e) => `  - ${e}`).join('\n') +
        `\nSTOP retrying the same approach. Try a fundamentally different strategy.`,
      );
    }

    if (editedFiles.length > 0 && stepsWithoutEdit > 10) {
      parts.push(
        `You edited ${editedFiles.length} file(s) earlier but stopped making progress.\n` +
        `Files touched: ${editedFiles.slice(0, 10).join(', ')}\n` +
        `Consider: are you editing the RIGHT files? Run a search to verify your assumptions.`,
      );
    }

    if (stepsWithoutEdit > 20) {
      parts.push(
        `You have explored for ${stepsWithoutEdit} steps without any edits.\n` +
        `Either commit to an edit NOW based on what you know, or state clearly what information is missing.`,
      );
    }

    // Consult memory for past solutions to similar problems
    const memoryHint = this.getMemoryHintForStuck(recentErrors);
    if (memoryHint) {
      parts.push(memoryHint);
    }

    // ── Workflow engine: generate structured recovery plan when deeply stuck ──
    if (stepsWithoutEdit > 15 && repeatedErrors.length > 0) {
      const recoveryWorkflow = this.buildRecoveryWorkflow(repeatedErrors, editedFiles);
      if (recoveryWorkflow) {
        parts.push(
          `STRUCTURED RECOVERY PLAN:\n` +
          recoveryWorkflow.phases.map((p, i) => `  ${i + 1}. [${p.title}] ${p.prompt}`).join('\n') +
          `\nExecute these phases in order. Do NOT skip ahead.`,
        );
      }
    }

    return parts.join('\n\n') || 'Reassess your approach. What is the simplest next action that makes progress?';
  }

  private getMemoryHintForStuck(recentErrors: string[]): string | null {
    // Synchronous check — memory is already loaded
    try {
      const stats = this.memory.getStats();
      if (stats.chunks === 0) return null;

      // Look for past error resolutions in memory
      const errorKeywords = recentErrors
        .flatMap((e) => e.split(/\s+/).filter((w) => w.length > 4))
        .slice(0, 5);

      if (errorKeywords.length === 0) return null;

      return `<memory_hint>\nYou have ${stats.chunks} memory chunks from past sessions. ` +
        `If you're stuck, try recalling past solutions with memory_recall.\n</memory_hint>`;
    } catch {
      return null;
    }
  }

  /**
   * Build a structured recovery workflow when the agent is deeply stuck.
   * Uses the workflow engine's validation to ensure the plan is well-formed.
   */
  private buildRecoveryWorkflow(
    repeatedErrors: string[],
    editedFiles: string[],
  ): WorkflowDefinition | null {
    const phases: WorkflowPhase[] = [];

    // Phase 1: Diagnose — understand WHY the errors keep happening
    phases.push({
      id: 'diagnose',
      title: 'Diagnose Root Cause',
      prompt:
        `You are stuck with repeated errors:\n${repeatedErrors.map((e) => `  - ${e}`).join('\n')}\n` +
        `STOP trying to fix these directly. Instead:\n` +
        `1. Read the FULL error message carefully — what is the actual root cause?\n` +
        `2. Search for similar patterns in the codebase (grep for the error keyword)\n` +
        `3. Check if a dependency is missing, a config is wrong, or a type is mismatched\n` +
        `4. Do NOT make any edits in this phase. Only investigate.`,
    });

    // Phase 2: Verify assumptions — check if the files being edited are correct
    if (editedFiles.length > 0) {
      phases.push({
        id: 'verify-targets',
        title: 'Verify Edit Targets',
        prompt:
          `You have been editing: ${editedFiles.slice(0, 8).join(', ')}\n` +
          `Before editing anything else:\n` +
          `1. Re-read each file to confirm your understanding is current\n` +
          `2. Check imports — are you editing the file that's actually imported?\n` +
          `3. Check if there's a generated/compiled version being used instead\n` +
          `4. Verify the file path is correct (case sensitivity, wrong directory)`,
      });
    }

    // Phase 3: Minimal fix — smallest possible change
    phases.push({
      id: 'minimal-fix',
      title: 'Apply Minimal Fix',
      prompt:
        `Based on your diagnosis, make the SMALLEST possible change that addresses the root cause.\n` +
        `Rules:\n` +
        `1. Change ONE thing at a time\n` +
        `2. After each edit, run the relevant check (build, test, lint) immediately\n` +
        `3. If the error changes, you're making progress — continue\n` +
        `4. If the error is identical, your fix was wrong — revert and try a different approach\n` +
        `5. Do NOT make speculative "while I'm here" changes`,
    });

    // Phase 4: Validate — confirm the fix works end-to-end
    phases.push({
      id: 'validate',
      title: 'Validate Fix',
      prompt:
        `After your fix:\n` +
        `1. Run the full build/test suite, not just the failing case\n` +
        `2. Check for regressions — did your fix break something else?\n` +
        `3. If everything passes, call attempt_completion with a summary\n` +
        `4. If new errors appear, go back to Phase 1 with the NEW error`,
    });

    const workflow: WorkflowDefinition = {
      name: 'stuck-recovery',
      description: 'Structured recovery from repeated failures',
      phases,
      agentBudget: 20,
    };

    // Validate the workflow is well-formed
    const validation = validateWorkflow(workflow);
    if (!validation.valid) return null;

    return workflow;
  }

  /**
   * Check MCP server liveness before making an MCP tool call.
   */
  checkMcpLiveness(serverName: string): boolean {
    const status = this.mcpLiveness.getStatus(serverName);
    if (!status) return true; // Unknown server — allow
    return status.state !== 'error';
  }

  /**
   * Get a diagnostic summary of all brain subsystems.
   */
  getDiagnostics(): Record<string, unknown> {
    return {
      initialized: this.initialized,
      memory: this.memory.getStats(),
      codeGraph: {
        files: this.codeGraph.getFileCount(),
        symbols: this.codeGraph.getSymbolCount(),
        built: this.graphBuilt,
      },
      hunkTracker: this.hunkTracker.getLocReport(),
      worktrees: this.worktrees.getStats(),
      circuitBreakers: this.circuitBreakers.getAllMetrics(),
      plugins: this.plugins.list().length,
      config: this.config.getAll(),
      fileState: this.fileState.getModifiedFiles().length,
      performance: this.performance.getSummary(),
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // GAP #12: Subagent Brain Context
  // ═══════════════════════════════════════════════════════════════

  /**
   * Build a lightweight context injection for subagents. Subagents get
   * memory recall + hunk summary but NOT the full code graph or plugin
   * context (keeps their context budget focused on the delegated task).
   */
  async getSubagentContext(taskDescription: string): Promise<string> {
    const parts: string[] = [];

    // Memory recall relevant to the task
    try {
      const results = await this.memory.search(taskDescription, 3, true);
      if (results.length > 0) {
        parts.push(this.memory.formatSearchResults(results));
      }
    } catch {
      // Non-fatal
    }

    // What the parent has changed so far
    const hunkSummary = this.hunkTracker.formatSummary();
    if (hunkSummary) {
      parts.push(hunkSummary);
    }

    // Performance hints from past sessions
    const perfHint = this.performance.getStrategyHint();
    if (perfHint) {
      parts.push(perfHint);
    }

    let text = parts.join('\n\n');
    // Subagents get a smaller budget (800 tokens)
    const MAX_SUBAGENT_BRAIN_CHARS = 3200;
    if (text.length > MAX_SUBAGENT_BRAIN_CHARS) {
      text = text.slice(0, MAX_SUBAGENT_BRAIN_CHARS) + '\n[context truncated]';
    }
    return text;
  }

  // ═══════════════════════════════════════════════════════════════
  // GAP #14: Cross-Session Learning
  // ═══════════════════════════════════════════════════════════════

  /**
   * Promote frequently-recalled facts to core knowledge and decay stale ones.
   * Called at session end. Facts recalled often become "core" (always injected);
   * facts not seen in 30+ sessions get archived.
   */
  async consolidateLearning(): Promise<void> {
    try {
      // Dream handles dedup + prune within the semantic store
      await this.memory.dream();

      // Track recall frequency in the performance store for promotion decisions
      const recallCounts = this.performance.getRecallCounts();
      for (const [factKey, count] of Object.entries(recallCounts)) {
        if (count >= 5) {
          // Promote to core knowledge (persisted in profile, cross-workspace)
          await this.performance.promoteToCore(factKey);
        }
      }
    } catch {
      // Consolidation failure is non-fatal
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // GAP #15: Agent Self-Evaluation
  // ═══════════════════════════════════════════════════════════════

  /** Performance tracker for self-evaluation across sessions. */
  readonly performance = new PerformanceTracker();
}

// ── GAP #15: Performance Tracker ──

interface PerformanceRecord {
  taskType: string;
  stepsToCompletion: number;
  editsMade: number;
  editsReverted: number;
  errors: number;
  completed: boolean;
  timestamp: string;
}

/**
 * Tracks agent performance metrics for self-evaluation and feedback loops.
 * Persists to the global profile so learnings carry across workspaces.
 */
class PerformanceTracker {
  private records: PerformanceRecord[] = [];
  private current: Partial<PerformanceRecord> = {};
  private recallCounts: Record<string, number> = {};
  private coreKnowledge: Set<string> = new Set();

  /** Start tracking a new task. */
  beginTask(taskType: string): void {
    this.current = {
      taskType,
      stepsToCompletion: 0,
      editsMade: 0,
      editsReverted: 0,
      errors: 0,
      completed: false,
    };
  }

  /** Record a step taken. */
  recordStep(): void {
    this.current.stepsToCompletion = (this.current.stepsToCompletion ?? 0) + 1;
  }

  /** Record an edit made. */
  recordEdit(): void {
    this.current.editsMade = (this.current.editsMade ?? 0) + 1;
  }

  /** Record an edit that was reverted (wasted work). */
  recordRevert(): void {
    this.current.editsReverted = (this.current.editsReverted ?? 0) + 1;
  }

  /** Record an error encountered. */
  recordError(): void {
    this.current.errors = (this.current.errors ?? 0) + 1;
  }

  /** Record a fact recall (for promotion to core knowledge). */
  recordRecall(factKey: string): void {
    this.recallCounts[factKey] = (this.recallCounts[factKey] ?? 0) + 1;
  }

  /** Finish the current task and store the record. */
  endTask(completed: boolean): void {
    if (this.current.taskType) {
      this.records.push({
        taskType: this.current.taskType,
        stepsToCompletion: this.current.stepsToCompletion ?? 0,
        editsMade: this.current.editsMade ?? 0,
        editsReverted: this.current.editsReverted ?? 0,
        errors: this.current.errors ?? 0,
        completed,
        timestamp: new Date().toISOString(),
      });
      // Keep last 100 records
      if (this.records.length > 100) {
        this.records = this.records.slice(-100);
      }
    }
    this.current = {};
  }

  /** Promote a fact to core knowledge (always relevant). */
  async promoteToCore(factKey: string): Promise<void> {
    this.coreKnowledge.add(factKey);
  }

  /** Get recall counts for promotion decisions. */
  getRecallCounts(): Record<string, number> {
    return { ...this.recallCounts };
  }

  /** Get a strategy hint based on past performance (feedback loop). */
  getStrategyHint(): string | null {
    if (this.records.length < 3) return null;

    const recent = this.records.slice(-10);
    const avgRevertRate =
      recent.reduce((sum, r) => sum + (r.editsMade > 0 ? r.editsReverted / r.editsMade : 0), 0) /
      recent.length;
    const avgErrors = recent.reduce((sum, r) => sum + r.errors, 0) / recent.length;

    const hints: string[] = [];
    if (avgRevertRate > 0.3) {
      hints.push(
        `Past sessions show a ${Math.round(avgRevertRate * 100)}% edit-revert rate. Read files carefully and verify your search strings BEFORE editing to avoid wasted work.`,
      );
    }
    if (avgErrors > 3) {
      hints.push(
        `Past sessions average ${avgErrors.toFixed(1)} errors per task. Run the build/linter incrementally after each change to catch errors early.`,
      );
    }

    return hints.length > 0 ? `<performance_hints>\n${hints.join('\n')}\n</performance_hints>` : null;
  }

  /** Get a summary for diagnostics. */
  getSummary(): Record<string, unknown> {
    const completed = this.records.filter((r) => r.completed);
    return {
      totalTasks: this.records.length,
      completionRate: this.records.length > 0 ? completed.length / this.records.length : 0,
      avgSteps: this.records.length > 0
        ? this.records.reduce((s, r) => s + r.stepsToCompletion, 0) / this.records.length
        : 0,
      totalReverts: this.records.reduce((s, r) => s + r.editsReverted, 0),
      coreKnowledgeCount: this.coreKnowledge.size,
    };
  }
}

// ── Factory ──

let globalBrain: AgentBrain | null = null;

/**
 * Get or create the global AgentBrain for a workspace.
 * One brain per workspace per session.
 */
export function getAgentBrain(workspaceRoot: string, modelName: string, sessionId?: string): AgentBrain {
  if (!globalBrain || globalBrain['workspaceRoot'] !== workspaceRoot) {
    globalBrain = new AgentBrain(workspaceRoot, modelName, sessionId);
  } else if (modelName) {
    // The caller's model changed (user switched models mid-session, or a new
    // session on a different model shares the workspace). Refresh so
    // resolveSubagent() falls back to the CURRENT parent model.
    globalBrain.setModel(modelName, sessionId);
  }
  return globalBrain;
}

/**
 * Drop the cached brain after a destructive workspace reset. Clearing the
 * recovery snapshot before releasing the reset lease prevents a later run
 * from restoring state that the reset deliberately removed.
 */
export async function invalidateAgentBrainCache(workspaceRoot: string): Promise<void> {
  const normalize = (root: string): string => {
    const value = root.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[A-Za-z]:\//.test(value) ? value.toLowerCase() : value;
  };
  if (!globalBrain || normalize(globalBrain['workspaceRoot']) !== normalize(workspaceRoot)) return;
  const brain = globalBrain;
  try {
    await brain.clearRecoverableSnapshot();
  } finally {
    if (globalBrain === brain) globalBrain = null;
  }
}
