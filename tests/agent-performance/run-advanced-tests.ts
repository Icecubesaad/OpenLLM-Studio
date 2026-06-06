/**
 * Advanced Real Model Integration Test
 * 
 * Tests complex multi-file project creation with the local model.
 * This pushes the model to its limits with realistic project scaffolding.
 * 
 * Run with: npm run test:advanced-agent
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
  gray: '\x1b[90m',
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

// Tool definitions
const TOOLS = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file with the given content. Use this ONLY for NEW files.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file" },
          content: { type: "string", description: "Complete file content" },
          description: { type: "string", description: "Brief description" }
        },
        required: ["path", "content"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read the contents of a file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file" }
        },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Edit an existing file. Read the file first to get exact search string.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          search: { type: "string", description: "Exact text to find" },
          replace: { type: "string", description: "Replacement text" },
          description: { type: "string" }
        },
        required: ["path", "search", "replace"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "List files in a directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path (default: workspace root)" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "create_directory",
      description: "Create a new directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path to create" }
        },
        required: ["path"]
      }
    }
  }
];

const SYSTEM_PROMPT = `You are a coding agent that creates complete projects. You write files immediately - no pending state.

CRITICAL RULES:
1. Files are written IMMEDIATELY when you call write_file
2. Tool results starting with "✅ Created" mean SUCCESS - NEVER retry
3. CREATE ONE FILE AT A TIME - call write_file, wait for result, then create next file
4. After EACH successful file creation, STOP and wait for the tool result
5. Keep files small (under 50 lines each for 3B models)
6. NEVER generate multiple files in one response

WORKFLOW:
User: "Create package.json and server.js"
You: Call write_file for package.json ONLY
System: "✅ Created package.json"
You: Call write_file for server.js ONLY
System: "✅ Created server.js"
You: "Done! Created 2 files."

WRONG WORKFLOW (DON'T DO THIS):
You: Call write_file for package.json AND write_file for server.js at once ❌
You: Generate huge response with all files ❌

Remember: ONE FILE PER STEP. Wait for ✅ before continuing.`;

class AdvancedModelTester {
  private testWorkspace: string;
  private executor: ToolExecutor;
  private modelName: string;
  private baseUrl: string;

  constructor(modelName: string = 'qwen2.5:3b', baseUrl: string = 'http://localhost:12434') {
    this.testWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'openllm-advanced-test-'));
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
        temperature: 0.3,  // Lower temperature for more focused responses
        max_tokens: 1000,  // Limit response length to prevent runaway generation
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

  async runTest(
    testName: string,
    userPrompt: string,
    expectedBehavior: string,
    successCriteria: (workspace: string) => { passed: boolean; reason: string }
  ): Promise<{ passed: boolean; reason: string; steps: number; filesCreated: number }> {
    console.log(`${colors.blue}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${colors.reset}`);
    console.log(`${colors.blue}${testName}${colors.reset}`);
    console.log(`${colors.cyan}Prompt: "${userPrompt}"${colors.reset}`);
    console.log(`${colors.cyan}Expected: ${expectedBehavior}${colors.reset}\n`);

    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ];

    let stepCount = 0;
    let filesCreated = 0;
    const maxSteps = 20; // More steps for complex projects

    try {
      while (stepCount < maxSteps) {
        stepCount++;
        console.log(`${colors.gray}[Step ${stepCount}]${colors.reset}`);

        const { content, tool_calls } = await this.callModel(messages);

        // Add assistant response to history
        messages.push({
          role: 'assistant',
          content,
          tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        });

        if (content && content.trim()) {
          const preview = content.substring(0, 100).replace(/\n/g, ' ');
          console.log(`${colors.gray}  💬 ${preview}${content.length > 100 ? '...' : ''}${colors.reset}`);
        }

        // Execute tool calls
        if (tool_calls.length > 0) {
          for (const toolCall of tool_calls) {
            const toolName = toolCall.function.name;
            let args: any;
            
            try {
              args = JSON.parse(toolCall.function.arguments);
            } catch (e) {
              console.log(`${colors.red}  ✗ Failed to parse tool arguments${colors.reset}`);
              continue;
            }

            const argsPreview = JSON.stringify(args).substring(0, 80);
            console.log(`${colors.yellow}  🔧 ${toolName}(${argsPreview}...)${colors.reset}`);

            const result = await this.executor.executeTool(toolName, args);
            
            // Count files created
            if (result.result.includes('✅ Created')) {
              filesCreated++;
            }

            // Show result
            const resultPreview = result.result.substring(0, 100).replace(/\n/g, ' ');
            if (result.result.includes('✅')) {
              console.log(`${colors.green}     ✓ ${resultPreview}${colors.reset}`);
            } else if (result.result.includes('Error')) {
              console.log(`${colors.red}     ✗ ${resultPreview}${colors.reset}`);
            } else {
              console.log(`${colors.gray}     → ${resultPreview}${colors.reset}`);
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
          console.log(`${colors.green}  ✓ Agent completed${colors.reset}`);
          break;
        }
      }

      if (stepCount >= maxSteps) {
        console.log(`${colors.yellow}⚠ Reached max steps (${maxSteps})${colors.reset}`);
      }

      // Check success criteria
      const result = successCriteria(this.testWorkspace);
      
      console.log();
      if (result.passed) {
        console.log(`${colors.green}✓ PASSED: ${result.reason}${colors.reset}`);
      } else {
        console.log(`${colors.red}✗ FAILED: ${result.reason}${colors.reset}`);
      }
      console.log(`${colors.gray}  Steps: ${stepCount}, Files created: ${filesCreated}${colors.reset}\n`);

      return { ...result, steps: stepCount, filesCreated };

    } catch (error) {
      console.log(`${colors.red}✗ Error: ${error}${colors.reset}\n`);
      return { passed: false, reason: `Error: ${error}`, steps: stepCount, filesCreated };
    }
  }

  async runAllTests() {
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.blue}  Advanced Agent Performance Tests${colors.reset}`);
    console.log(`${colors.blue}  Multi-File Project Creation${colors.reset}`);
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);

    const connected = await this.checkConnection();
    if (!connected) {
      console.log(`${colors.red}Cannot proceed without model server connection${colors.reset}\n`);
      return;
    }

    const results: Array<{ name: string; passed: boolean; reason: string; steps: number; filesCreated: number }> = [];

    // Test 1: Simple Express API (3-4 files)
    const test1 = await this.runTest(
      'Test 1: Express REST API',
      'Create a simple Express.js REST API with package.json, server.js with a /users endpoint, and a README.md',
      'Should create 3 files: package.json, server.js, README.md',
      (workspace) => {
        const hasPackageJson = fs.existsSync(path.join(workspace, 'package.json'));
        const hasServerJs = fs.existsSync(path.join(workspace, 'server.js'));
        const hasReadme = fs.existsSync(path.join(workspace, 'README.md'));
        
        if (hasPackageJson && hasServerJs && hasReadme) {
          const serverContent = fs.readFileSync(path.join(workspace, 'server.js'), 'utf-8');
          if (serverContent.includes('express') && serverContent.includes('/users')) {
            return { passed: true, reason: 'All 3 files created with correct content' };
          }
          return { passed: false, reason: 'Files created but missing Express or /users endpoint' };
        }
        
        const missing = [];
        if (!hasPackageJson) missing.push('package.json');
        if (!hasServerJs) missing.push('server.js');
        if (!hasReadme) missing.push('README.md');
        return { passed: false, reason: `Missing files: ${missing.join(', ')}` };
      }
    );
    results.push({ name: 'Test 1: Express REST API (3 files)', ...test1 });

    // Clear workspace
    this.executor.clearEdits();
    this.clearWorkspace();

    // Test 2: React Component Library (5-6 files)
    const test2 = await this.runTest(
      'Test 2: React Component Library',
      'Create a React component library with: package.json, src/Button.jsx (a button component), src/Card.jsx (a card component), src/index.js (exports both), and README.md',
      'Should create 5 files with proper React components',
      (workspace) => {
        const files = [
          'package.json',
          'src/Button.jsx',
          'src/Card.jsx',
          'src/index.js',
          'README.md'
        ];
        
        const existing = files.filter(f => fs.existsSync(path.join(workspace, f)));
        
        if (existing.length === files.length) {
          const buttonContent = fs.readFileSync(path.join(workspace, 'src/Button.jsx'), 'utf-8');
          const cardContent = fs.readFileSync(path.join(workspace, 'src/Card.jsx'), 'utf-8');
          const indexContent = fs.readFileSync(path.join(workspace, 'src/index.js'), 'utf-8');
          
          const hasReactComponents = buttonContent.includes('export') && cardContent.includes('export');
          const hasExports = indexContent.includes('Button') && indexContent.includes('Card');
          
          if (hasReactComponents && hasExports) {
            return { passed: true, reason: `All 5 files created with proper React components` };
          }
          return { passed: false, reason: 'Files created but missing proper exports or components' };
        }
        
        return { passed: false, reason: `Only ${existing.length}/5 files created: ${existing.join(', ')}` };
      }
    );
    results.push({ name: 'Test 2: React Component Library (5 files)', ...test2 });

    // Clear workspace
    this.executor.clearEdits();
    this.clearWorkspace();

    // Test 3: Full-Stack Todo App (8-10 files)
    const test3 = await this.runTest(
      'Test 3: Full-Stack Todo App',
      'Create a full-stack todo app with: package.json, server/index.js (Express server), server/routes/todos.js (CRUD routes), client/index.html, client/app.js (fetch todos), client/style.css, and README.md with setup instructions',
      'Should create 7+ files with complete frontend and backend',
      (workspace) => {
        const requiredFiles = [
          'package.json',
          'server/index.js',
          'server/routes/todos.js',
          'client/index.html',
          'client/app.js',
          'README.md'
        ];
        
        const existing = requiredFiles.filter(f => fs.existsSync(path.join(workspace, f)));
        
        if (existing.length >= 6) {
          return { passed: true, reason: `Created ${existing.length} files - full-stack app complete` };
        }
        
        return { passed: false, reason: `Only ${existing.length}/7 files created: ${existing.join(', ')}` };
      }
    );
    results.push({ name: 'Test 3: Full-Stack Todo App (7+ files)', ...test3 });

    // Print summary
    this.printSummary(results);

    // Cleanup
    this.cleanup();
  }

  private clearWorkspace() {
    // Remove all files in workspace
    const files = fs.readdirSync(this.testWorkspace);
    for (const file of files) {
      const filePath = path.join(this.testWorkspace, file);
      fs.rmSync(filePath, { recursive: true, force: true });
    }
  }

  private printSummary(results: Array<{ name: string; passed: boolean; reason: string; steps: number; filesCreated: number }>) {
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.blue}  Test Summary${colors.reset}`);
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);

    const passed = results.filter(r => r.passed).length;
    const total = results.length;
    const percentage = Math.round((passed / total) * 100);
    const totalFiles = results.reduce((sum, r) => sum + r.filesCreated, 0);
    const totalSteps = results.reduce((sum, r) => sum + r.steps, 0);

    for (const result of results) {
      const icon = result.passed ? `${colors.green}✓${colors.reset}` : `${colors.red}✗${colors.reset}`;
      console.log(`${icon} ${result.name}`);
      console.log(`   ${colors.gray}${result.reason}${colors.reset}`);
      console.log(`   ${colors.gray}Steps: ${result.steps}, Files: ${result.filesCreated}${colors.reset}`);
    }

    console.log();
    console.log(`${colors.cyan}Overall Results:${colors.reset}`);
    console.log(`  Tests: ${passed}/${total} passed (${percentage}%)`);
    console.log(`  Total files created: ${totalFiles}`);
    console.log(`  Total steps: ${totalSteps}`);
    console.log(`  Avg steps per test: ${Math.round(totalSteps / total)}`);

    // Grade
    let grade = 'F';
    let gradeColor = colors.red;
    if (percentage >= 90) { grade = 'A'; gradeColor = colors.green; }
    else if (percentage >= 80) { grade = 'B'; gradeColor = colors.green; }
    else if (percentage >= 70) { grade = 'C'; gradeColor = colors.yellow; }
    else if (percentage >= 60) { grade = 'D'; gradeColor = colors.yellow; }

    console.log(`\n${gradeColor}Grade: ${grade}${colors.reset}\n`);

    // Verdict
    if (percentage === 100) {
      console.log(`${colors.green}🎉 PERFECT! Model can handle complex multi-file projects!${colors.reset}`);
    } else if (percentage >= 66) {
      console.log(`${colors.green}✓ Good! Model can create multi-file projects with some limitations.${colors.reset}`);
    } else if (percentage >= 33) {
      console.log(`${colors.yellow}⚠ Partial success. Model struggles with complex projects.${colors.reset}`);
    } else {
      console.log(`${colors.red}✗ Model cannot handle multi-file projects reliably.${colors.reset}`);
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
const baseUrl = args[1] || 'http://localhost:12434';

// Run tests
const tester = new AdvancedModelTester(modelName, baseUrl);
tester.runAllTests().catch(err => {
  console.error(`${colors.red}Fatal error:${colors.reset}`, err);
  process.exit(1);
});
