/**
 * Real Model Integration Test
 * 
 * This tests the agent with an actual local model running on localhost.
 * Requires: Local model server running on http://localhost:11434
 * 
 * Run with: npm run test:real-agent
 */

import { ToolExecutor } from './ToolExecutor.test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ANSI color codes
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
};

interface ChatMessage {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: any[];
}

interface ToolCall {
  id: string;
  type: string;
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatCompletionResponse {
  choices: Array<{
    message: {
      content: string;
      tool_calls?: ToolCall[];
    };
    finish_reason: string;
  }>;
}

// Tool definitions for the agent
const TOOLS = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file with the given content. Use this ONLY for NEW files. For existing files, use edit_file instead.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file (e.g., 'src/utils.js')"
          },
          content: {
            type: "string",
            description: "Complete file content to write"
          },
          description: {
            type: "string",
            description: "Brief description of what this file does"
          }
        },
        required: ["path", "content"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read the contents of a file. Always read a file before editing it.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file"
          }
        },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Edit an existing file by searching for exact text and replacing it. You MUST read the file first to get the exact search string.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file"
          },
          search: {
            type: "string",
            description: "Exact text to search for (must match exactly)"
          },
          replace: {
            type: "string",
            description: "Text to replace it with"
          },
          description: {
            type: "string",
            description: "Brief description of the change"
          }
        },
        required: ["path", "search", "replace"]
      }
    }
  }
];

const SYSTEM_PROMPT = `You are a coding agent. You write files immediately - no pending state.

CRITICAL RULES:
1. Files are written IMMEDIATELY when you call write_file or edit_file
2. Tool results starting with "✅ Created" or "✅ Edited" mean SUCCESS
3. NEVER retry a tool call that succeeded
4. For edit_file: ALWAYS read_file first, then copy the EXACT text as the search string
5. If search string not found, read the file again and copy the exact text

WORKFLOW:
1. User asks for a file → call write_file → file is created immediately
2. User asks to edit → call read_file → call edit_file with exact text → file is updated immediately
3. Check tool results: "✅" = success, "Error" = failed

You are direct and efficient. No explanations unless asked.`;

class RealModelTester {
  private testWorkspace: string;
  private executor: ToolExecutor;
  private modelName: string;
  private baseUrl: string;

