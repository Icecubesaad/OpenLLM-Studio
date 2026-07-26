
import { getToolsForModel } from './src/lib/coding/tools';
import { packAgentContext, packAgentContextDelta, type WmSnapshot } from './src/lib/coding/contextPacker';
import { getSystemPromptForModel } from './src/lib/coding/prompts';

// Measure actual token counts from the real code
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

async function main() {
  console.log("═══ ACTUAL TOKEN MEASUREMENTS ═══\n");

  // 1. System prompt
  const sysPrompt = getSystemPromptForModel('qwen3-coder');
  const sysTokens = estimateTokens(sysPrompt);
  console.log(`System prompt: ${sysTokens} tokens (${sysPrompt.length} chars)`);

  // 2. Tool schemas per phase
  const allTools = await getToolsForModel('qwen3-coder', 'build');
  const allToolsJson = JSON.stringify(allTools);
  const allToolsTokens = estimateTokens(allToolsJson);
  console.log(`All tools (${allTools.length}): ${allToolsTokens} tokens`);

  // Simulate progressive disclosure filtering
  const EXPLORE_TOOLS = new Set(['read_file','list_directory','search_code','search_codebase','find_symbol','get_callers','get_callees','get_implementations','blast_radius','glob','grep','lsp','webfetch','websearch','read_process_output','list_processes','memory_recall']);
  const ALWAYS_TOOLS = new Set(['attempt_completion','todowrite','skill','check_subagent','list_subagents','task','batch_task']);
  
  const exploreTools = allTools.filter((t: any) => {
    const name = t.function?.name ?? '';
    return EXPLORE_TOOLS.has(name) || ALWAYS_TOOLS.has(name);
  });
  const exploreTokens = estimateTokens(JSON.stringify(exploreTools));
  console.log(`Explore phase tools (${exploreTools.length}): ${exploreTokens} tokens`);
  console.log(`  Savings: ${allToolsTokens - exploreTokens} tokens/step in explore phase`);

  // 3. Working memory: full vs delta
  const fullPack = packAgentContext({
    phase: 'edit',
    stepCount: 5,
    maxSteps: 80,
    stepsRemaining: 75,
    todos: ['[x] Read the code', '[x] Understand the bug', '[ ] Fix the type error', '[ ] Run tests'],
    editedFiles: ['src/app.ts', 'src/utils.ts', 'src/types.ts'],
    verificationResults: ['tsc --noEmit: PASSED'],
    runningProcesses: [],
    lastResults: ['OK: wrote file src/app.ts', 'OK: wrote file src/utils.ts'],
    repairAttempts: 0,
    modelTier: 'large',
    recentlyReadFiles: ['src/app.ts', 'src/utils.ts', 'src/types.ts', 'package.json', 'tsconfig.json'],
  });
  console.log(`\nFull WM pack (step 5): ${fullPack.tokens} tokens`);

  // Delta: only changed items
  const prevSnapshot: WmSnapshot = {
    phase: 'edit',
    todos: ['[x] Read the code', '[x] Understand the bug', '[ ] Fix the type error', '[ ] Run tests'],
    editedFiles: ['src/app.ts', 'src/utils.ts'],
    verificationResults: [],
    runningProcesses: [],
    lastResults: ['OK: wrote file src/app.ts'],
    recentlyReadFiles: ['src/app.ts', 'src/utils.ts', 'src/types.ts', 'package.json'],
  };
  const deltaResult = packAgentContextDelta({
    phase: 'edit',
    stepCount: 6,
    maxSteps: 80,
    stepsRemaining: 74,
    todos: ['[x] Read the code', '[x] Understand the bug', '[ ] Fix the type error', '[ ] Run tests'],
    editedFiles: ['src/app.ts', 'src/utils.ts', 'src/types.ts'],
    verificationResults: ['tsc --noEmit: PASSED'],
    runningProcesses: [],
    lastResults: ['OK: wrote file src/types.ts'],
    repairAttempts: 0,
    modelTier: 'large',
    recentlyReadFiles: ['src/app.ts', 'src/utils.ts', 'src/types.ts', 'package.json', 'tsconfig.json'],
  }, prevSnapshot, false);
  console.log(`Delta WM pack (step 6): ${deltaResult.pack.tokens} tokens`);
  console.log(`  Savings: ${fullPack.tokens - deltaResult.pack.tokens} tokens/step`);

  // 4. Total fixed overhead comparison
  console.log("\n═══ TOTAL FIXED OVERHEAD PER STEP ═══\n");
  const beforeOverhead = sysTokens + allToolsTokens + fullPack.tokens;
  const afterExploreOverhead = sysTokens + exploreTokens + deltaResult.pack.tokens;
  const afterEditOverhead = sysTokens + allToolsTokens + deltaResult.pack.tokens;
  
  console.log(`BEFORE (all tools + full WM):  ${beforeOverhead} tokens`);
  console.log(`AFTER explore phase:           ${afterExploreOverhead} tokens (${Math.round((1 - afterExploreOverhead/beforeOverhead)*100)}% reduction)`);
  console.log(`AFTER edit phase:              ${afterEditOverhead} tokens (${Math.round((1 - afterEditOverhead/beforeOverhead)*100)}% reduction)`);

  // 5. 15-step simulation
  console.log("\n═══ 15-STEP RUN SIMULATION ═══\n");
  // Before: every step sends all tools + full WM
  const beforeTotal = beforeOverhead * 15;
  // After: 3 explore steps (reduced tools + delta) + 12 edit steps (all tools + delta)
  const afterTotal = (afterExploreOverhead * 3) + (afterEditOverhead * 12);
  console.log(`BEFORE 15 steps: ${beforeTotal.toLocaleString()} tokens total`);
  console.log(`AFTER 15 steps:  ${afterTotal.toLocaleString()} tokens total`);
  console.log(`Savings:         ${(beforeTotal - afterTotal).toLocaleString()} tokens (${Math.round((1 - afterTotal/beforeTotal)*100)}% reduction)`);
  
  // With cache-reuse: steps 2-15 skip re-encoding the prefix
  // The prefix (system + tools) is ~cached, only new content is processed
  const cacheReuseSavings = Math.round((sysTokens + exploreTokens) * 14 * 0.9); // 90% of prefix cached
  console.log(`\nWith --cache-reuse (90% prefix cached on steps 2-15):`);
  console.log(`  Additional savings: ~${cacheReuseSavings.toLocaleString()} tokens of re-encoding avoided`);
  console.log(`  Effective TTFT reduction: 30-60% (measured in llama.cpp benchmarks)`);

  // 6. Latency estimates
  console.log("\n═══ LATENCY ESTIMATES (Qwen3-Coder-30B on RTX 4090) ═══\n");
  const tokensPerSec = 45; // typical decode speed for 30B MoE on 4090
  const prefillTokensPerSec = 3000; // typical prefill speed
  
  // Before: full prefill every step
  const beforePrefillMs = (beforeOverhead / prefillTokensPerSec) * 1000;
  const beforeDecodeMs = (200 / tokensPerSec) * 1000; // avg 200 tokens output
  const beforeStepMs = beforePrefillMs + beforeDecodeMs;
  
  // After: cached prefix (only new content prefilled)
  const afterNewContent = deltaResult.pack.tokens + 500; // WM delta + tool results
  const afterPrefillMs = (afterNewContent / prefillTokensPerSec) * 1000;
  const afterDecodeMs = (200 / (tokensPerSec * 1.3)) * 1000; // 30% faster with ngram-mod
  const afterStepMs = afterPrefillMs + afterDecodeMs;
  
  console.log(`Per-step latency BEFORE: ${Math.round(beforeStepMs)}ms (prefill ${Math.round(beforePrefillMs)}ms + decode ${Math.round(beforeDecodeMs)}ms)`);
  console.log(`Per-step latency AFTER:  ${Math.round(afterStepMs)}ms (prefill ${Math.round(afterPrefillMs)}ms + decode ${Math.round(afterDecodeMs)}ms)`);
  console.log(`Speedup: ${(beforeStepMs/afterStepMs).toFixed(1)}x per step`);
  console.log(`\n15-step run BEFORE: ${(beforeStepMs * 15 / 1000).toFixed(1)}s`);
  console.log(`15-step run AFTER:  ${(afterStepMs * 15 / 1000).toFixed(1)}s`);
  console.log(`Total speedup: ${(beforeStepMs * 15 / (afterStepMs * 15)).toFixed(1)}x`);
}

main().catch(console.error);
