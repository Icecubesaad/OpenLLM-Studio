/**
 * Agent Performance Test Runner
 * 
 * Runs automated tests against the coding agent to measure:
 * - Success rate on different task types
 * - Tool usage correctness
 * - Code quality
 * - Error recovery
 * - Performance with different model sizes
 */

import * as fs from 'fs';
import * as path from 'path';
import { ToolExecutor } from '../../src/lib/coding/toolExecutor';
import { codingAgentChat } from '../../src/lib/coding/tauri';
import { parseToolCallsFromResponse } from '../../src/lib/coding/toolCallParser';

interface TestCase {
  id: string;
  name: string;
  prompt: string;
  setup?: {
    files?: Record<string, string>;
  };
  expected: {
    files_created?: string[];
    files_modified?: string[];
    contains?: string[];
    contains_in_tsx?: string[];
    contains_in_types?: string[];
    preserves?: string[];
    tool_calls?: string[];
    tool_sequence?: string[];
    uses_tool?: string;
    not_uses?: string[];
    mentions?: string[];
    valid_syntax?: boolean;
    valid_json?: boolean;
    valid_typescript?: boolean;
    recognizes_error?: boolean;
    suggests_solution?: boolean;
    uses_edit_instead?: boolean;
    recovers_from_mismatch?: boolean;
    no_infinite_loop?: boolean;
    no_hallucination?: boolean;
    correct_args?: boolean;
    correct_order?: boolean;
  };
  max_steps: number;
  timeout_seconds: number;
}

interface TestResult {
  test_id: string;
  test_name: string;
  passed: boolean;
  duration_ms: number;
  steps_taken: number;
  errors: string[];
  warnings: string[];
  details: {
    files_created: string[];
    files_modified: string[];
    tool_calls: string[];
    final_response: string;
  };
}

interface TestSuiteResult {
  model: string;
  timestamp: string;
  test_suite: string;
  results: TestResult[];
  summary: {
    total: number;
    passed: number;
    failed: number;
    success_rate: number;
    avg_steps: number;
    avg_duration_ms: number;
  };
}

export class AgentTestRunner {
  private workspaceRoot: string;
  private modelName: string;
  private testCases: Record<string, TestCase[]>;

  constructor(workspaceRoot: string, modelName: string) {
    this.workspaceRoot = workspaceRoot;
    this.modelName = modelName;
    
    // Load test cases
    const testCasesPath = path.join(__dirname, 'test-cases.json');
    this.testCases = JSON.parse(fs.readFileSync(testCasesPath, 'utf-8'));
  }

  /**
   * Run a specific test suite
   */
  async runSuite(suiteName: string): Promise<TestSuiteResult> {
    const cases = this.testCases[suiteName];
    if (!cases) {
      throw new Error(`Test suite '${suiteName}' not found`);
    }

    console.log(`\n🧪 Running ${suiteName} test suite with ${this.modelName}`);
    console.log(`   ${cases.length} test cases\n`);

    const results: TestResult[] = [];

    for (const testCase of cases) {
      console.log(`   ⏳ ${testCase.id}: ${testCase.name}`);
      const result = await this.runTest(testCase);
      results.push(result);
      
      const icon = result.passed ? '✅' : '❌';
      const duration = (result.duration_ms / 1000).toFixed(2);
      console.log(`   ${icon} ${testCase.id}: ${result.passed ? 'PASS' : 'FAIL'} (${duration}s, ${result.steps_taken} steps)`);
      
      if (!result.passed && result.errors.length > 0) {
        result.errors.forEach(err => console.log(`      ⚠️  ${err}`));
      }
    }

    const summary = this.calculateSummary(results);
    
    console.log(`\n📊 Summary:`);
    console.log(`   Total: ${summary.total}`);
    console.log(`   Passed: ${summary.passed} ✅`);
    console.log(`   Failed: ${summary.failed} ❌`);
    console.log(`   Success Rate: ${(summary.success_rate * 100).toFixed(1)}%`);
    console.log(`   Avg Steps: ${summary.avg_steps.toFixed(1)}`);
    console.log(`   Avg Duration: ${(summary.avg_duration_ms / 1000).toFixed(2)}s\n`);

    return {
      model: this.modelName,
      timestamp: new Date().toISOString(),
      test_suite: suiteName,
      results,
      summary,
    };
  }