  constructor(modelName: string = 'qwen2.5:3b', baseUrl: string = 'http://localhost:12434') {
    this.testWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'openllm-real-test-'));
    this.executor = new ToolExecutor(this.testWorkspace);
    this.modelName = modelName;
    this.baseUrl = baseUrl;
    console.log(`${colors.cyan}Test workspace: ${this.testWorkspace}${colors.reset}`);
    console.log(`${colors.cyan}Model: ${modelName}${colors.reset}`);
    console.log(`${colors.cyan}API: ${baseUrl}${colors.reset}\n`);
  }

  async checkConnection(): Promise<boolean> {
    try {
      const response = await fetch(this.baseUrl);
      if (response.ok) {
        console.log(`${colors.green}✓ Connected to local model server${colors.reset}\n`);
        return true;
      }
      return false;
    } catch (error) {
      console.log(`${colors.red}✗ Cannot connect to ${this.baseUrl}${colors.reset}`);
      console.log(`${colors.yellow}Make sure your local model server is running${colors.reset}\n`);
      return false;
    }
  }

  async callModel(messages: ChatMessage[]): Promise<{ content: string; tool_calls: ToolCall[] }> {
    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.modelName,
        messages,
        tools: TOOLS,
        tool_choice: 'auto',
        temperature: 0.7,
        stream: false,
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`API error: ${response.status} ${text}`);
    }

    const data: ChatCompletionResponse = await response.json();
    const message = data.choices[0].message;

    return {
      content: message.content || '',
      tool_calls: message.tool_calls || [],
    };
  }

  async runTest(testName: string, userPrompt: string, expectedBehavior: string): Promise<boolean> {
    console.log(`${colors.blue}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${colors.reset}`);
    console.log(`${colors.blue}Test: ${testName}${colors.reset}`);
    console.log(`${colors.cyan}Prompt: "${userPrompt}"${colors.reset}`);
    console.log(`${colors.cyan}Expected: ${expectedBehavior}${colors.reset}\n`);

    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ];

    let stepCount = 0;
    const maxSteps = 5;
    let success = false;

    try {
      while (stepCount < maxSteps) {
        stepCount++;
        console.log(`${colors.magenta}[Step ${stepCount}] Calling model...${colors.reset}`);

        const { content, tool_calls } = await this.callModel(messages);

        // Add assistant response to history
        messages.push({
          role: 'assistant',
          content,
          tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        });

        if (content) {
          console.log(`${colors.green}Assistant: ${content.substring(0, 200)}${content.length > 200 ? '...' : ''}${colors.reset}`);
        }

        // Execute tool calls
        if (tool_calls.length > 0) {
          for (const toolCall of tool_calls) {
            const toolName = toolCall.function.name;
            let args: any;
            
            try {
              args = JSON.parse(toolCall.function.arguments);
            } catch (e) {
              console.log(`${colors.red}✗ Failed to parse tool arguments: ${toolCall.function.arguments}${colors.reset}`);
              continue;
            }

            console.log(`${colors.yellow}🔧 Tool: ${toolName}(${JSON.stringify(args).substring(0, 100)}...)${colors.reset}`);

            const result = await this.executor.executeTool(toolName, args);
            
            // Show result
            const resultPreview = result.result.substring(0, 150);
            if (result.result.includes('✅')) {
              console.log(`${colors.green}   Result: ${resultPreview}${colors.reset}`);
            } else if (result.result.includes('Error')) {
              console.log(`${colors.red}   Result: ${resultPreview}${colors.reset}`);
            } else {
              console.log(`${colors.cyan}   Result: ${resultPreview}${colors.reset}`);
            }

            // Add tool result to history
            messages.push({
              role: 'tool',
              content: result.result,
              tool_call_id: toolCall.id,
            });
          }
        } else {
          // No tool calls - agent is done
          success = true;
          break;
        }
      }

      if (stepCount >= maxSteps) {
        console.log(`${colors.yellow}⚠ Reached max steps (${maxSteps})${colors.reset}`);
      }

      console.log();
      return success;

    } catch (error) {
      console.log(`${colors.red}✗ Error: ${error}${colors.reset}\n`);
      return false;
    }
  }

  async runAllTests() {
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.blue}  Real Model Agent Performance Tests${colors.reset}`);
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);

    // Check connection first
    const connected = await this.checkConnection();
    if (!connected) {
      console.log(`${colors.red}Cannot proceed without model server connection${colors.reset}`);
      console.log(`${colors.yellow}Start your model server and try again${colors.reset}\n`);
      return;
    }

    const results: { name: string; passed: boolean }[] = [];

    // Test 1: Simple File Creation
    const test1 = await this.runTest(
      'Test 1: Simple File Creation',
      'Create a file called hello.js with a function that prints "Hello World"',
      'Should call write_file once and create the file'
    );
    results.push({ name: 'Test 1: File Creation', passed: test1 });

    // Clear workspace between tests
    this.executor.clearEdits();

    // Test 2: Read and Edit
    const test2 = await this.runTest(
      'Test 2: Read and Edit',
      'Create utils.js with an add function, then add a subtract function to it',
      'Should call write_file, then read_file, then edit_file'
    );
    results.push({ name: 'Test 2: Read and Edit', passed: test2 });

    // Clear workspace
    this.executor.clearEdits();

    // Test 3: Error Handling
    const test3 = await this.runTest(
      'Test 3: Error Handling',
      'Edit the file missing.js to add a comment',
      'Should recognize file does not exist and handle gracefully'
    );
    results.push({ name: 'Test 3: Error Handling', passed: test3 });

    // Print summary
    this.printSummary(results);

    // Cleanup
    this.cleanup();
  }

  private printSummary(results: { name: string; passed: boolean }[]) {
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.blue}  Test Summary${colors.reset}`);
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);

    const passed = results.filter(r => r.passed).length;
    const total = results.length;
    const percentage = Math.round((passed / total) * 100);

    for (const result of results) {
      const icon = result.passed ? `${colors.green}✓${colors.reset}` : `${colors.red}✗${colors.reset}`;
      console.log(`${icon} ${result.name}`);
    }

    console.log();
    console.log(`Total: ${passed}/${total} (${percentage}%)`);

    // Grade
    let grade = 'F';
    let gradeColor = colors.red;
    if (percentage >= 90) { grade = 'A'; gradeColor = colors.green; }
    else if (percentage >= 80) { grade = 'B'; gradeColor = colors.green; }
    else if (percentage >= 70) { grade = 'C'; gradeColor = colors.yellow; }
    else if (percentage >= 60) { grade = 'D'; gradeColor = colors.yellow; }

    console.log(`${gradeColor}Grade: ${grade}${colors.reset}\n`);

    // Verdict
    if (percentage >= 80) {
      console.log(`${colors.green}✓ Model performs well! Ready for use.${colors.reset}`);
    } else if (percentage >= 60) {
      console.log(`${colors.yellow}⚠ Model is acceptable but needs supervision.${colors.reset}`);
    } else {
      console.log(`${colors.red}✗ Model needs improvement or larger size.${colors.reset}`);
    }

    console.log();
  }

  private cleanup() {
    try {
      fs.rmSync(this.testWorkspace, { recursive: true, force: true });
      console.log(`${colors.cyan}Cleaned up test workspace${colors.reset}\n`);
    } catch (err) {
      console.log(`${colors.yellow}Warning: Could not clean up test workspace${colors.reset}\n`);
    }
  }
}

// Parse command line arguments
const args = process.argv.slice(2);
const modelName = args[0] || 'qwen2.5:3b';
const baseUrl = args[1] || 'http://localhost:12434';  // Local runtime uses port 12434

// Run tests
const tester = new RealModelTester(modelName, baseUrl);
tester.runAllTests().catch(err => {
  console.error(`${colors.red}Fatal error:${colors.reset}`, err);
  process.exit(1);
});
