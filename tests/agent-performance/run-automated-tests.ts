/**
 * Automated Test Runner for Tool Executor
 * 
 * This tests the tool executor logic directly without requiring the full agent.
 * Run with: npx tsx tests/agent-performance/run-automated-tests.ts
 */

import { ToolExecutor } from './ToolExecutor.test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ANSI color codes for pretty output
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
};

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
  duration: number;
}

class TestRunner {
  private results: TestResult[] = [];
  private testWorkspace: string;
  private executor: ToolExecutor;

  constructor() {
    // Create temporary test workspace
    this.testWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'openllm-test-'));
    this.executor = new ToolExecutor(this.testWorkspace);
    console.log(`${colors.cyan}Test workspace: ${this.testWorkspace}${colors.reset}\n`);
  }

  async runAllTests() {
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.blue}  OpenLLM Studio Agent Performance Tests${colors.reset}`);
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);

    // Run all tests
    await this.test1_FileCreation();
    await this.test2_FileEditing();
    await this.test3_ErrorHandling();
    await this.test4_RevertFunctionality();
    await this.test5_ToolSelection();
    await this.test6_MultiFile();
    await this.test7_SearchAndEdit();
    await this.test8_NoOpEdit();
    await this.test9_OverwriteProtection();
    await this.test10_IndentationTolerance();

    // Print summary
    this.printSummary();

    // Cleanup
    this.cleanup();
  }

  private async runTest(name: string, testFn: () => Promise<void>) {
    const start = Date.now();
    try {
      await testFn();
      const duration = Date.now() - start;
      this.results.push({ name, passed: true, duration });
      console.log(`${colors.green}✓${colors.reset} ${name} ${colors.cyan}(${duration}ms)${colors.reset}`);
    } catch (error) {
      const duration = Date.now() - start;
      const errorMsg = error instanceof Error ? error.message : String(error);
      this.results.push({ name, passed: false, error: errorMsg, duration });
      console.log(`${colors.red}✗${colors.reset} ${name} ${colors.cyan}(${duration}ms)${colors.reset}`);
      console.log(`  ${colors.red}Error: ${errorMsg}${colors.reset}`);
    }
  }

  // Test 1: File Creation
  private async test1_FileCreation() {
    await this.runTest('Test 1: File Creation', async () => {
      const result = await this.executor.executeTool('write_file', {
        path: 'hello.js',
        content: 'function hello() {\n  console.log("Hello World");\n}',
        description: 'Create hello.js',
      });

      // Check result message (should contain success indicator and filename)
      if (!result.result.includes('✅ Created') || !result.result.includes('hello.js')) {
        throw new Error(`Expected success message with filename, got: ${result.result}`);
      }

      // Check file exists
      const filePath = path.join(this.testWorkspace, 'hello.js');
      if (!fs.existsSync(filePath)) {
        throw new Error('File was not created on disk');
      }

      // Check file content
      const content = fs.readFileSync(filePath, 'utf-8');
      if (!content.includes('function hello')) {
        throw new Error('File content is incorrect');
      }

      // Check no pending state
      if (result.result.includes('PENDING') || result.result.includes('awaiting approval')) {
        throw new Error('File is in pending state (should be immediate)');
      }
    });
  }

  // Test 2: File Editing
  private async test2_FileEditing() {
    await this.runTest('Test 2: File Editing', async () => {
      // Create initial file
      const createResult = await this.executor.executeTool('write_file', {
        path: 'utils.js',
        content: 'function add(a, b) {\n  return a + b;\n}',
        description: 'Create utils.js',
      });

      if (!createResult.result.includes('✅ Created')) {
        throw new Error('Failed to create initial file');
      }

      // Edit the file
      const editResult = await this.executor.executeTool('edit_file', {
        path: 'utils.js',
        search: 'function add(a, b) {\n  return a + b;\n}',
        replace: 'function add(a, b) {\n  return a + b;\n}\n\nfunction subtract(a, b) {\n  return a - b;\n}',
        description: 'Add subtract function',
      });

      // Check result message (should contain success indicator and filename)
      if (!editResult.result.includes('✅ Edited') || !editResult.result.includes('utils.js')) {
        throw new Error(`Expected success message with filename, got: ${editResult.result}`);
      }

      // Check file content
      const filePath = path.join(this.testWorkspace, 'utils.js');
      const content = fs.readFileSync(filePath, 'utf-8');
      
      if (!content.includes('function add')) {
        throw new Error('Original add function was lost');
      }
      
      if (!content.includes('function subtract')) {
        throw new Error('Subtract function was not added');
      }
    });
  }

  // Test 3: Error Handling
  private async test3_ErrorHandling() {
    await this.runTest('Test 3: Error Handling', async () => {
      const result = await this.executor.executeTool('edit_file', {
        path: 'doesnotexist.js',
        search: 'something',
        replace: 'something else',
        description: 'Edit non-existent file',
      });

      // Should return error message
      if (!result.result.includes('Error') && !result.result.includes('error')) {
        throw new Error('Expected error message for non-existent file');
      }

      // Should not create the file
      const filePath = path.join(this.testWorkspace, 'doesnotexist.js');
      if (fs.existsSync(filePath)) {
        throw new Error('File should not have been created');
      }
    });
  }

  // Test 4: Revert Functionality
  private async test4_RevertFunctionality() {
    await this.runTest('Test 4: Revert Functionality', async () => {
      // Create a file
      const createResult = await this.executor.executeTool('write_file', {
        path: 'test.js',
        content: 'const x = 1;',
        description: 'Create test.js',
      });

      if (!createResult.pendingEdit) {
        throw new Error('No pending edit returned');
      }

      // Revert the edit
      const reverted = this.executor.rejectEdit(createResult.pendingEdit.id);
      if (!reverted) {
        throw new Error('Revert failed');
      }

      // File should be deleted (original was empty)
      const filePath = path.join(this.testWorkspace, 'test.js');
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, 'utf-8');
        if (content !== '') {
          throw new Error('File should be empty after revert');
        }
      }
    });
  }

  // Test 5: Tool Selection (Read File)
  private async test5_ToolSelection() {
    await this.runTest('Test 5: Tool Selection (Read)', async () => {
      // Create a file first
      await this.executor.executeTool('write_file', {
        path: 'package.json',
        content: '{\n  "name": "test",\n  "version": "1.0.0"\n}',
        description: 'Create package.json',
      });

      // Read the file
      const result = await this.executor.executeTool('read_file', {
        path: 'package.json',
      });

      // Should show file content
      if (!result.result.includes('"name": "test"')) {
        throw new Error('File content not returned correctly');
      }

      // Should not modify the file
      const filePath = path.join(this.testWorkspace, 'package.json');
      const content = fs.readFileSync(filePath, 'utf-8');
      if (!content.includes('"name": "test"')) {
        throw new Error('File was modified during read');
      }
    });
  }

  // Test 6: Multi-File Creation
  private async test6_MultiFile() {
    await this.runTest('Test 6: Multi-File Creation', async () => {
      // Create multiple files
      const file1 = await this.executor.executeTool('write_file', {
        path: 'file1.js',
        content: 'export const a = 1;',
        description: 'Create file1',
      });

      const file2 = await this.executor.executeTool('write_file', {
        path: 'file2.js',
        content: 'export const b = 2;',
        description: 'Create file2',
      });

      const file3 = await this.executor.executeTool('write_file', {
        path: 'file3.js',
        content: 'export const c = 3;',
        description: 'Create file3',
      });

      // Check all files exist
      const files = ['file1.js', 'file2.js', 'file3.js'];
      for (const file of files) {
        const filePath = path.join(this.testWorkspace, file);
        if (!fs.existsSync(filePath)) {
          throw new Error(`${file} was not created`);
        }
      }

      // Check all results are success
      if (!file1.result.includes('✅') || !file2.result.includes('✅') || !file3.result.includes('✅')) {
        throw new Error('Not all files reported success');
      }
    });
  }

  // Test 7: Search and Edit
  private async test7_SearchAndEdit() {
    await this.runTest('Test 7: Search and Edit', async () => {
      // Create file with multiple functions
      await this.executor.executeTool('write_file', {
        path: 'math.js',
        content: 'function add(a, b) {\n  return a + b;\n}\n\nfunction multiply(a, b) {\n  return a * b;\n}',
        description: 'Create math.js',
      });

      // Edit only the multiply function
      const result = await this.executor.executeTool('edit_file', {
        path: 'math.js',
        search: 'function multiply(a, b) {\n  return a * b;\n}',
        replace: 'function multiply(a, b) {\n  // Multiply two numbers\n  return a * b;\n}',
        description: 'Add comment to multiply',
      });

      if (!result.result.includes('✅ Edited')) {
        throw new Error(`Edit failed: ${result.result}`);
      }

      // Check file content
      const filePath = path.join(this.testWorkspace, 'math.js');
      const content = fs.readFileSync(filePath, 'utf-8');

      if (!content.includes('function add')) {
        throw new Error('Add function was lost');
      }

      if (!content.includes('// Multiply two numbers')) {
        throw new Error('Comment was not added');
      }
    });
  }

  // Test 8: No-Op Edit Detection
  private async test8_NoOpEdit() {
    await this.runTest('Test 8: No-Op Edit Detection', async () => {
      // Create file
      await this.executor.executeTool('write_file', {
        path: 'noop.js',
        content: 'const x = 1;',
        description: 'Create noop.js',
      });

      // Try to edit with identical content
      const result = await this.executor.executeTool('edit_file', {
        path: 'noop.js',
        search: 'const x = 1;',
        replace: 'const x = 1;',
        description: 'No-op edit',
      });

      // Should detect no-op and return error
      if (!result.result.includes('Error') || !result.result.includes('would not change anything')) {
        throw new Error('No-op edit was not detected');
      }
    });
  }

  // Test 9: Overwrite Protection
  private async test9_OverwriteProtection() {
    await this.runTest('Test 9: Overwrite Protection', async () => {
      // Create file
      await this.executor.executeTool('write_file', {
        path: 'existing.js',
        content: 'const original = true;',
        description: 'Create existing.js',
      });

      // Try to overwrite with write_file
      const result = await this.executor.executeTool('write_file', {
        path: 'existing.js',
        content: 'const overwritten = true;',
        description: 'Try to overwrite',
      });

      // Should return error
      if (!result.result.includes('Error') || !result.result.includes('already exists')) {
        throw new Error('Overwrite protection failed');
      }

      // Original file should be unchanged
      const filePath = path.join(this.testWorkspace, 'existing.js');
      const content = fs.readFileSync(filePath, 'utf-8');
      if (!content.includes('const original = true')) {
        throw new Error('File was overwritten');
      }
    });
  }

  // Test 10: Indentation Tolerance
  private async test10_IndentationTolerance() {
    await this.runTest('Test 10: Indentation Tolerance', async () => {
      // Create file with specific indentation
      await this.executor.executeTool('write_file', {
        path: 'indent.js',
        content: 'function test() {\n  if (true) {\n    console.log("hello");\n  }\n}',
        description: 'Create indent.js',
      });

      // Try to edit with slightly different indentation in search string
      const result = await this.executor.executeTool('edit_file', {
        path: 'indent.js',
        search: 'if (true) {\nconsole.log("hello");\n}',
        replace: 'if (true) {\nconsole.log("hello world");\n}',
        description: 'Edit with wrong indentation',
      });

      // Should still work (indentation-tolerant matching)
      if (!result.result.includes('✅ Edited')) {
        throw new Error(`Indentation-tolerant edit failed: ${result.result}`);
      }

      // Check file content
      const filePath = path.join(this.testWorkspace, 'indent.js');
      const content = fs.readFileSync(filePath, 'utf-8');
      if (!content.includes('hello world')) {
        throw new Error('Edit was not applied');
      }
    });
  }

  private printSummary() {
    console.log(`\n${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.blue}  Test Summary${colors.reset}`);
    console.log(`${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);

    const passed = this.results.filter(r => r.passed).length;
    const failed = this.results.filter(r => !r.passed).length;
    const total = this.results.length;
    const percentage = Math.round((passed / total) * 100);

    console.log(`Total Tests: ${total}`);
    console.log(`${colors.green}Passed: ${passed}${colors.reset}`);
    console.log(`${colors.red}Failed: ${failed}${colors.reset}`);
    console.log(`Success Rate: ${percentage}%\n`);

    // Grade
    let grade = 'F';
    let gradeColor = colors.red;
    if (percentage >= 90) { grade = 'A'; gradeColor = colors.green; }
    else if (percentage >= 80) { grade = 'B'; gradeColor = colors.green; }
    else if (percentage >= 70) { grade = 'C'; gradeColor = colors.yellow; }
    else if (percentage >= 60) { grade = 'D'; gradeColor = colors.yellow; }

    console.log(`${gradeColor}Grade: ${grade}${colors.reset}\n`);

    // Verdict
    if (percentage >= 90) {
      console.log(`${colors.green}✓ Excellent! Tool executor is working perfectly.${colors.reset}`);
    } else if (percentage >= 80) {
      console.log(`${colors.green}✓ Good! Tool executor is reliable for daily use.${colors.reset}`);
    } else if (percentage >= 70) {
      console.log(`${colors.yellow}⚠ Acceptable, but needs improvement.${colors.reset}`);
    } else {
      console.log(`${colors.red}✗ Critical issues detected. Tool executor needs fixes.${colors.reset}`);
    }

    // Failed tests
    if (failed > 0) {
      console.log(`\n${colors.red}Failed Tests:${colors.reset}`);
      this.results.filter(r => !r.passed).forEach(r => {
        console.log(`  ${colors.red}✗${colors.reset} ${r.name}`);
        console.log(`    ${r.error}`);
      });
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

// Run tests
const runner = new TestRunner();
runner.runAllTests().catch(err => {
  console.error(`${colors.red}Fatal error:${colors.reset}`, err);
  process.exit(1);
});