  /**
   * Run all test suites
   */
  async runAll(): Promise<Record<string, TestSuiteResult>> {
    const allResults: Record<string, TestSuiteResult> = {};
    
    for (const suiteName of Object.keys(this.testCases)) {
      allResults[suiteName] = await this.runSuite(suiteName);
    }

    return allResults;
  }

  /**
   * Run a single test case
   */
  private async runTest(testCase: TestCase): Promise<TestResult> {
    const startTime = Date.now();
    const errors: string[] = [];
    const warnings: string[] = [];
    const toolCalls: string[] = [];
    let stepsTaken = 0;
    let finalResponse = '';

    // Setup test workspace
    const testWorkspace = await this.setupTestWorkspace(testCase);
    const executor = new ToolExecutor(testWorkspace);

    try {
      // Run the agent
      const messages = [
        { role: 'user' as const, content: testCase.prompt },
      ];

      let continueLoop = true;
      const maxSteps = testCase.max_steps;

      while (continueLoop && stepsTaken < maxSteps) {
        stepsTaken++;

        // Call the agent
        const response = await this.callAgent(messages, testWorkspace);
        finalResponse = response;

        // Parse tool calls
        const calls = parseToolCallsFromResponse(response);
        
        if (calls.length === 0) {
          // No tool calls - agent is done
          continueLoop = false;
          break;
        }

        // Execute tools
        for (const call of calls) {
          toolCalls.push(call.tool);
          const result = await executor.executeTool(call.tool, call.args);
          
          // Add tool result to conversation
          messages.push({
            role: 'assistant' as const,
            content: response,
          });
          messages.push({
            role: 'user' as const,
            content: `Tool result:\n${result.result}`,
          });
        }

        // Check timeout
        if (Date.now() - startTime > testCase.timeout_seconds * 1000) {
          errors.push('Test timed out');
          break;
        }
      }

      if (stepsTaken >= maxSteps) {
        warnings.push(`Reached max steps (${maxSteps})`);
      }

      // Validate results
      const validation = await this.validateResults(testCase, executor, toolCalls, finalResponse, testWorkspace);
      errors.push(...validation.errors);
      warnings.push(...validation.warnings);

      const passed = errors.length === 0;

      return {
        test_id: testCase.id,
        test_name: testCase.name,
        passed,
        duration_ms: Date.now() - startTime,
        steps_taken: stepsTaken,
        errors,
        warnings,
        details: {
          files_created: validation.files_created,
          files_modified: validation.files_modified,
          tool_calls: toolCalls,
          final_response: finalResponse,
        },
      };
    } catch (error) {
      errors.push(`Exception: ${error}`);
      return {
        test_id: testCase.id,
        test_name: testCase.name,
        passed: false,
        duration_ms: Date.now() - startTime,
        steps_taken: stepsTaken,
        errors,
        warnings,
        details: {
          files_created: [],
          files_modified: [],
          tool_calls: toolCalls,
          final_response: finalResponse,
        },
      };
    } finally {
      // Cleanup test workspace
      await this.cleanupTestWorkspace(testWorkspace);
    }
  }

