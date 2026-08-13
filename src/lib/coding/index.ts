export * from './types';
export * from './tauri';
export { CODING_TOOLS } from './tools';
export { ToolExecutor } from './toolExecutor';
export { AGENT_DEFINITIONS, getAgent, getAgentsByMode } from './agents';
export type { AgentDefinition } from './agents';
export { runSubagent, acquireModelMutex, releaseModelMutex, callWithMutex, shouldCompact, compactMessages, COMPACTION_TRIGGER_RATIO } from './subagents';
export type { SubagentParams, SubagentResult } from './subagents';
export {
  fullReplaceCompact,
  estimateConversationTokens,
  compactToolResultForHistory,
  isHealthyCompactionSummary,
  buildHeuristicCompactionSummary,
} from './compaction';
export type { FullReplaceResult, CompactableMessage } from './compaction';
export {
  tryParsePureCd,
  parseCwdMarker,
  applyShellCwd,
  wrapCommandWithCwdCapture,
  wrapCommandWithSessionState,
  tryParsePureExport,
  applyShellEnv,
  buildEnvPrefix,
} from './shellSession';
export {
  wrapReminder,
  evaluateTodoNudge,
  evaluateTodoGate,
  classifyTodoItems,
  DEFAULT_REMINDER_POLICY,
  createReminderRunState,
} from './reminders';
export {
  validateMonitorInput,
  makeMonitorId,
  extractMonitorEvents,
  DEFAULT_MONITOR_TIMEOUT_MS,
} from './monitors';
export { loadPermissions, savePermission, checkPermission } from './permissions';
export type {
  PermissionsMap,
  ToolPermission,
  ToolPermissionValue,
  TrustLevel,
} from './permissions';
export { TRUST_LEVELS, getPermissionsForTrustLevel } from './permissions';

// ── Gap implementation exports (Grok Build parity) ──
// Tier 1: Critical infrastructure
export { SemanticMemoryStore, TfidfEmbeddingProvider, getSemanticMemoryStore, chunkText, cosineSimilarity, mmrSelect, expandQuery, workspaceHash } from './semanticMemory';
export type { EmbeddingProvider, MemoryChunk, SemanticSearchResult } from './semanticMemory';
export { FileStateTracker, CheckpointStore, SessionRecovery, FolderTrust, applySwapPolicy, DEFAULT_SWAP_POLICY } from './workspaceSession';
export type { FileStateEntry, FileAction, CheckpointRecord, SessionSnapshot, SwapPolicy, SwapStrategy, FolderTrustLevel } from './workspaceSession';
export { FastWorktreeManager, getWorktreeManager, DEFAULT_POOL_CONFIG } from './fastWorktree';
export type { WorktreeRecord, WorktreePoolConfig, WorktreeReport } from './fastWorktree';

// Tier 2: Differentiators
export { CodebaseGraphIndex, spawnIndexManager, detectLanguage } from './codebaseGraph';
export type { Language, SymbolKind, GraphSymbol, GraphEdge, GraphLocation, FileEvent, GotoResult, IndexManagerConfig } from './codebaseGraph';
export { classifyPermission, autoModeFastPath, defaultAutoModeClassifier, HeuristicPermissionClassifier, LlmPermissionClassifier, FixedClassifier, isAutoModeAllowlistedToolName, AUTO_MODE_CLASSIFIER_SYSTEM_PROMPT } from './permissionClassifier';
export type { ClassifierVerdict, ClassifierOutcome, ClassifierContext, ClassifierSource, PermissionClassifier, SharedClassifier } from './permissionClassifier';
export { intraCompact, interCompact, autoCompact, estimateTokens, estimateMessagesTokens, findSafeSplitPoint, groupIntoChunks, isDegenerateSummary, DEFAULT_COMPACTION_CONFIG } from './compactionStrategies';
export type { CompactionMessage, CompactionConfig, CompactionResult } from './compactionStrategies';
export { discoverPlugins, loadPluginTrust, trustPlugin, untrustPlugin, PluginRegistry, installPluginFromGit } from './plugins';
export type { PluginManifest, PluginRecord, PluginMcpServer, PluginHook, PluginTrustStore } from './plugins';
export { WorkflowEngine, runWorkflow, validateWorkflow, extractMeta, Journal, MAX_WORKFLOW_PHASES, DEFAULT_AGENT_BUDGET } from './workflowEngine';
export type { WorkflowDefinition, WorkflowPhase, WorkflowRunState, PhaseResult, PhaseExecutor, WorkflowOutcome, PauseKind, JournalEntry, ValidationReport, WorkflowMeta } from './workflowEngine';
export { HunkTracker, getHunkTracker } from './hunkTracker';
export type { Hunk, HunkSource, HunkLocation, FileHunkSummary, LocReport } from './hunkTracker';

// Tier 3: Polish
export { PromptContext } from './promptContext';
export type { PromptContextData, PromptSection, PromptAudience, PromptMode, TemplateOverride, AgentsMdConfig } from './promptContext';
export { withRetry, withCircuitBreaker, normalizeToolOutput, getToolTaxonomy, DEFAULT_TOOL_OUTPUT_BYTES } from './toolProtocol';
export type { RetryConfig, RetryResult, CircuitBreakerState, CircuitBreakerConfig as ToolCircuitBreakerConfig, NormalizedOutput, ToolCategory, ToolTaxonomyEntry } from './toolProtocol';
export { discoverFileHooks, registerFileHooks, expandEnv, matchesTool } from './fileHooks';
export type { FileHookConfig, DiscoveredHook } from './fileHooks';
export { resolveEffectiveConfig, intersectCapabilityModes, loadPersonaInstructions, loadRolePrompt, validateResumeIdentity, discoverAgentDefinitions, gateAgentDefinition, BUILT_IN_PERSONAS, BUILT_IN_ROLES } from './subagentPersonas';
export type { SubagentPersona, SubagentRole, EffectiveRuntimeConfig, ResolutionContext, SpawnOverrides, CapabilityMode, ResumeSourceData, ResumeValidationError, AgentDefinitionFile } from './subagentPersonas';
export { McpOAuthManager, McpLivenessChecker, McpCredentialsStore, DEFAULT_LIVENESS_CONFIG, DEFAULT_SSE_FLOOD_PROTECTION } from './mcpOAuth';
export type { OAuthConfig, OAuthTokens, McpConnectionState, McpServerStatus, LivenessConfig, SseFloodProtection, McpCredentials } from './mcpOAuth';
export { ConfigManager, getConfigManager } from './configSystem';
export type { ConfigSource, ConfigLayer, ConfigValidationError, ConfigValidationResult } from './configSystem';
export { CircuitBreaker, CircuitBreakerRegistry, CircuitBreakerOpenError, CrashHandler, retryWithBackoff, getCircuitBreakerRegistry, getCrashHandler, DEFAULT_CIRCUIT_CONFIG, DEFAULT_RETRY_CONFIG } from './resilience';
export type { CircuitState, CircuitBreakerConfig, CircuitBreakerMetrics, CircuitBreakerObserver, RetryConfig as ResilienceRetryConfig, CrashReport, CrashHandlerFn } from './resilience';

// ── AgentBrain: the living nervous system ──
export { AgentBrain, getAgentBrain } from './agentBrain';
export type { BrainContextInjection, BrainSessionState } from './agentBrain';

// ── Agent Team: specialized roles ──
export { AGENT_ROLES, getToolsForRole, getSystemPromptForRole, getMaxStepsForRole, decideNextRole, buildHandoffContext } from './agentTeam';
export type { AgentRole, AgentRoleDefinition, DelegationRequest, DelegationResult } from './agentTeam';