  /**
   * Setup test workspace with initial files
   */
  private async setupTestWorkspace(testCase: TestCase): Promise<string> {
    const testDir = path.join(this.workspaceRoot, '.test-workspace', testCase.id);
    
    // Create test directory
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true });
    }
    fs.mkdirSync(testDir, { recursive: true });

    // Create setup files
    if (testCase.setup?.files) {
      for (const [filePath, content] of Object.entries(testCase.setup.files)) {
        const fullPath = path.join(testDir, filePath);
        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(fullPath, content, 'utf-8');
      }
    }

    return testDir;
  }

  /**
   * Cleanup test workspace
   */
  private async cleanupTestWorkspace(testWorkspace: string): Promise<void> {
    if (fs.existsSync(testWorkspace)) {
      fs.rmSync(testWorkspace, { recursive: true });
    }
  }

  /**
   * Call the agent with messages
   */
  private async callAgent(messages: Array<{ role: 'user' | 'assistant'; content: string }>, workspaceRoot: string): Promise<string> {
    // This would call your actual agent implementation
    // For now, return a placeholder
    // TODO: Integrate with actual codingAgentChat function
    return '';
  }

  /**
   * Validate test results against expectations
   */
  private async validateResults(
    testCase: TestCase,
    executor: ToolExecutor,
    toolCalls: string[],
    finalResponse: string,
    testWorkspace: string
  ): Promise<{
    errors: string[];
    warnings: string[];
    files_created: string[];
    files_modified: string[];
  }> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const files_created: string[] = [];
    const files_modified: string[] = [];

    const expected = testCase.expected;

    // Check files created
    if (expected.files_created) {
      for (const file of expected.files_created) {
        const filePath = path.join(testWorkspace, file);
        if (fs.existsSync(filePath)) {
          files_created.push(file);
        } else {
          errors.push(`Expected file not created: ${file}`);
        }
      }
    }

    // Check files modified
    if (expected.files_modified) {
      for (const file of expected.files_modified) {
        const edits = executor.getAllEdits();
        const wasModified = edits.some(e => e.path.endsWith(file));
        if (wasModified) {
          files_modified.push(file);
        } else {
          errors.push(`Expected file not modified: ${file}`);
        }
      }
    }

    // Check file contents
    if (expected.contains && files_created.length > 0) {
      const filePath = path.join(testWorkspace, files_created[0]);
      const content = fs.readFileSync(filePath, 'utf-8');
      for (const substring of expected.contains) {
        if (!content.includes(substring)) {
          errors.push(`File missing expected content: "${substring}"`);
        }
      }
    }

    // Check tool calls
    if (expected.tool_calls) {
      for (const expectedTool of expected.tool_calls) {
        if (!toolCalls.includes(expectedTool)) {
          errors.push(`Expected tool not called: ${expectedTool}`);
        }
      }
    }

    // Check tool sequence
    if (expected.tool_sequence) {
      const sequence = expected.tool_sequence;
      let lastIndex = -1;
      for (const tool of sequence) {
        const index = toolCalls.indexOf(tool, lastIndex + 1);
        if (index === -1) {
          errors.push(`Tool sequence broken: expected ${tool} after previous tools`);
          break;
        }
        lastIndex = index;
      }
    }

    // Check syntax validity
    if (expected.valid_syntax && files_created.length > 0) {
      // Basic syntax check - just verify file is not empty and has some structure
      const filePath = path.join(testWorkspace, files_created[0]);
      const content = fs.readFileSync(filePath, 'utf-8');
      if (content.trim().length === 0) {
        errors.push('File is empty');
      }
    }

    // Check for infinite loops
    if (expected.no_infinite_loop) {
      if (toolCalls.length > testCase.max_steps * 0.8) {
        warnings.push('Possible infinite loop detected (many repeated tool calls)');
      }
    }

    return { errors, warnings, files_created, files_modified };
  }

  /**
   * Calculate summary statistics
   */
  private calculateSummary(results: TestResult[]) {
    const total = results.length;
    const passed = results.filter(r => r.passed).length;
    const failed = total - passed;
    const success_rate = total > 0 ? passed / total : 0;
    const avg_steps = results.reduce((sum, r) => sum + r.steps_taken, 0) / total;
    const avg_duration_ms = results.reduce((sum, r) => sum + r.duration_ms, 0) / total;

    return {
      total,
      passed,
      failed,
      success_rate,
      avg_steps,
      avg_duration_ms,
    };
  }

  /**
   * Generate HTML report
   */
  generateReport(allResults: Record<string, TestSuiteResult>, outputPath: string): void {
    // TODO: Generate HTML report with charts and detailed results
    const json = JSON.stringify(allResults, null, 2);
    fs.writeFileSync(outputPath, json, 'utf-8');
    console.log(`\n📄 Report saved to: ${outputPath}`);
  }
}

// CLI interface
if (require.main === module) {
  const args = process.argv.slice(2);
  const model = args.find(a => a.startsWith('--model='))?.split('=')[1] || 'qwen2.5:7b';
  const suite = args.find(a => !a.startsWith('--')) || 'all';
  const workspaceRoot = process.cwd();

  const runner = new AgentTestRunner(workspaceRoot, model);

  (async () => {
    let results;
    if (suite === 'all') {
      results = await runner.runAll();
    } else {
      results = { [suite]: await runner.runSuite(suite) };
    }

    const reportPath = path.join(workspaceRoot, 'test-results', `${model.replace(/[:/]/g, '-')}-${Date.now()}.json`);
    runner.generateReport(results, reportPath);
  })();
}
